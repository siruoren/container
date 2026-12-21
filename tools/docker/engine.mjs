// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { execFile, spawn } from 'node:child_process'
import { access, chmod, lstat, mkdir, open, realpath, rmdir, unlink } from 'node:fs/promises'
import { request } from 'node:http'
import { connect, isIPv4 } from 'node:net'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const base = join(homedir(), '.local/share/container-intel')
export const root = resolve(process.env.CONTAINER_DOCKER_ROOT || join(base, 'docker'))
export const socketPath = join(root, 'engine.sock')
export const endpoint = `unix://${socketPath}`
export const context = 'container-intel'
export const engine = 'container-intel-engine'
const label = 'io.container.intel.docker'
const volume = 'container-intel-docker-data'
const image = 'docker.io/library/docker@sha256:d4d8c35cb1c8c6a6ca8e6d964ae88b30e6b47046eb433f2a86397702e056850c'
const control = join(root, 'network.sock')
const self = fileURLToPath(import.meta.url)
const local = join(root, 'client/bin/docker')
const exists = file => access(file).then(() => true, () => false)
export const cli = process.env.CONTAINER_CLI || (await exists(join(base, 'install/bin/container')) ? join(base, 'install/bin/container') : 'container')
const env = { ...process.env, NO_COLOR: '1', CONTAINER_CLI: cli }
for (const key of ['DOCKER_CONTEXT', 'DOCKER_HOST', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH', 'DOCKER_API_VERSION', 'BUILDX_BUILDER']) delete env[key]

async function run(command, args, timeout = 60_000) {
  try {
    const { stdout, stderr } = await exec(command, args, { env, timeout, maxBuffer: 16 * 1024 * 1024 })
    // Docker sends the container's two streams to the matching CLI streams.
    if (args[0] === '--host' && args[2] === 'logs') return [stdout, stderr].filter(Boolean).join('\n').trimEnd()
    return stdout.trim()
  } catch (e) {
    throw new Error(e.stderr?.replace(/^Warning! Running debug build.*\n?/gm, '').trim() || e.message)
  }
}
const native = (...args) => run(cli, args, 300_000)
export async function client() { return (await exists(local)) ? local : 'docker' }
export async function docker(args) { return run(await client(), ['--host', endpoint, ...args]) }

export function api(path, timeout = 6000) {
  return new Promise((resolve, reject) => {
    const req = request({ path, socketPath, method: 'GET', agent: false, signal: AbortSignal.timeout(timeout) }, res => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', chunk => {
        body += chunk
        if (body.length > 32 * 1024 * 1024) res.destroy(new Error('Engine response too large'))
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

async function register(command, isolated) {
  const contexts = (await run(command, ['context', 'ls', '--format', '{{.Name}}'])).split('\n')
  if (contexts.includes(context)) {
    const [entry] = JSON.parse(await run(command, ['context', 'inspect', context]))
    if (entry.Endpoints.docker.Host !== endpoint) throw new Error(`Existing ${context} points to a different socket. It was left unchanged.`)
  } else {
    await run(command, ['context', 'create', context, '--description', 'Container Intel on macOS', '--docker', `host=${endpoint}`])
  }
  if (isolated) await run(command, ['context', 'use', context])
}

async function registerClients() {
  const privateClient = await exists(local)
  if (privateClient) await register(local, true)
  if (!privateClient || await run('docker', ['--version']).then(() => true, () => false)) await register('docker', false)
}

async function managed() {
  const containers = JSON.parse(await native('list', '--all', '--format', 'json'))
  const item = containers.find(c => c.id === engine)
  if (!item) return null
  const config = item.configuration
  if (config.labels?.[label] !== 'engine' ||
      !config.mounts?.some(m => m.destination === '/var/lib/docker' && m.type?.volume?.name === volume) ||
      !config.publishedSockets?.some(s => s.hostPath === socketPath && s.containerPath === '/run/docker.sock')) {
    throw new Error(`${engine} is not managed by this installation`)
  }
  return item
}

async function ensureVolume() {
  const entries = JSON.parse(await native('volume', 'list', '--format', 'json'))
  const found = entries.find(v => v.id === volume || v.configuration?.name === volume)
  if (!found) await native('volume', 'create', '--label', `${label}=engine`, '-s', '64G', volume)
  else if (found.configuration.labels?.[label] !== 'engine') throw new Error(`Existing volume ${volume} belongs to another installation`)
}

export async function sharedPaths(paths) {
  const result = new Set([join(root, 'shared')])
  for (const input of paths) {
    const path = await realpath(input)
    if (!(await lstat(path)).isDirectory() || /[:\n]/.test(path) || path === '/' || path === homedir() || root === path || root.startsWith(`${path}/`)) {
      throw new Error(`Select a project directory instead of ${path}`)
    }
    result.add(path)
  }
  return [...result]
}

async function systemProxy() {
  if (process.env.CONTAINER_DOCKER_PROXY === 'off') return 0
  const config = await run('/usr/sbin/scutil', ['--proxy'])
  const value = key => config.match(new RegExp(`^\\s*${key}\\s*:\\s*(\\S+)`, 'm'))?.[1]
  const port = Number(value('HTTPSPort'))
  return value('HTTPSEnable') === '1' && ['127.0.0.1', 'localhost'].includes(value('HTTPSProxy')) && port > 0 && port < 65536 ? port : 0
}

// The outer VM has its own kernel. Only the dedicated engine gets capabilities
// for runc, cgroups and netfilter. The Docker API is a Unix socket, never TCP.
const boot = `set -eu
gw=$(ip -4 route show default | awk 'NR==1 {print $3}')
mtu=$(cat /sys/class/net/eth0/mtu)
# Reserve a DNS address inside this VM. Map the bridge and local queries to
# the host's unprivileged, single-guest DNS forwarder.
for chain in PREROUTING OUTPUT; do
  iptables -w -t nat -A "$chain" -p udp -d 192.0.2.53 --dport 53 -j DNAT --to-destination "$gw:15353"
done
printf '%s host.docker.internal gateway.docker.internal\\n' "$gw" >> /etc/hosts
if [ "$1" = proxy ]; then
  export HTTP_PROXY="http://$gw:16152" HTTPS_PROXY="http://$gw:16152" NO_PROXY='localhost,127.0.0.1,::1,host.docker.internal,gateway.docker.internal'
fi
# Delegate cgroup v2 controllers to the inner engine before starting runc.
exec /usr/local/bin/dind dockerd --host=unix:///run/docker.sock --host-gateway-ip="$gw" --dns=192.0.2.53 --mtu="$mtu" --default-network-opt="bridge=com.docker.network.driver.mtu=$mtu"`

async function launch(shares, proxyPort) {
  await ensureVolume()
  await native('run', '--progress', 'none', '--detach', '--name', engine, '--label', `${label}=engine`,
    '--label', `${label}.proxy=${proxyPort ? 'on' : 'off'}`, '--cpus', process.env.CONTAINER_DOCKER_CPUS || '4',
    '--memory', process.env.CONTAINER_DOCKER_MEMORY || '4G', '--platform', 'linux/amd64',
    '--cap-add', 'ALL', '--read-only-path', 'NONE', '--publish-socket', `${socketPath}:/run/docker.sock`,
    '--volume', `${volume}:/var/lib/docker`, ...shares.flatMap(path => ['--volume', `${path}:${path}`]),
    '--entrypoint', '/bin/sh', image, '-ec', boot, 'engine', proxyPort ? 'proxy' : 'direct')
}

function supervisor(stop = false) {
  return new Promise(resolve => {
    const socket = connect(control)
    socket.setTimeout(1500, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    socket.on('close', () => resolve(null))
    socket.once('data', bytes => {
      if (stop) return socket.end('stop')
      try { resolve(JSON.parse(bytes.toString())) } catch { resolve(null) }
      socket.end()
    })
  })
}

async function startNetwork(item, proxyPort) {
  const network = item.status.networks[0]
  const guest = network.ipv4Address.split('/')[0]
  const gateway = network.ipv4Gateway
  if (!isIPv4(guest) || !isIPv4(gateway)) throw new Error('An IPv4 vmnet gateway is required')
  const current = await supervisor()
  if (current?.guest === guest && current.gateway === gateway && current.proxyPort === proxyPort) return
  if (current) await supervisor(true)
  if ((await lstat(control).catch(() => null))?.isSocket()) await unlink(control)
  const log = await open(join(root, 'network.log'), 'a', 0o600)
  const child = spawn(process.execPath, [self, '_network', guest, gateway, String(proxyPort)], {
    env, cwd: root, detached: true, stdio: ['ignore', log.fd, log.fd],
  })
  child.unref()
  await log.close()
  for (let i = 0; i < 50; i++) {
    if ((await supervisor())?.guest === guest) return
    if (child.exitCode !== null) break
    await delay(100)
  }
  throw new Error(`Network helper failed. Check ${root}/network.log`)
}

async function waitForEngine() {
  for (let i = 0; i < 60; i++) {
    const version = await api('/version', 1000).catch(() => null)
    if (version) return version
    if (i % 5 === 0 && (await managed())?.status.state !== 'running') break
    await delay(400)
  }
  throw new Error(await native('logs', '-n', '8', engine).catch(() => 'Docker Engine failed to start'))
}

export async function lifecycle(action, paths = []) {
  await mkdir(root, { recursive: true, mode: 0o700 })
  const directory = await lstat(root)
  if (!directory.isDirectory() || directory.uid !== process.getuid() || (directory.mode & 0o077)) throw new Error(`Docker directory must be private (0700): ${root}`)
  const lock = join(root, 'lifecycle.lock')
  await mkdir(lock, { mode: 0o700 }).catch(() => { throw new Error(`Engine operation in progress: ${lock}`) })
  try {
    let item = await managed()
    if (action === 'stop') {
      await supervisor(true)
      if (item?.status.state === 'running') await native('stop', engine)
      return 'Docker Engine stopped'
    }
    if (!['start', 'reconfigure'].includes(action)) throw new Error('Unknown engine operation')
    await mkdir(join(root, 'shared'), { recursive: true, mode: 0o700 })
    const shares = await sharedPaths(paths)
    const proxyPort = await systemProxy()
    await registerClients()
    if (item && action === 'reconfigure') {
      if (item.status.state !== 'stopped') throw new Error('Stop the engine before changing its mounts')
      await native('delete', engine)
      item = null
    }
    if (!item) await launch(shares, proxyPort)
    else {
      if (paths.length) throw new Error('To change shares, stop and then use reconfigure with the complete directory list')
      if (item.status.state === 'stopped') await native('start', engine)
    }
    const version = await waitForEngine()
    await chmod(socketPath, 0o600)
    item = await managed()
    if (item.configuration.labels[`${label}.proxy`] === 'on' && !proxyPort) throw new Error('Local proxy changed. Stop and reconfigure the engine.')
    await startNetwork(item, proxyPort)
    return `Docker Engine ${version.Version} · ${context} · ${endpoint}`
  } finally {
    await rmdir(lock)
  }
}

export async function engineStatus() {
  const clientPath = await client()
  const version = args => run(clientPath, args, 8000).then(text => text.match(/\bv?\d+\.\d+\.\d+[^\s,]*/)?.[0]).catch(() => undefined)
  const [clientVersion, compose, buildx] = await Promise.all([version(['--version']), version(['compose', 'version']), version(['buildx', 'version'])])
  const status = { running: false, context, socket: endpoint, client: clientVersion, compose, buildx, containers: [], images: [], networks: [], volumes: [] }
  try {
    const info = await api('/version')
    Object.assign(status, { running: true, engine: info.Version, api: info.ApiVersion })
    const [containers, images, volumes, networks] = await Promise.all(['/containers/json?all=1', '/images/json', '/volumes', '/networks'].map(path => api(path)))
    status.containers = containers.map(c => ({ id: c.Id, name: c.Names?.[0]?.replace(/^\//, '') || c.Id.slice(0, 12), image: c.Image, state: c.State, status: c.Status,
      project: c.Labels?.['com.docker.compose.project'], service: c.Labels?.['com.docker.compose.service'],
      ports: [...new Set((c.Ports || []).map(p => `${p.PublicPort ? p.PublicPort + '→' : ''}${p.PrivatePort}/${p.Type}`))].join(', ') }))
    status.images = images.map(i => ({ id: i.Id, tags: i.RepoTags || [], size: i.Size }))
    status.volumes = (volumes.Volumes || []).map(v => ({ name: v.Name, driver: v.Driver }))
    status.networks = networks.map(n => ({ id: n.Id, name: n.Name, driver: n.Driver }))
    if (!await supervisor()) status.reason = '端口与 DNS 转发未启动，请执行 node tools/docker/engine.mjs start'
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
    if (action === '_network') {
      const { supervise } = await import('./network.mjs')
      await supervise({ root, engine, socketPath, guest: args[0], gateway: args[1], proxyPort: Number(args[2]) })
    } else if (action === 'status') console.log(JSON.stringify(await engineStatus(), null, 2))
    else if (['start', 'stop', 'reconfigure'].includes(action)) console.log(await lifecycle(action, args))
    else throw new Error('Usage: node tools/docker/engine.mjs start [project-dir ...] | stop | status | reconfigure [project-dir ...]')
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
