// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { execFile } from 'node:child_process'
import { createServer, STATUS_CODES } from 'node:http'
import { arch, hostname, release, totalmem } from 'node:os'
import { promisify } from 'node:util'
import { containerRoute, inspectContainer, listContainers, healthMonitor } from './containers.mjs'
import { imageRoute, listImages } from './images.mjs'
import { resourceRoute } from './resources.mjs'
import { streamRoute } from './streams.mjs'
import { buildkitRoute } from './buildkit.mjs'
import { guestHosts } from './hosts.mjs'

const exec = promisify(execFile)
const apiVersion = '1.47'
const minVersion = '1.41'
const architecture = arch() === 'x64' ? 'amd64' : arch()
export function fail(status, message) { throw Object.assign(new Error(message), { status }) }

export function nativeCLI(cli) {
  return async (args, json = false, timeout = 300_000) => {
    let stdout
    try {
      ;({ stdout } = await exec(cli, args, { timeout, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NO_COLOR: '1' } }))
    } catch (error) {
      const message = error.stderr?.replace(/^Warning! Running debug build.*\n?/gm, '').trim() || `container ${args[0]} failed (${error.code ?? error.signal})`
      const status = error.killed ? 504 : /already exists|already in use|conflict|in use by/i.test(message) ? 409
        : /not found|does not exist|no such/i.test(message) ? 404 : /invalid|unknown option|unsupported/i.test(message) ? 400 : 500
      throw Object.assign(new Error(message), { status, code: error.code, stderr: message })
    }
    return json ? JSON.parse(stdout) : stdout.trim()
  }
}

async function readJSON(req) {
  const chunks = []
  let length = 0
  for await (const chunk of req) {
    if ((length += chunk.length) > 4 * 1024 * 1024) fail(413, 'Request body too large')
    chunks.push(chunk)
  }
  if (!length) return {}
  let value
  try { value = JSON.parse(Buffer.concat(chunks)) } catch { fail(400, 'Invalid JSON') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'Expected a JSON object')
  return value
}

function parseFilters(query) {
  const filters = Object.create(null)
  if (!query.has('filters')) return filters
  try {
    const values = JSON.parse(query.get('filters'))
    for (const [key, entries] of Object.entries(values)) {
      const list = Array.isArray(entries) ? entries : Object.keys(entries).filter(k => entries[k])
      if (!list.every(v => typeof v === 'string')) fail(400, 'Invalid filters')
      if (list.length) filters[key] = list
    }
  } catch { fail(400, 'Invalid filters') }
  return filters
}

async function systemRoute(ctx) {
  const { method, path, run, send, res } = ctx
  if (!res || !['HEAD', 'GET'].includes(method)) return false
  if (path === '/_ping') {
    res.setHeader('API-Version', apiVersion)
    res.setHeader('OSType', 'linux')
    res.setHeader('Builder-Version', '2')
    res.setHeader('Docker-Experimental', 'false')
    send(200, 'OK')
    return true
  }
  if (path !== '/version' && path !== '/info') return false
  const status = await run(['system', 'status', '--format', 'json'], true)
  if (status.status !== 'running') fail(503, 'Apple container is not running')
  const version = status.server?.version ?? status.client?.version
  if (path === '/version') {
    send(200, { Platform: { Name: 'Apple container' }, Components: [{ Name: 'container', Version: version }],
      Version: version, ApiVersion: apiVersion, MinAPIVersion: minVersion, GitCommit: status.server?.commit,
      Os: 'linux', Arch: architecture, KernelVersion: `Darwin ${release()} (host)`, SystemTime: new Date().toISOString() })
  } else {
    const [containers, images] = await Promise.all([listContainers(run), listImages(run)])
    send(200, { ID: hostname(), Name: hostname(), ServerVersion: version, OperatingSystem: 'Apple container on macOS',
      OSType: 'linux', Architecture: architecture === 'amd64' ? 'x86_64' : architecture,
      Driver: 'container', NCPU: status.host.cpus, MemTotal: totalmem(), Containers: containers.length,
      ContainersRunning: containers.filter(c => c.State === 'running').length,
      ContainersStopped: containers.filter(c => c.State !== 'running').length, Images: images.length,
      SystemTime: new Date().toISOString(), Plugins: { Volume: ['local'], Network: ['bridge'] },
      Swarm: { LocalNodeState: 'inactive' }, Warnings: [] })
  }
  return true
}

export function dockerServer({ cli, run = nativeCLI(cli), root = process.env.CONTAINER_DOCKER_ROOT, trace = false }) {
  const health = healthMonitor(run)
  const hosts = guestHosts(root, run)
  async function dispatch(req, res, socket, head) {
    const method = req.method
    let path
    const send = (status, value) => {
      const text = typeof value === 'string'
      const data = value == null ? '' : text ? value : JSON.stringify(value)
      if (!res) {
        if (!socket.destroyed) socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(data)}\r\nConnection: close\r\n\r\n${data}`)
        return
      }
      res.writeHead(status, { 'Content-Type': text ? 'text/plain; charset=utf-8' : 'application/json', 'Content-Length': Buffer.byteLength(data) })
      res.end(data)
    }
    try {
      const [raw, search = ''] = req.url.split(/\?(.*)/s)
      const query = new URLSearchParams(search)
      try { path = decodeURIComponent(raw.replace(/^\/v\d+\.\d+(?=\/)/, '')) } catch { fail(400, 'Invalid path') }
      if (trace) console.error(method, path)
      if (req.headers.origin) fail(403, 'Browser requests are disabled')
      if (res && method === 'POST' && path === '/_container/stop') {
        res.once('finish', () => server.emit('shutdown'))
        return send(200, { stopping: true })
      }
      if (res && method === 'GET' && path === '/_container') return send(200, { runtime: 'Apple container' })
      const ctx = { req, res, socket, head, method, path, query, cli, run, send, fail, health, hosts,
        inspect: id => inspectContainer(run, id, health), body: () => readJSON(req), filters: parseFilters(query) }
      for (const route of [systemRoute, containerRoute, streamRoute, imageRoute, resourceRoute, buildkitRoute]) {
        if (await route(ctx)) return
      }
      fail(501, `Apple container does not support ${method} ${path}`)
    } catch (error) {
      if (trace) console.error(error.status ?? 500, error.message)
      if (res?.headersSent) return res.destroy()
      send(error.status ?? 500, { message: error.message })
    }
  }
  const server = createServer((req, res) => dispatch(req, res))
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    dispatch(req, null, socket, head)
  })
  server.on('close', () => health.close())
  return server
}
