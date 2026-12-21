// SPDX-License-Identifier: Apache-2.0
import test from 'node:test'
import assert from 'node:assert/strict'
import { machinePackages, updateMachinePackages, publicRoots } from '../machinePackages.mjs'
import { resolveMachine } from '../machineRootfs.mjs'
import { resolveMirror } from '../machineMirrors.ts'
import { machineSystems, templateImage } from '../machineSystems.ts'
import { mutateMachine } from '../machines.mjs'

const id = 'dev-ubuntu'
const containerId = `${id}-123abc`
const vm = { id, containerId, status: 'running', userSetup: { uid: 501, gid: 20 }, image: { reference: 'localhost/container-machines/ubuntu:24.04-init-v1' } }
const body = { id, containerId, action: 'mirror', mirror: 'ustc', confirmed: true }
const inspect = async () => vm
const available = (mirror, sudo = false) => `${sudo ? 'installed' : 'missing'}\n${JSON.stringify({ url: mirror && resolveMirror('ubuntu', mirror).url, hasBackup: mirror !== 'default' })}`

test('inspects recognized templates as a normal user and preserves manual sources', async () => {
  for (const entry of [{ ...vm, status: 'stopped' }, { ...vm, image: { reference: 'localhost/other:custom' } }]) {
    assert.equal(await machinePackages(entry, assert.fail), undefined)
  }
  const result = await machinePackages(vm, async args => {
    assert.deepEqual(args.slice(0, 6), ['exec', '--uid', '501', '--gid', '20', containerId])
    return available(null)
  })
  assert.deepEqual(result, { system: 'ubuntu', mirror: 'custom', sudo: false, canRestore: false })
  await assert.rejects(updateMachinePackages(body, async () => available(null), inspect), /手动修改/)
})

test('no software changes without confirmation, active identity and exact catalog identifiers', async () => {
  for (const patch of [{ confirmed: false }, { action: 'update' }, { containerId: `${id}-654321` }, { mirror: null },
    { mirror: 'https://other.invalid/' }, { mirror: 'default', url: 'untrusted' }, { action: 'sudo' }]) {
    await assert.rejects(updateMachinePackages({ ...body, ...patch }, assert.fail, inspect), e => e.code !== 'ERR_ASSERTION')
  }
  await mutateMachine(id, () => assert.rejects(updateMachinePackages(body, assert.fail, inspect), /正在进行/))
})

test('switching and restoring use fixed arguments and verify the resulting source', async () => {
  for (const mirror of ['ustc', 'default']) {
    const next = resolveMirror('ubuntu', mirror)
    let current = mirror === 'default' ? 'ustc' : 'default'
    let writes = 0
    await updateMachinePackages({ ...body, mirror }, async (args, input) => {
      if (!args.includes('0')) return available(current)
      writes++
      assert.ok(args.includes(containerId))
      assert.deepEqual(args.slice(-2), mirror === 'default' ? ['default', ''] : [next.url, next.security])
      assert.equal(input, mirror === 'default' ? undefined : publicRoots)
      current = mirror
    }, inspect)
    assert.equal(writes, 1)
  }
  await assert.rejects(updateMachinePackages(body, async () => available('default'), inspect), /无法确认/)
})

test('installing sudo checks non-interactive elevation as the actual guest user', async () => {
  const sudo = { id, containerId, action: 'sudo', confirmed: true }
  const calls = []
  const run = async args => {
    calls.push(args)
    if (args.includes('/usr/bin/sudo')) return '0'
    return available('default')
  }
  await updateMachinePackages(sudo, run, inspect)
  assert.equal(calls.length, 3)
  assert.match(calls[1].at(-2), /apt-get .*install sudo/)
  assert.deepEqual(calls[2], ['exec', '--uid', '501', '--gid', '20', containerId, '/usr/bin/sudo', '-n', '/usr/bin/id', '-u'])
  await assert.rejects(updateMachinePackages(sudo, async () => available('default', true), inspect), /免密权限验证失败/)
})

const values = { id, system: 'ubuntu', cpus: '1', memory: '1G', homeMount: 'none' }
test('custom images and unknown source IDs cannot trigger package scripts', async () => {
  for (const mirror of [false, '', null, 'ftp://mirror.invalid', 'default\n', '-y']) {
    await assert.rejects(resolveMachine(assert.fail, { ...values, mirror }), /软件源/)
  }
  await assert.rejects(resolveMachine(assert.fail, { ...values, mirror: 'ustc', system: 'custom', image: 'demo' }), /自定义/)
})

test('template preparation is deduplicated by distro AND mirror and skips failed installations', { skip: process.arch !== 'x64' }, async () => {
  const system = machineSystems.find(s => s.id === 'ubuntu')
  const commits = []
  const calls = []
  const cli = async args => {
    calls.push(args)
    if (args[1] === 'list') return [{ configuration: { name: vm.image.reference } }]
    if (args[0] === 'commit') commits.push(args.at(-1))
  }
  const results = await Promise.all(['ustc', 'ustc', 'cernet'].map(mirror => resolveMachine(cli, { ...values, mirror })))
  const targets = ['ustc', 'cernet'].map(m => templateImage(system, m))
  assert.deepEqual(results.map(r => r.image), [targets[0], ...targets])
  assert.deepEqual(commits.sort(), targets.sort())
  const builds = calls.filter(args => args.includes('machine-template'))
  assert.equal(builds.length, 2)
  assert.ok(builds.every(args => args.at(-4).includes('/source/roots.pem') && args.at(-2).startsWith('https://')))
  await assert.rejects(resolveMachine(async args => {
    if (args.includes('machine-template')) throw Object.assign(new Error(), { code: 45 })
    return cli(args)
  }, values), /软件索引/)
  assert.equal(commits.length, 2)
  assert.equal(calls.at(-1)[0], 'delete')
})
