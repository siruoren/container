// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import { access, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import test from 'node:test'
import { imageInspect, imageReference, imageRoute, listImages } from './images.mjs'

const digest = digit => `sha256:${digit.repeat(64)}`
const name = 'docker.io/library/alpine:latest'
const alias = 'localhost:5000/team/test:1'
const pinned = `registry.example:5000/project/app@${digest('b')}`
const list = ['image', 'list', '--format', 'json', '--verbose']
const config = {
  created: '2025-10-06T12:34:56.123456789Z', author: 'Example', os: 'linux', architecture: 'amd64',
  config: { User: 'guest', Env: ['ENV=value'], WorkingDir: '/app', Entrypoint: ['/bin/sh'], Cmd: ['-l'], Labels: { project: 'my=app', stage: 'test' } },
  rootfs: { type: 'layers', diff_ids: [digest('d')] },
  history: [{ created_by: 'ADD /' }, { created_by: 'CMD ["-l"]', comment: 'build', empty_layer: true }],
}
function row(reference, id, variants) {
  return { configuration: { name: reference, descriptor: { digest: id, size: 999 }, creationDate: '2020-01-01T00:00:00Z' }, id: id.slice(7), variants }
}
const variants = [
  { platform: { os: 'unknown', architecture: 'unknown' }, digest: digest('0'), size: 5 },
  { platform: { os: 'linux', architecture: 'arm64', variant: 'v8' }, digest: digest('e'), size: 111 },
  { platform: { os: 'linux', architecture: 'amd64' }, digest: digest('f'), size: 222, config },
]
const rows = [row(name, digest('a'), variants), row(alias, digest('a'), variants), row(pinned, digest('c'), [variants[1]])]

function context(method, path, query = {}, { images = rows, containers = [], command, ...other } = {}) {
  const ctx = {
    method, path, query: new URLSearchParams(query), calls: [], ...other,
    async run(args, json) {
      ctx.calls.push(args)
      if (json) {
        if (args[0] === 'list') {
          assert.deepEqual(args, ['list', '--all', '--format', 'json'])
          return containers
        }
        assert.deepEqual(args, list)
        return images
      }
      return command ? command(args) : ''
    },
    send(status, value) { ctx.response = { status, value } },
  }
  return ctx
}

async function request(ctx) {
  assert.equal(await imageRoute(ctx), true)
  return ctx.response
}

test('list groups aliases by descriptor and keeps a pinned manifest distinct from its index', async () => {
  const ctx = context('GET', '/images/json')
  const { status, value } = await request(ctx)
  assert.equal(status, 200)
  assert.deepEqual(ctx.calls, [list])
  assert.equal(value.length, 2)
  const [tagged, untagged] = value
  assert.equal(tagged.Id, digest('a'))
  assert.deepEqual(tagged.RepoTags, [name, alias])
  assert.deepEqual(tagged.RepoDigests, [`docker.io/library/alpine@${digest('a')}`, `localhost:5000/team/test@${digest('a')}`])
  assert.equal(tagged.Created, Math.floor(Date.parse(config.created) / 1000))
  assert.equal(tagged.Size, 222)
  assert.deepEqual(tagged.Labels, config.config.Labels)
  assert.equal(untagged.Id, digest('c'))
  assert.deepEqual(untagged.RepoTags, [pinned])
  assert.deepEqual(untagged.RepoDigests, [pinned])
  const inspected = await imageInspect(ctx.run, pinned)
  assert.deepEqual(inspected.RepoTags, [])
  assert.deepEqual(inspected.RepoDigests, [pinned])
  assert.equal(untagged.Created, Date.parse('2020-01-01') / 1000)
})

test('inspect accepts Hub aliases, native names, short IDs, registry ports and scoped digests', async () => {
  const { run } = context()
  for (const ref of ['alpine', 'library/alpine', 'docker.io/alpine', 'registry-1.docker.io/library/alpine:latest',
    name, alias, digest('a'), 'a'.repeat(64), 'a'.repeat(12), `alpine@${digest('a')}`, `alpine@${digest('f')}`]) {
    const info = await imageInspect(run, ref)
    assert.equal(info.Id, digest('a'))
    assert.equal(info.NativeReference, ref === alias ? alias : name)
    assert.equal('NativeReference' in JSON.parse(JSON.stringify(info)), false)
    assert.equal(info.Architecture, 'amd64')
    assert.equal(info.Created, config.created)
    assert.deepEqual(info.Config, config.config)
    assert.deepEqual(info.RootFS, { Type: 'layers', Layers: [digest('d')] })
  }
  assert.equal(await imageReference(run, alias), alias)
  assert.equal(await imageReference(run, `alpine@${digest('a')}`), name)
  assert.equal(await imageReference(run, pinned), pinned)
  assert.equal((await imageInspect(run, `alpine@${digest('e')}`)).Architecture, 'arm64')
  await assert.rejects(imageInspect(run, 'alpine:missing'), { status: 404 })
  await assert.rejects(imageInspect(run, `other@${digest('a')}`), { status: 404 })
  const ambiguous = [...rows, row('example:latest', `sha256:${'a'.repeat(63)}1`, variants)]
  await assert.rejects(imageInspect(async () => ambiguous, 'a'.repeat(12)), { status: 409 })
})

test('platform and history routes use local variant metadata', async () => {
  const platform = JSON.stringify({ os: 'linux', architecture: 'arm64' })
  const { value } = await request(context('GET', `/images/${alias}/json`, { platform }))
  assert.equal(value.Architecture, 'arm64')
  assert.equal(value.Variant, 'v8')
  assert.equal(value.Size, 111)
  await assert.rejects(request(context('GET', '/images/alpine/json', { platform: 'linux/s390x' })), { status: 404 })
  const history = await request(context('GET', '/images/alpine/history'))
  assert.deepEqual(history.value.map(layer => layer.CreatedBy), ['CMD ["-l"]', 'ADD /'])
  assert.deepEqual(history.value[0].Tags, [name, alias])
  assert.equal(history.value[0].Size, 0)
})

test('Docker array and map filters combine reference globs, labels, IDs, dates and dangling state', async () => {
  const { run } = context()
  const ids = async filters => (await listImages(run, filters)).map(i => i.Id)
  assert.deepEqual(await ids({ reference: ['none', 'alpine:l*'], label: { 'project=my=app': true, stage: true }, since: [pinned] }), [digest('a')])
  assert.deepEqual(await ids({ reference: ['localhost:5000/team/*'], id: ['aaaa'] }), [digest('a')])
  assert.deepEqual(await ids({ reference: ['alpine'], 'label!': ['stage=test'] }), [])
  assert.deepEqual(await ids({ reference: [pinned], dangling: ['true'], before: ['alpine'] }), [digest('c')])
  assert.deepEqual(await ids({ until: ['2021-01-01T00:00:00Z'] }), [digest('c')])
  assert.deepEqual(await ids({ dangling: ['0'] }), [digest('a')])
  for (const invalid of [{ dangling: ['bad'] }, { nonsense: ['test'] }, { until: ['tomorrow'] }]) {
    await assert.rejects(ids(invalid), { status: 400 })
  }
})

test('pull translates tag and digest query forms and selects the requested platform', async () => {
  for (const [query, target] of [
    [{ fromImage: 'alpine' }, name],
    [{ fromImage: 'docker.io/library/alpine:old', tag: '3.22' }, 'docker.io/library/alpine:3.22'],
    [{ fromImage: 'registry.example:5000/project/app', tag: digest('b') }, pinned],
    [{ fromImage: pinned, platform: 'linux/arm64/v8' }, pinned],
  ]) {
    const ctx = context('POST', '/images/create', query)
    const response = await request(ctx)
    assert.equal(response.status, 200)
    assert.ok(response.value.status.includes(target))
    assert.deepEqual(ctx.calls, [['image', 'pull', '--progress', 'none', '--platform', query.platform ?? 'linux/amd64', '--', target]])
  }
})

test('invalid references and options never reach a mutating command', async () => {
  for (const query of [{}, { fromImage: '--all' }, { fromImage: 'a/b', tag: '--debug' }, { fromImage: 'a/b', platform: '--help' },
    { fromImage: 'x@sha256:no' }, { fromImage: 'x:tag@' }, { fromImage: pinned, tag: 'other' }, { fromImage: 'https://example.org/repo' }]) {
    const ctx = context('POST', '/images/create', query)
    await assert.rejects(request(ctx), { status: 400 })
    assert.deepEqual(ctx.calls, [])
  }
  await assert.rejects(request(context('POST', '/images/create', { fromSrc: '-' })), { status: 501 })
  await assert.rejects(request(context('POST', '/images/alpine/tag', { repo: pinned })), { status: 400 })
  await assert.rejects(request(context('DELETE', '/images/alpine@')), { status: 400 })
  const ctx = context('DELETE', '/images/--all')
  await assert.rejects(request(ctx), { status: 404 })
  assert.deepEqual(ctx.calls, [list])
})

test('tag and untag use exact native keys and deletion by ID protects multiple aliases', async () => {
  const tag = context('POST', `/images/${digest('a')}/tag`, { repo: 'localhost:5123/group/test', tag: 'v2' })
  assert.equal((await request(tag)).status, 201)
  assert.deepEqual(tag.calls.at(-1), ['image', 'tag', '--', name, 'localhost:5123/group/test:v2'])
  const untag = context('DELETE', `/images/${alias}`)
  assert.deepEqual((await request(untag)).value, [{ Untagged: alias }])
  assert.deepEqual(untag.calls.at(-1), ['image', 'delete', '--', alias])
  await assert.rejects(request(context('DELETE', `/images/${digest('a')}`)), { status: 409 })
  const remove = context('DELETE', `/images/${digest('a')}`, { force: '1' })
  assert.deepEqual((await request(remove)).value, [{ Untagged: name }, { Untagged: alias }, { Deleted: digest('a') }])
  assert.deepEqual(remove.calls.at(-1), ['image', 'delete', '--force', '--', name, alias])
})

test('delete checks active containers before removing a final reference', async () => {
  const containers = [{ id: 'test', configuration: { image: { descriptor: { digest: digest('c') } } }, status: { state: 'running' } }]
  const attempt = force => request(context('DELETE', `/images/${pinned}`, { force }, { containers }))
  await assert.rejects(attempt('1'), { status: 409 })
  containers[0].status.state = 'stopped'
  await assert.rejects(attempt('0'), { status: 409 })
  assert.deepEqual((await attempt('1')).value, [{ Untagged: pinned }, { Deleted: digest('c') }])
})

test('save streams binary data from a private temporary path and removes the directory', async () => {
  const bytes = Buffer.from([0, 42, 255, 128, 10])
  for (const path of ['/images/get', '/images/alpine/get']) {
    const res = new PassThrough()
    const chunks = []
    res.on('data', chunk => chunks.push(chunk))
    res.writeHead = (code, headers) => {
      assert.equal(code, 200)
      assert.equal(headers['Content-Type'], 'application/x-tar')
      assert.equal(headers['Content-Length'], bytes.length)
    }
    const query = new URLSearchParams([['names', 'alpine'], ['names', pinned]])
    if (path === '/images/get') query.set('platform', JSON.stringify({ os: 'linux', architecture: 'arm64' }))
    let file
    await request(context('GET', path, query, { res, command: async args => {
      file = args[3]
      const platform = path === '/images/get' ? 'linux/arm64' : 'linux/amd64'
      assert.deepEqual(args, ['image', 'save', '--output', file, '--platform', platform, '--', name, ...(path === '/images/get' ? [pinned] : [])])
      await writeFile(file, bytes)
    } }))
    assert.deepEqual(Buffer.concat(chunks), bytes)
    await assert.rejects(access(dirname(file)), { code: 'ENOENT' })
  }
})

test('load streams request bytes without JSON decoding and cleans up even on CLI errors', async () => {
  const bytes = Buffer.from([0, 1, 2, 255, 0])
  for (const failed of [false, true]) {
    let file
    const ctx = context('POST', '/images/load', {}, { req: Readable.from([bytes]), command: async args => {
      file = args[3]
      assert.deepEqual(args, ['image', 'load', '--input', file])
      assert.deepEqual(await readFile(file), bytes)
      if (failed) throw new Error('bad archive')
      return `${name}\n${alias}\n`
    } })
    if (failed) await assert.rejects(request(ctx), /bad archive/)
    else assert.equal((await request(ctx)).value.stream, `Loaded image: ${name}\nLoaded image: ${alias}\n`)
    await assert.rejects(access(dirname(file)), { code: 'ENOENT' })
  }
})

test('other routes pass through without invoking the CLI', async () => {
  for (const path of ['/containers/json', '/images/test/push', '/images/prune']) {
    const ctx = context('POST', path)
    assert.equal(await imageRoute(ctx), false)
    assert.deepEqual(ctx.calls, [])
  }
})
