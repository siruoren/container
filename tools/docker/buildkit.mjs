// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { connect, constants, performServerHandshake } from 'node:http2'
import { Duplex } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { byteStream, frame, messages, rewriteSolve, sessionSocket } from './buildkit-wire.mjs'

const control = '/moby.buildkit.v1.Control/'
const fileSend = '/moby.filesync.v1.FileSend/DiffCopy'
const methods = 'x-docker-expose-session-grpc-method'
const sessionID = 'x-docker-expose-session-uuid'
const grpc = { ':status': 200, 'content-type': 'application/grpc' }
const activeLoads = new WeakMap()

// The Apple builder shim on vsock 8088 speaks its own protocol. Use the
// BuildKit client's binary transport to the daemon inside the same guest.
async function dialBuilder({ run, cli, fail }) {
  const [builder] = await run(['inspect', 'buildkit'], true).catch(error => {
    if (error.status === 404) return []
    throw error
  })
  if (builder && (builder.configuration?.labels?.['com.apple.container.resource.role'] !== 'builder' ||
    builder.configuration?.initProcess?.executable !== '/usr/local/bin/container-builder-shim')) {
    fail(409, 'Container buildkit is not the Apple-managed builder')
  }
  // Builder.start can stop and replace a guest if configuration changed.
  if (builder?.status?.state !== 'running') fail(503, 'Start the native builder with `container builder start` before using Buildx')
  const child = spawn(cli, ['exec', '-i', 'buildkit', '/usr/bin/buildctl', 'dial-stdio'], { stdio: ['pipe', 'pipe', 'pipe'] })
  const socket = Duplex.from({ readable: child.stdout, writable: child.stdin })
  child.stderr.resume()
  child.on('error', error => socket.destroy(error))
  child.on('close', () => socket.destroy())
  socket.on('close', () => child.stdin.end())
  return socket
}

async function loadArchive(cli, source) {
  // The native loader accepts OCI on stdin. Wait for unpacking before letting
  // the FileSend RPC succeed so a failed import fails the Buildx solve too.
  const child = spawn(cli, ['image', 'load'], { stdio: ['pipe', 'ignore', 'pipe'] })
  let details = ''
  child.stderr.on('data', chunk => { details = (details + chunk).slice(-2048) })
  const [[code]] = await Promise.all([once(child, 'close'), pipeline(source, child.stdin)])
  if (code !== 0) throw new Error(details.trim() || `Native image load failed (${code})`)
}

function rpcError(stream, error) {
  if (stream.destroyed || stream.closed) return
  if (stream.headersSent) return stream.close(constants.NGHTTP2_INTERNAL_ERROR)
  stream.respond({ ...grpc, 'grpc-status': '13', 'grpc-message': encodeURIComponent(error.message.slice(0, 2048)) }, { endStream: true })
}

// Node coalesces duplicate HTTP/2 headers. BuildKit needs individual metadata
// values for repeated session methods, include/exclude patterns, etc.
function metadata(raw) {
  const result = Object.create(null)
  for (let i = 0; i < raw.length; i += 2) {
    const key = raw[i].toLowerCase()
    if (key in result) result[key] = [result[key], raw[i + 1]].flat()
    else result[key] = raw[i + 1]
  }
  return result
}

async function proxy(stream, raw, target, loads, session, cli) {
  const headers = metadata(raw)
  const path = headers[':path']
  const index = Number(headers['buildkit-attachable-exporter-id'] ?? 0)
  if (session && path === fileSend && loads.get(session)?.has(index)) {
    await loadArchive(cli, byteStream(stream))
    if (!stream.destroyed && !stream.closed) {
      stream.respond(grpc, { waitForTrailers: true })
      stream.once('wantTrailers', () => stream.sendTrailers({ 'grpc-status': '0' }))
      stream.end()
    }
    return
  }
  let solve
  if (!session && path === `${control}Solve`) {
    for await (const body of messages(stream)) {
      if (solve) throw new Error('BuildKit Solve requires a single request')
      solve = rewriteSolve(body)
    }
    if (!solve) throw new Error('Missing BuildKit Solve request')
    if (solve.loads.size) {
      if (loads.has(solve.session)) throw new Error('Concurrent image exports on the same BuildKit session')
      loads.set(solve.session, solve.loads)
      stream.once('close', () => loads.delete(solve.session))
    }
  }
  if (stream.destroyed || stream.closed) return
  const request = target.request(headers, { endStream: false })
  stream.once('close', () => request.close(constants.NGHTTP2_CANCEL))
  request.on('error', error => rpcError(stream, error))
  // grpc-go may reset the unused request half after sending a complete
  // response. Preserve those trailers so FileSync can finish its last packet.
  request.on('aborted', () => {
    if (!trailers && !request.readableEnded) stream.close(constants.NGHTTP2_CANCEL)
  })
  let trailers
  request.on('trailers', (_, flags, raw) => { trailers = metadata(raw) })
  request.on('response', (_, flags, raw) => {
    if (stream.destroyed || stream.closed) return
    const headers = metadata(raw)
    if (flags & constants.NGHTTP2_FLAG_END_STREAM) return stream.respond(headers, { endStream: true })
    stream.respond(headers, { waitForTrailers: true })
    stream.once('wantTrailers', () => stream.sendTrailers(trailers ?? {}))
    request.pipe(stream)
  })
  if (solve) request.end(frame(solve.data))
  else stream.pipe(request)
}

async function bridge(ctx, loads) {
  const { req, socket, head, path, cli } = ctx
  const peers = []
  function close() {
    for (const peer of peers) if (!peer.destroyed) peer.destroy()
  }
  function watch(peer) {
    peers.push(peer)
    return peer.on('error', close).on('close', close)
  }
  async function open() {
    const transport = watch(await dialBuilder(ctx))
    if (socket.destroyed) {
      transport.destroy()
      throw new Error('Buildx disconnected')
    }
    return watch(connect('http://buildkit', { createConnection: () => transport }))
  }
  // HTTP/1 upgrade sockets allow half-open peers. Buildx closes its write
  // side at the end of probes and sessions, so release the matching exec too.
  socket.allowHalfOpen = false
  watch(socket).once('end', close)
  let target, channel = socket, session
  if (path === '/session') {
    // Docker hijacks a separate HTTP/1 connection. Standalone BuildKit dials
    // back over Control.Session instead, with the client acting as gRPC server.
    const backend = await open()
    const meta = Object.create(null)
    for (const [name, values] of Object.entries(req.headersDistinct)) {
      if (name.startsWith('x-docker-expose-session-') || name.startsWith('x-buildkit-session-')) meta[name] = values
    }
    session = req.headers[sessionID]
    meta[methods] = [...new Set([...(meta[methods] ?? []), fileSend])]
    const rpc = backend.request({ ...meta, ':method': 'POST', ':path': `${control}Session`, 'content-type': 'application/grpc', te: 'trailers' })
    channel = watch(sessionSocket(rpc))
  }
  socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: h2c\r\n\r\n')
  if (head?.length) socket.unshift(head)
  if (session) target = watch(connect('http://localhost', { createConnection: () => socket }))
  const server = watch(performServerHandshake(channel))
  server.on('stream', (stream, _, flags, raw) => {
    stream.on('error', () => stream.destroy())
    // Buildx checks driver support by upgrading /grpc and closing immediately.
    // Open one native connection on the first real RPC and multiplex the rest.
    target ??= open()
    Promise.resolve(target).then(peer => proxy(stream, raw, peer, loads, session, cli)).catch(error => rpcError(stream, error))
  })
}

export async function buildkitRoute(ctx) {
  const { path, method, req, socket, run, fail } = ctx
  if (method !== 'POST' || !['/grpc', '/session'].includes(path)) return false
  if (!socket || req.headers.upgrade?.toLowerCase() !== 'h2c') fail(400, 'BuildKit requires an h2c upgrade')
  if (path === '/session' && !req.headers[sessionID]) fail(400, 'BuildKit session ID is required')
  if (!activeLoads.has(run)) activeLoads.set(run, new Map())
  await bridge(ctx, activeLoads.get(run))
  return true
}
