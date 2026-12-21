// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import test from 'node:test'
import { listNetworks, listVolumes, resourceRoute } from './resources.mjs'

const project = 'com.docker.compose.project'
const network = 'com.docker.compose.network'
const volume = 'com.docker.compose.volume'
const created = '2026-06-01T00:00:01Z'
const builtin = { id: 'default', configuration: { name: 'default', mode: 'nat', labels: { 'com.apple.container.resource.role': 'builtin' } } }
const backend = {
  id: 'demo_backend',
  configuration: { name: 'demo_backend', creationDate: created, mode: 'hostOnly', labels: { [project]: 'demo', [network]: 'backend', tag: 'a=b' }, options: {} },
  status: { ipv4Gateway: '192.168.65.1', ipv4Subnet: '192.168.65.0/24', ipv6Subnet: 'fd12:3456::/64' },
}
const data = {
  id: 'demo_data',
  configuration: { name: 'demo_data', driver: 'local', creationDate: created, source: '/tmp/demo_data/volume.img',
    labels: { [project]: 'demo', [volume]: 'data' }, options: { size: '16M' } },
}
const clients = [
  { id: 'api', configuration: { networks: [{ network: 'demo_backend' }] }, status: { networks: [
    { network: 'default' }, { network: 'demo_backend', ipv4Address: '192.168.65.2/24', ipv6Address: 'fd12:3456::2/64' },
  ] } },
  { id: 'db', configuration: { networks: [{ network: 'demo_backend' }], mounts: [{ type: { volume: { name: 'demo_data' } } }] }, status: { state: 'stopped' } },
  { id: 'other', configuration: { networks: [{ network: 'default' }], mounts: [{ type: { bind: {} }, source: 'unused' }] } },
]
const networkList = ['network', 'list', '--format', 'json']
const volumeList = ['volume', 'list', '--format', 'json']
const containerList = ['list', '--all', '--format', 'json']

function commands(...steps) {
  return async (args, json = false) => {
    const [expected, response] = steps.shift() ?? []
    assert.deepEqual(args, expected)
    if (response instanceof Error) throw response
    assert.equal(json, Array.isArray(response))
    return response
  }
}

async function route(method, path, run = commands(), { filters = {}, body = {}, query = '' } = {}) {
  let result
  const handled = await resourceRoute({ method, path, filters, run, query: new URLSearchParams(query),
    body: async () => body,
    send(status, value) { result = { status, value } },
    fail(status, message) { throw Object.assign(new Error(message), { status }) },
  })
  assert.equal(handled, !!result)
  return result
}

test('network and volume lists reflect the native IDs, labels, addresses and disk image', async () => {
  const [net] = await listNetworks(commands([networkList, [backend]]))
  assert.equal(net.Id, backend.id)
  assert.equal(net.Name, backend.id)
  assert.equal(net.Driver, 'bridge')
  assert.equal(net.Created, created)
  assert.equal(net.Internal, true)
  assert.equal(net.EnableIPv6, true)
  assert.deepEqual(net.IPAM.Config, [{ Subnet: '192.168.65.0/24', Gateway: '192.168.65.1' }, { Subnet: 'fd12:3456::/64' }])
  assert.deepEqual(net.Labels, backend.configuration.labels)
  assert.deepEqual(await listVolumes(commands([volumeList, [data]])), [{
    Name: 'demo_data', Driver: 'local', Scope: 'local', CreatedAt: created, Mountpoint: data.configuration.source,
    Labels: data.configuration.labels, Options: { size: '16M' },
  }])
})

test('Compose filters intersect labels, including existence and values containing equals signs', async () => {
  const others = [builtin, { ...backend, id: 'other', configuration: { name: 'other', labels: { ...backend.configuration.labels, [project]: 'other' } } }]
  const result = await route('GET', '/networks', commands([networkList, [...others, backend]]), { filters: {
    label: [`${project}=demo`, network, 'tag=a=b'], type: ['custom'], scope: ['local'], driver: ['bridge'], id: ['demo_'], name: ['^demo_backend$'],
  } })
  assert.equal(result.status, 200)
  assert.deepEqual(result.value.map(n => n.Id), [backend.id])
  const missing = await route('GET', '/networks', commands([networkList, [backend]]), { filters: { label: [`${project}=demo`, `${network}=default`] } })
  assert.deepEqual(missing.value, [])
  const list = await route('GET', '/volumes', commands([volumeList, [data]]), { filters: {
    label: { [`${project}=demo`]: true, [volume]: true, ignored: false }, name: ['other', 'data'], driver: ['local'],
  } })
  assert.deepEqual(list.value.Warnings, [])
  assert.deepEqual(list.value.Volumes.map(v => v.Name), ['demo_data'])
})

test('network inspect and dangling volume filters account for stopped containers', async () => {
  const run = commands([['network', 'inspect', backend.id], [backend]], [containerList, clients])
  const result = await route('GET', `/networks/${backend.id}`, run)
  assert.deepEqual(Object.keys(result.value.Containers), ['api', 'db'])
  assert.equal(result.value.Containers.api.IPv4Address, '192.168.65.2/24')
  assert.equal(result.value.Containers.db.IPv4Address, '')
  const volumes = commands([volumeList, [data, { id: 'unused', configuration: { name: 'unused', driver: 'local' } }]], [containerList, clients])
  const dangling = await route('GET', '/volumes', volumes, { filters: { dangling: ['true'] } })
  assert.deepEqual(dangling.value.Volumes.map(v => v.Name), ['unused'])
})

test('create network passes IPAM, internal mode and Compose labels as distinct CLI arguments', async () => {
  const run = commands([['network', 'create', '--internal', '--subnet', '192.168.65.0/24', '--subnet-v6', 'fd12:3456::/64',
    '--label', `${project}=demo`, '--label', `${network}=backend`, '--label', 'tag=a=b', backend.id], backend.id])
  const body = { Name: backend.id, Driver: 'bridge', Internal: true, Labels: backend.configuration.labels,
    IPAM: { Driver: 'default', Config: [{ Subnet: '192.168.65.0/24' }, { Subnet: 'fd12:3456::/64' }] } }
  assert.deepEqual(await route('POST', '/networks/create', run, { body }), { status: 201, value: { Id: backend.id, Warning: '' } })
  const duplicate = commands([['network', 'create', backend.id], new Error('network already exists')])
  await assert.rejects(route('POST', '/networks/create', duplicate, { body: { Name: backend.id } }), { status: 409 })
})

test('create, repeat create and inspect all return the persisted native volume', async () => {
  const body = { Name: data.id, Driver: 'local', Labels: data.configuration.labels, DriverOpts: { size: '16M' } }
  const create = ['volume', 'create', '--label', `${project}=demo`, '--label', `${volume}=data`, '--opt', 'size=16M', data.id]
  const inspect = [['volume', 'inspect', data.id], [data]]
  const run = commands([create, data.id], inspect, [['volume', 'create', data.id], new Error('volume already exists')], inspect, inspect)
  const result = await route('POST', '/volumes/create', run, { body })
  assert.equal(result.status, 201)
  assert.equal(result.value.Mountpoint, data.configuration.source)
  assert.deepEqual(await route('POST', '/volumes/create', run, { body: { Name: data.id } }), result)
  assert.deepEqual(await route('GET', `/volumes/${data.id}`, run), { status: 200, value: result.value })
})

test('anonymous volumes use the native reserved label and a UUID', async () => {
  let name
  const run = async args => {
    if (args[1] === 'create') {
      assert.deepEqual(args.slice(0, -1), ['volume', 'create', '--label', 'com.apple.container.resource.anonymous='])
      name = args.at(-1)
      assert.match(name, /^[a-f0-9-]{36}$/)
      return name
    }
    assert.deepEqual(args, ['volume', 'inspect', name])
    return [{ id: name, configuration: { name, driver: 'local' } }]
  }
  assert.equal((await route('POST', '/volumes/create', run)).value.Name, name)
})

test('delete is single-resource only and translates missing, protected and busy resources', async () => {
  for (const [kind, name] of [['network', backend.id], ['volume', data.id]]) {
    const args = [kind, 'delete', name]
    const path = `/${kind}s/${name}`
    const run = commands([args, name], [args, new Error(`failed to delete one or more ${kind}s`)], [args, new Error(`delete failed for one or more ${kind}s`)])
    assert.equal((await route('DELETE', path, run)).status, 204)
    await assert.rejects(route('DELETE', path, run), { status: 404 })
    await assert.rejects(route('DELETE', path, run), { status: 409 })
    await assert.rejects(route('DELETE', `/${kind}s/--all`), { status: 400 })
    await assert.rejects(route('GET', path, commands([[kind, 'inspect', name], []])), { status: 404 })
  }
  const missing = commands([['volume', 'delete', data.id], new Error('failed to delete one or more volumes')])
  assert.equal((await route('DELETE', `/volumes/${data.id}`, missing, { query: 'force=1' })).status, 204)
  await assert.rejects(route('DELETE', '/networks/default'), { status: 409 })
})

test('malformed names and unsupported resource options cannot run CLI operations', async () => {
  for (const body of [{ Name: 'MixedCase' }, { Name: 'none' }, { Name: 'n'.repeat(64) }, { Name: 'net', Driver: 'overlay' },
    { Name: 'net', Labels: { '--all': 'unsafe' } }, { Name: 'net', IPAM: { Config: [{ Subnet: 'bogus' }] } },
    { Name: 'net', IPAM: { Config: [{ Gateway: '192.168.1.1' }] } }, { Name: 'net', Labels: builtin.configuration.labels }]) {
    await assert.rejects(route('POST', '/networks/create', undefined, { body }), { status: 400 })
  }
  for (const body of [{ Name: '--all' }, { Name: '../data' }, { Name: 'db', Driver: 'custom' }, { Name: 'db', DriverOpts: { device: '/tmp' } }]) {
    await assert.rejects(route('POST', '/volumes/create', undefined, { body }), { status: 400 })
  }
  assert.equal(await route('POST', '/networks/test/connect'), undefined)
  assert.equal(await route('GET', '/containers/json'), undefined)
})
