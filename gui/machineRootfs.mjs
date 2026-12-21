import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { availableParallelism, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { initProvider, machineNamePattern, machineSystems, systemReferences, templateImage } from './machineSystems.ts'
import { resolveMirror } from './machineMirrors.ts'
import { sourceScript } from './machineSources.mjs'
import { mirrorArgs, packageError, publicRoots, sudoScript } from './machinePackages.mjs'

const preparing = new Map()
const machineFields = new Set(['id', 'cpus', 'memory', 'homeMount', 'system', 'image', 'mirror'])

function variant(image) {
  return image?.variants?.find(row => row.platform?.os === 'linux' && row.platform?.architecture === 'amd64')
}

async function inputImage(cli, inventory, input, report) {
  const [reference, pinned] = systemReferences(input)
  const digest = `sha256:${input.digest}`
  const cached = inventory.find(row => [reference, pinned].includes(row.configuration?.name) && variant(row)?.digest === digest)
  if (cached) {
    report('image', `已核对本地镜像 ${input.source}`)
    return cached.configuration.name
  }
  report('image', `正在下载 ${input.source} 的 amd64 镜像`)
  await cli(['image', 'pull', '--progress', 'none', '--platform', 'linux/amd64', pinned])
  return pinned
}

const run = ['run', '--progress', 'none', '--platform', 'linux/amd64']

async function buildTemplate(cli, base, system, mirror, report, initDirectory) {
  report('image', '正在准备 Linux 启动文件')
  const target = templateImage(system, mirror.id)
  const name = `rootfs-${randomUUID()}`
  const args = [...run, '--name', name]
  const script = []
  if (initDirectory) {
    args.push('--volume', `${initDirectory}:/source:ro`)
    script.push('install -m 755 /source/init /sbin/init')
  }
  // The stock Alpine inittab calls OpenRC, which is absent from the library image.
  script.push("printf '::sysinit:/bin/true\\n::shutdown:/bin/sync\\n' > /etc/inittab")
  try {
    // Run the repository update in a subshell so it can clean up its own staging files.
    const input = initDirectory && mirror.url.startsWith('https:') ? ' < /source/roots.pem' : ''
    script.push('echo VM_STAGE_INDEX', `(${sourceScript(system.id, 'apply')}\n)${input}`, 'echo VM_STAGE_SUDO', sudoScript(system))
    if (system.packages === 'apt') script.push('apt-get clean && rm -rf /var/lib/apt/lists/*')
    else script.push('rm -f /var/cache/apk/APKINDEX.*')
    // Only known stage markers from this fixed build script reach the UI.
    const line = text => {
      if (text === 'VM_STAGE_INDEX') report('index', `正在从${mirror.name}下载并验证软件索引`)
      if (text === 'VM_STAGE_SUDO') report('sudo', `正在使用 ${system.packages} 安装 sudo 并检查配置`)
    }
    try {
      await cli([...args, '--entrypoint', '/bin/sh', base, '-ec', script.join('\n'), 'machine-template', ...mirrorArgs(mirror)], false, line)
    } catch (error) {
      if (error.code >= 40 && error.code <= 48) {
        line(error.code >= 47 ? 'VM_STAGE_SUDO' : 'VM_STAGE_INDEX')
        throw packageError(error)
      }
      throw new Error(error.killed ? '准备系统模板超时。' : '启动或运行临时构建容器失败。', { cause: error })
    }
    report('template', '正在保存系统模板，后续可直接复用')
    await cli(['commit', name, target])
    return target
  } finally {
    // A concurrent commit can keep the API service busy for one XPC timeout.
    // Retry only cleanup of this unique builder. Never repeat a machine creation.
    try {
      await cli(['delete', name])
    } catch (error) {
      if (/XPC timeout/i.test(error.stderr || error.message)) {
        await delay(500)
        await cli(['delete', name]).catch(() => console.warn(`未能清理临时系统构建容器 ${name}`))
      }
    }
  }
}

async function prepare(cli, system, mirror, report) {
  report('image', '核对本地系统镜像和模板缓存')
  const target = templateImage(system, mirror.id)
  const inventory = await cli(['image', 'list', '--verbose', '--format', 'json'], true)
  const ready = inventory.find(row => row.configuration?.name === target)
  if (ready) {
    if (!variant(ready)) throw new Error('本机同名系统镜像不支持 linux/amd64，请检查镜像列表。')
    report('image', '已找到本地模板，无需下载或重新安装软件')
    return target
  }
  const base = await inputImage(cli, inventory, system, report)
  if (system.bundledInit) return buildTemplate(cli, base, system, mirror, report)
  const init = await inputImage(cli, inventory, initProvider, report)
  const directory = await mkdtemp(join(tmpdir(), 'machine-rootfs-'))
  try {
    // Only the disposable, pinned BusyBox guest writes the temporary directory.
    await cli([...run, '--network', 'none', '--rm', '--volume', `${directory}:/out`, init, 'cp', '/bin/busybox', '/out/init'])
    if (mirror.url.startsWith('https:')) await writeFile(join(directory, 'roots.pem'), publicRoots, { flag: 'wx' })
    return await buildTemplate(cli, base, system, mirror, report, directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

export function validateMachine(values, limits = { cpus: availableParallelism(), memory: totalmem() }) {
  if (!values || typeof values !== 'object' || Array.isArray(values) || Object.keys(values).some(key => !machineFields.has(key))) throw new Error('虚拟机创建参数无效')
  if (typeof values.id !== 'string' || !machineNamePattern.test(values.id)) throw new Error('虚拟机名称需为 2–57 位字母、数字或短横线，首尾不能是短横线。')
  if (!['none', 'ro', 'rw'].includes(values.homeMount)) throw new Error('请选择主目录访问权限')
  if (typeof values.cpus !== 'string' || !/^[1-9]\d*$/.test(values.cpus) || Number(values.cpus) > limits.cpus) throw new Error('CPU 核数超出本机范围')
  if (typeof values.memory !== 'string' || !/^[1-9]\d*G$/.test(values.memory) || parseInt(values.memory, 10) > Math.floor(limits.memory / 2 ** 30)) throw new Error('内存大小超出本机范围')
  if (values.system === 'custom') {
    if (values.mirror !== undefined) throw new Error('自定义镜像保留原有软件源。')
    if (typeof values.image !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_./:@-]{0,511}$/.test(values.image)) throw new Error('请填写可信的 OCI 系统镜像地址')
    return null
  }
  const system = machineSystems.find(s => s.id === values.system)
  if (!system) throw new Error('请选择 Linux 系统')
  return system
}

export async function resolveMachine(cli, values, getKernel, report = () => {}) {
  const system = validateMachine(values)
  const mirror = system && resolveMirror(system.id, values.mirror === undefined ? 'default' : values.mirror)
  const kernelFor = async notify => {
    const kernel = await (getKernel ?? (await import('./usb.mjs')).machineKernelPath)()
    notify('check', kernel ? '资源检查完成，使用内置 USB / HID 驱动的内核' : '资源检查完成，使用运行时默认内核')
    return kernel
  }
  if (!system) return { ...values, kernel: await kernelFor(report) }
  if (process.arch !== 'x64') throw new Error('预配置的系统镜像需要 Intel Mac。其他平台请选择自定义系统镜像。')
  const target = templateImage(system, mirror.id)
  let build = preparing.get(target)
  if (!build) {
    const subscribers = new Set([report])
    build = { subscribers, stage: undefined }
    const progress = (id, detail) => {
      build.stage = [id, detail]
      for (const notify of subscribers) notify(id, detail)
    }
    build.ready = kernelFor(progress).then(async kernel => ({
      kernel, image: await prepare(cli, system, mirror, progress),
    })).finally(() => preparing.delete(target))
    preparing.set(target, build)
  } else {
    build.subscribers.add(report)
    if (build.stage) report(...build.stage)
  }
  return { ...values, ...await build.ready }
}
