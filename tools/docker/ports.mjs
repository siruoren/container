// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { randomInt } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { get } from 'node:http'
import { createConnection, createServer, isIP, isIPv4, isIPv6 } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { guestRelay } from './ports-guest.mjs'

async function containers(socketPath, signal) {
  const request = get({ socketPath, path: '/containers/json', agent: false,
    signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) })
  const response = await new Promise((resolve, reject) => {
    request.once('response', resolve)
    // A timeout can also emit a request error after the response headers.
    request.on('error', reject)
  })
  if (response.statusCode !== 200) {
    response.destroy()
    throw new Error(`Docker /containers/json returned HTTP ${response.statusCode}`)
  }
  response.setEncoding('utf8')
  let body = ''
  for await (const chunk of response) body += chunk
  const rows = JSON.parse(body)
  if (!Array.isArray(rows)) throw new Error('Invalid Docker /containers/json response')
  return rows
}

// Keep both families when Docker advertises both. They may refer to different
// services at the same public port. Only identical publications share a target.
export function publishedPorts(rows, guest, bind) {
  const ports = new Map()
  const direct = new Set()
  for (const row of rows) {
    if (!Array.isArray(row?.Ports)) continue
    for (const item of row.Ports) {
      const { IP: ip = '', PublicPort: port, Type: protocol, PrivatePort: internal } = item || {}
      if (!Number.isInteger(port) || port < 1 || port > 65535) continue
      if (protocol !== 'tcp' && protocol !== 'udp') continue
      const wildcard = ip === '0.0.0.0' || ip === '::'
      const loopback = (isIPv4(ip) && ip.startsWith('127.')) || ip === '::1'
      if (ip !== '' && !wildcard && !loopback && ip !== guest) continue
      const local = isIPv6(ip) ? '::1' : '127.0.0.1'
      const host = loopback ? ip : wildcard && bind === 'all' ? ip : local
      const key = `${protocol}/${port}/${host}`
      const owner = `${row.Id}/${internal}/${protocol}/${port}`
      const reachable = !ip || ip === guest || (wildcard && isIP(guest) === isIP(ip))
      if (reachable) direct.add(owner)
      const target = loopback ? ip : reachable ? guest : local
      if (!ports.has(key) || loopback) ports.set(key, { key, owner, host, port, protocol, target, wildcard })
    }
  }
  const result = [...ports.values()].sort((a, b) => a.key.localeCompare(b.key))
  const reserved = new Set()
  for (const entry of result) {
    if (entry.wildcard && direct.has(entry.owner)) entry.target = guest
    const endpoint = `${entry.protocol}/${entry.port}`
    if (entry.target === guest) reserved.add(endpoint)
  }
  // An extra relay is needed only if a different service uses the same public
  // port on another guest address (e.g. 127.0.0.1 and ::1).
  for (const entry of result) {
    if (entry.target === guest) continue
    const endpoint = `${entry.protocol}/${entry.port}`
    entry.alternate = reserved.has(endpoint)
    reserved.add(endpoint)
  }
  return result
}

function tcpForward(mapping, guest) {
  const clients = new Set()
  const server = createServer({ allowHalfOpen: true }, client => {
    if (!mapping.ready) return client.destroy()
    const backend = createConnection({ host: guest, port: mapping.destination, allowHalfOpen: true })
    const close = () => {
      clients.delete(close)
      client.destroy()
      backend.destroy()
    }
    clients.add(close)
    client.on('error', close)
    backend.on('error', close)
    // With a graceful half-close the other side may still be flushing data.
    const release = () => {
      if (client.destroyed && backend.destroyed) clients.delete(close)
    }
    client.on('close', release)
    backend.on('close', release)
    client.pipe(backend).pipe(client)
  })
  return {
    server,
    bind: () => server.listen({ host: mapping.host, port: mapping.port, ipv6Only: isIPv6(mapping.host) }),
    close() {
      server.close()
      for (const close of clients) close()
    },
  }
}

function udpForward(mapping, guest) {
  const clients = new Map()
  const server = createSocket({ type: isIPv6(mapping.host) ? 'udp6' : 'udp4', ipv6Only: isIPv6(mapping.host) })
  function session(key, peer) {
    // One connected socket per sender preserves message boundaries, rejects
    // unrelated replies and keeps different clients' responses separate.
    const socket = createSocket(isIPv6(guest) ? 'udp6' : 'udp4')
    const idle = setTimeout(close, 90_000)
    let pending = []
    let closed = false
    function close() {
      if (closed) return
      closed = true
      clients.delete(key)
      clearTimeout(idle)
      socket.close()
    }
    socket.on('error', close)
    socket.on('message', data => {
      if (closed) return
      idle.refresh()
      server.send(data, peer.port, peer.address, error => { if (error) close() })
    })
    socket.connect(mapping.destination, guest, () => {
      if (closed) return
      for (const data of pending) socket.send(data)
      pending = null
    })
    return {
      close,
      send(data) {
        idle.refresh()
        if (!pending) socket.send(data)
        else if (pending.length < 8) pending.push(data)
      },
    }
  }
  server.on('message', (data, peer) => {
    if (!mapping.ready) return
    const key = `${peer.address}/${peer.port}`
    let client = clients.get(key)
    if (!client) {
      if (clients.size >= 256) clients.values().next().value.close()
      client = session(key, peer)
    }
    clients.delete(key)
    clients.set(key, client)
    client.send(data)
  })
  return {
    server,
    bind: () => server.bind(mapping.port, mapping.host),
    close() {
      server.close()
      for (const client of clients.values()) client.close()
    },
  }
}

async function start(mapping, options) {
  const { guest } = options
  const forward = mapping.protocol === 'tcp' ? tcpForward(mapping, guest) : udpForward(mapping, guest)
  const fail = error => {
    mapping.ready = false
    mapping.error = error.message
  }
  let stopRelay
  mapping.close = async () => {
    mapping.ready = false
    forward.close()
    await stopRelay?.()
  }
  forward.server.on('error', fail)
  try {
    forward.bind()
    await once(forward.server, 'listening')
    mapping.destination = mapping.alternate ? randomInt(49152, 65536) : mapping.port
    if (mapping.target !== guest) {
      stopRelay = await guestRelay(options, mapping, mapping.destination, fail)
    }
    mapping.ready = !mapping.error
  } catch (error) {
    fail(error)
    await mapping.close()
    mapping.close = undefined
  }
}

export async function serve({ socketPath, guest, engine, signal, interval = 1000,
  bind = process.env.CONTAINER_DOCKER_BIND, cli = process.env.CONTAINER_CLI || 'container',
  write = console.log, warn = console.error }) {
  const active = new Map()
  let lastSnapshot
  let lastError
  function report() {
    const ports = [...active.values()].sort((a, b) => a.key.localeCompare(b.key))
      .map(({ host, port, protocol, error }) => ({ host, port, protocol, error }))
    const snapshot = JSON.stringify({ ports })
    if (snapshot !== lastSnapshot) write(snapshot)
    lastSnapshot = snapshot
  }
  async function reconcile(next) {
    const wanted = new Map(next.map(entry => [entry.key, entry]))
    const stopped = []
    for (const [key, entry] of active) {
      const replacement = wanted.get(key)
      if (entry.error || entry.owner !== replacement?.owner || entry.target !== replacement?.target ||
          entry.alternate !== replacement?.alternate) {
        active.delete(key)
        stopped.push(entry.close?.())
      }
    }
    await Promise.all(stopped)
    // Bound concurrent CLI launches when a whole Compose project starts.
    const pending = next.filter(entry => !active.has(entry.key))
    const entries = pending.values()
    async function worker() {
      for (const entry of entries) {
        if (signal.aborted) break
        active.set(entry.key, entry)
        await start(entry, { guest, engine, cli, signal })
      }
    }
    await Promise.all(Array.from({ length: Math.min(6, pending.length) }, worker))
    if (!signal.aborted || !active.size) report()
  }
  try {
    while (!signal.aborted) {
      let rows = []
      try {
        rows = await containers(socketPath, signal)
        lastError = undefined
      } catch (error) {
        if (signal.aborted) break
        if (lastError !== error.message) warn(`Docker port polling failed: ${error.message}`)
        lastError = error.message
      }
      // Never leave stale listeners pointing at a port the engine may reuse.
      await reconcile(publishedPorts(rows, guest, bind))
      await delay(interval, undefined, { signal })
    }
  } catch (error) {
    if (!signal.aborted) throw error
  } finally {
    await reconcile([])
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [socketPath, guest, engine] = process.argv.slice(2)
  if (!socketPath || !isIP(guest) || !engine || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(engine)) {
    console.error('Usage: node tools/docker/ports.mjs SOCKET_PATH GUEST_IP ENGINE_CONTAINER')
    process.exitCode = 1
  } else {
    const controller = new AbortController()
    process.on('SIGTERM', () => controller.abort())
    process.on('SIGINT', () => controller.abort())
    await serve({ socketPath, guest, engine, signal: controller.signal })
  }
}
