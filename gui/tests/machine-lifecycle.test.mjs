// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import test from 'node:test'
import { executeOperation } from '../control.mjs'
import { machineAction, mutateMachine, runningMachine } from '../machines.mjs'

const id = 'test-vm'
const containerId = `${id}-a7bb01`
const running = { id, status: 'running', containerId }
const stopped = { id, status: 'stopped' }
const inspect = ['machine', 'inspect', id]
const boot = ['machine', 'run', '--name', id, '--', '/bin/true']
const stop = ['machine', 'stop', id]
function fixture(...snapshots) {
  const calls = []
  async function run(args, json) {
    calls.push(args)
    if (args[1] === 'inspect') {
      assert.ok(json)
      return [snapshots.shift()]
    }
  }
  function act(action, options = {}) {
    return machineAction({ id, action, confirmed: true, containerId, ...options }, run)
  }
  return { act, run, calls }
}

test('start and restart verify the newly booted instance, stop never starts it again', async () => {
  const next = { ...running, containerId: `${id}-012abc` }
  for (const [action, initial, commands] of [
    ['start', stopped, [inspect, boot, inspect]],
    ['stop', running, [inspect, stop]],
    ['restart', running, [inspect, stop, boot, inspect]],
    ['default', stopped, [inspect, ['machine', 'set-default', id]]],
    ['delete', stopped, [inspect, ['machine', 'delete', id]]],
  ]) {
    const { act, calls } = fixture(initial, next)
    assert.deepEqual(await act(action), { ok: true })
    assert.deepEqual(calls, commands)
  }
  const { act } = fixture(stopped, stopped)
  await assert.rejects(act('start'), /未运行/)
})

test('requires an explicit action, valid target and confirmation before issuing commands', async () => {
  const { act, calls } = fixture()
  for (const patch of [{ id: '' }, { id: '--default' }, { id: '../other' }, { confirmed: 'true' }, { confirmed: false }, { action: 'run' }]) {
    await assert.rejects(act('start', patch))
  }
  for (const op of ['machineStop', 'machineDelete', 'machineDefault']) {
    await assert.rejects(executeOperation(op, { id }, true), /操作不存在/)
  }
  assert.deepEqual(calls, [])
})

test('stale targets, invalid instance IDs and transitional states cannot trigger mutations', async () => {
  for (const [action, snapshot, options] of [
    ['stop', running, { containerId: undefined }], ['restart', running, { containerId: `${id}-aaaaaa` }],
    ['restart', stopped], ['delete', running], ['delete', { id, status: 'stopping' }], ['start', running],
    ['default', { id: 'other' }], ['stop', { ...running, containerId: 'wrong-a7bb01' }],
  ]) {
    const { act, calls } = fixture(snapshot)
    await assert.rejects(act(action, options))
    assert.deepEqual(calls, [inspect])
  }
  for (const data of [[], [running, running], [{ ...running, containerId: id }], [stopped], [{ ...running, containerId: 1 }]]) {
    await assert.rejects(runningMachine(id, async () => data))
  }
})

test('failed stops never boot another instance and release only this VM lock', async () => {
  const calls = []
  await assert.rejects(mutateMachine('other', async () => {
    try {
      await machineAction({ id, action: 'restart', containerId, confirmed: true }, async args => {
        calls.push(args)
        if (args[1] === 'inspect') return [running]
        throw new Error('stop failed')
      })
    } finally {
      await assert.rejects(mutateMachine('other', async () => {}), /正在进行/)
      await fixture(running).act('stop')
    }
  }), /stop failed/)
  assert.deepEqual(calls, [inspect, stop])
})
