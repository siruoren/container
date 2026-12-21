// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
// node tools/docker/acceptance.mjs <contextName> <shared-dir>
// Load alpine:3.22 first. The engine must see shared-dir at the same absolute path.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { get } from 'node:http'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const [context, sharedDir] = process.argv.slice(2)
assert.ok(Number.parseInt(process.versions.node, 10) >= 22, 'Node.js 22+ required')
assert.ok(process.argv.length === 4 && sharedDir && /^container-intel(?:-test[\w.-]*)?$/.test(context),
  'Usage: node tools/docker/acceptance.mjs <container-intel|container-intel-test...> <shared-dir>')

const root = process.env.CONTAINER_DOCKER_ROOT || join(homedir(), '.local/share/container-intel/docker')
assert.ok(isAbsolute(root), 'CONTAINER_DOCKER_ROOT must be an absolute directory')
const socketPath = resolve(root, 'engine.sock')
const endpoint = `unix://${socketPath}`
const project = `ci-accept-${randomUUID()}`
const label = 'io.container-intel.acceptance'
const image = `${project}:local`
const base = 'alpine:3.22'
const exec = promisify(execFile)
const cleanup = []
let directory
let apiPrefix = ''
let interrupted
let cleaning = false

// Ignore ambient engine, builder, and Compose settings. Keep DOCKER_CONFIG for context/plugin discovery.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(DOCKER|BUILDX|BUILDKIT|COMPOSE)_/.test(key)))
if (process.env.DOCKER_CONFIG) env.DOCKER_CONFIG = resolve(process.env.DOCKER_CONFIG)
Object.assign(env, { DOCKER_CONTEXT: context, COMPOSE_DISABLE_ENV_FILE: '1', COMPOSE_ANSI: 'never', BUILDX_GIT_INFO: 'false' })

async function docker(...args) {
  if (interrupted && !cleaning) throw interrupted
  const { stdout } = await exec('docker', ['--context', context, ...args], {
    cwd: directory, env, timeout: 120_000, maxBuffer: 4 * 1024 * 1024,
  })
  return stdout.trim()
}

function compose(...args) {
  return docker('compose', '--project-name', project, '--file', 'compose.yaml', ...args)
}

async function request(options, timeout = 5_000) {
  const response = await new Promise((resolve, reject) => {
    get({ ...options, agent: false, signal: AbortSignal.timeout(timeout) }, resolve).on('error', reject)
  })
  response.setEncoding('utf8')
  let body = ''
  for await (const chunk of response) body += chunk
  return { status: response.statusCode, body }
}

async function api(path, allowMissing = false) {
  const { status, body } = await request({ socketPath, path: apiPrefix + path })
  if (allowMissing && status === 404) return null
  assert.equal(status, 200, `GET ${path} returned HTTP ${status} ${body.slice(0, 512)}`)
  return path === '/_ping' ? body.trim() : JSON.parse(body)
}

async function checkHTTP(port) {
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, `Invalid host port ${port}`)
  const deadline = performance.now() + 20_000
  let cause
  while (performance.now() < deadline) {
    if (interrupted) throw interrupted
    try {
      const timeout = Math.max(1, Math.min(1500, Math.floor(deadline - performance.now())))
      const response = await request({ hostname: '127.0.0.1', port, path: '/' }, timeout)
      assert.equal(response.status, 200)
      assert.equal(response.body, `${project}\n`)
      console.log(`  http://127.0.0.1:${port}/`)
      return
    } catch (error) {
      cause = error
      await delay(Math.max(0, Math.min(250, deadline - performance.now())))
    }
  }
  throw new Error(`HTTP check failed on 127.0.0.1:${port} after 20s`, { cause })
}

async function step(name, action) {
  console.log(`[RUN] ${name}`)
  try {
    const result = await action()
    console.log(`[PASS] ${name}`)
    return result
  } catch (error) {
    console.error(`[FAIL] ${name}`)
    throw error
  }
}

// Register before creation so a partially completed CLI command also gets cleaned up.
async function reserve(kind, name) {
  const path = `/${kind}/${name}/json`
  assert.equal(await api(path, true), null, `${kind}/${name} already exists`)
  cleanup.push([`Remove ${kind}/${name}`, async () => {
    const resource = await api(path, true)
    if (!resource) return
    assert.equal(resource.Config.Labels?.[label], project, `Refusing to remove unrelated ${kind}/${name}`)
    if (kind === 'containers') await docker('rm', '--force', resource.Id)
    else await docker('image', 'rm', '--no-prune', name)
  }])
}

async function prepareProject() {
  directory = await mkdtemp(join(resolve(sharedDir), `${project}-`))
  cleanup.push(['Remove temporary directory', () => rm(directory, { recursive: true, force: true })])
  console.log(`  ${directory}`)
  // An empty Buildx store prevents a previously selected or same-named external builder from taking over.
  env.BUILDX_CONFIG = join(directory, '.buildx')
  await mkdir(env.BUILDX_CONFIG)
  await mkdir(join(directory, 'build'))
  await mkdir(join(directory, 'input'))
  const write = (file, content) => writeFile(join(directory, file), content)
  // Export the already-loaded Alpine rootfs. No registry reference, external frontend or RUN network.
  await write('build/Dockerfile', `FROM scratch
ADD rootfs.tar /
COPY index.html /www/index.html
COPY serve.sh /serve.sh
LABEL ${label}=${project}
CMD ["/bin/sh", "/serve.sh"]
`)
  await write('build/index.html', `${project}\n`)
  // Some Alpine releases package httpd separately. nc can serve the same small, fixed response offline.
  await write('build/serve.sh', `if busybox --list | grep -qx httpd; then
  exec busybox httpd -f -p 8080 -h /www
fi
while true; do
  { printf 'HTTP/1.1 200 OK\\r\\nContent-Length: ${project.length + 1}\\r\\nConnection: close\\r\\n\\r\\n'; cat /www/index.html; } | nc -l -p 8080 >/dev/null || exit 1
done
`)
  await write('setting.txt', `config-${project}\n`)
  await write('compose.yaml', `services:
  web:
    image: ${image}
    pull_policy: never
    ports: ["127.0.0.1:0:8080"]
    healthcheck:
      test: ["CMD", "wget", "-Y", "off", "-qO-", "http://127.0.0.1:8080/"]
      interval: 1s
      timeout: 2s
      retries: 30
  client:
    image: ${base}
    pull_policy: never
    depends_on:
      web:
        condition: service_healthy
    environment:
      RUN_ID: ${project}
    configs:
      - source: setting
        target: /setting.txt
    volumes:
      - state:/state
      - type: bind
        source: ./input
        target: /input
        read_only: true
        bind:
          create_host_path: false
    command: ["sh", "-ec", "printenv RUN_ID && exec sleep 3600"]
    healthcheck:
      test: ["CMD", "wget", "-Y", "off", "-qO-", "http://web:8080/"]
      interval: 1s
      timeout: 2s
      retries: 30
configs:
  setting:
    file: ./setting.txt
volumes:
  state: {}
`)
}

async function run() {
  await step('Validate Docker context and local socket', async () => {
    const contexts = JSON.parse(await docker('context', 'inspect', context))
    assert.equal(contexts.length, 1)
    assert.equal(contexts[0].Name, context)
    assert.equal(contexts[0].Endpoints.docker.Host, endpoint, `Expected ${context} to use ${endpoint}`)
    assert.ok((await lstat(socketPath)).isSocket(), `Expected a Unix socket at ${socketPath}`)
  })
  await step('Engine API ping, version and Docker CLI version', async () => {
    assert.equal(await api('/_ping'), 'OK')
    const server = await api('/version')
    assert.match(server.ApiVersion, /^\d+\.\d+$/)
    assert.ok(server.Version)
    assert.equal(await docker('version', '--format', '{{.Server.Version}}'), server.Version)
    apiPrefix = `/v${server.ApiVersion}`
  })
  await step(`Prepare ${project}`, prepareProject)
  await step('Check context-local Buildx Docker driver', async () => {
    const info = await docker('buildx', 'inspect', context)
    assert.match(info, /^Driver:\s+docker\s*$/m)
    const endpoints = [...info.matchAll(/^Endpoint:[ \t]*(.+)$/gm)].map(match => match[1].trim())
    assert.ok(endpoints.length === 1 && [context, endpoint].includes(endpoints[0]), `Unexpected builder endpoints ${endpoints}`)
  })
  await step(`Export local ${base} without pulling`, async () => {
    const name = `${project}-base`
    await reserve('containers', name)
    const id = await docker('create', '--pull=never', '--name', name, '--label', `${label}=${project}`, base, '/bin/true')
    await docker('export', '--output', 'build/rootfs.tar', id)
  })
  await step('Buildx offline build --load', async () => {
    await reserve('images', image)
    await docker('buildx', 'build', '--builder', context, '--network=none', '--pull=false', '--load',
      '--provenance=false', '--sbom=false', '--tag', image, './build')
    assert.equal((await api(`/images/${image}/json`)).Config.Labels[label], project)
  })
  await step('Docker run, API inspect and dynamic localhost HTTP', async () => {
    const name = `${project}-http`
    await reserve('containers', name)
    const id = await docker('run', '--detach', '--pull=never', '--name', name, '--publish', '127.0.0.1:0:8080', image)
    const container = await api(`/containers/${id}/json`)
    assert.equal(container.Id, id)
    assert.equal(container.Name, `/${name}`)
    assert.equal(container.State.Running, true)
    assert.equal(container.Config.Labels[label], project)
    const bindings = container.NetworkSettings.Ports['8080/tcp']
    assert.equal(bindings.length, 1)
    assert.equal(bindings[0].HostIp, '127.0.0.1')
    await checkHTTP(Number(bindings[0].HostPort))
  })

  const up = () => compose('up', '--detach', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '60')
  const down = (...args) => compose('down', '--timeout', '5', ...args)
  const client = (...args) => compose('exec', '-T', 'client', ...args)
  const volume = `/volumes/${project}_state`
  const network = `/networks/${project}_default`
  const clientId = await step('Compose config, up --wait and health checks', async () => {
    await compose('config', '--quiet')
    assert.equal(await api(volume, true), null)
    assert.equal(await api(network, true), null)
    cleanup.push(['Compose down --volumes and verify removal', async () => {
      await down('--volumes')
      assert.equal(await api(volume, true), null)
      assert.equal(await api(network, true), null)
      assert.equal(await compose('ps', '--all', '--quiet'), '')
    }])
    await up()
    const ids = []
    for (const service of ['web', 'client']) {
      const id = await compose('ps', '--quiet', service)
      assert.match(id, /^[a-f0-9]{64}$/)
      const container = await api(`/containers/${id}/json`)
      assert.equal(container.Config.Labels['com.docker.compose.project'], project)
      assert.equal(container.State.Health.Status, 'healthy')
      ids.push(id)
    }
    return ids[1]
  })
  await step('Compose port and dynamic localhost HTTP', async () => {
    const binding = await compose('port', 'web', '8080')
    assert.match(binding, /^127\.0\.0\.1:\d+$/)
    await checkHTTP(Number(binding.split(':')[1]))
  })
  await step('Compose exec, service DNS, environment and logs', async () => {
    assert.equal(await client('wget', '-Y', 'off', '-qO-', 'http://web:8080/'), project)
    assert.equal(await client('printenv', 'RUN_ID'), project)
    assert.equal(await compose('logs', '--no-color', '--no-log-prefix', 'client'), project)
  })
  await step('Compose config file, live bind mount and named volume write', async () => {
    await writeFile(join(directory, 'input/probe.txt'), `bind-${project}\n`)
    assert.equal(await client('cat', '/setting.txt', '/input/probe.txt'), `config-${project}\nbind-${project}`)
    await client('sh', '-ec', 'test ! -e /state/id && printenv RUN_ID > /state/id')
  })
  await step('Compose down, recreate and read persisted volume', async () => {
    await down()
    assert.equal(await api(`/containers/${clientId}/json`, true), null)
    assert.equal((await api(volume)).Labels['com.docker.compose.project'], project)
    await up()
    assert.equal(await client('cat', '/state/id'), project)
  })
}

const failures = []
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => { interrupted = new Error(`Received ${signal}`) })
}
try {
  await run()
} catch (error) {
  failures.push(error)
} finally {
  cleaning = true
  for (const [name, action] of cleanup.reverse()) {
    try { await step(name, action) } catch (error) { failures.push(error) }
  }
  if (interrupted && !failures.includes(interrupted)) failures.push(interrupted)
}
if (failures.length) throw new AggregateError(failures, `Docker acceptance failed for ${project}`)
console.log(`[PASS] Docker acceptance ${project}`)
