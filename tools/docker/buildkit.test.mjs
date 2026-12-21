// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { connect, createServer as createH2, performServerHandshake } from 'node:http2'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { buildkitRoute } from './buildkit.mjs'
import { field, fields, frame, messages, rewriteSolve, sessionSocket } from './buildkit-wire.mjs'

const concat = (...values) => Buffer.concat(values)
const pair = (key, value) => concat(field(1, key), field(2, value))
const output = (type, ...attrs) => field(13, concat(field(1, type), ...attrs.map(a => field(2, a))))
const text = (data, id) => fields(data).find(f => f.id === id)?.value.toString()
const exporters = data => fields(data).filter(f => f.id === 13).map(f => text(f.value, 1))
const control = '/moby.buildkit.v1.Control/'
const send = '/moby.filesync.v1.FileSend/DiffCopy'
const sync = '/moby.filesync.v1.FileSync/DiffCopy'
const builder = {
  configuration: { labels: { 'com.apple.container.resource.role': 'builder' }, initProcess: { executable: '/usr/local/bin/container-builder-shim' } },
  status: { state: 'running' }
}

test('translate only Docker daemon exports, preserving tags, other outputs and unknown fields', () => {
  const tags = pair('name', 'first:tag,second:tag')
  const unknown = concat(field(99, 'moby'), Buffer.from([0x58, 1]))
  const data = concat(field(5, 'session'), field(3, 'moby'), field(4, tags), output('moby', tags),
    output('local'), output('moby', pair('push', 'true')), output('oci'), unknown)
  const result = rewriteSolve(data)
  assert.equal(result.session, 'session')
  assert.deepEqual([...result.loads], [0])
  assert.deepEqual(exporters(result.data), ['oci', 'local', 'image', 'oci'])
  assert.ok(result.data.includes(tags))
  assert.ok(result.data.includes(unknown))
  assert.equal(text(result.data, 3), undefined)
  const legacy = rewriteSolve(concat(field(3, 'moby'), field(4, tags), field(5, 'session')))
  assert.deepEqual(exporters(legacy.data), ['oci'])
  assert.ok(legacy.data.includes(tags))
  const explicit = output('docker')
  assert.equal(rewriteSolve(explicit).data, explicit)
  assert.throws(() => rewriteSolve(output('moby')), /requires a session/)
})

test('gRPC decoding handles fragmented envelopes, rejects invalid or truncated messages', async () => {
  const data = concat(frame(field(1, 'one')), frame(Buffer.alloc(0)), frame(field(1, 'two')))
  const chunks = Array.from(data, byte => Buffer.from([byte]))
  assert.deepEqual(await Array.fromAsync(messages(chunks)), [field(1, 'one'), Buffer.alloc(0), field(1, 'two')])
  await assert.rejects(Array.fromAsync(messages([data.subarray(0, -1)])), /Truncated/)
  await assert.rejects(Array.fromAsync(messages([data], 2)), /oversized/)
  assert.throws(() => fields(Buffer.from([10, 5, 0])), /Truncated/)
  assert.throws(() => fields(Buffer.from([128])), /varint/)
})

function fail(status, message) { throw Object.assign(new Error(message), { status }) }

// Exercise both real HTTP upgrades and the production stdio path. This fixture
// only opens private sockets and uses a temporary executable for the native CLI.
async function fixture(t, inspect = async () => [builder]) {
  const root = await mkdtemp(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'buildkit-'))
  const socketPath = join(root, 'engine.sock')
  const cli = join(root, 'container')
  const backend = createH2()
  const inspectCalls = []
  const run = args => { inspectCalls.push(args); return inspect() }
  const server = createServer()
  const peers = []
  const track = peer => { peers.push(peer); return peer }
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    const path = req.url.replace(/^\/v1\.47/, '')
    buildkitRoute({ run, cli, req, socket, head, path, method: req.method, fail }).catch(error => {
      socket.end(`HTTP/1.1 ${error.status ?? 500} Error\r\nConnection: close\r\n\r\n`)
    })
  })
  backend.on('session', track)
  t.after(async () => {
    for (const peer of peers) peer.destroy()
    backend.close()
    server.close()
    await rm(root, { recursive: true, force: true })
  })
  await writeFile(cli, `#!/usr/bin/env node
const { connect } = require('node:net')
const { createWriteStream, existsSync } = require('node:fs')
const cmd = process.argv.slice(2).join(' ')
if (cmd === 'exec -i buildkit /usr/bin/buildctl dial-stdio') {
  process.stdin.pipe(connect(__dirname + '/guest.sock')).pipe(process.stdout)
} else if (cmd === 'image load') {
  if (existsSync(__dirname + '/fail')) {
    process.stdin.resume().on('end', () => { console.error('invalid image'); process.exitCode = 1 })
  } else process.stdin.pipe(createWriteStream(__dirname + '/loaded'))
} else process.exitCode = 2
`, { mode: 0o700 })
  await Promise.all([once(backend.listen(join(root, 'guest.sock')), 'listening'), once(server.listen(socketPath), 'listening')])
  async function upgrade(path, extra = {}) {
    const req = request({ socketPath, path, method: 'POST', agent: false,
      headers: { connection: 'Upgrade', upgrade: 'h2c', ...extra } })
    req.end()
    const [response, socket, head] = await once(req, 'upgrade')
    assert.equal(response.statusCode, 101)
    if (head.length) socket.unshift(head)
    return track(socket)
  }
  async function client() {
    const socket = await upgrade('/v1.47/grpc')
    return track(connect('http://localhost', { createConnection: () => socket }))
  }
  return { server, backend, root, client, upgrade, track, inspectCalls }
}

function rpc(client, path, body, extra = {}) {
  const stream = client.request({ ':method': 'POST', ':path': path, 'content-type': 'application/grpc', te: 'trailers', ...extra })
  const headers = {}
  for (const event of ['response', 'trailers']) stream.on(event, values => Object.assign(headers, values))
  stream.end(body)
  return Array.fromAsync(messages(stream)).then(result => ({ result, headers }))
}

function success(stream, body) {
  stream.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true })
  stream.on('wantTrailers', () => stream.sendTrailers({ 'grpc-status': '0' }))
  stream.end(frame(body))
}

test('driver probes never exec and a missing, stopped or unrelated builder fails safely', { timeout: 5000 }, async t => {
  const cases = [[], [{ ...builder, status: { state: 'stopped' } }], [{ status: { state: 'running' } }]]
  const { server, upgrade, client, inspectCalls } = await fixture(t, async () => cases.shift())
  const connection = once(server, 'connection')
  const probe = await upgrade('/grpc')
  const [incoming] = await connection
  const closed = once(incoming, 'close')
  probe.end()
  await closed
  assert.deepEqual(inspectCalls, [])
  for (const message of [/builder start/, /builder start/, /Apple-managed/]) {
    const { headers } = await rpc(await client(), `${control}ListWorkers`, frame(Buffer.alloc(0)))
    assert.equal(headers['grpc-status'], '13')
    assert.match(decodeURIComponent(headers['grpc-message']), message)
  }
  assert.deepEqual(inspectCalls, Array(3).fill(['inspect', 'buildkit']))
})

test('Buildx session forwards context, streams only the selected OCI export and propagates import errors', { timeout: 15000 }, async t => {
  const { backend, client, upgrade, track, root } = await fixture(t)
  const session = once(backend, 'stream')
  const socket = await upgrade('/session', { 'x-docker-expose-session-uuid': 'demo',
    'x-docker-expose-session-grpc-method': [sync, '/grpc.health.v1.Health/Check'] })
  const buildx = track(performServerHandshake(socket))
  const [rpcStream, metadata, , raw] = await session
  assert.equal(metadata[':path'], `${control}Session`)
  assert.ok(raw.includes(sync) && raw.includes(send) && raw.includes('/grpc.health.v1.Health/Check'))
  rpcStream.respond({ ':status': 200, 'content-type': 'application/grpc' })
  const channel = sessionSocket(rpcStream)
  const reverse = track(connect('http://localhost', { createConnection: () => channel }))
  for (const peer of [reverse, channel]) peer.on('error', error => {
    assert.ok(['ABORT_ERR', 'ERR_STREAM_PREMATURE_CLOSE'].includes(error.code), error.message)
  })
  const main = await client()
  const incoming = once(backend, 'stream')
  const solve = rpc(main, `${control}Solve`, frame(concat(field(5, 'demo'), output('local'), output('moby', pair('name', 'test:tag')))))
  const [controlStream] = await incoming
  const [body] = await Array.fromAsync(messages(controlStream))
  assert.deepEqual(exporters(body), ['local', 'oci'])
  for (const path of [sync, send]) {
    const forwarded = once(buildx, 'stream')
    const response = rpc(reverse, path, frame(field(1, 'request')), { 'buildkit-attachable-exporter-id': '0' })
    const [stream, headers] = await forwarded
    assert.equal(headers[':path'], path)
    assert.deepEqual(await Array.fromAsync(messages(stream)), [field(1, 'request')])
    success(stream, field(1, 'answer'))
    assert.deepEqual((await response).result, [field(1, 'answer')])
  }
  // fsutil.Receive keeps sending open until it gets EOF. grpc-go then resets
  // the unused request half after sending its final packet and OK trailers.
  const forwarded = once(buildx, 'stream')
  const diff = reverse.request({ ':method': 'POST', ':path': sync, 'content-type': 'application/grpc', te: 'trailers' })
  const fin = Buffer.from([8, 3])
  diff.write(frame(fin))
  const [context] = await forwarded
  const trailers = once(diff, 'trailers')
  const packets = Array.fromAsync(messages(diff))
  context.resume()
  success(context, fin)
  context.once('wantTrailers', () => setImmediate(() => context.close(0)))
  const [[status], response] = await Promise.all([trailers, packets])
  assert.equal(status['grpc-status'], '0')
  assert.deepEqual(response, [fin])
  diff.end()
  const id = { 'buildkit-attachable-exporter-id': '1' }
  const chunks = Array.from({ length: 24 }, (_, index) => Buffer.alloc(32768, index))
  const archive = Buffer.concat(chunks.map(chunk => frame(field(1, chunk))))
  const imported = await rpc(reverse, send, archive, id)
  assert.equal(imported.headers['grpc-status'], '0')
  assert.deepEqual(await readFile(join(root, 'loaded')), Buffer.concat(chunks))
  await writeFile(join(root, 'fail'), '')
  const failed = await rpc(reverse, send, frame(field(1, 'invalid')), id)
  assert.equal(failed.headers['grpc-status'], '13')
  assert.match(decodeURIComponent(failed.headers['grpc-message']), /invalid image/)
  const disconnected = Promise.all([once(rpcStream.session, 'close'), once(controlStream.session, 'close')])
  success(controlStream, field(1, pair('containerimage.digest', 'demo')))
  assert.equal((await solve).headers['grpc-status'], '0')
  buildx.destroy()
  main.destroy()
  await disconnected
})
