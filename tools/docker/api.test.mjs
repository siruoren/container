// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { dockerServer } from './api.mjs'
import { createArgs, suffix } from './create.mjs'
import { guestHosts } from './hosts.mjs'

function container(id, state = 'running', network = 'default') {
  return { id, configuration: { id, creationDate: '2026-01-01T00:00:00Z', image: { reference: 'docker.io/library/alpine:3.20', descriptor: { digest: 'sha256:abc' } },
    initProcess: { executable: 'sleep', arguments: ['60'], terminal: false }, labels: { 'com.docker.compose.project': 'test', x: 'a=b' },
    networks: [{ network, options: { aliases: [`web.${suffix(network)}`] } }], mounts: [],
    resources: { cpus: 1, memoryInBytes: 1024 ** 3 }, publishedPorts: [{ hostAddress: '127.0.0.1', hostPort: 1234, containerPort: 80, proto: 'tcp' }] },
    status: { state, networks: state === 'running' ? [{ network, ipv4Address: '192.0.2.1/24' }] : [] } }
}
async function scratch(t) {
  const root = await mkdtemp(join(tmpdir(), 'container-api-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
async function server(t, run) {
  const root = await scratch(t)
  const socketPath = join(root, 'native.sock')
  const app = dockerServer({ root, run })
  app.listen(socketPath)
  await once(app, 'listening')
  t.after(() => app.close())
  return (path, method = 'GET', data, headers) => new Promise((resolve, reject) => {
    const req = request({ socketPath, path, method, headers, agent: false }, res => {
      let body = ''
      res.on('data', chunk => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: body && body !== 'OK' ? JSON.parse(body) : body }))
    })
    req.on('error', reject)
    req.end(data)
  })
}

test('CLI negotiation, native inventory, exact label filtering and changes outside Docker', async t => {
  let rows = [container('test-web-1'), container('another', 'stopped')]
  rows[1].configuration.labels = {}
  const api = await server(t, async args => {
    assert.deepEqual(args, ['list', '--all', '--format', 'json'])
    return rows
  })
  assert.equal((await api('/_ping', 'HEAD')).headers['api-version'], '1.47')
  const path = '/v1.47/containers/json?all=1'
  const result = await api(`${path}&filters=${encodeURIComponent(JSON.stringify({ label: ['com.docker.compose.project=test', 'x=a=b'] }))}`)
  assert.equal(result.body.length, 1)
  assert.equal(result.body[0].Id, 'test-web-1')
  assert.equal(result.body[0].Ports[0].PublicPort, 1234)
  assert.deepEqual(result.body[0].NetworkSettings.Networks.default.Aliases, ['web'])
  rows = rows.slice(1)
  assert.deepEqual((await api(path)).body.map(c => c.Id), ['another'])
  assert.deepEqual((await api('/containers/json')).body, [])
})

test('failures stay errors and an unknown ID is never passed to a mutating command', async t => {
  const api = await server(t, async args => { assert.equal(args[0], 'list'); return [] })
  assert.equal((await api('/containers/--all', 'DELETE')).status, 404)
  assert.equal((await api('/containers/create', 'POST', '{')).status, 400)
  assert.equal((await api('/_ping', 'GET', null, { Origin: 'http://localhost' })).status, 403)
  assert.equal((await api('/networks/foo/connect', 'POST', '{}')).status, 501)
  assert.equal((await api('/containers/json?filters=bad')).status, 400)
})

test('create preserves Docker argv and native reference without interpreting user values', async () => {
  const { args } = await createArgs({ Image: 'sha256:abc', Env: ['ONE=a=b'], Cmd: ['echo $ONE'], Entrypoint: ['/bin/sh', '-c'],
    Labels: { x: 'a=b' }, HostConfig: { Binds: ['/tmp/a b:/data:ro'], NanoCpus: 2e9, Memory: 536870912 } },
  { NativeReference: 'docker.io/library/alpine:3.20' }, 'cn-accept')
  assert.deepEqual(args.slice(-3), ['docker.io/library/alpine:3.20', '-c', 'echo $ONE'])
  for (const value of ['--env=ONE=a=b', '--label=x=a=b', '--entrypoint=/bin/sh', '/tmp/a b:/data:ro', '512M', '2']) assert.ok(args.includes(value))
  for (const input of [{ Env: ['HOME'] }, { HostConfig: { Privileged: true } }, { HostConfig: { NanoCpus: 5e8 } }]) {
    await assert.rejects(createArgs({ Image: 'alpine', ...input }, {}, 'cn-accept'), e => [400, 501].includes(e.status))
  }
})

test('a guest hosts mount uses only its own active network and is updated in place', async t => {
  const root = await scratch(t)
  const rows = [container('web-one', 'running', 'first'), container('web-two', 'running', 'second'), container('client', 'stopped', 'first')]
  const hosts = guestHosts(root, async () => rows)
  const args = ['create']
  const file = await hosts.prepare(args, { NetworkingConfig: { EndpointsConfig: { first: {} } } })
  rows[2].configuration.mounts.push({ source: file, destination: '/etc/hosts' })
  await hosts.refresh()
  const text = await readFile(file, 'utf8')
  assert.match(text, /192\.0\.2\.1 web-one web /)
  assert.doesNotMatch(text, /web-two/)
  rows[0].status.state = 'stopped'
  await hosts.refresh()
  assert.doesNotMatch(await readFile(file, 'utf8'), /web-one/)
  await hosts.remove(file)
})
