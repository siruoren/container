import http from 'node:http'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir, totalmem } from 'node:os'
import { join, dirname } from 'node:path'
import { promisify } from 'node:util'
import { executeOperation, macOSMajorVersion, offlineStatus, runCLI } from './control.mjs'
import { attachTerminal } from './terminal.mjs'
import { hasSession, sessionURL } from './session.mjs'
import { updateUsb, usbRunArguments, usbStatus } from './usb.mjs'
import { engineStatus, operation as dockerOperation } from '../tools/docker/engine.mjs'
import { machineAction, machineDetails, machineLogs } from './machines.mjs'
import { machineFileRequest } from './machineFiles.mjs'
import { machineStats } from './machineStats.mjs'
import { saveMachineSettings } from './machineSettings.mjs'
import { updateMachinePackages } from './machinePackages.mjs'
import { dnsSettings, dnsAction } from './dns.mjs'
import { creationService } from './machineCreation.mjs'
import { autostartStatus, setAutostart } from './autostart.mjs'
import { uninstallEverything, uninstallInventory } from './uninstall.mjs'

// 软件面板：汇总本机离线安装的组件状态
function readRegistryMirrors() {
  try {
    const raw = readFileSync(join(homedir(), '.config', 'container', 'config.toml'), 'utf8')
    const block = raw.match(/\[registry\][\s\S]*?(?=\n\[|$)/)?.[0] ?? ''
    const list = block.match(/mirrors\s*=\s*\[([^\]]*)\]/)?.[1]
    if (list) return [...list.matchAll(/"([^"]+)"/g)].map(entry => entry[1])
    const legacy = block.match(/\bmirror\s*=\s*"([^"]+)"/)?.[1]
    return legacy ? [legacy] : []
  } catch {
    return []
  }
}

const probeBinary = (file, args) => new Promise(resolve => {
  execFile(file, args, { timeout: 8000 }, (error, stdout) => resolve(error ? null : String(stdout).trim()))
})

function writeRegistryMirrors(mirrors) {
  const dir = join(homedir(), '.config', 'container')
  const configPath = join(dir, 'config.toml')
  let raw = ''
  try {
    raw = readFileSync(configPath, 'utf8')
  } catch {}
  const lines = raw.split('\n')
  const cleaned = mirrors.map(m => `"${m}"`).join(', ')
  const start = lines.findIndex(l => l.trim() === '[registry]')
  if (start >= 0) {
    let end = lines.findIndex((l, i) => i > start && /^\s*\[/.test(l))
    if (end < 0) end = lines.length
    const section = lines.slice(start, end).filter(l => !/^\s*(mirrors|mirror)\s*=/.test(l))
    if (mirrors.length) section.splice(1, 0, `mirrors = [${cleaned}]`)
    lines.splice(start, end - start, ...section)
  } else if (mirrors.length) {
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop()
    lines.push('', '[registry]', `mirrors = [${cleaned}]`)
  }
  mkdirSync(dir, { recursive: true })
  writeFileSync(configPath, `${lines.join('\n')}\n`)
}

async function softwareInventory() {
  const home = homedir()
  const items = []
  const push = (id, name, status, detail, view) => items.push({ id, name, status, detail, view })

  let cli = null
  try {
    cli = await runCLI(['--version'])
  } catch {
    cli = null
  }
  push('container', 'container CLI', cli ? 'ok' : 'missing', cli ?? '未检测到 /usr/local/bin/container', 'overview')

  const kernelsDir = join(home, 'Library', 'Application Support', 'com.apple.container', 'kernels')
  let kernelStatus = 'missing'
  let kernelDetail = '未安装内核'
  try {
    const installed = readdirSync(kernelsDir).filter(n => !n.startsWith('.') && !n.startsWith('default.kernel'))
    if (installed.length) {
      kernelStatus = 'ok'
      kernelDetail = `${installed.length} 个内核：${installed.sort().join('、')}`
    }
  } catch {}
  push('kernel', 'Linux 内核', kernelStatus, kernelDetail, 'machines')

  const dockerBin = join(home, '.local/share/container-intel/docker/client/bin/docker')
  if (existsSync(dockerBin)) {
    const dockerVersion = await probeBinary(dockerBin, ['--version'])
    const composeVersion = await probeBinary(dockerBin, ['compose', 'version'])
    const buildxVersion = await probeBinary(dockerBin, ['buildx', 'version'])
    push('docker', 'Docker CLI', dockerVersion ? 'ok' : 'missing', dockerVersion ?? '无法执行', 'docker')
    push('compose', 'Docker Compose', composeVersion ? 'ok' : 'missing', composeVersion ?? '插件不可用', 'docker')
    push('buildx', 'Docker Buildx', buildxVersion ? 'ok' : 'missing', buildxVersion ?? '插件不可用', 'builds')
  } else {
    push('docker', 'Docker 工具链', 'missing', '未安装（由离线包安装脚本提供）', 'docker')
  }

  const pluginsDir = '/usr/local/libexec/container-plugins'
  const plugins = existsSync(pluginsDir)
    ? readdirSync(pluginsDir).filter(n => existsSync(join(pluginsDir, n, 'bin'))).sort()
    : []
  push('plugins', 'CLI 插件', plugins.length ? 'ok' : 'missing', plugins.length ? plugins.join('、') : '未安装', 'commands')

  const mirrors = readRegistryMirrors()
  push('mirror', '镜像加速', mirrors.length ? 'ok' : 'unknown',
    mirrors.length ? mirrors.join('、') : '未配置，直连 Docker Hub')

  const shim = '/usr/local/libexec/container/plugins/cluster/resources/cluster-shim'
  push('cluster-shim', 'Kubernetes cluster-shim', existsSync(shim) ? 'ok' : 'missing',
    existsSync(shim) ? '已安装' : '未安装（集群功能不可用）', 'clusters')

  return { items, mirrors: readRegistryMirrors() }
}

const creations = creationService()

const port = Number(process.env.CONTAINER_GUI_PORT ?? 4173)
const appRoot = process.env.CONTAINER_APP_ROOT ?? ''
const installRoot = process.env.CONTAINER_INSTALL_ROOT ?? ''
const logRoot = process.env.CONTAINER_LOG_ROOT ?? ''
const host = `127.0.0.1:${port}`
const origin = `http://${host}`
// Resolve only the local system region. No request to a geolocation service.
const region = await promisify(execFile)('/usr/bin/defaults', ['read', '-g', 'AppleLocale'], { timeout: 2000 })
  .then(({ stdout }) => new Intl.Locale(stdout.trim().split('@')[0].replaceAll('_', '-')).region)
  .catch(() => new Intl.Locale(Intl.DateTimeFormat().resolvedOptions().locale).region)

/** 检查当前 macOS 是否支持自定义网络。 */
function supportsCustomNetworks() {
  return macOSMajorVersion() >= 26
}

/** 读取请求体并解析 JSON。 */
async function readBody(request) {
  const chunks = []
  let bytes = 0
  for await (const chunk of request) {
    bytes += chunk.length
    if (bytes > 4 * 1024 * 1024) throw new Error('请求超过 4 MiB')
    chunks.push(chunk)
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('需要 JSON 对象')
  return body
}

/** 返回仅供同源控制台访问的 JSON 响应。 */
function sendJSON(response, status, body) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'cross-origin-resource-policy': 'same-origin',
  })
  response.end(JSON.stringify(body))
}

/** 校验资源标识符，阻止把命令参数注入 CLI 参数列表。 */
function requireIdentifier(value, field = 'id') {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,127}$/.test(value)) {
    throw new Error(`${field} must be a safe resource identifier`)
  }
  return value
}

/** 把用户传入的命令参数限制为字符串数组。 */
function requireCommand(value) {
  if (!Array.isArray(value) || value.length === 0 || value.some((item) => typeof item !== 'string')) {
    throw new Error('command must be a non-empty string array')
  }
  return value
}

/** 解析 GUI 的资源查询路由。 */
function queryArgs(pathname) {
  if (pathname === '/api/overview') return ['system', 'status', '--format', 'json']
  if (pathname === '/api/containers') return ['list', '--all', '--format', 'json']
  if (pathname === '/api/images') return ['image', 'list', '--format', 'json', '--verbose']
  if (pathname === '/api/volumes') return ['volume', 'list', '--format', 'json']
  if (pathname === '/api/clusters') return ['cluster', 'list', '--nodes', '--format', 'json']
  if (pathname === '/api/machines') return ['machine', 'list', '--format', 'json']
  if (pathname === '/api/builders') return ['builder', 'status', '--format', 'json']
  if (pathname === '/api/stats') return ['stats', '--no-stream', '--format', 'json']
  if (pathname === '/api/disk') return ['system', 'df', '--format', 'json']
  if (pathname === '/api/networks') return ['network', 'list', '--format', 'json']
  if (pathname === '/api/dns') return ['system', 'dns', 'list', '--format', 'json']
  throw new Error('route not found')
}

/** 校验容器内的绝对文件路径，拒绝空字节和目录穿越。 */
function requireContainerPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 1024 || /[\u0000-\u001f]/.test(value)) {
    throw new Error('请输入容器内的合法绝对路径')
  }
  const normalized = value.replace(/\/+/g, '/')
  if (normalized.split('/').includes('..')) throw new Error('路径不能包含 ..')
  return normalized
}

/** 清理 CLI 调试构建写入 stderr 的噪声并返回纯文本输出。 */
function cleanOutput(value) {
  return String(value ?? '').replace(/^Warning! Running debug build.*\n?/gm, '').trimEnd()
}

/** 把 CLI 容器记录映射为 GUI 使用的扁平资源模型。 */
function normalizeContainer(item) {
  const configuration = item.configuration ?? {}
  const status = item.status ?? {}
  return {
    id: item.id,
    image: configuration.image?.reference,
    imageDigest: configuration.image?.descriptor?.digest,
    os: configuration.platform?.os,
    architecture: configuration.platform?.architecture,
    state: status.state,
    ip: status.networks?.[0]?.ipv4Address,
    cpus: configuration.resources?.cpus,
    memory: configuration.resources?.memoryInBytes,
    started: status.startedDate,
    created: configuration.creationDate,
    ports: configuration.publishedPorts ?? [],
    env: configuration.initProcess?.environment ?? [],
    mounts: configuration.mounts ?? [],
    command: [configuration.initProcess?.executable, ...(configuration.initProcess?.arguments ?? [])].filter(Boolean),
    workdir: configuration.initProcess?.workingDirectory,
    readOnly: configuration.readOnly,
    networks: status.networks ?? [],
    labels: configuration.labels ?? {},
    usb: configuration.labels?.['io.container.usb'] === 'true',
  }
}

/** 把 CLI 镜像记录映射为名称、摘要和平台列表。 */
function normalizeImage(item) {
  return {
    name: item.configuration?.name,
    digest: item.configuration?.descriptor?.digest,
    amd64Digest: item.variants?.find(v => v.platform?.os === 'linux' && v.platform.architecture === 'amd64')?.digest,
    created: item.configuration?.creationDate,
    size: (item.variants ?? []).reduce((sum, variant) => sum + (variant.size ?? 0), 0),
    platforms: (item.variants ?? []).map((variant) => `${variant.platform?.os}/${variant.platform?.architecture}`),
  }
}

/** 把卷记录映射为 GUI 使用的卷模型。 */
function normalizeVolume(item) {
  return {
    name: item.name ?? item.configuration?.name ?? item.id,
    driver: item.driver ?? item.configuration?.driver ?? 'local',
    created: item.created ?? item.configuration?.creationDate,
    size: item.size ?? item.configuration?.sizeInBytes,
    id: item.id,
  }
}

/** 把集群记录映射为名称、版本、CNI、状态和节点列表。 */
function normalizeCluster(item) {
  return {
    name: item.configuration?.name ?? item.id,
    version: item.configuration?.kubernetesVersion,
    cni: item.configuration?.cni,
    state: item.status?.state,
    nodes: item.status?.nodes ?? item.configuration?.nodes ?? [],
  }
}

/** 把机器记录映射为 GUI 使用的机器模型。 */
function normalizeMachine(item) {
  return {
    id: item.id,
    image: item.image,
    state: item.status ?? item.state,
    cpus: item.cpus,
    memory: item.memory,
    ip: item.ipAddress,
    created: item.createdDate ?? item.created,
    diskSize: item.diskSize,
    default: item.default,
  }
}

/** 把构建器容器记录映射为状态、地址和资源字段。 */
function normalizeBuilder(item) {
  return {
    id: item.id,
    image: item.configuration?.image?.reference,
    state: item.status?.state ?? item.status,
    ip: item.status?.networks?.[0]?.ipv4Address,
    cpus: item.configuration?.resources?.cpus,
    memory: item.configuration?.resources?.memoryInBytes,
  }
}

/** 统一系统状态字段，避免让前端依赖 CLI 内部响应结构。 */
function normalizeOverview(item) {
  return {
    status: item.status,
    host: item.host && { ...item.host, memory: totalmem(), region },
    paths: item.paths,
    resources: item.resources,
    containers: { total: item.resources?.containersTotal, running: item.resources?.containersRunning },
    images: { total: item.resources?.images },
  }
}

/** 查询并转换一个 GUI 资源端点。 */
async function queryResource(pathname) {
  const query = runCLI(queryArgs(pathname), true)
  if (pathname === '/api/overview') return normalizeOverview(await query.catch(offlineStatus))
  const payload = await query
  if (pathname === '/api/containers') return payload.map(normalizeContainer)
  if (pathname === '/api/images') return payload.map(normalizeImage)
  if (pathname === '/api/volumes') return payload.map(normalizeVolume)
  if (pathname === '/api/clusters') return payload.map(normalizeCluster)
  if (pathname === '/api/machines') return payload.map(normalizeMachine)
  if (pathname === '/api/builders') return payload.map(normalizeBuilder)
  return payload
}

/** 生成容器运行命令，供 HTTP 服务卡片和创建表单复用。 */
async function runArgs(body) {
  const args = ['run']
  if (body.usb === true) args.push(...await usbRunArguments(body.platform))
  if (body.detach) args.push('--detach')
  if (body.remove) args.push('--rm')
  if (body.readOnly) args.push('--read-only')
  if (body.init) args.push('--init')
  if (body.name) args.push('--name', requireIdentifier(body.name, 'name'))
  if (body.platform) args.push('--platform', requireIdentifier(body.platform, 'platform'))
  if (body.cpus !== undefined && body.cpus !== '') {
    if (!/^[1-9]\d{0,3}$/.test(String(body.cpus))) throw new Error('cpus 必须是正整数')
    args.push('--cpus', String(body.cpus))
  }
  if (body.memory) {
    if (!/^[1-9]\d{0,5}[KMGTPkmgtp]?$/.test(String(body.memory))) throw new Error('memory 格式无效')
    // CLI 只接受大写容量后缀，这里统一规范化用户输入的 1g / 256m。
    args.push('--memory', String(body.memory).toUpperCase())
  }
  if (body.workdir) args.push('--workdir', requireContainerPath(body.workdir))
  for (const publish of body.publish ?? []) args.push('--publish', requireIdentifier(publish, 'publish'))
  if (body.volumes?.length) for (const volume of requireCommand(body.volumes)) args.push(`--volume=${volume}`)
  if (body.tmpfs?.length) for (const tmpfs of requireCommand(body.tmpfs)) args.push(`--tmpfs=${tmpfs}`)
  if (body.env?.length) for (const env of requireCommand(body.env)) args.push(`--env=${env}`)
  if (body.labels?.length) for (const label of requireCommand(body.labels)) args.push(`--label=${label}`)
  if (body.entrypoint) {
    if (typeof body.entrypoint !== 'string') throw new Error('entrypoint 必须是字符串')
    args.push(`--entrypoint=${body.entrypoint}`)
  }
  args.push('--progress', 'none')
  args.push(requireIdentifier(body.image, 'image'))
  if (body.command?.length) args.push(...requireCommand(body.command))
  return args
}

/** 解析容器内长格式目录列表，输出可供前端浏览的条目。 */
function parseDirectoryListing(text) {
  const entries = []
  for (const line of cleanOutput(text).split('\n')) {
    if (!line || /^total\s/.test(line)) continue
    const match = /^([dlcbps-][rwxstST-]{9}[.+@]?)\s+\d+\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+\S+\s+(.+)$/.exec(line)
    if (!match) continue
    const [, permissions, size, rawName] = match
    const name = rawName.split(' -> ')[0]
    if (name === '.' || name === '..') continue
    entries.push({ name, permissions, size: Number(size), type: permissions.startsWith('d') ? 'directory' : permissions.startsWith('-') ? 'file' : 'other' })
  }
  return entries
}

/** 执行 CLI 并同时返回 stdout 与 stderr，便于文件接口保留列目录输出。 */
async function runCLICapture(args) {
  try {
    const cli = process.env.CONTAINER_CLI ?? 'container'
    return await promisify(execFile)(cli, args, { env: { ...process.env, NO_COLOR: '1' }, timeout: 5 * 60_000, maxBuffer: 16 * 1024 * 1024 })
  } catch (error) {
    if (error.stdout || error.stderr) return { stdout: error.stdout ?? '', stderr: error.stderr ?? '' }
    throw error
  }
}

/** 列出容器内的目录内容。 */
async function listContainerFiles(id, path) {
  const target = requireContainerPath(path)
  const { stdout, stderr } = await runCLICapture(['exec', id, 'ls', '-la', '--', target])
  const entries = parseDirectoryListing(stdout)
  if (!entries.length && cleanOutput(stderr)) throw new Error(cleanOutput(stderr))
  return { path: target, entries }
}

/** 将浏览器上传的文件写入临时目录后通过 CLI 复制进容器。 */
async function uploadContainerFile(id, path, content) {
  const target = requireContainerPath(path)
  if (typeof content !== 'string') throw new Error('缺少文件内容')
  const bytes = Buffer.from(content, 'base64')
  if (bytes.length > 2 * 1024 * 1024) throw new Error('上传文件不能超过 2 MiB')
  const directory = await mkdtemp(join(tmpdir(), 'container-gui-upload-'))
  try {
    const file = join(directory, 'upload.bin')
    await writeFile(file, bytes)
    await runCLI(['copy', file, `${id}:${target}`])
    return { path: target, size: bytes.length }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/** 把容器内的文件复制到临时文件并返回下载结果。 */
async function downloadContainerFile(id, path) {
  const target = requireContainerPath(path)
  const directory = await mkdtemp(join(tmpdir(), 'container-gui-download-'))
  try {
    const file = join(directory, 'download.bin')
    await runCLI(['copy', `${id}:${target}`, file])
    const bytes = await readFile(file)
    if (bytes.length > 4 * 1024 * 1024) throw new Error('文件超过 4 MiB，无法在浏览器内下载')
    return { name: target.split('/').filter(Boolean).at(-1) ?? 'download', bytes }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/** 提供浏览器入口及 Vite 构建出的静态资源。 */
async function serveAsset(pathname, response) {
  const file = pathname === '/' ? '/index.html' : pathname
  if (file !== '/index.html' && !/^\/assets\/[\w.-]+\.(css|js)$/.test(file)) {
    sendJSON(response, 404, { error: '页面不存在' })
    return
  }
  const contents = await readFile(new URL(`./dist${file}`, import.meta.url))
  const type = { html: 'text/html', js: 'text/javascript', css: 'text/css' }[file.split('.').at(-1)]
  response.writeHead(200, {
    'content-type': `${type}; charset=utf-8`,
    'x-content-type-options': 'nosniff',
    'content-security-policy': `default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://${host}; frame-ancestors 'none'`,
  })
  response.end(contents)
}

/** 处理仅来自本机同源控制台的请求。 */
async function handleRequest(request, response) {
  // 固定 Host 防止域名重绑定。浏览器的写操作必须声明相同的源和 JSON 内容类型。
  const requestOrigin = request.headers.origin
  if (request.headers.host !== host || (requestOrigin && requestOrigin !== origin) ||
      (request.method === 'POST' && (requestOrigin !== origin || request.headers['content-type'] !== 'application/json'))) {
    sendJSON(response, 403, { error: '只接受本机控制台的同源请求' })
    return
  }

  try {
    const url = new URL(request.url, origin)
    if (request.method === 'GET' && url.pathname === '/favicon.ico') {
      response.writeHead(204).end()
      return
    }
    if (request.method === 'GET' && !url.pathname.startsWith('/api/')) {
      await serveAsset(url.pathname, response)
      return
    }
    if (!hasSession(request.headers.authorization?.replace(/^Bearer /, ''))) {
      sendJSON(response, 401, { error: '请使用控制台启动时输出的地址打开页面' })
      return
    }
    if (request.method === 'GET' && ['/api/overview', '/api/containers', '/api/images', '/api/volumes', '/api/clusters', '/api/machines', '/api/builders', '/api/stats', '/api/disk', '/api/networks', '/api/dns'].includes(url.pathname)) {
      if (url.pathname === '/api/networks' && !supportsCustomNetworks()) {
        sendJSON(response, 200, [])
        return
      }
      sendJSON(response, 200, await queryResource(url.pathname))
      return
    }

    const creation = /^\/api\/machine-creations\/([a-f0-9-]{36})$/.exec(url.pathname)
    if (request.method === 'GET' && creation) {
      const job = creations.get(creation[1])
      sendJSON(response, job ? 200 : 404, job ?? { error: '创建记录已失效，请刷新虚拟机列表核对结果。' })
      return
    }
    if (request.method === 'GET' && url.pathname === '/api/dns/settings') {
      sendJSON(response, 200, await dnsSettings())
      return
    }
    const machineRoute = /^\/api\/machines\/([^/]+)\/(details|stats|logs)$/.exec(url.pathname)
    if (request.method === 'GET' && machineRoute) {
      const [, name, section] = machineRoute
      const id = decodeURIComponent(name)
      const data = section === 'stats' ? await machineStats(id)
        : section === 'logs' ? await machineLogs(id, url.searchParams.get('boot') === '1')
        : await machineDetails(id)
      sendJSON(response, 200, data)
      return
    }
    if (request.method === 'GET' && url.pathname === '/api/docker') {
      sendJSON(response, 200, await engineStatus())
      return
    }
    if (request.method === 'GET' && url.pathname === '/api/software') {
      sendJSON(response, 200, await softwareInventory())
      return
    }
    if (request.method === 'GET' && url.pathname === '/api/autostart') {
      sendJSON(response, 200, autostartStatus())
      return
    }
    if (request.method === 'GET' && url.pathname === '/api/uninstall') {
      sendJSON(response, 200, uninstallInventory())
      return
    }
    if (request.method === 'GET' && url.pathname === '/api/usb') {
      sendJSON(response, 200, await usbStatus())
      return
    }
    if (request.method === 'GET' && url.pathname.startsWith('/api/containers/') && url.pathname.endsWith('/logs')) {
      const id = requireIdentifier(decodeURIComponent(url.pathname.split('/')[3]))
      const lines = url.searchParams.get('lines') ?? '200'
      if (!/^[1-9]\d{0,3}$/.test(lines)) throw new Error('日志行数必须在 1 到 9999 之间')
      sendJSON(response, 200, { logs: cleanOutput(await runCLI(['logs', '-n', lines, id])) })
      return
    }
    if (request.method === 'GET' && url.pathname.startsWith('/api/containers/') && url.pathname.endsWith('/stats')) {
      const id = requireIdentifier(decodeURIComponent(url.pathname.split('/')[3]))
      const stats = await runCLI(['stats', '--no-stream', '--format', 'json', id], true)
      sendJSON(response, 200, stats)
      return
    }

    const body = await readBody(request)
    if (request.method !== 'POST') throw new Error('method not allowed')

    const machineFiles = /^\/api\/machines\/files\/(list|upload|download)$/.exec(url.pathname)
    if (machineFiles) {
      sendJSON(response, 200, await machineFileRequest(machineFiles[1], body))
      return
    }
    if (url.pathname === '/api/machine-creations') {
      sendJSON(response, 202, creations.start(body))
      return
    }
    if (url.pathname === '/api/dns/action') {
      sendJSON(response, 200, await dnsAction(body))
      return
    }
    if (url.pathname === '/api/registry/mirrors') {
      const mirrors = Array.isArray(body?.mirrors)
        ? body.mirrors.map(m => String(m).trim()).filter(Boolean)
        : []
      writeRegistryMirrors(mirrors)
      sendJSON(response, 200, await softwareInventory())
      return
    }
    if (url.pathname === '/api/autostart') {
      sendJSON(response, 200, await setAutostart(body?.enabled === true))
      return
    }
    if (url.pathname === '/api/uninstall') {
      sendJSON(response, 200, await uninstallEverything({
        removeConfig: body?.removeConfig !== false,
        removeData: body?.removeData === true,
      }))
      return
    }
    if (url.pathname === '/api/machines/packages') {
      sendJSON(response, 200, await updateMachinePackages(body))
      return
    }
    if (url.pathname === '/api/machines/settings') {
      sendJSON(response, 200, await saveMachineSettings(body))
      return
    }
    if (url.pathname === '/api/machines/action') {
      sendJSON(response, 200, await machineAction(body))
      return
    }
    if (url.pathname === '/api/docker') {
      sendJSON(response, 200, { result: await dockerOperation(body) })
      return
    }
    if (url.pathname === '/api/usb/attach' || url.pathname === '/api/usb/detach') {
      sendJSON(response, 200, await updateUsb(url.pathname.split('/').at(-1), body))
      return
    }
    if (url.pathname === '/api/operations') {
      sendJSON(response, 200, { result: await executeOperation(body.id, body.values, body.confirmed) })
      return
    }

    if (url.pathname === '/api/system/start') {
      const args = ['system', 'start', '--timeout', '120', '--enable-kernel-install']
      if (appRoot) args.push('--app-root', appRoot)
      if (installRoot) args.push('--install-root', installRoot)
      if (logRoot) args.push('--log-root', logRoot)
      sendJSON(response, 200, await runCLI(args))
      return
    }
    if (url.pathname === '/api/system/stop') {
      sendJSON(response, 200, await runCLI(['system', 'stop']))
      return
    }
    if (url.pathname === '/api/containers/run') {
      sendJSON(response, 200, await runCLI(await runArgs(body)))
      return
    }
    if (url.pathname === '/api/containers/files/list') {
      const id = requireIdentifier(body.id)
      sendJSON(response, 200, await listContainerFiles(id, body.path))
      return
    }
    if (url.pathname === '/api/containers/files/download') {
      const id = requireIdentifier(body.id)
      const { name, bytes } = await downloadContainerFile(id, body.path)
      response.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-disposition': `attachment; filename="${name.replace(/[^A-Za-z0-9_.-]/g, '_')}"`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      })
      response.end(bytes)
      return
    }
    if (url.pathname === '/api/containers/files/upload') {
      const id = requireIdentifier(body.id)
      sendJSON(response, 200, await uploadContainerFile(id, body.path, body.content))
      return
    }
    if (url.pathname === '/api/containers/create') {
      const createBody = body
      const args = ['create']
      if (createBody.name) args.push('--name', requireIdentifier(createBody.name, 'name'))
      if (createBody.platform) args.push('--platform', requireIdentifier(createBody.platform, 'platform'))
      if (createBody.cpus) args.push('--cpus', String(createBody.cpus))
      if (createBody.memory) args.push('--memory', String(createBody.memory))
      if (createBody.workdir) args.push('--workdir', requireContainerPath(createBody.workdir))
      if (createBody.entrypoint) args.push(`--entrypoint=${String(createBody.entrypoint)}`)
      for (const publish of createBody.publish ?? []) args.push('--publish', requireIdentifier(publish, 'publish'))
      for (const volume of createBody.volumes ?? []) args.push(`--volume=${volume}`)
      for (const env of createBody.env ?? []) args.push(`--env=${env}`)
      for (const label of createBody.labels ?? []) args.push(`--label=${label}`)
      args.push(requireIdentifier(createBody.image, 'image'))
      if (Array.isArray(createBody.command)) args.push(...requireCommand(createBody.command))
      sendJSON(response, 200, { result: await runCLI(args) })
      return
    }

    const actionMatch = url.pathname.match(/^\/api\/(containers|images|volumes)\/(.+)\/(start|stop|delete|exec|pull)$/)
    if (actionMatch) {
      const [, resource, rawId, action] = actionMatch
      const id = requireIdentifier(decodeURIComponent(rawId))
      if (resource === 'containers' && action === 'exec') {
        sendJSON(response, 200, { output: await runCLI(['exec', id, ...requireCommand(body.command)]) })
        return
      }
      if (resource === 'containers' && ['start', 'stop', 'delete'].includes(action)) {
        sendJSON(response, 200, await runCLI([action, id]))
        return
      }
      if (resource === 'images' && action === 'pull') {
        sendJSON(response, 200, await runCLI(['image', 'pull', id]))
        return
      }
      if (resource === 'images' && action === 'delete') {
        sendJSON(response, 200, await runCLI(['image', 'delete', id]))
        return
      }
      if (resource === 'volumes' && action === 'delete') {
        sendJSON(response, 200, await runCLI(['volume', 'delete', id]))
        return
      }
    }
    throw new Error('route not found')
  } catch (error) {
    sendJSON(response, 400, { error: cleanOutput(error.stderr) || cleanOutput(error.message) || '操作失败，请检查本机服务状态' })
  }
}

/** 启动本地控制桥接服务。 */
const server = http.createServer(handleRequest)
attachTerminal(server, host, origin)
// 端口已被占用说明控制台已在运行：直接提示现有地址后退出，避免崩溃堆栈
server.on('error', error => {
  if (error?.code === 'EADDRINUSE') {
    let existing = ''
    try {
      existing = readFileSync(join(homedir(), '.local/share/container-intel/console/console.url'), 'utf8').trim()
    } catch {}
    console.log(`端口 ${port} 已被占用：控制台已在运行${existing ? `，地址：${existing}` : ''}。如需重启请先运行 container-console down。`)
    process.exit(0)
  }
  throw error
})
server.listen(port, '127.0.0.1', () => {
  const url = sessionURL(origin)
  console.log(`在浏览器打开 ${url}`)
  // 记录本次启动的完整地址，供 container-console info/up 使用
  const consoleUrlFile = join(homedir(), '.local/share/container-intel/console/console.url')
  try {
    mkdirSync(dirname(consoleUrlFile), { recursive: true })
    writeFileSync(consoleUrlFile, url)
  } catch {}
  // 由 container-console 启动时自动调起默认浏览器
  if (process.env.CONTAINER_CONSOLE_LAUNCH === '1' && process.platform === 'darwin') {
    import('node:child_process').then(({ spawn }) => {
      const child = spawn('/usr/bin/open', [url], { stdio: 'ignore', detached: true })
      child.on('error', error => console.error(`无法打开浏览器：${error.message}`))
      child.unref()
    })
  }
})
