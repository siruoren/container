// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer as httpServer } from 'node:http'
import { createConnection, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { publishedPorts, serve } from './ports.mjs'

const vm = '192.0.2.25'
const port = (IP, PublicPort = 32769, Type = 'tcp', PrivatePort = 80) => ({ IP, PublicPort, Type, PrivatePort })
const endpoints = entries => entries.map(({ host, port, protocol, target }) => [host, port, protocol, target]).sort()

test('dynamic and Compose publications use PublicPort, deduplicate each family and ignore EXPOSE', () => {
  const rows = [{ Id: 'web', Labels: { 'com.docker.compose.project': 'demo' }, Ports: [
    port('0.0.0.0'), port('::'), port('::'), port('0.0.0.0', 32769, 'udp'),
    { PrivatePort: 5432, Type: 'tcp' }, port('0.0.0.0', 0), port('::', 65536),
    port('0.0.0.0', 9, 'sctp'), port('not-an-ip'), port('::', '1234'),
  ] }, { Ports: null }]
  assert.deepEqual(endpoints(publishedPorts(rows, vm)), [
    ['127.0.0.1', 32769, 'tcp', vm], ['127.0.0.1', 32769, 'udp', vm], ['::1', 32769, 'tcp', vm],
  ])
  assert.deepEqual(endpoints(publishedPorts(rows, vm, 'all')), [
    ['0.0.0.0', 32769, 'tcp', vm], ['0.0.0.0', 32769, 'udp', vm], ['::', 32769, 'tcp', vm],
  ])
})

test('bind=all affects only explicit wildcards and distinct loopback services retain their targets', () => {
  const rows = [{ Id: 'v4', Ports: [port('127.0.0.1'), port(vm, 5000), port('', 5001)] },
    { Id: 'v6', Ports: [port('::1'), port('::', 5002)] }]
  const entries = publishedPorts(rows, vm, 'all')
  assert.deepEqual(endpoints(entries), [
    ['127.0.0.1', 32769, 'tcp', '127.0.0.1'], ['127.0.0.1', 5000, 'tcp', vm],
    ['127.0.0.1', 5001, 'tcp', vm], ['::', 5002, 'tcp', '::1'], ['::1', 32769, 'tcp', '::1'],
  ])
  assert.equal(entries.filter(entry => entry.alternate).length, 1)
  assert.equal(publishedPorts([{ Ports: [port('0.0.0.0')] }], vm, 'ALL')[0].host, '127.0.0.1')
})

async function engine(t) {
  const dir = await mkdtemp(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'port-check-'))
  const state = { socketPath: join(dir, 'docker.sock'), rows: [], status: 200, polls: 0 }
  const api = httpServer((req, res) => {
    assert.equal(req.method, 'GET')
    assert.equal(req.url, '/containers/json')
    state.polls++
    res.writeHead(state.status)
    if (state.hang) return res.write('[')
    res.end(JSON.stringify(state.rows))
  })
  api.listen(state.socketPath)
  await once(api, 'listening')
  t.after(async () => {
    api.close()
    await rm(dir, { recursive: true, force: true })
  })
  return state
}

async function until(condition) {
  for (let n = 0; n < 300; n++) {
    if (condition()) return
    await delay(10)
  }
  assert.fail(`Timed out waiting for ${condition}`)
}

async function listen(server, host, number = 0) {
  if (server.listen) server.listen({ host, port: number, ipv6Only: host === '::1' })
  else server.bind(number, host)
  await once(server, 'listening')
  return server.address().port
}

async function service(t, state) {
  const controller = new AbortController()
  const snapshots = []
  const warnings = []
  // Different loopback families model host and guest using the same port.
  const running = serve({ socketPath: state.socketPath, guest: '::1', engine: 'port-check',
    signal: controller.signal, bind: 'local', interval: 25, write: line => snapshots.push(JSON.parse(line).ports),
    warn: message => warnings.push(message) })
  t.after(async () => {
    controller.abort()
    await running
  })
  await until(() => snapshots.length > 0)
  return { snapshots, warnings, latest: () => snapshots.at(-1) }
}

test('TCP handles half-close, replacement, API loss, recovery and removal without log spam', async t => {
  const state = await engine(t)
  const backend = createServer({ allowHalfOpen: true }, socket => {
    socket.on('error', () => socket.destroy())
    socket.on('data', data => socket.write(data))
    socket.on('end', () => socket.end('done'))
  })
  const number = await listen(backend, '::1')
  t.after(() => backend.close())
  const { snapshots, latest, warnings } = await service(t, state)
  assert.deepEqual(latest(), [])
  state.rows = [{ Id: 'first', Ports: [port('', number)] }]
  await until(() => latest().length === 1)
  assert.deepEqual(latest(), [{ host: '127.0.0.1', port: number, protocol: 'tcp' }])
  const client = createConnection(number, '127.0.0.1')
  client.end('hello')
  let response = ''
  for await (const data of client) response += data
  assert.equal(response, 'hellodone')
  const opened = createConnection(number, '127.0.0.1')
  opened.write('ping')
  await once(opened, 'data')
  const closed = once(opened, 'close', { signal: AbortSignal.timeout(3000) })
  state.rows[0].Id = 'replacement'
  await closed
  await until(() => state.polls >= 5)
  assert.equal(snapshots.length, 2)
  state.status = 503
  await until(() => latest().length === 0)
  assert.match(warnings[0], /503/)
  state.status = 200
  await until(() => latest().length === 1)
  state.rows = []
  await until(() => latest().length === 0)
  const probe = createServer()
  await listen(probe, '127.0.0.1', number)
  probe.close()
})

test('UDP preserves message boundaries and separates simultaneous clients', async t => {
  const state = await engine(t)
  const backend = createSocket('udp6')
  const number = await listen(backend, '::1')
  backend.on('message', (data, peer) => backend.send(data, peer.port, peer.address))
  t.after(() => backend.close())
  state.rows = [{ Id: 'udp', Ports: [port('', number, 'udp')] }]
  const { latest } = await service(t, state)
  assert.deepEqual(latest(), [{ host: '127.0.0.1', port: number, protocol: 'udp' }])
  await Promise.all([1, 2].map(async id => {
    const client = createSocket('udp4')
    const messages = []
    client.on('message', data => messages.push(data))
    try {
      const packets = [Buffer.from([id, 0]), Buffer.alloc(1200, id), Buffer.from([0, id])]
      for (const data of packets) client.send(data, number, '127.0.0.1')
      await until(() => messages.length === packets.length)
      assert.deepEqual(messages, packets)
    } finally {
      client.close()
    }
  }))
  state.rows = []
  await until(() => latest().length === 0)
})

for (const protocol of ['tcp', 'udp']) {
  test(`${protocol} reports EADDRINUSE once and retries until the host port is available`, async t => {
    const state = await engine(t)
    const blocker = protocol === 'tcp' ? createServer() : createSocket('udp4')
    const number = await listen(blocker, '127.0.0.1')
    state.rows = [{ Id: 'busy', Ports: [port('', number, protocol)] }]
    const { snapshots, latest } = await service(t, state)
    try {
      assert.match(latest()[0].error, /EADDRINUSE/)
      await until(() => state.polls >= 3)
      assert.equal(snapshots.length, 1)
    } finally {
      blocker.close()
    }
    await until(() => !latest()[0]?.error)
    assert.deepEqual(latest(), [{ host: '127.0.0.1', port: number, protocol }])
  })
}

test('an unavailable guest CLI fails closed and leaves the host port free for retry', async t => {
  const state = await engine(t)
  const probe = createServer()
  const number = await listen(probe, '127.0.0.1')
  probe.close()
  state.rows = [{ Id: 'loopback', Ports: [port('127.0.0.1', number)] }]
  const controller = new AbortController()
  const snapshots = []
  const running = serve({ socketPath: state.socketPath, guest: '::1', engine: 'port-check',
    cli: `${state.socketPath}.missing`, signal: controller.signal, write: s => snapshots.push(JSON.parse(s).ports) })
  try {
    await until(() => snapshots.length > 0)
    assert.match(snapshots[0][0].error, /ENOENT/)
    await listen(probe, '127.0.0.1', number)
    probe.close()
  } finally {
    controller.abort()
    await running
  }
})

test('aborting a partial API response closes listeners immediately', async t => {
  const state = await engine(t)
  const controller = new AbortController()
  const snapshots = []
  state.hang = true
  const running = serve({ socketPath: state.socketPath, guest: vm, engine: 'port-check',
    signal: controller.signal, write: line => snapshots.push(JSON.parse(line)) })
  await until(() => state.polls > 0)
  controller.abort()
  await running
  assert.deepEqual(snapshots, [{ ports: [] }])
})

test('standalone process releases listeners and reports an empty snapshot on SIGTERM', async t => {
  const state = await engine(t)
  const probe = createServer()
  const number = await listen(probe, '127.0.0.1')
  probe.close()
  state.rows = [{ Id: 'sigterm', Ports: [port('0.0.0.0', number)] }]
  const child = spawn(process.execPath, [fileURLToPath(new URL('./ports.mjs', import.meta.url)),
    state.socketPath, vm, 'port-check'], { env: { ...process.env, CONTAINER_DOCKER_BIND: 'local' } })
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL') })
  const lines = []
  createInterface({ input: child.stdout }).on('line', line => lines.push(JSON.parse(line)))
  await until(() => lines.length === 1)
  assert.deepEqual(lines[0].ports, [{ host: '127.0.0.1', port: number, protocol: 'tcp' }])
  child.kill('SIGTERM')
  assert.deepEqual(await once(child, 'close', { signal: AbortSignal.timeout(3000) }), [0, null])
  assert.deepEqual(lines.at(-1), { ports: [] })
  await listen(probe, '127.0.0.1', number)
  probe.close()
})
