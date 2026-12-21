// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { execFile, spawn } from 'node:child_process'
import { chmod, lstat, mkdir, open, realpath, rmdir, unlink } from 'node:fs/promises'
import { request } from 'node:http'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { dockerServer, nativeCLI } from './api.mjs'

const exec = promisify(execFile)
const base = join(homedir(), '.local/share/container-intel')
export const root = resolve(process.env.CONTAINER_DOCKER_ROOT || join(base, 'docker'))
export const socketPath = join(root, 'native.sock')
export const endpoint = `unix://${socketPath}`
export const context = 'container-intel'
export const logPath = join(root, 'native.log')
const self = fileURLToPath(import.meta.url)
const local = join(root, 'client/bin/docker')
const installed = join(base, 'install/bin/container')
const exists = path => lstat(path).then(() => true, e => { if (e.code !== 'ENOENT') throw e; return false })
export const cli = process.env.CONTAINER_CLI || (await exists(installed) ? installed : 'container')
const env = { ...process.env, NO_COLOR: '1', CONTAINER_CLI: cli, CONTAINER_DOCKER_ROOT: root }
const installedPty = join(root, 'client/libexec/node-pty')
if (await exists(installedPty)) env.CONTAINER_DOCKER_PTY ??= installedPty
if (cli === installed) {
  env.CONTAINER_INSTALL_ROOT ??= join(base, 'install')
  env.CONTAINER_APP_ROOT ??= join(base, 'app')
  env.CONTAINER_LOG_ROOT ??= join(base, 'logs')
}
for (const key of ['DOCKER_CONTEXT', 'DOCKER_HOST', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH', 'DOCKER_API_VERSION', 'BUILDX_BUILDER']) delete env[key]

async function run(command, args, timeout = 60_000) {
  try {
    const { stdout, stderr } = await exec(command, args, { env, timeout, maxBuffer: 16 * 1024 * 1024 })
    if (args[0] === '--host' && args[2] === 'logs') return [stdout, stderr].filter(Boolean).join('\n').trimEnd()
    return stdout.trim()
  } catch (e) {
    throw new Error(e.stderr?.replace(/^Warning! Running debug build.*\n?/gm, '').trim() || e.message)
  }
}
export async function client() { return await exists(local) ? local : 'docker' }
export async function docker(args) { return run(await client(), ['--host', endpoint, ...args]) }

export function api(path, timeout = 10_000, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = request({ path, socketPath, method, agent: false, signal: AbortSignal.timeout(timeout) }, res => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', chunk => {
        body += chunk
        if (body.length > 64 * 1024 * 1024) res.destroy(new Error('API response too large'))
      })
      res.on('error', reject)
      res.on('end', () => {
        try {
          const data = JSON.parse(body)
          if (res.statusCode !== 200) throw new Error(data.message || `HTTP ${res.statusCode}`)
          resolve(data)
        } catch (error) { reject(error) }
      })
    })
    req.on('error', reject)
    req.end()
  })
}

// Only the two project-owned endpoints are eligible. Preserve an explicit
// route to existing Docker-in-Docker data, including when the old VM is off.
async function register(command, isolated) {
  const contexts = (await run(command, ['context', 'ls', '--format', '{{.Name}}'])).split('\n')
  const inspect = async name => JSON.parse(await run(command, ['context', 'inspect', name]))[0]
  const old = `unix://${join(root, 'engine.sock')}`
  const entry = contexts.includes(context) && await inspect(context)
  const host = entry && entry.Endpoints.docker.Host
  if (host && host !== endpoint) {
    if (host !== old || entry.Metadata?.Description !== 'Container Intel on macOS') throw new Error(`${context} belongs to another installation. Left unchanged.`)
    const archive = 'container-intel-dind'
    if (contexts.includes(archive)) {
      if ((await inspect(archive)).Endpoints.docker.Host !== old) throw new Error(`${archive} already exists with another endpoint`)
    } else await run(command, ['context', 'create', archive, '--description', 'Existing isolated Docker data', '--docker', `host=${old}`])
  }
  if (host !== endpoint) await run(command, ['context', entry ? 'update' : 'create', context, '--description', 'Apple container on macOS', '--docker', `host=${endpoint}`])
  if (isolated && await run(command, ['context', 'show']) === 'default') await run(command, ['context', 'use', context])
}

async function registerClients() {
  const privateClient = await exists(local)
  if (privateClient) await register(local, true)
  // The private wrapper prepends itself to PATH. Find the distinct system
  // client when present. Its currently selected context stays untouched.
  if (process.env.CONTAINER_DOCKER_ROOT && root !== join(base, 'docker')) return
  for (const dir of (env.PATH || '').split(':')) {
    if (!dir.startsWith('/')) continue
    const path = join(dir, 'docker')
    const target = await realpath(path).catch(() => null)
    if (!target || target.startsWith(`${root}/`)) continue
    // Multi-call clients use the docker symlink's argv[0] for dispatch.
    await register(path, false)
    break
  }
}

async function privateRoot() {
  await mkdir(root, { recursive: true, mode: 0o700 })
  const dir = await lstat(root)
  if (!dir.isDirectory() || dir.uid !== process.getuid() || dir.mode & 0o077) throw new Error(`Docker directory must be private (0700): ${root}`)
}

async function serving() {
  const version = await api('/_container').catch(error => {
    if (!['ENOENT', 'ECONNREFUSED'].includes(error.code)) throw error
  })
  if (version && version.runtime !== 'Apple container') throw new Error(`Another service owns ${socketPath}`)
  return !!version
}

async function serve() {
  process.umask(0o077)
  await privateRoot()
  const runtime = await nativeCLI(cli)(['system', 'status', '--format', 'json'], true)
  if (runtime.status !== 'running') throw new Error('Start Apple container first')
  if (await serving()) throw new Error(`Already listening at ${endpoint}`)
  if (await exists(socketPath)) {
    const previous = await lstat(socketPath)
    if (!previous.isSocket() || previous.uid !== process.getuid()) throw new Error(`Unrecognized socket path: ${socketPath}`)
    await unlink(socketPath)
  }
  const server = dockerServer({ cli, root, trace: process.env.CONTAINER_DOCKER_TRACE === '1' })
  const shutdown = () => {
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 2000).unref()
  }
  server.once('shutdown', shutdown)
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  await new Promise((resolve, reject) => server.once('error', reject).listen(socketPath, resolve))
  await chmod(socketPath, 0o600)
  console.log(`Apple container · ${endpoint}`)
}

export async function lifecycle(action) {
  await privateRoot()
  const lock = join(root, 'native.lock')
  await mkdir(lock, { mode: 0o700 }).catch(() => { throw new Error(`API operation in progress: ${lock}`) })
  try {
    const active = await serving()
    if (action === 'stop') {
      if (active) await api('/_container/stop', 3000, 'POST')
      for (let i = 0; i < 50 && await exists(socketPath); i++) await delay(60)
      if (await serving()) throw new Error('API has not stopped')
      return 'Docker API disconnected. Apple container is unchanged.'
    }
    if (action !== 'start') throw new Error('Unknown API operation')
    if (!active) {
      const log = await open(logPath, 'a', 0o600)
      const child = spawn(process.execPath, [self, 'serve'], { env, cwd: root, detached: true, stdio: ['ignore', log.fd, log.fd] })
      child.unref()
      await log.close()
      for (let i = 0; i < 100 && child.exitCode === null; i++) {
        await delay(100)
        if (await serving()) break
      }
      if (!await serving()) throw new Error(`Cannot start Docker API. Check the native service and ${logPath}`)
    }
    await registerClients()
    return `Apple container · ${context} · ${endpoint}`
  } finally { await rmdir(lock) }
}

export async function engineStatus() {
  const clientPath = await client()
  const version = args => run(clientPath, args, 8000).then(text => text.match(/\bv?\d+\.\d+\.\d+[^\s,]*/)?.[0]).catch(() => undefined)
  const [clientVersion, compose, buildx] = await Promise.all([version(['--version']), version(['compose', 'version']), version(['buildx', 'version'])])
  const status = { running: false, runtime: 'Apple container', context, socket: endpoint, client: clientVersion, compose, buildx, containers: [], images: [], networks: [], volumes: [] }
  try {
    const info = await api('/version')
    if (info.Platform?.Name !== status.runtime) throw new Error('API Socket 未连接到 Apple container')
    const [containers, images, volumes, networks] = await Promise.all(['/containers/json?all=1', '/images/json?all=1', '/volumes', '/networks'].map(path => api(path)))
    Object.assign(status, { running: true, api: info.ApiVersion })
    status.containers = containers.map(c => ({ id: c.Id, name: c.Names?.[0]?.replace(/^\//, '') || c.Id, image: c.Image, state: c.State, status: c.Status,
      project: c.Labels?.['com.docker.compose.project'], service: c.Labels?.['com.docker.compose.service'],
      ports: [...new Set((c.Ports || []).map(p => `${p.PublicPort ? p.PublicPort + '→' : ''}${p.PrivatePort}/${p.Type}`))].join(', ') }))
    status.images = images.map(i => ({ id: i.Id, tags: i.RepoTags?.length ? i.RepoTags : i.RepoDigests ?? [], size: i.Size }))
    status.volumes = (volumes.Volumes || []).map(v => ({ name: v.Name, driver: v.Driver }))
    status.networks = networks.map(n => ({ id: n.Id, name: n.Name, driver: n.Driver }))
  } catch (error) {
    if (!['ENOENT', 'ECONNREFUSED'].includes(error.code)) status.reason = error.message
  }
  return status
}

export async function operation({ action, id, confirmed }) {
  if (confirmed !== true) throw new Error('请确认 Docker 操作')
  if (action === 'start' || action === 'stop') return lifecycle(action)
  const operations = { containerStart: ['start'], containerStop: ['stop'], containerRestart: ['restart'], containerDelete: ['rm'],
    imageDelete: ['image', 'rm'], volumeDelete: ['volume', 'rm'], networkDelete: ['network', 'rm'], logs: ['logs', '--tail', '200'] }
  if (typeof action !== 'string' || !Object.hasOwn(operations, action) || typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,255}$/.test(id)) throw new Error('无效的 Docker 操作或资源标识')
  return docker([...operations[action], id])
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [action, ...args] = process.argv.slice(2)
  try {
    if (args.length) throw new Error('Mount project directories directly in Compose or docker run')
    if (action === 'serve') await serve()
    else if (action === 'status') console.log(JSON.stringify(await engineStatus(), null, 2))
    else if (['start', 'stop'].includes(action)) console.log(await lifecycle(action))
    else throw new Error('Usage: node tools/docker/engine.mjs start | stop | status | serve')
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
