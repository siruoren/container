// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { creationService } from '../machineCreation.mjs'
import { machineSystems } from '../machineSystems.ts'

const vm = { id: 'progress-qa', system: 'alpine', cpus: '1', memory: '1G', homeMount: 'none' }
const amd64 = { skip: process.arch !== 'x64' }
const custom = { ...vm, system: 'custom', image: 'example.invalid/linux:test' }
const guest = { id: vm.id, status: 'running', containerId: `${vm.id}-fed367`, ipAddress: '192.0.2.8' }
async function settle(job) {
  for (let i = 0; i < 50 && job.status === 'running'; i++) await setImmediate()
  assert.notEqual(job.status, 'running')
}

function fixture(handle, values = vm) {
  const calls = []
  const service = creationService({ getKernel: async () => '/build/bzImage', cli: async (args, json, line) => {
    calls.push(args)
    if (args[0] === 'machine' && args[1] === 'list') return []
    if (args[1] === 'inspect') return [guest]
    return handle?.(args, line) ?? []
  } })
  const body = { id: randomUUID(), values }
  const job = service.start(body)
  return { calls, service, job, body }
}

test('reports actual guest signals, separates boot, and does not repeat the same task', amd64, async () => {
  const gate = Promise.withResolvers()
  const launched = Promise.withResolvers()
  const { calls, service, job, body } = fixture((args, notify) => {
    if (args[0] === 'run') {
      launched.resolve(notify)
      return gate.promise
    }
  })
  assert.equal(job.steps[0].status, 'running')
  const notify = await launched.promise
  assert.strictEqual(service.start(body), job)
  assert.strictEqual(service.get(body.id), job)
  const stage = () => job.steps.find(step => step.status === 'running').id
  assert.equal(stage(), 'image')
  notify('VM_STAGE_INDEX')
  assert.equal(stage(), 'index')
  notify('VM_STAGE_SUDO')
  assert.equal(stage(), 'sudo')
  gate.resolve()
  await settle(job)
  assert.equal(job.status, 'succeeded')
  assert.ok(job.steps.every(step => step.status === 'done' && step.finishedAt >= step.startedAt))
  assert.equal(job.ip, guest.ipAddress)
  assert.equal(job.created, true)
  const create = calls.filter(args => args[1] === 'create')
  assert.equal(create.length, 1)
  assert.ok(create[0].includes('--no-boot') && create[0].includes('/build/bzImage'))
  assert.deepEqual(calls.at(-2), ['machine', 'run', '--name', vm.id, '--', '/bin/true'])
})

test('a cached template skips software installation, without skipping status checks', amd64, async () => {
  const { job, calls } = fixture(args => args[1] === 'list' ? [{ configuration: { name: machineSystems[0].image }, variants: [{ platform: { os: 'linux', architecture: 'amd64' } }] }] : [])
  await settle(job)
  assert.deepEqual(job.steps.filter(row => row.status === 'skipped').map(row => row.id), ['index', 'sudo', 'template'])
  assert.equal(calls.at(-1)[1], 'inspect')
})

test('failed software index reports an actionable stage without storing shell arguments', amd64, async () => {
  const { job, calls } = fixture(args => {
    if (args[0] === 'run') throw Object.assign(new Error('Command failed: private script'), { code: 45 })
  })
  await settle(job)
  assert.equal(job.steps.find(step => step.status === 'failed').id, 'index')
  assert.match(job.error, /软件索引/)
  assert.match(job.hint, /软件源/)
  assert.ok(!JSON.stringify(job).includes('private script'))
  assert.equal(calls.at(-1)[0], 'delete')
})

test('boot failure preserves the disk and directs the user to logs instead of creating again', async () => {
  const { job, calls } = fixture(args => {
    if (args[1] === 'run') throw Object.assign(new Error('boot failed'), { stderr: 'Warning! Running debug build.\nNo init in image' })
  }, custom)
  await settle(job)
  assert.equal(job.created, true)
  assert.equal(job.error, 'No init in image')
  assert.match(job.hint, /启动日志/)
  assert.equal(job.steps.find(step => step.status === 'failed').id, 'boot')
  assert.equal(calls.filter(args => args[1] === 'create').length, 1)
  assert.ok(!calls.some(args => args.includes('delete')))
})
