// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { setTimeout as delay } from 'node:timers/promises'
import { configKey, createArgs, suffix, validName } from './create.mjs'
import { imageInspect } from './images.mjs'
import { attachedExitCode, startAttached } from './streams.mjs'

function metadata(config) {
  try { return JSON.parse(config.labels?.[configKey]) || {} } catch { return {} }
}

function networkSettings(config, status, meta) {
  const Networks = Object.create(null)
  const Ports = Object.create(null)
  for (const port of meta.ExposedPorts ?? []) Ports[port] = null
  for (const pub of config.publishedPorts ?? []) {
    for (let i = 0; i < (pub.count ?? 1); i++) {
      const port = `${pub.containerPort + i}/${pub.proto}`
      ;(Ports[port] ??= []).push({ HostIp: pub.hostAddress, HostPort: String(pub.hostPort + i) })
    }
  }
  for (const { network, options } of config.networks ?? []) {
    const active = status.networks?.find(net => net.network === network)
    const domain = `.${suffix(network)}`
    const [IPAddress, prefix] = (active?.ipv4Address || '').split('/')
    const [GlobalIPv6Address, prefix6] = (active?.ipv6Address || '').split('/')
    Networks[network] = { NetworkID: network, IPAddress, IPPrefixLen: Number(prefix) || 0, GlobalIPv6Address,
      GlobalIPv6PrefixLen: Number(prefix6) || 0, Gateway: active?.ipv4Gateway, MacAddress: active?.macAddress,
      Aliases: (options?.aliases ?? []).map(alias => alias.endsWith(domain) ? alias.slice(0, -domain.length) : alias) }
  }
  const first = Object.values(Networks)[0]
  return { Networks, Ports, IPAddress: first?.IPAddress, Gateway: first?.Gateway }
}

export function dockerContainer({ id, configuration: c, status }, health) {
  const proc = c.initProcess
  const meta = metadata(c)
  const labels = { ...c.labels }
  delete labels[configKey]
  const running = status.state === 'running'
  const state = status.state === 'stopped' ? status.startedDate ? 'exited' : 'created' : status.state
  const network = networkSettings(c, status, meta)
  const mounts = (c.mounts ?? []).map(m => ({ Type: m.type?.volume ? 'volume' : m.type?.tmpfs ? 'tmpfs' : 'bind',
    Name: m.type?.volume?.name, Source: m.source, Destination: m.destination,
    Mode: m.options?.join(','), RW: !m.options?.includes('ro') }))
  const argv = [proc.executable, ...(proc.arguments ?? [])]
  const entry = meta.Entrypoint?.[0] ? meta.Entrypoint : null
  const check = running && meta.Healthcheck ? health?.watch(id, status.startedDate, meta.Healthcheck) : undefined
  return { Id: id, Name: `/${id}`, Image: c.image.descriptor.digest, Created: c.creationDate, Path: proc.executable,
    Args: proc.arguments ?? [], Platform: c.platform?.os, Mounts: mounts, NetworkSettings: network,
    State: { Running: running, Status: state, StartedAt: status.startedDate, ExitCode: status.exitCode ?? (state === 'exited' ? attachedExitCode(id, c.creationDate) : undefined), Health: check },
    Config: { Image: c.image.reference, Entrypoint: entry, Cmd: argv.slice(entry?.length ?? 0), Env: proc.environment ?? [],
      Tty: proc.terminal, OpenStdin: !!meta.OpenStdin, Labels: labels, WorkingDir: proc.workingDirectory, Hostname: id,
      User: proc.user?.raw?.userString ?? (proc.user?.id ? `${proc.user.id.uid}:${proc.user.id.gid}` : ''),
      ExposedPorts: Object.fromEntries(Object.keys(network.Ports).map(key => [key, {}])), Healthcheck: meta.Healthcheck },
    HostConfig: { AutoRemove: !!meta.AutoRemove, ReadonlyRootfs: !!c.readOnly, Init: c.useInit,
      PortBindings: network.Ports, NetworkMode: c.networks?.[0]?.network ?? 'none', Memory: c.resources?.memoryInBytes,
      NanoCpus: c.resources?.cpus * 1e9, CapAdd: c.capAdd, CapDrop: c.capDrop, Dns: c.dns?.nameservers, DnsSearch: c.dns?.searchDomains } }
}

function summary(item) {
  const Ports = Object.entries(item.NetworkSettings.Ports).flatMap(([port, bindings]) => {
    const [number, Type] = port.split('/')
    return (bindings ?? [{}]).map(({ HostIp, HostPort }) => ({ IP: HostIp, PrivatePort: +number, PublicPort: HostPort ? +HostPort : undefined, Type }))
  })
  const status = item.State.Status
  const health = item.State.Health?.Status
  return { Id: item.Id, Names: [item.Name], Image: item.Config.Image, ImageID: item.Image, Labels: item.Config.Labels,
    Command: [item.Path, ...item.Args].join(' '), Created: Math.floor(Date.parse(item.Created) / 1000), Ports,
    State: status, Status: `${status === 'running' ? 'Up' : status}${health ? ` (${health})` : ''}`,
    Health: health && { Status: health }, Mounts: item.Mounts, HostConfig: item.HostConfig, NetworkSettings: { Networks: item.NetworkSettings.Networks } }
}

const nativeList = run => run(['list', '--all', '--format', 'json'], true)
export async function listContainers(run, health) {
  return (await nativeList(run)).map(row => summary(dockerContainer(row, health)))
}

// The native list excludes machine and cluster internals. Never address a
// backing VM by a guessed ID even when the lower-level CLI accepts it.
export async function inspectContainer(run, ref, health) {
  const rows = await nativeList(run)
  const matches = rows.filter(row => row.id.startsWith(ref))
  const found = matches.find(row => row.id === ref) ?? (ref.length >= 12 && matches.length === 1 ? matches[0] : null)
  if (!found || !validName(found.id)) throw Object.assign(new Error(`No such container: ${ref}`), { status: 404 })
  const [row] = await run(['inspect', found.id], true)
  if (row?.id !== found.id || row.configuration.creationDate !== found.configuration.creationDate) {
    throw Object.assign(new Error(`Container changed: ${ref}`), { status: 409 })
  }
  return dockerContainer(row, health)
}

function hasLabels(labels, values) {
  return values.every(value => {
    const [key, expected] = value.split(/=(.*)/s)
    return Object.hasOwn(labels, key) && (expected == null || labels[key] === expected)
  })
}

export function matches(item, filters) {
  return Object.entries(filters).every(([key, values]) => {
    if (key === 'label') return hasLabels(item.Labels, values)
    if (key === 'label!') return !values.some(v => hasLabels(item.Labels, [v]))
    return values.some(value => {
      switch (key) {
        case 'id': return item.Id.startsWith(value)
        case 'name': {
          const name = value.replace(/^\^?\/?/, '').replace(/\$$/, '')
          if (value.startsWith('^') && value.endsWith('$')) return item.Id === name
          if (value.startsWith('^')) return item.Id.startsWith(name)
          if (value.endsWith('$')) return item.Id.endsWith(name)
          return item.Id.includes(name)
        }
        case 'status': return item.State === value
        case 'health': return (item.Health?.Status ?? 'none') === value
        case 'network': return Object.hasOwn(item.NetworkSettings.Networks, value)
        case 'volume': return item.Mounts.some(m => [m.Name, m.Source, m.Destination].includes(value))
        case 'ancestor': return item.ImageID.startsWith(value) || [item.Image, item.Image.replace(/^docker\.io\/(library\/)?/, '')].includes(value)
        case 'container': return item.Id === value
        case 'type': return value === 'container'
        default: throw Object.assign(new Error(`Unsupported container filter: ${key}`), { status: 400 })
      }
    })
  })
}

// Health checks run inside the guest. Keep only the current probe and five
// results per running incarnation, never a second inventory of containers.
export function healthMonitor(run) {
  const probes = new Map()
  function stop(id) { clearTimeout(probes.get(id)?.timer); probes.delete(id) }
  function watch(id, started, check) {
    if (probes.has(id) && probes.get(id).started === started) return probes.get(id).state
    stop(id)
    const state = { Status: 'starting', FailingStreak: 0, Log: [] }
    const probe = { started, state }
    probes.set(id, probe)
    const command = check.Test[0] === 'CMD-SHELL' ? ['/bin/sh', '-c', check.Test[1]] : check.Test.slice(1)
    const interval = Math.max(200, check.Interval / 1e6 || 30_000)
    async function sample() {
      const Start = new Date()
      let ExitCode = 0, output
      try {
        const [row] = await run(['inspect', id], true)
        if (probes.get(id) !== probe) return
        if (row.status.state !== 'running' || row.status.startedDate !== started) return stop(id)
        output = await run(['exec', id, ...command], false, Math.max(1, check.Timeout / 1e6 || 30_000))
      } catch (error) {
        output = error.message
        ExitCode = Number(error.code) || 1
      }
      if (probes.get(id) !== probe) return
      state.Log.push({ Start, End: new Date(), ExitCode, Output: output?.slice(-4096) })
      if (state.Log.length > 5) state.Log.shift()
      if (!ExitCode) { state.Status = 'healthy'; state.FailingStreak = 0 }
      else if (Date.now() - Date.parse(started) >= (check.StartPeriod || 0) / 1e6 && ++state.FailingStreak >= (check.Retries || 3)) state.Status = 'unhealthy'
      probe.timer = setTimeout(sample, interval).unref()
    }
    probe.timer = setTimeout(sample, Math.min(interval, 500)).unref()
    return state
  }
  return { watch, stop, close() { for (const id of probes.keys()) stop(id) } }
}

async function events({ run, filters, query, res }) {
  const { event, ...other } = filters
  const until = Number.parseFloat(query.get('until')) * 1000 || Infinity
  const snapshot = async () => new Map((await listContainers(run)).filter(item => matches(item, other)).map(item => [item.Id, item]))
  let prev = await snapshot()
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.flushHeaders()
  function write(item, action) {
    if (event && !event.includes(action)) return
    const now = Date.now()
    res.write(JSON.stringify({ Type: 'container', Action: action, status: action, id: item.Id, from: item.Image,
      Actor: { ID: item.Id, Attributes: { ...item.Labels, name: item.Id, image: item.Image } }, scope: 'local', time: Math.floor(now / 1000), timeNano: now * 1e6 }) + '\n')
  }
  while (!res.destroyed && Date.now() < until) {
    await delay(500)
    if (res.destroyed) break
    const next = await snapshot()
    for (const [id, old] of prev) {
      if (old.State === 'running' && next.get(id)?.State !== 'running') write(old, 'die')
      if (!next.has(id)) write(old, 'destroy')
    }
    for (const [id, item] of next) {
      if (!prev.has(id)) write(item, 'create')
      if (item.State === 'running' && prev.get(id)?.State !== 'running') write(item, 'start')
    }
    prev = next
  }
  res.end()
}

async function stats({ run, res, query }, item) {
  const cores = item.HostConfig.NanoCpus / 1e9
  const once = ['false', '0'].includes(query.get('stream'))
  let previous
  do {
    const [sample] = await run(['stats', '--no-stream', '--format', 'json', item.Id], true)
    if (!sample) break
    const read = new Date()
    // The Docker client divides CPU usage deltas by elapsed CPU capacity.
    const cpu = { cpu_usage: { total_usage: sample.cpuUsageUsec * 1000 }, online_cpus: cores,
      system_cpu_usage: Number(process.hrtime.bigint()) * cores }
    if (!previous && once && !yes(query.get('one-shot'))) {
      previous = { read, cpu }
      await delay(250)
      continue
    }
    if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/json' })
    res.write(JSON.stringify({ id: item.Id, name: item.Name, read, preread: previous?.read, cpu_stats: cpu, precpu_stats: previous?.cpu,
      memory_stats: { usage: sample.memoryUsageBytes, limit: sample.memoryLimitBytes }, pids_stats: { current: sample.numProcesses },
      networks: { total: { rx_bytes: sample.networkRxBytes, tx_bytes: sample.networkTxBytes } },
      blkio_stats: { io_service_bytes_recursive: [{ op: 'Read', value: sample.blockReadBytes }, { op: 'Write', value: sample.blockWriteBytes }] } }) + '\n')
    if (['false', '0'].includes(query.get('stream'))) break
    previous = { read, cpu }
    await delay(1000)
  } while (!res.destroyed)
  res.end()
}

const yes = value => ['1', 'true'].includes(value)
export async function containerRoute(ctx) {
  const { path, method, run, inspect, body, send, query, filters, fail, health } = ctx
  if (method === 'GET' && path === '/events') { await events(ctx); return true }
  if (method === 'GET' && path === '/containers/json') {
    const items = (await listContainers(run, health)).filter(item => (yes(query.get('all')) || item.State === 'running') && matches(item, filters))
    const limit = Number(query.get('limit'))
    send(200, items.sort((a, b) => b.Created - a.Created).slice(0, limit > 0 ? limit : undefined))
    return true
  }
  if (method === 'POST' && path === '/containers/create') {
    const input = await body()
    if (typeof input.Image !== 'string' || !input.Image) fail(400, 'Image required')
    const platform = query.get('platform') || undefined
    const image = await imageInspect(run, input.Image, platform)
    const { id, args } = await createArgs(input, image, query.get('name'), platform)
    const file = await ctx.hosts.prepare(args, input)
    try { await run(args) } catch (error) { await ctx.hosts.remove(file); throw error }
    send(201, { Id: id, Warnings: [] })
    return true
  }
  const match = /^\/containers\/([^/]+)(?:\/(json|start|stop|restart|kill|stats))?$/.exec(path)
  if (!match) return false
  const [, ref, action] = match
  const item = await inspect(ref)
  const id = item.Id
  if (method === 'GET' && action === 'json') send(200, item)
  else if (method === 'GET' && action === 'stats') await stats(ctx, item)
  else if (method === 'DELETE' && !action) {
    const force = yes(query.get('force'))
    if (item.State.Running && !force) fail(409, `Container ${id} is running`)
    await run(['delete', ...(force ? ['--force'] : []), id])
    health.stop(id)
    await ctx.hosts.remove(item.Mounts.find(m => m.Destination === '/etc/hosts')?.Source)
    await ctx.hosts.refresh()
    send(204)
  } else if (method === 'POST' && ['start', 'stop', 'restart', 'kill'].includes(action)) {
    if (action === 'start' && item.State.Running || action === 'stop' && !item.State.Running) { send(304); return true }
    const signal = query.get('signal')
    if (signal && !/^[a-zA-Z0-9]+$/.test(signal)) fail(400, 'Invalid signal')
    if (action === 'kill') await run(['kill', ...(signal ? ['--signal', signal] : []), id])
    if (['stop', 'restart'].includes(action) && item.State.Running) {
      const time = query.get('t')
      if (time && !/^\d+$/.test(time)) fail(400, 'Invalid timeout')
      await run(['stop', ...(time ? ['--time', time] : []), ...(signal ? ['--signal', signal] : []), id])
      health.stop(id)
    }
    if (['start', 'restart'].includes(action)) {
      if (item.Mounts.some(m => m.Destination === '/etc/hosts')) await ctx.hosts.refresh()
      if (!await startAttached(ctx, id)) await run(['start', id])
      if (item.Config.Healthcheck) await inspect(id)
    }
    if (item.Mounts.some(m => m.Destination === '/etc/hosts')) await ctx.hosts.refresh()
    send(204)
  } else return false
  return true
}
