// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { execFile, spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { constants } from 'node:fs'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { runCLI } from './control.mjs'

const exec = promisify(execFile)
const root = resolve(process.env.CONTAINER_USB_ROOT || join(homedir(), '.local/share/container-intel/usb'))
const host = join(root, 'host')
const bin = join(root, 'bin')
const kernel = join(root, 'bzImage')
const guest = '/run/container-usb/usb-guest'
const sessions = new Map()
const pending = new Set()
const collectError = process => {
  let text = ''
  process.stderr.on('data', data => { text = (text + data).slice(-4096) })
  return () => text.replace(/^Warning! Running debug build.*\n?/gm, '').trim()
}

async function requirements() {
  if (process.platform !== 'darwin' || process.arch !== 'x64') return '当前 USB 内核仅适用于 Intel Mac。'
  try {
    await access(host, constants.X_OK)
    await access(join(bin, 'usb-guest'), constants.X_OK)
    await access(kernel, constants.R_OK)
    return ''
  } catch {
    return '请先运行 npm --prefix gui run build:usb 构建 USB 助手和内核。'
  }
}

export async function usbRunArguments(platform) {
  if (platform && platform !== 'linux/amd64') throw new Error('USB 内核需要 linux/amd64 平台')
  const reason = await requirements()
  if (reason) throw new Error(reason)
  return ['--kernel', kernel, '--volume', `${bin}:/run/container-usb:ro`, '--label=io.container.usb=true']
}

async function devices() {
  const { stdout } = await exec(host, ['list'], { timeout: 5000 })
  return JSON.parse(stdout)
}

// Do not leave a captured device without a release button if a later inventory read fails.
function activeDevices(rows) {
  const devices = new Map(rows.map(device => [device.id, device]))
  for (const [id, session] of sessions) devices.set(id, { ...session.device, container: session.container })
  return [...devices.values()]
}

export async function usbStatus() {
  const reason = await requirements()
  try {
    return { ready: !reason, reason, devices: activeDevices(await devices()) }
  } catch (error) {
    return { ready: false, reason: reason || error.message, devices: activeDevices([]) }
  }
}

export function checkSelection(body) {
  if (body.confirmed !== true) throw new Error('请先确认设备和容器')
  if (typeof body.id !== 'string' || !/^[a-f0-9]{1,16}$/.test(body.id)) throw new Error('USB 设备 ID 无效')
  if (typeof body.container !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(body.container)) throw new Error('容器名称无效')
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

async function capture(device, container) {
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
        const prompt = `将 USB 设备 ${device.vendorId}:${device.productId} 独占接入容器 ${container}。连接期间 Mac 无法使用此设备。`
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
export function startRelay(device, container, socket) {
  const args = ['exec', '--interactive', '--uid', '0', container, guest, String(device.speed),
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
    child.once('close', () => fail(new Error(message() || '容器 USB 会话已结束')))
    child.stdin.once('error', fail)
    child.stdout.once('error', fail)
    child.stderr.on('data', () => {
      if (!closed && /^USB_ENUMERATED \d+$/m.test(message())) {
        clearTimeout(timer)
        sessions.set(device.id, { device, container, close })
        resolve()
      }
    })
    socket.pipe(child.stdin)
    child.stdout.pipe(socket)
  })
}

export async function updateUsb(action, body) {
  checkSelection(body)
  const { id, container } = body
  const active = sessions.get(id)
  if (action === 'detach') {
    if (!active || active.container !== container) throw new Error('此设备未接入所选容器')
    active.close()
    return { ok: true }
  }
  if (action !== 'attach') throw new Error('未知 USB 操作')
  if (pending.has(id) || active) throw new Error('设备已在接入或使用中')
  pending.add(id)
  try {
    const reason = await requirements()
    if (reason) throw new Error(reason)
    const device = (await devices()).find(item => item.id === id)
    if (!device) throw new Error('设备已拔出或标识已变化，请刷新后重新选择')
    try {
      await runCLI(['exec', '--uid', '0', container, guest, '--probe'])
    } catch (error) {
      const detail = String(error.stderr || '').replace(/^Warning! Running debug build.*\n?/gm, '').trim().split('\n')[0]
      throw new Error(`请使用已启用 USB 支持的运行中容器。${detail || ''}`)
    }
    const socket = await capture(device, container)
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
