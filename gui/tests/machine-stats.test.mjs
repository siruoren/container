// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import test from 'node:test'
import { machineStats } from '../machineStats.mjs'

const machine = {
  id: 'vm-dev-stats-test', containerId: 'vm-dev-stats-test-abcdef', status: 'running', cpus: 2,
  memory: 2 ** 30, diskSize: 47058944, userSetup: { uid: 501, gid: 20 },
}
const row = {
  id: machine.containerId, cpuUtilization: 1.25, cpuUsageUsec: 16120, numProcesses: 7,
  memoryUsageBytes: 2875392, memoryLimitBytes: 2 ** 30, networkRxBytes: 4554, networkTxBytes: 426,
  blockReadBytes: 1581056, blockWriteBytes: 0,
}
const df = `Filesystem           1024-blocks    Used Available Capacity Mounted on
/dev/vdb             528432952      8792 528407776   0% /`
const filesystem = { totalBytes: 528432952 * 1024, usedBytes: 8792 * 1024, availableBytes: 528407776 * 1024 }

function sample(read, info = machine) {
  return machineStats(machine.id, async (args, json) => {
    if (args[0] === 'machine') {
      assert.deepEqual(args, ['machine', 'inspect', machine.id])
      assert.equal(json, true)
      return [info]
    }
    return read(args, json)
  })
}

test('uses only the backing container and machine user, keeping host allocation separate from guest usage', async () => {
  const commands = []
  const start = Date.now()
  const { sampledAt, ...result } = await sample((args, json) => {
    commands.push([args, json])
    if (args[0] === 'stats') return [{ id: machine.id, numProcesses: 999 }, { ...row, extra: 1 }]
    return df
  })
  assert.deepEqual(commands, [
    [['stats', '--no-stream', '--format', 'json', machine.containerId], true],
    [['exec', '--uid', '501', '--gid', '20', machine.containerId, 'df', '-Pk', '/'], undefined],
  ])
  assert.ok(start <= sampledAt && sampledAt <= Date.now())
  assert.deepEqual(result, { ...row, id: machine.id, containerId: machine.containerId, diskSize: 47058944, filesystem })
})

test('pending configuration changes cannot override runtime limits or fill in a missing limit', async () => {
  const saved = { ...machine, cpus: 8, memory: 8 * 2 ** 30 }
  for (const memoryLimitBytes of [2 ** 30, undefined]) {
    const result = await sample(args => args[0] === 'stats' ? [{ ...row, memoryLimitBytes }] : df, saved)
    assert.equal(result.memoryLimitBytes, memoryLimitBytes)
    assert.equal('memory' in result, false)
    assert.equal('cpus' in result, false)
  }
})

test('a stopped machine or unverified backing ID prevents all sampling commands', async () => {
  const calls = []
  for (const patch of [{ status: 'stopped' }, { containerId: undefined }, { containerId: 'other-abcdef' }, { id: 'different' }]) {
    await assert.rejects(sample(args => calls.push(args), { ...machine, ...patch }))
  }
  assert.deepEqual(calls, [])
})

test('a missing df, wrong mount, invalid byte count or absent user does not erase valid counters', async () => {
  for (const output of [null, '/dev/vdb 20 1 19 5% /home', 'fs 40 -2 20 1% /', 'fs 20 15 10 5% /', 'fs 99999999999999999 0 0 0% /']) {
    const result = await sample(args => {
      if (args[0] === 'stats') return [row]
      if (output === null) throw new Error('df unavailable')
      return output
    })
    assert.equal(result.filesystem, undefined)
    assert.equal(result.cpuUtilization, 1.25)
    assert.equal(result.blockWriteBytes, 0)
  }
  const calls = []
  await sample(args => {
    calls.push(args[0])
    return [row]
  }, { ...machine, userSetup: undefined })
  assert.deepEqual(calls, ['stats'])
})

test('missing or unrelated stats leave counters unavailable and preserve actual df readings', async () => {
  for (const rows of [[], null, [{ id: 'other', numProcesses: 7 }], [
    { id: machine.containerId, numProcesses: '7', networkRxBytes: -1, cpuUtilization: null, blockReadBytes: 0.1 },
  ]]) {
    const result = await sample(args => args[0] === 'stats' ? rows : 'disk name 500 0 499 0% /\r\n')
    assert.deepEqual(result.filesystem, { totalBytes: 512000, usedBytes: 0, availableBytes: 510976 })
    assert.equal(result.numProcesses, undefined)
    assert.equal(result.networkRxBytes, undefined)
    assert.equal(result.cpuUtilization, undefined)
    assert.equal(result.blockReadBytes, undefined)
    assert.ok(Number.isSafeInteger(result.sampledAt))
  }
})

test('both sources failing produces an actionable error', async () => {
  await assert.rejects(sample(() => { throw new Error('unavailable') }), /无法采集资源数据/)
  await assert.rejects(sample(args => args[0] === 'stats' ? [{ id: machine.containerId }] : ''), /无法采集资源数据/)
})
