import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { executeOperation, macOSMajorVersion, runCLI } from './control.mjs'
import { attachTerminal } from './terminal.mjs'
import { hasSession, sessionURL } from './session.mjs'

const port = Number(process.env.CONTAINER_GUI_PORT ?? 4173)
const appRoot = process.env.CONTAINER_APP_ROOT ?? ''
const installRoot = process.env.CONTAINER_INSTALL_ROOT ?? ''
const logRoot = process.env.CONTAINER_LOG_ROOT ?? ''
const host = `127.0.0.1:${port}`
const origin = `http://${host}`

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
    if (bytes > 64 * 1024) throw new Error('请求超过 64 KiB')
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

/** 把 CLI 容器记录映射为 GUI 使用的扁平资源模型。 */
function normalizeContainer(item) {
  return {
    id: item.id,
    image: item.configuration?.image?.reference,
    os: item.configuration?.platform?.os,
    architecture: item.configuration?.platform?.architecture,
    state: item.status?.state,
    ip: item.status?.networks?.[0]?.ipv4Address,
    cpus: item.configuration?.resources?.cpus,
    memory: item.configuration?.resources?.memoryInBytes,
    started: item.status?.startedDate,
  }
}

/** 把 CLI 镜像记录映射为名称、摘要和平台列表。 */
function normalizeImage(item) {
  return {
    name: item.configuration?.name,
    digest: item.configuration?.descriptor?.digest,
    created: item.configuration?.creationDate,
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

/** 统一系统状态字段，避免让前端依赖 CLI 内部响应结构。 */
function normalizeOverview(item) {
  return {
    status: item.status,
    host: item.host,
    paths: item.paths,
    resources: item.resources,
    containers: { total: item.resources?.containersTotal, running: item.resources?.containersRunning },
    images: { total: item.resources?.images },
  }
}

/** 查询并转换一个 GUI 资源端点。 */
async function queryResource(pathname) {
  const payload = await runCLI(queryArgs(pathname), true)
  if (pathname === '/api/overview') return normalizeOverview(payload)
  if (pathname === '/api/containers') return payload.map(normalizeContainer)
  if (pathname === '/api/images') return payload.map(normalizeImage)
  if (pathname === '/api/volumes') return payload.map(normalizeVolume)
  if (pathname === '/api/clusters') return payload.map(normalizeCluster)
  if (pathname === '/api/machines') return payload.map(normalizeMachine)
  return payload
}

/** 生成容器运行命令，供 HTTP 服务卡片和通用启动表单复用。 */
function runArgs(body) {
  const args = ['run']
  if (body.detach) args.push('--detach')
  if (body.remove) args.push('--rm')
  if (body.name) args.push('--name', requireIdentifier(body.name, 'name'))
  if (body.platform) args.push('--platform', requireIdentifier(body.platform, 'platform'))
  for (const publish of body.publish ?? []) args.push('--publish', requireIdentifier(publish, 'publish'))
  if (body.volumes?.length) for (const volume of requireCommand(body.volumes)) args.push(`--volume=${volume}`)
  if (body.env?.length) for (const env of requireCommand(body.env)) args.push(`--env=${env}`)
  if (body.entrypoint) {
    if (typeof body.entrypoint !== 'string') throw new Error('entrypoint 必须是字符串')
    args.push(`--entrypoint=${body.entrypoint}`)
  }
  args.push('--progress', 'none')
  args.push(requireIdentifier(body.image, 'image'))
  if (body.command?.length) args.push(...requireCommand(body.command))
  return args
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

    if (request.method === 'GET' && url.pathname.startsWith('/api/containers/') && url.pathname.endsWith('/logs')) {
      const id = requireIdentifier(decodeURIComponent(url.pathname.split('/')[3]))
      const lines = url.searchParams.get('lines') ?? '200'
      if (!/^[1-9]\d{0,3}$/.test(lines)) throw new Error('日志行数必须在 1 到 9999 之间')
      sendJSON(response, 200, { logs: await runCLI(['logs', '-n', lines, id]) })
      return
    }

    const body = await readBody(request)
    if (request.method !== 'POST') throw new Error('method not allowed')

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
      sendJSON(response, 200, await runCLI(runArgs(body)))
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
    sendJSON(response, 400, { error: error.stderr?.trim() || error.message || String(error) })
  }
}

/** 启动本地控制桥接服务。 */
const server = http.createServer(handleRequest)
attachTerminal(server, host, origin)
server.listen(port, '127.0.0.1', () => {
  console.log(`在浏览器打开 ${sessionURL(origin)}`)
})
