// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto'
import { isIP } from 'node:net'

const networkName = /^[a-z0-9](?:[a-z0-9._-]{0,61}[a-z0-9])?$/
const volumeName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/
const role = 'com.apple.container.resource.role'
const anonymous = 'com.apple.container.resource.anonymous'
const builtin = network => network.Labels[role] === 'builtin' || network.Name === 'default'
const containers = run => run(['list', '--all', '--format', 'json'], true)

// The native ID is the name, including for Compose's <project>_default network.
function networkInfo({ id, configuration: config, status }) {
  const ipv4 = status?.ipv4Subnet ?? config.ipv4Subnet
  const ipv6 = status?.ipv6Subnet ?? config.ipv6Subnet
  const subnets = []
  if (ipv4) subnets.push({ Subnet: ipv4, Gateway: status?.ipv4Gateway })
  if (ipv6) subnets.push({ Subnet: ipv6 })
  return {
    Name: config.name ?? id, Id: id ?? config.name, Created: config.creationDate, Scope: 'local', Driver: 'bridge',
    EnableIPv4: !!ipv4, EnableIPv6: !!ipv6, IPAM: { Driver: 'default', Options: {}, Config: subnets },
    Internal: config.mode === 'hostOnly', Attachable: false, Ingress: false, ConfigOnly: false,
    ConfigFrom: { Network: '' }, Containers: {}, Labels: config.labels ?? {}, Options: config.options ?? {},
  }
}

function volumeInfo({ id, configuration: config }) {
  return {
    Name: config.name ?? id, Driver: config.driver, CreatedAt: config.creationDate, Mountpoint: config.source,
    Scope: 'local', Labels: config.labels ?? {}, Options: config.options ?? {},
  }
}

export async function listNetworks(run) {
  return (await run(['network', 'list', '--format', 'json'], true)).map(networkInfo)
}

export async function listVolumes(run) {
  return (await run(['volume', 'list', '--format', 'json'], true)).map(volumeInfo)
}

async function networkMembers(run, name) {
  const members = []
  for (const { id, configuration, status } of await containers(run)) {
    const attached = status?.networks?.find(n => n.network === name)
    // Even a stopped container reserves its configured network until removal.
    if (!attached && !configuration.networks?.some(n => n.network === name)) continue
    members.push([id, { Name: id, MacAddress: attached?.macAddress ?? '', IPv4Address: attached?.ipv4Address ?? '',
      IPv6Address: attached?.ipv6Address ?? '' }])
  }
  return Object.fromEntries(members)
}

function hasLabel(labels, filter) {
  const index = filter.indexOf('=')
  if (index < 0) return Object.hasOwn(labels, filter)
  return labels[filter.slice(0, index)] === filter.slice(index + 1)
}

function matchesName(name, value) {
  const start = value.startsWith('^')
  const end = value.endsWith('$')
  const text = value.replace(/^\^|\$$/g, '')
  if (start && end) return name === text
  return start ? name.startsWith(text) : end ? name.endsWith(text) : name.includes(text)
}

async function filterList(ctx, network, items) {
  for (const [key, entries] of Object.entries(ctx.filters ?? {})) {
    const values = Array.isArray(entries) ? entries : Object.keys(entries).filter(k => entries[k])
    if (!values.length) continue
    if (key === 'label') items = items.filter(r => values.every(value => hasLabel(r.Labels, value)))
    else if (key === 'name') items = items.filter(r => values.some(value => matchesName(r.Name, value)))
    else if (key === 'driver') items = items.filter(r => values.includes(r.Driver))
    else if (network && key === 'scope') items = items.filter(r => values.includes(r.Scope))
    else if (network && key === 'id') items = items.filter(r => values.some(value => r.Id.startsWith(value)))
    else if (network && key === 'type') items = items.filter(r => values.includes(builtin(r) ? 'builtin' : 'custom'))
    else if (!network && key === 'dangling') {
      if (values.length !== 1 || !/^(true|false|1|0)$/.test(values[0])) ctx.fail(400, 'Invalid dangling filter')
      const dangling = ['true', '1'].includes(values[0])
      const used = new Set((await containers(ctx.run)).flatMap(c => c.configuration.mounts?.map(m => m.type?.volume?.name) ?? []))
      items = items.filter(r => used.has(r.Name) !== dangling)
    } else ctx.fail(400, `Invalid filter '${key}'`)
  }
  return items
}

function addOptions(ctx, args, flag, entries, allowed) {
  if (entries == null) return
  if (typeof entries !== 'object' || Array.isArray(entries)) ctx.fail(400, `Invalid ${flag} map`)
  for (const [key, value] of Object.entries(entries)) {
    if (!key || /^-|[=\0]/.test(key) || typeof value !== 'string' || value.includes('\0')) ctx.fail(400, `Invalid ${flag}`)
    if (allowed && !allowed.includes(key)) ctx.fail(400, `Unsupported ${flag} ${key}`)
    args.push(flag, `${key}=${value}`)
  }
}

function addIPAM(ctx, args, ipam) {
  if (ipam == null) return
  if (typeof ipam !== 'object' || Array.isArray(ipam) || !Array.isArray(ipam.Config ?? [])) ctx.fail(400, 'Invalid IPAM configuration')
  if ((ipam.Driver && ipam.Driver !== 'default') || Object.keys(ipam.Options ?? {}).length) ctx.fail(400, 'Only default IPAM is supported')
  const families = new Set()
  for (const pool of ipam.Config ?? []) {
    if (!pool || typeof pool !== 'object' || Array.isArray(pool)) ctx.fail(400, 'Invalid IPAM pool')
    if (pool.Gateway || pool.IPRange || Object.keys(pool.AuxiliaryAddresses ?? {}).length) {
      ctx.fail(400, 'Apple container assigns gateways and address ranges automatically')
    }
    if (!pool.Subnet) continue
    const match = typeof pool.Subnet === 'string' && pool.Subnet.match(/^([^/]+)\/(\d{1,3})$/)
    const family = match && isIP(match[1])
    if (!family || Number(match[2]) > (family === 4 ? 32 : 128)) ctx.fail(400, 'Invalid subnet')
    if (families.has(family)) ctx.fail(400, `Only one IPv${family} subnet is supported`)
    families.add(family)
    args.push(family === 4 ? '--subnet' : '--subnet-v6', pool.Subnet)
  }
}

async function createNetwork(ctx, spec) {
  if (typeof spec.Name !== 'string' || !networkName.test(spec.Name) || spec.Name === 'none') ctx.fail(400, 'Invalid Apple container network name')
  if (spec.Driver && spec.Driver !== 'bridge') ctx.fail(400, 'Only the bridge network driver is supported')
  if ((spec.Scope && spec.Scope !== 'local') || spec.Ingress || spec.ConfigOnly || spec.ConfigFrom?.Network || spec.EnableIPv4 === false) {
    ctx.fail(400, 'Apple container requires a local IPv4 network')
  }
  if (spec.Labels?.[role] === 'builtin') ctx.fail(400, 'The builtin network role is reserved')
  const args = ['network', 'create']
  if (spec.Internal) args.push('--internal')
  addIPAM(ctx, args, spec.IPAM)
  addOptions(ctx, args, '--label', spec.Labels)
  addOptions(ctx, args, '--option', spec.Options, ['variant'])
  try {
    await ctx.run([...args, spec.Name])
  } catch (error) {
    if (/already exists|pending operation|overlaps an existing network/i.test(error.message)) ctx.fail(409, error.message)
    throw error
  }
  ctx.send(201, { Id: spec.Name, Warning: '' })
}

async function createVolume(ctx, spec) {
  if (spec.Driver && spec.Driver !== 'local') ctx.fail(400, 'Only the local volume driver is supported')
  if (spec.ClusterVolumeSpec) ctx.fail(400, 'Cluster volumes are not supported')
  const name = spec.Name == null || spec.Name === '' ? randomUUID() : spec.Name
  if (typeof name !== 'string' || !volumeName.test(name)) ctx.fail(400, 'Invalid Apple container volume name')
  const args = ['volume', 'create']
  addOptions(ctx, args, '--label', spec.Labels)
  if (!spec.Name) args.push('--label', `${anonymous}=`)
  addOptions(ctx, args, '--opt', spec.DriverOpts, ['size', 'journal'])
  try {
    await ctx.run([...args, name])
  } catch (error) {
    // Docker returns the original volume unchanged on repeated create calls.
    if (!/already exists/i.test(error.message)) throw error
  }
  const [volume] = await ctx.run(['volume', 'inspect', name], true)
  ctx.send(201, volumeInfo(volume))
}

async function remove(ctx, kind, name) {
  try {
    await ctx.run([kind, 'delete', name])
  } catch (error) {
    // The CLI distinguishes a missing name from a failed atomic in-use check.
    if (/failed to delete one or more|not found/i.test(error.message)) {
      if (kind !== 'volume' || !['1', 'true'].includes(ctx.query.get('force'))) ctx.fail(404, `No such ${kind}: ${name}`)
    } else if (/delete failed for one or more|in use|referring containers|builtin network/i.test(error.message)) {
      ctx.fail(409, error.message)
    } else throw error
  }
  ctx.send(204)
}

export async function resourceRoute(ctx) {
  const { method, path, run, send, fail } = ctx
  const match = path.match(/^\/(network|volume)s(?:\/([^/]+))?$/)
  if (!match) return false
  const [, kind, name] = match
  const network = kind === 'network'
  if (method === 'GET' && !name) {
    const items = await filterList(ctx, network, await (network ? listNetworks(run) : listVolumes(run)))
    send(200, network ? items : { Volumes: items, Warnings: [] })
  } else if (method === 'POST' && name === 'create') {
    const spec = await ctx.body()
    if (network) await createNetwork(ctx, spec)
    else await createVolume(ctx, spec)
  } else if (name && (method === 'GET' || method === 'DELETE')) {
    // A name is a positional CLI argument. In particular, never pass --all.
    if (!(network ? networkName : volumeName).test(name)) fail(400, `Invalid ${kind} name`)
    if (method === 'DELETE') {
      if (network && name === 'default') fail(409, 'Cannot delete the builtin network')
      await remove(ctx, kind, name)
    } else {
      const [item] = await run([kind, 'inspect', name], true)
      if (!item) fail(404, `No such ${kind}: ${name}`)
      if (network) send(200, { ...networkInfo(item), Containers: await networkMembers(run, name) })
      else send(200, volumeInfo(item))
    }
  } else return false
  return true
}
