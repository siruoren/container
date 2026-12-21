// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createDNSService } from '../dns.mjs'

const create = { action: 'create', domain: 'test', confirmed: true }
const remove = { ...create, action: 'delete' }
const set = { ...create, action: 'setDefault', previous: null }
const clear = { ...create, action: 'clearDefault' }
const standard = name => `domain ${name}\nnameserver 127.0.0.1\nport 2053\n`

// All files are synthetic. Neither the real CLI nor AppleScript is executed.
async function fixture(t, { domains = [], active, config, platform = 'darwin', execute, properties = { dns: { domain: active } } } = {}) {
  const root = await mkdtemp(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'container-dns-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const configPath = join(root, 'container', 'config.toml')
  const resolverDir = join(root, 'resolver')
  const resolver = name => join(resolverDir, `containerization.${name}`)
  await mkdir(resolverDir, { mode: 0o755 })
  for (const name of domains) await writeFile(resolver(name), standard(name), { mode: 0o644 })
  if (config !== undefined) {
    await mkdir(join(root, 'container'))
    await writeFile(configPath, config, { mode: 0o600 })
  }
  const calls = [], prompts = []
  const service = createDNSService({
    cli: async (args, json) => {
      assert.equal(json, true)
      calls.push(args)
      if (args[1] === 'dns') return domains
      return properties
    },
    execute: async (...args) => { prompts.push(args); await execute?.() },
    platform, resolverDir, configPath, resolverOwner: process.getuid(),
  })
  return { ...service, calls, prompts, resolver, resolverDir, configPath, read: () => readFile(configPath, 'utf8') }
}

test('list shows active and saved DNS defaults separately, without exposing other config or prompting', async t => {
  const dns = await fixture(t, { domains: ['test', 'corp.local'], active: 'prev.test', config: '[dns]\ndomain = "test"\n[registry]\ndomain = "example.org"\n' })
  assert.deepEqual(await dns.dnsSettings(), {
    domains: [{ name: 'test', managed: true }, { name: 'corp.local', managed: false }],
    defaultDomain: 'test', activeDomain: 'prev.test',
  })
  assert.deepEqual(dns.calls, [
    ['system', 'dns', 'list', '--format', 'json'], ['system', 'property', 'list', '--format', 'json'],
  ])
  assert.equal(dns.prompts.length, 0)
})

test('validation and confirmation run before reading or writing DNS state', async t => {
  const dns = await fixture(t)
  for (const domain of ['', null, 1, ['test'], '-x.test', 'x-.test', 'a..test', '.test', 'test.', 'test\n', ' foo.test',
    'com', 'dev', 'corp.example.com', 'local', 'dev.local', 'localhost', '127.0.0.1', 'https://a.test', 'a.test:53',
    'a/b.test', 'a b.test', '雪.test', 'test&x.test', '*.test', '--localhost', 'a'.repeat(64) + '.test', 'foo.'.repeat(60) + 'test']) {
    await assert.rejects(dns.dnsAction({ ...create, domain }), /请输入/)
  }
  for (const body of [null, {}, { ...create, confirmed: 1 }, { ...create, confirmed: 'true' }, { ...create, action: 'restart' },
    { ...create, path: '/custom' }, { ...create, command: 'example' }, { ...create, localhost: '10.0.0.1' },
    { ...create, executable: 'example' }, { ...create, credentials: 'unexpected' }, { ...create, previous: null }]) {
    await assert.rejects(dns.dnsAction(body))
  }
  assert.equal(dns.calls.length, 0)
  assert.equal(dns.prompts.length, 0)
})

test('the machine resolver is independent of the default container domain', async t => {
  const dns = await fixture(t, { domains: ['machine'] })
  assert.deepEqual((await dns.dnsSettings()).domains, [{ name: 'machine', managed: true }])
  for (const body of [set, clear]) await assert.rejects(dns.dnsAction({ ...body, domain: 'machine' }), /请输入/)
  await assert.rejects(dns.dnsAction({ ...create, domain: 'other.machine' }), /请输入/)
  assert.equal(dns.prompts.length, 0)
  await dns.dnsAction({ ...remove, domain: 'machine' })
  const empty = await fixture(t)
  await empty.dnsAction({ ...create, domain: 'machine' })
  assert.equal(empty.prompts[0][1][3], 'machine')
  await assert.rejects(empty.read(), { code: 'ENOENT' })
})

test('each confirmed create/delete requests exactly one fixed macOS operation', async t => {
  const dns = await fixture(t, { domains: ['test'] })
  await assert.rejects(dns.dnsAction(create), /已存在/)
  await assert.rejects(dns.dnsAction({ ...remove, domain: 'missing.test' }), /常规/)
  assert.deepEqual(await dns.dnsAction({ ...create, domain: 'web-1.test' }), { ok: true })
  assert.deepEqual(await dns.dnsAction(remove), { ok: true })
  assert.equal(dns.prompts.length, 2)
  for (const [i, [program, args]] of dns.prompts.entries()) {
    assert.equal(program, '/usr/bin/osascript')
    const [flag, applescript, script, domain, prompt] = args
    assert.equal(flag, '-e')
    assert.match(applescript, /with administrator privileges/)
    assert.match(applescript, /quoted form of/)
    assert.equal(domain, i === 0 ? 'web-1.test' : 'test')
    assert.ok(prompt.includes(domain))
    assert.match(script, /port 2053/)
    assert.match(script, i === 0 ? /set -C/ : /cmp -s/)
    assert.doesNotMatch(script, /localhost|pfctl|sudo|CONTAINER_CLI|web-1\.test/)
    // Parse only, never execute the privileged command.
    execFileSync('/bin/sh', ['-n', '-c', script])
  }
})

test('non-standard, redirected, duplicate, or linked resolvers remain read-only, including after listing', async t => {
  const dns = await fixture(t, { domains: ['test', 'other.test', 'other.test'] })
  assert.equal((await dns.dnsSettings()).domains[0].managed, true)
  assert.equal((await dns.dnsSettings()).domains[1].managed, false)
  for (const content of [
    'domain test\nnameserver 127.0.0.1\nport 1053\noptions localhost:10.0.0.5\n',
    standard('test') + '# custom\n', standard('other.test'), standard('test').replace('127.0.0.1', '10.0.0.5'),
  ]) {
    await writeFile(dns.resolver('test'), content)
    await assert.rejects(dns.dnsAction(remove), /常规/)
    await assert.rejects(dns.dnsAction(set), /常规/)
  }
  await rm(dns.resolver('test'))
  await symlink(dns.resolver('other.test'), dns.resolver('test'))
  await assert.rejects(dns.dnsAction(remove))
  await writeFile(join(dns.resolverDir, 'new.test'), 'nameserver 10.0.0.1\n')
  await assert.rejects(dns.dnsAction({ ...create, domain: 'new.test' }), /已存在/)
  assert.equal(dns.prompts.length, 0)
})

test('cannot delete a saved or effective default, or change a stale selection', async t => {
  const dns = await fixture(t, { domains: ['test', 'old.test'], active: 'Old.TEST.', config: '[dns]\ndomain = "test"\n' })
  for (const domain of ['test', 'old.test']) await assert.rejects(dns.dnsAction({ ...remove, domain }), /默认域/)
  await assert.rejects(dns.dnsAction({ ...set, domain: 'old.test' }), /已更改/)
  await assert.rejects(dns.dnsAction({ ...clear, domain: 'old.test' }), /已更改/)
  assert.equal(dns.prompts.length, 0)
  assert.equal(await dns.read(), '[dns]\ndomain = "test"\n')
})

test('set and clear only change [dns].domain, preserving per-container overrides, comments and line endings', async t => {
  const before = '# config\r\n[container.dns]\r\ndomain = "corp.local"\r\n[dns] # host\r\n'
  const after = '# local\r\n[registry]\r\ndomain = "example.org"\r\n'
  const dns = await fixture(t, { domains: ['test'], config: before + "  domain = 'old.test'  " + after })
  await chmod(dns.configPath, 0o640)
  await dns.dnsAction({ ...set, previous: 'old.test' })
  assert.equal((await stat(dns.configPath)).mode & 0o777, 0o640)
  assert.equal(await dns.read(), before + "  domain = 'test'  " + after)
  await dns.dnsAction(clear)
  assert.equal(await dns.read(), before + after)
  await dns.dnsAction(set)
  assert.equal(await dns.read(), before + 'domain = "test"\r\n' + after)
  assert.equal(dns.prompts.length, 0)
  assert.ok(dns.calls.every(args => args[2] === 'list'))
})

test('creates missing user configuration and keeps the file after clearing for the next service startup', async t => {
  const dns = await fixture(t, { domains: ['test'] })
  await dns.dnsAction(set)
  assert.equal(await dns.read(), '[dns]\ndomain = "test"\n')
  await dns.dnsAction(clear)
  assert.equal(await dns.read(), '[dns]\n')
  assert.equal(dns.prompts.length, 0)
})

test('custom or ambiguous user settings are preserved without authorization', async t => {
  for (const config of ['dns.domain = "old.test"', '[dns]\ndomain = "corp.local"', '[dns]\n[dns]',
    '[dns]\ncustom = true', '[other]\ntext = """\n[dns]\n"""', '["dns"]\ndomain = "test"']) {
    const dns = await fixture(t, { domains: ['test'], config })
    assert.ok((await dns.dnsSettings()).readOnly)
    await assert.rejects(dns.dnsAction(set))
    assert.equal(await dns.read(), config)
    assert.equal(dns.prompts.length, 0)
  }
})

test('linked or read-only user files and writable resolver entries cannot be modified', async t => {
  const dns = await fixture(t, { domains: ['test'], config: '# user settings\n' })
  await chmod(dns.resolver('test'), 0o666)
  await assert.rejects(dns.dnsAction(remove))
  await chmod(dns.resolver('test'), 0o644)
  await chmod(dns.configPath, 0o444)
  await assert.rejects(dns.dnsAction(set))
  await rm(dns.configPath)
  await symlink(dns.resolver('test'), dns.configPath)
  await assert.rejects(dns.dnsAction(set))
  assert.equal(await dns.read(), standard('test'))
  assert.equal(dns.prompts.length, 0)
})

test('unsupported systems and unknown service configuration fail closed', async t => {
  for (const options of [{ platform: 'linux' }, { properties: {} }]) {
    const dns = await fixture(t, options)
    assert.ok((await dns.dnsSettings()).readOnly)
    await assert.rejects(dns.dnsAction(create))
    assert.equal(dns.prompts.length, 0)
  }
})

test('duplicate submissions cannot trigger a second prompt and cancellation releases the operation', async t => {
  const dns = await fixture(t, { execute: () => { throw { stderr: 'cancelled (-128)' } } })
  const first = dns.dnsAction(create)
  await assert.rejects(dns.dnsAction(create), /正在进行/)
  await assert.rejects(first, /已取消/)
  assert.equal(dns.prompts.length, 1)
  await assert.rejects(dns.dnsAction(create), /已取消/)
  assert.equal(dns.prompts.length, 2)
})
