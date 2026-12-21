// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, unlink } from 'node:fs/promises'
import { isIP } from 'node:net'
import { dirname, join } from 'node:path'
import { suffix } from './create.mjs'

// vmnet's gateway can use a different resolver than container's own DNS.
// Generate guest hosts entries from active attachments on the same networks.
// These files are mounts, not an inventory. Leave user-supplied hosts alone.
export function guestHosts(root, run) {
  const dir = join(root, 'guest-hosts')
  let pending = Promise.resolve()
  const valid = file => file && dirname(file) === dir && /\/[0-9a-f-]{36}\.hosts$/.test(file)
  function fileFor(row) {
    return row.configuration.mounts?.find(m => m.destination === '/etc/hosts' && valid(m.source))?.source
  }
  async function refresh() {
    const rows = await run(['list', '--all', '--format', 'json'], true)
    const records = new Map()
    for (const row of rows) {
      if (row.status.state !== 'running') continue
      for (const active of row.status.networks ?? []) {
        const name = active.network
        const ip = active.ipv4Address?.split('/')[0]
        if (!ip || !isIP(ip)) continue
        const net = row.configuration.networks.find(n => n.network === name)
        const domain = `.${suffix(name)}`
        const names = new Set([row.id])
        for (const alias of net?.options?.aliases ?? []) {
          if (alias.endsWith(domain)) { names.add(alias.slice(0, -domain.length)); names.add(alias) }
        }
        if (!records.has(name)) records.set(name, [])
        records.get(name).push(`${ip} ${[...names].filter(x => /^[\w.-]+$/.test(x)).join(' ')}\n`)
      }
    }
    for (const row of rows) {
      const file = fileFor(row)
      if (!file) continue
      const hosts = '127.0.0.1 localhost\n::1 localhost ip6-localhost\n' + row.configuration.networks.flatMap(n => records.get(n.network) ?? []).join('')
      // Keep the inode mounted by VirtioFS across changes to the other services.
      const handle = await open(file, constants.O_RDWR | constants.O_NOFOLLOW).catch(e => { if (e.code !== 'ENOENT') throw e })
      if (!handle) continue
      try {
        const stat = await handle.stat()
        if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid()) throw new Error('Invalid guest hosts file')
        if (await handle.readFile('utf8') !== hosts) {
          await handle.write(hosts, 0)
          await handle.truncate(Buffer.byteLength(hosts))
        }
      } finally { await handle.close() }
    }
  }
  return {
    async prepare(args, input) {
      const endpoints = Object.keys(input.NetworkingConfig?.EndpointsConfig ?? {})
      if (!endpoints.some(n => !['none', 'default', 'bridge'].includes(n)) || args.some(arg => /:\/etc\/hosts(?::|$)/.test(arg))) return
      await mkdir(dir, { mode: 0o700, recursive: true })
      const stat = await lstat(dir)
      if (!stat.isDirectory() || stat.mode & 0o077 || stat.uid !== process.getuid()) throw new Error('Invalid guest hosts directory')
      const file = join(dir, `${randomUUID()}.hosts`)
      const handle = await open(file, 'wx', 0o600)
      await handle.close()
      args.splice(1, 0, '--volume', `${file}:/etc/hosts:ro`)
      return file
    },
    fileFor,
    async remove(file) { if (valid(file)) await unlink(file).catch(e => { if (e.code !== 'ENOENT') throw e }) },
    refresh() {
      pending = pending.catch(() => {}).then(refresh)
      return pending
    },
  }
}
