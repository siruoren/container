// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
// A live integration test. Use only the project socket and uniquely named resources.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { api, client, cli, context, endpoint } from './engine.mjs'

const exec = promisify(execFile)
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(DOCKER|BUILDX|BUILDKIT|COMPOSE)_/.test(key)))
Object.assign(env, { COMPOSE_DISABLE_ENV_FILE: '1', COMPOSE_ANSI: 'never', BUILDX_GIT_INFO: 'false', NO_COLOR: '1' })
const dockerCLI = await client()
const dir = await mkdtemp(join(tmpdir(), 'container-accept-'))
const project = `cn${randomUUID().replaceAll('-', '').slice(0, 16)}`
const label = 'com.docker.compose.project'
const image = `localhost/${project}:check`
const run = async (file, args) => (await exec(file, args, { env, cwd: dir, timeout: 120_000, maxBuffer: 32 * 1024 * 1024 })).stdout.trim()
const docker = (...args) => run(dockerCLI, ['--context', context, ...args])
const native = (...args) => run(cli, args)
const compose = (...args) => docker('compose', '-p', project, '-f', join(dir, 'compose.yaml'), ...args)
const rows = async (...args) => JSON.parse(await native(...args, '--format', 'json'))
const containers = () => rows('list', '--all')
const ids = rows => rows.map(row => row.id).sort()
const owned = rows => rows.filter(row => row.configuration.labels?.[label] === project)
const allResources = async () => Promise.all([containers(), rows('network', 'list'), rows('volume', 'list')])
const cleanup = []
const errors = []
try {
  const [entry] = JSON.parse(await docker('context', 'inspect', context))
  assert.equal(entry.Endpoints.docker.Host, endpoint)
  assert.equal((await api('/_container')).runtime, 'Apple container')
  assert.equal(await docker('version', '--format', '{{.Server.Platform.Name}}'), 'Apple container')
  const before = await allResources()
  assert.deepEqual(before.map(owned), [[], [], []])
  assert.deepEqual((await docker('ps', '-a', '--format', '{{.Names}}')).split('\n').filter(Boolean).sort(), ids(before[0]))
  for (const ref of ['alpine:3.20', 'busybox:1.37.0-musl']) {
    const [row] = JSON.parse(await native('image', 'inspect', ref))
    assert.equal(await docker('image', 'inspect', ref, '--format', '{{.Id}}'), row.configuration.descriptor.digest)
  }
  console.log('PASS  Native inventory and image identity')

  const name = `${project}-native`
  await native('create', '--name', name, 'alpine:3.20', 'sleep', '300')
  cleanup.push(async () => { if ((await containers()).some(row => row.id === name)) await native('delete', '--force', name) })
  await docker('start', name)
  assert.equal((await containers()).find(row => row.id === name)?.status.state, 'running')
  await native('stop', '--time', '1', name)
  assert.equal(await docker('inspect', '--format', '{{.State.Running}}', name), 'false')
  await docker('rm', name)
  assert.equal((await containers()).some(row => row.id === name), false)
  const attached = `${project}-attach`
  await assert.rejects(docker('run', '--rm', '--pull=never', '--name', attached, 'alpine:3.20', 'sh', '-c', 'echo attached; exit 7'),
    e => e.code === 7 && e.stdout.trim() === 'attached')
  assert.equal((await containers()).some(row => row.id === attached), false)
  console.log('PASS  Cross-client start, stop, remove and foreground exit status')

  await writeFile(join(dir, 'compose.yaml'), `services:
  web:
    image: busybox:1.37.0-musl
    command: [sh, -ec, 'echo ${project} >/www/index.html; exec httpd -f -p 8080 -h /www']
    ports: ['127.0.0.1::8080']
    volumes: ['site:/www']
    healthcheck:
      test: ['CMD-SHELL', 'wget -qO- http://127.0.0.1:8080 | grep ${project}']
      interval: 1s
      retries: 5
      timeout: 3s
  client:
    image: alpine:3.20
    command: [sh, -ec, 'wget -T5 -qO- http://web:8080; exec sleep 300']
    depends_on:
      web:
        condition: service_healthy
volumes:
  site: {}
`)
  const down = () => compose('down', '-v', '--timeout', '1')
  cleanup.push(down)
  await compose('up', '-d', '--wait', '--wait-timeout', '45', '--pull', 'never')
  const current = (await allResources()).map(owned)
  assert.deepEqual(current.map(ids), [[`${project}-client-1`, `${project}-web-1`], [`${project}_default`], [`${project}_site`]])
  assert.ok(current[0].every(row => row.status.state === 'running'))
  assert.equal(await compose('exec', '-T', 'client', 'wget', '-T5', '-qO-', 'http://web:8080'), project)
  assert.match(await compose('logs', '--no-color', 'client'), new RegExp(project))
  const address = await compose('port', 'web', '8080')
  assert.match(address, /^127\.0\.0\.1:\d+$/)
  assert.equal((await (await fetch(`http://${address}`, { signal: AbortSignal.timeout(5000) })).text()).trim(), project)
  await compose('up', '-d', '--wait', '--wait-timeout', '45', '--pull', 'never')
  assert.deepEqual(owned(await containers()).map(c => c.configuration.creationDate).sort(), current[0].map(c => c.configuration.creationDate).sort())
  await down()
  cleanup.pop()
  assert.deepEqual((await allResources()).map(owned), [[], [], []])
  console.log('PASS  Native Compose resources, health, DNS, exec, logs, published HTTP, repeated up and down -v')

  await writeFile(join(dir, 'Dockerfile'), 'FROM scratch\nCOPY marker /marker\n')
  await writeFile(join(dir, 'marker'), project)
  cleanup.push(async () => {
    if ((await rows('image', 'list')).some(i => i.configuration.name === image)) await native('image', 'delete', image)
  })
  await docker('buildx', 'build', '--builder', context, '--load', '-t', image, '.')
  const [result] = JSON.parse(await native('image', 'inspect', image))
  assert.equal(await docker('image', 'inspect', image, '--format', '{{.Id}}'), result.configuration.descriptor.digest)
  console.log('PASS  Buildx --load into the native image store')
} catch (error) { errors.push(error) }
finally {
  for (const action of cleanup.reverse()) await action().catch(error => errors.push(error))
  await rm(dir, { recursive: true, force: true })
}
if (errors.length) throw new AggregateError(errors, `Native Docker acceptance failed for ${project}`)
