// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
// BuildKit api/services/control/control.proto and session/filesync/filesync.proto.
// Only SolveRequest and the two BytesMessage streams need decoding. Keep unrelated
// protobuf fields byte-for-byte so newer clients can send new options.
import { Duplex, Readable, Transform } from 'node:stream'

function varint(n) {
  const bytes = []
  while (n >= 128) {
    bytes.push((n & 127) | 128)
    n >>>= 7
  }
  return Buffer.from([...bytes, n])
}

export function field(id, value) {
  const data = Buffer.isBuffer(value) ? value : Buffer.from(value)
  return Buffer.concat([varint(id * 8 + 2), varint(data.length), data])
}

export function fields(data) {
  let offset = 0
  const readVarint = () => {
    let value = 0
    for (let shift = 0; shift < 70 && offset < data.length; shift += 7) {
      const byte = data[offset++]
      value += (byte & 127) * 2 ** shift
      if (!(byte & 128)) return value
    }
    throw new Error('Invalid BuildKit protobuf varint')
  }
  const result = []
  while (offset < data.length) {
    const start = offset
    const tag = readVarint()
    if (tag < 8 || tag > 0xffffffff || result.length >= 65536) throw new Error('Invalid BuildKit protobuf field')
    let value
    switch (tag & 7) {
      case 0: readVarint(); break
      case 1: offset += 8; break
      case 2: {
        const size = readVarint()
        value = data.subarray(offset, offset + size)
        offset += size
        break
      }
      case 5: offset += 4; break
      default: throw new Error('Unsupported BuildKit protobuf field type')
    }
    if (offset > data.length) throw new Error('Truncated BuildKit protobuf field')
    result.push({ id: tag >>> 3, value, raw: data.subarray(start, offset) })
  }
  return result
}

const text = (list, id) => list.findLast(f => f.id === id)?.value?.toString()

// Buildx's docker driver uses the daemon-only "moby" exporter for --load
// and implicit loads. The native OCI worker sends tar output via FileSend.
export function rewriteSolve(data) {
  const request = fields(data)
  const session = text(request, 5)
  const exports = request.filter(f => f.id === 13).map(f => fields(f.value))
  // Older clients use fields 3/4, current ones also send the first exporter there.
  if (!exports.length && text(request, 3) === 'moby') {
    exports.push([{ id: 1, value: 'moby' }, ...request.filter(f => f.id === 4).map(f => ({ id: 2, value: f.value, raw: field(2, f.value) }))])
  }
  const loads = new Set()
  if (!exports.some(exp => text(exp, 1) === 'moby')) return { data, loads, session }
  const parts = request.filter(f => ![3, 4, 13].includes(f.id)).map(f => f.raw)
  for (const [index, exp] of exports.entries()) {
    if (text(exp, 1) !== 'moby') {
      parts.push(field(13, Buffer.concat(exp.map(f => f.raw))))
      continue
    }
    const attrs = new Map()
    for (const attr of exp.filter(f => f.id === 2)) {
      const entry = fields(attr.value)
      attrs.set(text(entry, 1), text(entry, 2) ?? '')
    }
    const push = attrs.has('push') && !/^(false|0|f)$/i.test(attrs.get('push'))
    if (!push) {
      if (!session) throw new Error('BuildKit image load requires a session')
      loads.add(index)
    }
    const options = exp.filter(f => f.id !== 1).map(f => f.raw)
    parts.push(field(13, Buffer.concat([field(1, push ? 'image' : 'oci'), ...options])))
  }
  return { session, loads, data: Buffer.concat(parts) }
}

export function frame(message) {
  const header = Buffer.alloc(5)
  header.writeUInt32BE(message.length, 1)
  return Buffer.concat([header, message])
}

// HTTP/2 DATA boundaries are independent of the five-byte gRPC envelope.
export async function * messages(source, maxSize = 16 * 1024 * 1024) {
  const header = Buffer.alloc(5)
  let pos = 0, body
  for await (const chunk of source) {
    let offset = 0
    while (offset < chunk.length) {
      if (!body) {
        const n = chunk.copy(header, pos, offset)
        pos += n
        offset += n
        if (pos < 5) continue
        const size = header.readUInt32BE(1)
        if (header[0] || size > maxSize) throw new Error('Compressed or oversized BuildKit gRPC message')
        body = Buffer.allocUnsafe(size)
        pos = 0
      }
      const n = chunk.copy(body, pos, offset)
      offset += n
      pos += n
      if (pos === body.length) {
        yield body
        body = undefined
        pos = 0
      }
    }
  }
  if (body || pos) throw new Error('Truncated BuildKit gRPC message')
}

export async function * byteStream(source) {
  for await (const message of messages(source, 4 * 1024 * 1024)) {
    const data = fields(message).find(f => f.id === 1)?.value
    if (data?.length) yield data
  }
}

// Control.Session carries a reverse HTTP/2 connection in both directions.
export function sessionSocket(stream) {
  const writer = new Transform({
    transform(chunk, _, done) {
      for (let i = 0; i < chunk.length; i += 32768) this.push(frame(field(1, chunk.subarray(i, i + 32768))))
      done()
    }
  })
  writer.pipe(stream)
  const socket = Duplex.from({ readable: Readable.from(byteStream(stream), { objectMode: false }), writable: writer })
  stream.on('error', error => socket.destroy(error))
  stream.on('close', () => socket.destroy())
  socket.on('close', () => stream.close())
  return socket
}
