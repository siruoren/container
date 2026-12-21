// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { availableParallelism, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { saveMachineSettings } from '../machineSettings.mjs'
import { isUsbKernel, machineKernelPath, usbKernelPath, usbRunArguments } from '../usb.mjs'

const MiB = 2 ** 20
const settings = { id: 'dev-linux', cpus: 1, memoryMiB: 1536, homeMount: 'none' }
const command = ['machine', 'set', '--name', settings.id]
const kernel = '/private/tmp/test kernel/bzImage'
function fixture(snapshot = {}) {
  const calls = []
  const deps = {
    async inspectMachine(id) {
      assert.equal(id, settings.id)
      return { id, status: 'running', cpus: 1, memory: 1536 * MiB, homeMount: 'none', usb: false, customKernel: false, ...snapshot }
    },
    async runCLI(args) { calls.push(args) },
    async machineKernelPath() { return kernel },
  }
  return { calls, deps, save: patch => saveMachineSettings({ ...settings, ...patch }, deps) }
}

test('machines prefer the HID kernel without helpers and honor an explicit root without falling back', async t => {
  const home = await mkdtemp(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'machine-kernel-'))
  const previous = { HOME: process.env.HOME, CONTAINER_USB_ROOT: process.env.CONTAINER_USB_ROOT }
  t.after(async () => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await rm(home, { recursive: true, force: true })
  })
  process.env.HOME = home
  delete process.env.CONTAINER_USB_ROOT
  const base = join(home, '.local/share/container-intel')
  const hid = join(base, 'usb-hid')
  const legacy = join(base, 'usb')
  assert.equal(await machineKernelPath(), undefined)
  await mkdir(join(legacy, 'bin'), { recursive: true })
  await writeFile(join(legacy, 'bzImage'), 'kernel')
  if (process.platform !== 'darwin' || process.arch !== 'x64') {
    process.env.CONTAINER_USB_ROOT = legacy
    assert.equal(await machineKernelPath(), undefined)
    return
  }
  assert.equal(await machineKernelPath(), join(legacy, 'bzImage'))
  await mkdir(hid)
  await writeFile(join(hid, 'bzImage'), '')
  assert.equal(await machineKernelPath(), join(legacy, 'bzImage'))
  await writeFile(join(hid, 'bzImage'), 'hid kernel')
  assert.equal(await machineKernelPath(), join(hid, 'bzImage'))
  assert.ok(isUsbKernel(join(hid, 'bzImage')) && isUsbKernel(join(legacy, 'bzImage')))
  assert.equal(isUsbKernel(join(home, 'other/bzImage')), false)
  await assert.rejects(usbKernelPath(), /助手/)
  await writeFile(join(legacy, 'host'), 'host', { mode: 0o700 })
  await writeFile(join(legacy, 'bin/usb-guest'), 'guest', { mode: 0o700 })
  assert.equal(await usbKernelPath(), join(legacy, 'bzImage'))
  assert.deepEqual(await usbRunArguments('linux/amd64'), [
    '--kernel', join(legacy, 'bzImage'), '--volume', `${legacy}/bin:/run/container-usb:ro`, '--label=io.container.usb=true',
  ])
  process.env.CONTAINER_USB_ROOT = join(home, 'explicit build')
  const explicit = join(process.env.CONTAINER_USB_ROOT, 'bzImage')
  await assert.rejects(machineKernelPath(), /CONTAINER_USB_ROOT.*explicit build\/bzImage/)
  await mkdir(explicit, { recursive: true })
  await assert.rejects(machineKernelPath(), /CONTAINER_USB_ROOT/)
  await rm(explicit, { recursive: true })
  await writeFile(explicit, 'configured kernel')
  assert.equal(await machineKernelPath(), explicit)
  assert.ok(isUsbKernel(explicit))
  await assert.rejects(usbKernelPath(), /助手/)
  const { save, deps, calls } = fixture({ status: 'stopped' })
  deps.machineKernelPath = machineKernelPath
  await save({ usb: true })
  assert.deepEqual(calls, [[...command, `kernel=${explicit}`]])
})

test('rejects invalid field types, host limit violations and browser-supplied kernel paths before inspecting', async () => {
  const { deps, save, calls } = fixture()
  let inspected = false
  deps.inspectMachine = async () => { inspected = true }
  for (const body of [null, [], 'settings', {}]) await assert.rejects(saveMachineSettings(body, deps))
  for (const patch of [
    { id: '--help' }, { id: 'dev/linux' }, { id: ['dev-linux'] }, { id: 'a'.repeat(58) },
    { cpus: '1' }, { cpus: 0 }, { cpus: 1.5 }, { cpus: availableParallelism() + 1 },
    { memoryMiB: 1023 }, { memoryMiB: '1536' }, { memoryMiB: NaN }, { memoryMiB: Math.floor(totalmem() / MiB) + 1 },
    { homeMount: 'all' }, { homeMount: ['ro'] }, { usb: null }, { usb: false }, { usb: 'true' }, { kernel: '/tmp/other' }, { kernelPath: kernel },
  ]) await assert.rejects(save(patch))
  assert.equal(inspected, false)
  assert.deepEqual(calls, [])
})

test('saves only changed boot settings in one command, with exact MiB and no restart', async () => {
  const { save, calls } = fixture({ cpus: 2 })
  assert.deepEqual(await save({ memoryMiB: 1793, homeMount: 'ro', usb: true }), { ok: true })
  assert.deepEqual(calls, [[...command, 'cpus=1', 'memory=1793M', 'home-mount=ro', `kernel=${kernel}`]])
})

test('preserves unchanged memory down to bytes, and skips empty writes', async () => {
  const memory = 1536 * MiB + 4096
  const { save, calls } = fixture({ memory, status: 'stopped' })
  assert.deepEqual(await save({ memoryMiB: memory / MiB }), { ok: true })
  assert.deepEqual(calls, [])
  await save({ memoryMiB: memory / MiB, homeMount: 'rw' })
  await assert.rejects(save({ memoryMiB: 1536.5 }), /整数/)
  assert.deepEqual(calls, [[...command, 'home-mount=rw']])
})

test('hardware edits never change a kernel, and the built-in drivers cannot be removed or reselected', async () => {
  for (const usb of [false, true]) {
    const { save, calls, deps } = fixture({ usb })
    deps.machineKernelPath = async () => assert.fail('unexpected kernel lookup')
    await save({ homeMount: 'ro' })
    await save({ memoryMiB: 1024 })
    await assert.rejects(save({ usb: false, homeMount: 'rw' }), /内核切换/)
    if (usb) await assert.rejects(save({ usb: true, homeMount: 'rw' }), /已使用/)
    assert.deepEqual(calls, [[...command, 'home-mount=ro'], [...command, 'memory=1024M']])
  }
})

test('keeps custom and non-amd64 kernels when changing other settings and rejects attempts to replace them', async () => {
  for (const [snapshot, error] of [[{ customKernel: true }, /自定义内核/], [{ platform: { architecture: 'arm64' } }, /amd64/]]) {
    const { save, calls } = fixture(snapshot)
    await save({ homeMount: 'rw' })
    await assert.rejects(save({ usb: true, homeMount: 'rw' }), error)
    assert.deepEqual(calls, [[...command, 'home-mount=rw']])
  }
})

test('guards the entire inspect and save operation against concurrent edits to the same machine', async () => {
  const { save, calls, deps } = fixture()
  const waiting = Promise.withResolvers()
  const inspect = deps.inspectMachine
  deps.inspectMachine = async id => { await waiting.promise; return inspect(id) }
  const first = save({ homeMount: 'ro' })
  try {
    await assert.rejects(save({ homeMount: 'rw' }), /正在进行/)
  } finally {
    waiting.resolve()
    await first
  }
  await save({ homeMount: 'rw' })
  assert.deepEqual(calls, [[...command, 'home-mount=ro'], [...command, 'home-mount=rw']])
})

test('does not write a stale target or partially apply a failed USB change, and propagates CLI failures', async () => {
  for (const snapshot of [{ id: 'other' }, { status: 'stopping' }, { status: 'unknown' }]) {
    const { save, calls } = fixture(snapshot)
    await assert.rejects(save({ homeMount: 'rw' }))
    assert.deepEqual(calls, [])
  }
  const { save, calls, deps } = fixture()
  deps.machineKernelPath = async () => undefined
  await assert.rejects(save({ homeMount: 'rw', usb: true }), /未找到.*USB/)
  deps.machineKernelPath = async () => { throw new Error('missing kernel') }
  await assert.rejects(save({ homeMount: 'rw', usb: true }), /missing kernel/)
  assert.deepEqual(calls, [])
  deps.runCLI = async () => { throw new Error('set failed') }
  await assert.rejects(save({ homeMount: 'ro' }), /set failed/)
})
