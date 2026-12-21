// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { randomUUID, createHash } from 'node:crypto'
import { createServer, isIP } from 'node:net'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'

export const configKey = 'io.container.docker.config'
export const validName = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,62}$/.test(id)
const unsupported = what => { throw Object.assign(new Error(`Apple container does not support ${what}`), { status: 501 }) }
const invalid = what => { throw Object.assign(new Error(`Invalid ${what}`), { status: 400 }) }
const strings = (list, key) => {
  if (list == null) return []
  if (!Array.isArray(list) || list.some(v => typeof v !== 'string' || v.includes('\0'))) invalid(key)
  return list
}

// The native DNS service requires qualified aliases. Each network gets a
// distinct search suffix, so Redis in two Compose projects can share a name.
export function suffix(name) {
  return `${createHash('sha256').update(name).digest('hex').slice(0, 16)}.container.test`
}

function networks(host, endpoints, id) {
  const result = []
  const mode = host.NetworkMode || 'default'
  if (mode === 'none') return ['--network', 'none']
  if (mode === 'host' || mode.startsWith('container:')) unsupported(`network mode ${mode}`)
  const names = Object.keys(endpoints)
  if (!names.length) names.push(mode)
  for (const key of names) {
    const name = key === 'bridge' ? 'default' : key
    if (!/^[\w.-]+$/.test(name)) invalid('network name')
    const endpoint = endpoints[key] ?? {}
    if (endpoint.IPAMConfig?.IPv4Address || endpoint.IPAMConfig?.IPv6Address) unsupported('static IP addresses')
    const spec = [name]
    if (endpoint.MacAddress) {
      if (!/^(?:[a-f\d]{2}:){5}[a-f\d]{2}$/i.test(endpoint.MacAddress)) invalid('MAC address')
      spec.push(`mac=${endpoint.MacAddress}`)
    }
    const aliases = new Set(strings(endpoint.Aliases, 'network aliases'))
    if (name !== 'default') aliases.add(id)
    if (aliases.size) {
      const domain = suffix(name)
      result.push('--dns-search', domain)
      for (const alias of aliases) {
        if (!/^[\w.-]+$/.test(alias)) invalid('network alias')
        spec.push(`alias=${alias}.${domain}`)
      }
    }
    result.push('--network', spec.join(','))
  }
  return result
}

async function availablePort(ip, proto) {
  const listener = proto === 'tcp' ? createServer() : createSocket(isIP(ip) === 6 ? 'udp6' : 'udp4')
  const ready = once(listener, 'listening')
  if (proto === 'tcp') listener.listen(0, ip)
  else listener.bind(0, ip)
  await ready
  const { port } = listener.address()
  await new Promise(resolve => listener.close(resolve))
  return port
}

async function ports(host, exposed) {
  const args = []
  const bindings = { ...host.PortBindings }
  if (host.PublishAllPorts) for (const key of Object.keys(exposed)) bindings[key] ??= [{}]
  for (const [key, values] of Object.entries(bindings)) {
    const [, port, proto] = /^(\d+)\/(tcp|udp)$/.exec(key) ?? []
    if (!port || +port < 1 || +port > 65535 || !Array.isArray(values)) invalid('published port')
    for (const binding of values) {
      const ip = binding.HostIp || binding.HostIP || '0.0.0.0'
      if (!isIP(ip)) invalid('host IP')
      let hostPort = binding.HostPort ?? ''
      if (!/^\d{0,5}$/.test(hostPort) || +hostPort > 65535) invalid('host port')
      if (!+hostPort) hostPort = await availablePort(ip, proto)
      args.push('--publish', `${isIP(ip) === 6 ? `[${ip}]` : ip}:${hostPort}:${key}`)
    }
  }
  return args
}

function mounts(host, volumes) {
  const result = []
  const targets = new Set()
  function mount(type, source, target, ro) {
    if (!target?.startsWith('/') || target.includes(':') || source?.includes(':') || targets.has(target)) invalid('mount')
    targets.add(target)
    if (type === 'tmpfs') return result.push('--tmpfs', target)
    if (!['bind', 'volume'].includes(type)) unsupported(`mount type ${type}`)
    if (type === 'bind' && !source?.startsWith('/')) invalid('bind path')
    if (type === 'volume' && source && !/^[a-zA-Z0-9][\w.-]*$/.test(source)) invalid('volume name')
    if (!source && ro) unsupported('read-only anonymous mounts')
    result.push('--volume', source ? `${source}:${target}:${ro ? 'ro' : 'rw'}` : target)
  }
  for (const bind of strings(host.Binds, 'bind mounts')) {
    const [source, target, mode = 'rw', extra] = bind.split(':')
    if (extra != null || !['ro', 'rw'].includes(mode)) unsupported(`mount options in ${bind}`)
    mount(source.startsWith('/') && target ? 'bind' : 'volume', target ? source : '', target || source, mode === 'ro')
  }
  for (const item of host.Mounts ?? []) {
    if (item.VolumeOptions?.Subpath || item.VolumeOptions?.DriverConfig || item.BindOptions?.Propagation) unsupported('mount subpaths, volume drivers or propagation')
    if (item.TmpfsOptions?.SizeBytes || item.TmpfsOptions?.Mode) unsupported('tmpfs size or mode')
    mount(item.Type, item.Source, item.Target, item.ReadOnly)
  }
  for (const [target, options] of Object.entries(host.Tmpfs ?? {})) {
    if (options) unsupported('tmpfs options')
    mount('tmpfs', '', target)
  }
  for (const target of Object.keys(volumes)) if (!targets.has(target)) mount('volume', '', target)
  return result
}

export async function createArgs(input, image, name, platform) {
  const id = name || randomUUID()
  if (!validName(id)) invalid('native container name (use 2–63 letters, numbers, dots, underscores or hyphens)')
  const host = input.HostConfig ?? {}
  const args = ['create', '--name', id]
  if (platform) {
    if (!/^linux\/(amd64|arm64)(\/v\d+)?$/.test(platform)) unsupported(`platform ${platform}`)
    args.push('--platform', platform)
  }
  if (host.Privileged || host.Devices?.length || host.DeviceRequests?.length) unsupported('privileged mode or device mappings')
  if (host.RestartPolicy?.Name && host.RestartPolicy.Name !== 'no') unsupported('restart policies')
  if (host.ExtraHosts?.length || host.Links?.length || host.VolumesFrom?.length || host.GroupAdd?.length) unsupported('extra hosts, links, volumes-from or supplementary groups')
  if (host.SecurityOpt?.length || host.PidMode || host.IpcMode && host.IpcMode !== 'private' || host.Sysctls && Object.keys(host.Sysctls).length) unsupported('security, namespace or sysctl overrides')
  if (host.CpuQuota || host.CpuPeriod || host.CpusetCpus || host.CpuShares || host.PidsLimit > 0) unsupported('cgroup-specific limits')
  if (host.NanoCpus) {
    const cpus = host.NanoCpus / 1e9
    if (!Number.isSafeInteger(cpus) || cpus <= 0) unsupported('fractional CPUs')
    args.push('--cpus', String(cpus))
  }
  for (const [key, option] of [['Memory', '--memory'], ['ShmSize', '--shm-size']]) {
    if (!host[key]) continue
    if (!Number.isSafeInteger(host[key]) || host[key] <= 0 || host[key] % 1048576) invalid(`${key} (whole MiB required)`)
    args.push(option, `${host[key] / 1048576}M`)
  }
  for (const [value, flag] of [[host.AutoRemove, '--rm'], [host.ReadonlyRootfs, '--read-only'], [host.Init, '--init'], [input.Tty, '--tty'], [input.OpenStdin, '--interactive']]) if (value) args.push(flag)
  for (const [key, flag] of [['User', '--user'], ['WorkingDir', '--workdir']]) if (input[key]) args.push(`${flag}=${input[key]}`)
  for (const [key, flag] of [['CapAdd', '--cap-add'], ['CapDrop', '--cap-drop'], ['Dns', '--dns'], ['DnsSearch', '--dns-search'], ['DnsOptions', '--dns-option']]) {
    for (const value of strings(host[key], key)) args.push(`${flag}=${value}`)
  }
  for (const item of host.Ulimits ?? []) args.push(`--ulimit=${item.Name}=${item.Soft}:${item.Hard}`)
  for (const value of strings(input.Env, 'environment')) {
    if (value.indexOf('=') <= 0) invalid('environment variable, expected NAME=value')
    args.push(`--env=${value}`)
  }
  const labels = { ...image.Config?.Labels, ...input.Labels }
  const exposed = { ...image.Config?.ExposedPorts, ...input.ExposedPorts }
  let check = input.Healthcheck ?? image.Config?.Healthcheck
  if (check?.Test?.[0] === 'NONE') check = undefined
  if (check && (!['CMD', 'CMD-SHELL'].includes(check.Test?.[0]) || strings(check.Test, 'health check').length < 2)) invalid('health check')
  const entry = strings(input.Entrypoint, 'entrypoint')
  const cmd = strings(input.Cmd, 'command')
  if (entry.length) {
    const argv = entry[0] === '' ? cmd : [...entry, ...cmd]
    if (!argv[0]) invalid('empty entrypoint and command')
    args.push(`--entrypoint=${argv.shift()}`)
    cmd.splice(0, cmd.length, ...argv)
  }
  labels[configKey] = JSON.stringify({ AutoRemove: host.AutoRemove || undefined, OpenStdin: input.OpenStdin || undefined,
    Healthcheck: check, ExposedPorts: Object.keys(exposed), Entrypoint: entry.length ? entry : image.Config?.Entrypoint })
  for (const [k, v] of Object.entries(labels)) {
    if (!k || k.includes('=') || typeof v !== 'string') invalid('label')
    args.push(`--label=${k}=${v}`)
  }
  args.push(...networks(host, input.NetworkingConfig?.EndpointsConfig ?? {}, id), ...await ports(host, exposed),
    ...mounts(host, { ...image.Config?.Volumes, ...input.Volumes }))
  const reference = image.NativeReference || input.Image
  if (typeof reference !== 'string' || !/^(?:\w|\[)/.test(reference) || /[\s\0]/.test(reference)) invalid('image reference')
  args.push(reference, ...cmd)
  return { id, args }
}
