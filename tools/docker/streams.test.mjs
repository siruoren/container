// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { get, request } from 'node:http'
import { createRequire } from 'node:module'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { dockerServer } from './api.mjs'
import { streamRoute } from './streams.mjs'

// Exercise the same HTTP server and child pipes as a real client. Never look
// up an installed CLI or connect to an existing container service.
async function fixture(t, state = 'running') {
  const dir = await mkdtemp(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'streams-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cli = join(dir, 'fake.mjs')
  const socketPath = join(dir, 'engine.sock')
  const id = 'stream-fixture'
  const row = { id, configuration: { creationDate: '2026-01-01T00:00:00Z', image: { descriptor: {} }, initProcess: { terminal: false } }, status: { state } }
  const detached = []
  const rows = [row]
  const run = async args => {
    if (args[0] === 'list' || args[0] === 'inspect') return rows
    detached.push(args)
    return id
  }
  await writeFile(cli, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs'
const args = process.argv.slice(2)
appendFileSync(new URL('./calls', import.meta.url), JSON.stringify(args) + '\\n')
if (process.stdin.isTTY) {
  process.stderr.write('\\x1b[33mWarning!\\x1b[0m Running debug build. Performance may be degraded.\\n')
  process.stdin.setRawMode(true)
  const report = () => process.stdout.write('size=' + process.stdout.rows + 'x' + process.stdout.columns + ';')
  process.stdout.on('resize', report)
  process.stdin.once('data', input => process.stdout.write(input, () => process.exit(args[0] === 'exec' ? 19 : 23)))
  report()
} else {
  process.stderr.write('Warning! Running debug build. Performance may be degraded.\\n')
}
if (args[0] === 'logs') {
  process.stdout.write('merged\\n')
  if (args.includes('--follow')) setInterval(() => {}, 1000)
} else if (!process.stdin.isTTY) {
  if (args.includes('--interactive')) for await (const data of process.stdin) process.stdout.write(data)
  process.stdout.write(Buffer.from([0, 255, 10]))
  process.stderr.write('diagnostic\\n')
  process.exitCode = args[0] === 'exec' ? 19 : 23
}
`, { mode: 0o700 })
  const server = dockerServer({ cli, run, root: dir })
  const sockets = new Set()
  server.on('connection', socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
  })
  server.listen(socketPath)
  await once(server, 'listening')
  const calls = async () => (await readFile(join(dir, 'calls'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  function send(path, method = 'GET', input, upgrade = false) {
    return new Promise((resolve, reject) => {
      const body = input ? JSON.stringify(input) : ''
      const headers = { 'Content-Length': Buffer.byteLength(body) }
      if (upgrade) Object.assign(headers, { Connection: 'Upgrade', Upgrade: 'tcp' })
      const req = request({ socketPath, method, path: `/v1.47${path}`, headers, agent: false, signal: AbortSignal.timeout(5000) })
      req.on('error', reject)
      req.on('response', res => resolve({ status: res.statusCode, headers: res.headers, data: collect(res) }))
      req.on('upgrade', (res, socket, head) => {
        socket.setTimeout(5000, () => socket.destroy(new Error('Upgrade timed out')))
        resolve({ status: res.statusCode, headers: res.headers, socket, head, data: upgrade === 'tty' ? null : collect(socket, head) })
      })
      req.end(body)
    })
  }
  return { id, rows, row, send, calls, detached, socketPath, server }
}

async function collect(stream, head = Buffer.alloc(0)) {
  const chunks = [head]
  for await (const data of stream) chunks.push(data)
  return Buffer.concat(chunks)
}

function frames(data) {
  const streams = [[], [], []]
  while (data.length) {
    assert.ok(data.length >= 8)
    assert.ok([1, 2].includes(data[0]))
    assert.equal(data.readUIntBE(1, 3), 0)
    const size = data.readUInt32BE(4)
    assert.ok(size <= data.length - 8)
    streams[data[0]].push(data.subarray(8, 8 + size))
    data = data.subarray(8 + size)
  }
  return streams.slice(1).map(chunks => Buffer.concat(chunks))
}

test('logs preserve native bytes once, honor tail and return raw TTY data', async t => {
  const { send, id, row, calls } = await fixture(t)
  const path = `/containers/${id}/logs?stdout=1&stderr=1`
  const response = await send(`${path}&tail=3`)
  assert.equal(response.headers['content-type'], 'application/vnd.docker.multiplexed-stream')
  assert.deepEqual(frames(await response.data), [Buffer.from('merged\n'), Buffer.alloc(0)])
  row.configuration.initProcess.terminal = true
  row.status.state = 'stopped'
  const raw = await send(`${path}&follow=1&tail=all`)
  assert.equal(raw.headers['content-type'], 'application/vnd.docker.raw-stream')
  assert.equal(String(await raw.data), 'merged\n')
  assert.deepEqual(await calls(), [['logs', '-n', '3', id], ['logs', id]])
  assert.equal((await send(`${path}&tail=3foo`)).status, 400)
  assert.equal((await send(`${path}&timestamps=1`)).status, 501)
})

test('follow ends when the container stops even though the CLI stays open', async t => {
  const { socketPath, id, row, calls } = await fixture(t)
  const path = `/v1.47/containers/${id}/logs?stdout=1&follow=true&tail=0`
  const req = get({ socketPath, path, agent: false, signal: AbortSignal.timeout(15000) })
  const [response] = await once(req, 'response')
  assert.equal(response.statusCode, 200)
  // Headers are flushed before the mock process writes. Keep the container
  // running until the first complete multiplexed frame reaches the client.
  let data = Buffer.alloc(0)
  for await (const chunk of response) {
    data = Buffer.concat([data, chunk])
    if (data.length >= 8 && data.length >= 8 + data.readUInt32BE(4)) row.status.state = 'stopped'
  }
  assert.equal(String(frames(data)[0]), 'merged\n')
  assert.deepEqual(await calls(), [['logs', '-n', '0', '--follow', id]])
})

test('exec -T forwards stdin, keeps binary frames separate and exposes the guest exit code', async t => {
  const { send, id, calls } = await fixture(t)
  const config = { Cmd: ['sh', '-c', 'printf "$X"'], AttachStdin: true, AttachStdout: true, AttachStderr: true,
    User: '123:456', WorkingDir: '/path with spaces', Env: ['X=a=b'] }
  const created = await send(`/containers/${id}/exec`, 'POST', config)
  assert.equal(created.status, 201)
  const exec = `/exec/${JSON.parse(await created.data).Id}`
  const output = await send(`${exec}/start`, 'POST', { Detach: false, Tty: false }, true)
  assert.equal(output.status, 101)
  const input = Buffer.alloc(192 * 1024, 42)
  output.socket.end(input)
  assert.deepEqual(frames(await output.data), [Buffer.concat([input, Buffer.from([0, 255, 10])]), Buffer.from('diagnostic\n')])
  const info = JSON.parse(await (await send(`${exec}/json`)).data)
  assert.equal(info.ContainerID, id)
  assert.equal(info.Running, false)
  assert.equal(info.ExitCode, 19)
  assert.deepEqual(info.ProcessConfig.arguments, config.Cmd.slice(1))
  assert.equal((await send(`${exec}/start`, 'POST', {})).status, 409)
  assert.deepEqual(await calls(), [['exec', '--user=123:456', '--workdir=/path with spaces', '--env=X=a=b', '--interactive', id, ...config.Cmd]])
})

test('fragmented exec upgrade consumes exactly Content-Length before passing stdin', { timeout: 5000 }, async t => {
  const { send, id, server, socketPath } = await fixture(t)
  const config = { Cmd: ['cat'], AttachStdin: true, AttachStdout: true }
  const { Id } = JSON.parse(await (await send(`/containers/${id}/exec`, 'POST', config)).data)
  const socket = connect(socketPath)
  const upgraded = once(server, 'upgrade')
  const result = collect(socket)
  const body = JSON.stringify({ Detach: false, Tty: false })
  socket.write(`POST /exec/${Id}/start HTTP/1.1\r\nHost: local\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: ${body.length}\r\n\r\n${body.slice(0, 4)}`)
  await upgraded
  socket.end(`${body.slice(4)}stdin`)
  const data = await result
  assert.match(data.toString('ascii', 0, 12), /^HTTP\/1.1 101/)
  const expected = Buffer.concat([Buffer.from('stdin'), Buffer.from([0, 255, 10])])
  assert.deepEqual(frames(data.subarray(data.indexOf('\r\n\r\n') + 4)), [expected, Buffer.alloc(0)])
})

test('detached exec launches once and invalid exec requests never reach the CLI', async t => {
  const { send, id, row, detached } = await fixture(t)
  const create = input => send(`/containers/${id}/exec`, 'POST', input)
  const { Id } = JSON.parse(await (await create({ Cmd: ['true'] })).data)
  assert.equal((await send(`/exec/${Id}/start`, 'POST', { Detach: true })).status, 200)
  assert.equal((await send('/exec/missing/json')).status, 404)
  assert.equal((await create({ Cmd: ['true'], Env: ['HOME'] })).status, 400)
  assert.equal((await create({ Cmd: [] })).status, 400)
  assert.equal((await create({ Cmd: ['true'], Privileged: true })).status, 501)
  const stale = JSON.parse(await (await create({ Cmd: ['true'] })).data)
  row.configuration.creationDate = '2026-02-01T00:00:00Z'
  assert.equal((await send(`/exec/${stale.Id}/start`, 'POST', { Detach: true })).status, 409)
  row.status.state = 'stopped'
  assert.equal((await create({ Cmd: ['true'] })).status, 409)
  assert.deepEqual(detached, [['exec', '--detach', id, 'true']])
})

for (const condition of ['next-exit', 'removed']) {
  test(`attach before start waits for ${condition}, preserves early input and starts exactly once`, async t => {
    const { send, id, calls, rows, detached } = await fixture(t, 'stopped')
    const path = `/containers/${id}`
    const output = await send(`${path}/attach?stream=1&stdout=1&stderr=1&stdin=1`, 'POST', undefined, true)
    assert.equal(output.status, 101)
    output.socket.end('early input\n')
    const wait = await send(`${path}/wait?condition=${condition}`, 'POST')
    assert.equal(wait.status, 200)
    assert.equal((await send(`${path}/start`, 'POST')).status, 204)
    assert.deepEqual(frames(await output.data), [Buffer.concat([Buffer.from('early input\n'), Buffer.from([0, 255, 10])]), Buffer.from('diagnostic\n')])
    if (condition === 'removed') rows.pop()
    assert.deepEqual(JSON.parse(await wait.data), { StatusCode: 23 })
    assert.deepEqual(await calls(), [['start', '--attach', '--interactive', id]])
    assert.deepEqual(detached, [])
    if (condition === 'next-exit') {
      const waitCode = async () => JSON.parse(await (await send(`${path}/wait`, 'POST')).data).StatusCode
      assert.equal(await waitCode(), 23)
      const original = rows[0].configuration.creationDate
      rows[0].configuration.creationDate = '2026-02-01T00:00:00Z'
      assert.equal(await waitCode(), 0)
      rows[0].configuration.creationDate = original
      assert.equal((await send(`${path}/start`, 'POST')).status, 204)
      assert.deepEqual(detached, [['start', id]])
      assert.equal(await waitCode(), 0)
    }
  })
}

function ptyPath(t, path) {
  const before = process.env.CONTAINER_DOCKER_PTY
  const set = value => {
    if (value) process.env.CONTAINER_DOCKER_PTY = value
    else delete process.env.CONTAINER_DOCKER_PTY
  }
  set(path)
  t.after(() => set(before))
}

const ttyConfig = { Cmd: ['sh'], AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: true }

test('missing optional PTY fails before the upgrade and leaves noninteractive exec usable', async t => {
  const { send, id, row, socketPath } = await fixture(t)
  ptyPath(t, `${socketPath}.missing`)
  const create = async config => JSON.parse(await (await send(`/containers/${id}/exec`, 'POST', config)).data).Id
  const tty = await create(ttyConfig)
  const rejected = await send(`/exec/${tty}/start`, 'POST', { Tty: true }, true)
  assert.equal(rejected.status, 501)
  assert.match(JSON.parse(await rejected.data).message, /CONTAINER_DOCKER_PTY/)
  const plain = await create({ Cmd: ['true'], AttachStdout: true })
  const response = await send(`/exec/${plain}/start`, 'POST', {}, true)
  response.socket.end()
  assert.deepEqual(frames(await response.data)[0], Buffer.from([0, 255, 10]))
  row.status.state = 'stopped'
  row.configuration.initProcess.terminal = true
  const attach = await send(`/containers/${id}/attach?stream=1&stdin=1&stdout=1`, 'POST', undefined, true)
  assert.equal(attach.status, 501)
})

for (const mode of ['exec', 'run']) {
  test(`interactive ${mode} forwards raw bytes, initial size, resize and exit status`, { timeout: 10000 }, async t => {
    const require = createRequire(import.meta.url)
    let modulePath
    try { modulePath = require.resolve('../../gui/node_modules/node-pty') } catch { return t.skip('GUI node-pty is optional') }
    ptyPath(t, mode === 'exec' ? modulePath : undefined)
    const { send, id, row, calls } = await fixture(t, mode === 'run' ? 'stopped' : 'running')
    let path = `/containers/${id}`
    let output, wait
    if (mode === 'exec') {
      const created = await send(`${path}/exec`, 'POST', ttyConfig)
      path = `/exec/${JSON.parse(await created.data).Id}`
      output = await send(`${path}/start`, 'POST', { Tty: true, ConsoleSize: [31, 93] }, 'tty')
    } else {
      row.configuration.initProcess.terminal = true
      output = await send(`${path}/attach?stream=1&stdin=1&stdout=1&stderr=1`, 'POST', undefined, 'tty')
      assert.equal((await send(`${path}/resize?h=31&w=93`, 'POST')).status, 200)
      wait = await send(`${path}/wait?condition=next-exit`, 'POST')
      assert.equal((await send(`${path}/start`, 'POST')).status, 204)
    }
    assert.equal(output.status, 101)
    assert.equal(output.headers['content-type'], 'application/vnd.docker.raw-stream')
    assert.equal((await send(`${path}/resize?h=0&w=50`, 'POST')).status, 400)
    const input = Buffer.from([0, 255, 65])
    let data = output.head
    let resized = false, sent = false
    for await (const chunk of output.socket) {
      data = Buffer.concat([data, chunk])
      if (!resized && data.includes('size=31x93;')) {
        resized = true
        assert.equal((await send(`${path}/resize?h=42&w=112`, 'POST')).status, 200)
      }
      if (!sent && data.includes('size=42x112;')) {
        sent = true
        output.socket.write(input)
      }
    }
    assert.deepEqual(data, Buffer.concat([Buffer.from('size=31x93;size=42x112;'), input]))
    if (mode === 'exec') {
      const info = JSON.parse(await (await send(`${path}/json`)).data)
      assert.equal(info.ExitCode, 19)
      assert.deepEqual(await calls(), [['exec', '--tty', '--interactive', id, 'sh']])
    } else {
      assert.equal(JSON.parse(await wait.data).StatusCode, 23)
      assert.deepEqual(await calls(), [['start', '--attach', '--interactive', id]])
    }
    assert.equal((await send(`${path}/resize?h=42&w=112`, 'POST')).status, 409)
  })
}

test('ordinary wait polls native status, returns terminal exit code and ignores unrelated routes', async t => {
  const { send, id, row } = await fixture(t)
  const response = await send(`/containers/${id}/wait`, 'POST')
  row.status = { state: 'stopped', exitCode: 7 }
  assert.deepEqual(JSON.parse(await response.data), { StatusCode: 7 })
  assert.equal((await send(`/containers/${id}/wait?condition=bad`, 'POST')).status, 400)
  assert.equal(await streamRoute({ method: 'POST', path: `/containers/${id}/start` }), false)
})
