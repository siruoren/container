// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { execFile, spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { constants } from 'node:fs'
import { access, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { runCLI } from './control.mjs'
import { machineNamePattern } from './machineSystems.ts'

const exec = promisify(execFile)
const intelMac = process.platform === 'darwin' && process.arch === 'x64'
function usbRoots() {
  if (process.env.CONTAINER_USB_ROOT) return [resolve(process.env.CONTAINER_USB_ROOT)]
  const base = join(homedir(), '.local/share/container-intel')
  return [join(base, 'usb-hid'), join(base, 'usb')]
}
const guest = '/run/container-usb/usb-guest'
const sessions = new Map()
const pending = new Set()
const collectError = process => {
  let text = ''
  process.stderr.on('data', data => { text = (text + data).slice(-4096) })
  return () => text.replace(/^Warning! Running debug build.*\n?/gm, '').trim()
}

export function isUsbKernel(path) {
  return typeof path === 'string' && usbRoots().some(root => resolve(path) === join(root, 'bzImage'))
}

async function usableKernel(kernel) {
  try {
    const file = await stat(kernel)
    if (!file.isFile() || !file.size) return false
    await access(kernel, constants.R_OK)
    return true
  } catch {
    return false
  }
}

// Machine boot only needs the kernel. Forwarding is checked separately on attach.
export async function machineKernelPath() {
  if (!intelMac) return undefined
  for (const root of usbRoots()) {
    const kernel = join(root, 'bzImage')
    if (await usableKernel(kernel)) return kernel
    if (process.env.CONTAINER_USB_ROOT) {
      throw new Error(`CONTAINER_USB_ROOT 指定的内核不可用，请检查 ${kernel} 是否为可读的非空文件。`)
    }
  }
  return undefined
}

// Keep the container kernel, host helper and mounted receiver from one build.
async function requirements() {
  const builds = usbRoots().map(root => ({ host: join(root, 'host'), bin: join(root, 'bin'), kernel: join(root, 'bzImage') }))
  if (!intelMac) return { ...builds[0], reason: '当前 USB 内核仅适用于 Intel Mac。' }
  let inventory
  for (const build of builds) {
    try {
      await access(build.host, constants.X_OK)
      inventory ??= build // Keep inventory available even without the receiver or kernel.
      await access(join(build.bin, 'usb-guest'), constants.X_OK)
    } catch {
      continue
    }
    if (await usableKernel(build.kernel)) return { ...build, reason: '' }
  }
  return { ...(inventory ?? builds[0]), reason: '请先运行 npm --prefix gui run build:usb 构建 USB 助手和内核。' }
}

export async function usbKernelPath() {
  const { reason, kernel } = await requirements()
  if (reason) throw new Error(reason)
  return kernel
}

export async function usbRunArguments(platform) {
  if (platform && platform !== 'linux/amd64') throw new Error('USB 内核需要 linux/amd64 平台')
  const { reason, kernel, bin } = await requirements()
  if (reason) throw new Error(reason)
  return ['--kernel', kernel, '--volume', `${bin}:/run/container-usb:ro`, '--label=io.container.usb=true']
}

async function devices(host) {
  const { stdout } = await exec(host, ['list'], { timeout: 5000 })
  return JSON.parse(stdout)
}

// Do not leave a captured device without a release button if a later inventory read fails.
function activeDevices(rows) {
  const devices = new Map(rows.map(device => [device.id, device]))
  for (const [id, session] of sessions) {
    const target = session.machine ? { machine: session.machine } : { container: session.container }
    devices.set(id, { ...session.device, ...target })
  }
  return [...devices.values()]
}

export async function usbStatus() {
  const { reason, host } = await requirements()
  try {
    return { ready: !reason, reason, devices: activeDevices(await devices(host)) }
  } catch (error) {
    return { ready: false, reason: reason || error.message, devices: activeDevices([]) }
  }
}

export function checkSelection(body) {
  if (body.confirmed !== true) throw new Error('请先确认 USB 设备和接入目标')
  if (typeof body.id !== 'string' || !/^[a-f0-9]{1,16}$/.test(body.id)) throw new Error('USB 设备 ID 无效')
  if (body.machine !== undefined) {
    if (body.container !== undefined || typeof body.machine !== 'string' || !machineNamePattern.test(body.machine)) throw new Error('请选择一个有效的虚拟机目标')
  } else if (typeof body.container !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(body.container)) throw new Error('容器名称无效')
}

// macOS prompts for permission to capture just one device. All arguments come
// from the local runtime, with no shell syntax supplied by the browser.
const authorize = `on run argv
  set helper to quoted form of (item 1 of argv)
  set registryID to quoted form of (item 2 of argv)
  set channel to quoted form of (item 3 of argv)
  set promptText to item 4 of argv
  do shell script ("exec " & helper & " attach " & registryID & " --socket " & channel) with prompt promptText with administrator privileges
end run`

async function capture(host, device, target) {
  // A private, single-use local socket connects the authorized helper to this GUI.
  // It is never published on TCP and the path is removed as soon as it connects.
  const directory = await mkdtemp('/private/tmp/container-usb-')
  const path = join(directory, 'bridge.sock')
  const listener = createServer()
  try {
    return await new Promise((resolve, reject) => {
      let child
      let connected = false
      const timeout = setTimeout(() => {
        child?.kill()
        reject(new Error('USB 设备授权超时'))
      }, 90_000)
      function fail(error) {
        clearTimeout(timeout)
        reject(error)
      }
      listener.on('error', fail)
      listener.on('connection', socket => {
        if (connected) return socket.destroy()
        connected = true
        clearTimeout(timeout)
        socket.on('error', () => socket.destroy())
        resolve(socket)
      })
      listener.listen(path, () => {
        const prompt = `将 USB 设备 ${device.vendorId}:${device.productId} 独占接入${target}。连接期间 Mac 无法使用此设备。`
        child = spawn('/usr/bin/osascript', ['-e', authorize, host, device.id, path, prompt], { stdio: ['ignore', 'ignore', 'pipe'] })
        const message = collectError(child)
        child.once('error', fail)
        child.once('exit', () => {
          if (!connected) fail(new Error(message() || '无法打开所选 USB 设备，授权已取消或设备已断开。'))
        })
      })
    })
  } finally {
    listener.close()
    await rm(directory, { recursive: true, force: true })
  }
}

// The guest's stdin/stdout carry raw USB/IP URBs. No terminal, shell or external listener.
export function startRelay(device, container, socket, { machine, executable = guest } = {}) {
  const args = ['exec', '--interactive', '--uid', '0', container, executable, String(device.speed),
    String(randomInt(1, 0x7fffffff)), `${device.vendorId}:${device.productId}`]
  const child = spawn(process.env.CONTAINER_CLI || 'container', args, { stdio: 'pipe' })
  const message = collectError(child)
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    socket.destroy()
    child.stdin.end()
    if (child.exitCode === null) {
      const reap = setTimeout(() => { if (child.exitCode === null && !child.signalCode) child.kill() }, 3000)
      reap.unref()
    }
    if (sessions.get(device.id)?.close === close) sessions.delete(device.id)
  }
  return new Promise((resolve, reject) => {
    const fail = error => {
      clearTimeout(timer)
      close()
      reject(error)
    }
    const timer = setTimeout(() => fail(new Error('Linux 未能在 18 秒内识别并配置此 USB 设备，已释放连接。')), 18_000)
    socket.once('close', () => fail(new Error('Mac 上的 USB 设备已断开')))
    child.once('error', fail)
    child.once('close', () => fail(new Error(message() || 'USB 会话已结束')))
    child.stdin.once('error', fail)
    child.stdout.once('error', fail)
    child.stderr.on('data', () => {
      if (!closed && /^USB_ENUMERATED \d+$/m.test(message())) {
        clearTimeout(timer)
        sessions.set(device.id, { device, container, machine, close })
        resolve()
      }
    })
    socket.pipe(child.stdin)
    child.stdout.pipe(socket)
  })
}

// Machines have no host helper mount. Stage the static receiver inside a private
// guest directory, then unlink it after exec. Never run a helper from the image.
export async function machineRelay(device, machine, connectHost, build) {
  const { runningMachine, mutateMachine } = await import('./machines.mjs')
  return mutateMachine(machine, async () => {
    const { containerId } = await runningMachine(machine)
    const prefix = ['exec', '--uid', '0', containerId]
    const setup = `set -eu
      test -w /sys/devices/platform/vhci_hcd.0/attach && test -d /sys/bus/usb/drivers/usbhid || exit 42
      umask 077
      d=$(mktemp -d /run/container-usb.XXXXXXXX)
      trap 'rm -f "$d/guest"; rmdir "$d"' EXIT
      cat > "$d/guest"
      chmod 700 "$d/guest"
      "$d/guest" --probe
      printf '%s' "$d"
      trap - EXIT`
    const { bin } = build ?? await requirements()
    const bytes = await readFile(join(bin, 'usb-guest'))
    const transfer = exec(process.env.CONTAINER_CLI || 'container', ['exec', '-i', '--uid', '0', containerId, '/bin/sh', '-ec', setup], {
      timeout: 20_000, killSignal: 'SIGKILL', maxBuffer: 32768,
    })
    transfer.child.stdin.on('error', () => {})
    transfer.child.stdin.end(bytes)
    const { stdout: directory } = await transfer.catch(error => {
      if (error.code === 42) throw new Error('当前内核缺少 USB 控制器或 HID 驱动，请检查虚拟机的内核设置并重启。')
      throw new Error('虚拟机接收程序未能启动，请检查 USB 内核、可用端口和 /run 权限。')
    })
    if (!/^\/run\/container-usb\.[a-zA-Z0-9]{8}$/.test(directory)) throw new Error('虚拟机未返回有效的 USB 工作目录')
    const executable = `${directory}/guest`
    let socket
    try {
      socket = await connectHost()
      if ((await runningMachine(machine)).containerId !== containerId) throw new Error('授权期间虚拟机已重新启动')
      await startRelay(device, containerId, socket, { machine, executable })
    } catch (error) {
      socket?.destroy()
      throw error
    } finally {
      await runCLI([...prefix, '/bin/sh', '-ec', 'rm -f "$1/guest" && rmdir "$1"', 'usb-cleanup', directory]).catch(() => {})
    }
  })
}

export async function updateUsb(action, body) {
  checkSelection(body)
  const { id, container, machine } = body
  const active = sessions.get(id)
  if (action === 'detach') {
    if (!active || active.machine !== machine || (!machine && active.container !== container)) throw new Error('此设备未接入所选目标')
    active.close()
    return { ok: true }
  }
  if (action !== 'attach') throw new Error('未知 USB 操作')
  if (pending.has(id) || active) throw new Error('设备已在接入或使用中')
  pending.add(id)
  try {
    const build = await requirements()
    if (build.reason) throw new Error(build.reason)
    const device = (await devices(build.host)).find(item => item.id === id)
    if (!device) throw new Error('设备已拔出或标识已变化，请刷新后重新选择')
    if (machine) {
      await machineRelay(device, machine, () => capture(build.host, device, `虚拟机 ${machine}`), build)
      return { ok: true }
    }
    try {
      await runCLI(['exec', '--uid', '0', container, guest, '--probe'])
    } catch (error) {
      const detail = String(error.stderr || '').replace(/^Warning! Running debug build.*\n?/gm, '').trim().split('\n')[0]
      throw new Error(`请使用已启用 USB 支持的运行中容器。${detail || ''}`)
    }
    const socket = await capture(build.host, device, `容器 ${container}`)
    try {
      await startRelay(device, container, socket)
    } catch (error) {
      socket.destroy()
      throw error
    }
    return { ok: true }
  } finally {
    pending.delete(id)
  }
}
