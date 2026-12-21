// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { getServers } from 'node:dns'
import { stat } from 'node:fs/promises'
import { createServer, connect, isIPv4 } from 'node:net'
import { serve } from './ports.mjs'

// These addresses are resolved inside the dedicated engine only. Other questions
// go to the first IPv4 host resolver, falling back to the vmnet gateway.
export function hostAnswer(packet, gateway) {
  if (packet.length < 17 || packet.readUInt16BE(4) !== 1 || packet[2] & 128) return
  let offset = 12
  const labels = []
  while (offset < packet.length && packet[offset]) {
    const size = packet[offset++]
    if (size > 63 || offset + size >= packet.length) return
    labels.push(packet.toString('utf8', offset, offset + size).toLowerCase())
    offset += size
  }
  if (offset + 5 > packet.length || !['host.docker.internal', 'gateway.docker.internal'].includes(labels.join('.'))) return
  const reply = Buffer.from(packet.subarray(0, offset + 5))
  reply.writeUInt16BE(0x8180, 2)
  reply.fill(0, 6, 12)
  if (packet.readUInt16BE(offset + 1) !== 1 || packet.readUInt16BE(offset + 3) !== 1) return reply
  reply.writeUInt16BE(1, 6)
  return Buffer.concat([reply, Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 30, 0, 4, ...gateway.split('.').map(Number)])])
}

function dnsServer(guest, gateway) {
  const server = createSocket('udp4')
  const pending = new Set()
  const resolver = getServers().find(isIPv4) || gateway
  let closing = false
  server.on('close', () => {
    closing = true
    for (const socket of pending) socket.close()
    pending.clear()
  })
  server.on('message', (query, peer) => {
    if (closing || peer.address !== guest || query.length < 12 || query.length > 4096 || pending.size >= 256) return
    const send = bytes => server.send(bytes, peer.port, guest, () => {})
    const reply = hostAnswer(query, gateway)
    if (reply) return send(reply)
    const socket = createSocket('udp4')
    pending.add(socket)
    const timer = setTimeout(close, 3500)
    function close() {
      if (!pending.delete(socket)) return
      clearTimeout(timer)
      socket.close()
    }
    socket.on('error', close)
    socket.on('message', answer => {
      if (answer.length < 12 || answer.readUInt16BE() !== query.readUInt16BE()) return
      send(answer)
      close()
    })
    socket.connect(53, resolver, () => socket.send(query))
  })
  return server
}

function loopbackProxy(guest, port) {
  return createServer(client => {
    if (client.remoteAddress !== guest) return client.destroy()
    const upstream = connect(port, '127.0.0.1')
    const close = () => { client.destroy(); upstream.destroy() }
    client.on('error', close)
    upstream.on('error', close)
    client.on('close', close)
    upstream.on('close', close)
    client.pipe(upstream).pipe(client)
  })
}

// Only start a supervisor in a detached process, never when this file is imported.
export async function supervise({ root, engine, socketPath, gateway, guest, proxyPort }) {
  const control = createServer(socket => {
    socket.write(JSON.stringify({ engine, guest, gateway, proxyPort }) + '\n')
    socket.once('data', data => { if (data.toString() === 'stop') shutdown() })
    socket.on('error', () => {})
  })
  const controller = new AbortController()
  const listeners = [control]
  function shutdown() {
    if (controller.signal.aborted) return
    controller.abort()
    for (const server of listeners) server.close()
    setTimeout(() => process.exit(0), 4000).unref()
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
  const dns = dnsServer(guest, gateway)
  dns.bind(15353, gateway)
  await once(dns, 'listening')
  listeners.push(dns)
  if (proxyPort) {
    const proxy = loopbackProxy(guest, proxyPort)
    proxy.listen(16152, gateway)
    await once(proxy, 'listening')
    listeners.push(proxy)
  }
  control.listen(`${root}/network.sock`)
  await once(control, 'listening')
  const monitor = setInterval(async () => {
    if (!(await stat(socketPath).catch(() => null))?.isSocket()) shutdown()
  }, 3000)
  try {
    await serve({ socketPath, engine, guest, signal: controller.signal })
  } finally {
    clearInterval(monitor)
    shutdown()
  }
}
