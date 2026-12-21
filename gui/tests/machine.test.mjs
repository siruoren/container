import assert from 'node:assert/strict'
import test from 'node:test'
import { executeOperation } from '../control.mjs'
import { resolveMachine, validateMachine } from '../machineRootfs.mjs'
import { machineSystems, initProvider, systemReferences } from '../machineSystems.ts'

const machine = { id: 'dev-machine', cpus: '1', memory: '1G', homeMount: 'none', system: 'alpine' }
const limits = { cpus: 8, memory: 8 * 2 ** 30 }
const amd64 = { skip: process.arch !== 'x64' }
const image = (name, digest) => ({ configuration: { name }, variants: [{ platform: { os: 'linux', architecture: 'amd64' }, digest }] })

test('machine input validates the host limits, supported rootfs and home sharing mode', () => {
  for (const patch of [{ cpus: '0' }, { cpus: '9' }, { memory: '9G' }, { memory: '8GB' }, { system: 'unknown' },
    { homeMount: '' }, { homeMount: 'all' }, { id: 'dev.vm' }, { id: 'a' }, { id: 'a'.repeat(58) }, { id: '-test' },
    { system: 'custom', image: '--option' }]) {
    assert.throws(() => validateMachine({ ...machine, ...patch }, limits))
  }
  assert.equal(validateMachine({ ...machine, id: 'a'.repeat(57), memory: '8G', cpus: '8' }, limits).id, 'alpine')
  assert.equal(validateMachine({ ...machine, system: 'custom', image: 'localhost:5000/linux:dev' }, limits), null)
})

test('machine creation automatically chooses the installed kernel, falling back when absent', async () => {
  const calls = []
  const kernel = '/private/tmp/mock usb/bzImage'
  const custom = { ...machine, system: 'custom', image: 'localhost:5000/linux:dev' }
  const deps = {
    cli: async args => { calls.push(args); return custom.id },
    getKernel: async () => { calls.push('kernel'); return kernel },
  }
  const prefix = ['machine', 'create', '--progress', 'none']
  const args = ['--name=dev-machine', '--cpus=1', '--memory=1G', '--home-mount=none', custom.image]
  assert.equal(await executeOperation('machineCreate', custom, false, deps), custom.id)
  assert.equal(await executeOperation('machineCreate', custom, false, { ...deps, getKernel: async () => undefined }), custom.id)
  assert.deepEqual(calls, ['kernel', [...prefix, '--kernel', kernel, ...args], [...prefix, ...args]])
})

test('invalid USB options and client-supplied kernel paths are rejected before any CLI or kernel lookup', async () => {
  const calls = []
  const deps = { cli: async args => calls.push(args), getKernel: async () => calls.push('kernel') }
  for (const patch of [{ usb: 'true' }, { usb: 'false' }, { usb: true }, { usb: '1' }, { usb: null }, { usb: '/tmp/kernel' }, { kernel: '/tmp/kernel' },
    { usb: 'true', kernelPath: '/tmp/kernel' }, { usb: 'true', '--kernel': '/tmp/kernel' }]) {
    await assert.rejects(executeOperation('machineCreate', { ...machine, ...patch }, false, deps), /USB 选项无效|创建参数无效/)
  }
  assert.deepEqual(calls, [])
})

test('an explicit but broken kernel location fails before pulling or preparing the rootfs', async () => {
  const calls = []
  const deps = { cli: async args => calls.push(args), getKernel: async () => { throw new Error('kernel unavailable') } }
  await assert.rejects(executeOperation('machineCreate', { ...machine, system: 'ubuntu' }, false, deps), /kernel unavailable/)
  assert.deepEqual(calls, [])
})

test('preset creation adds the USB kernel only to the final machine create command', amd64, async () => {
  const spec = machineSystems[0]
  const calls = []
  const deps = {
    cli: async args => {
      calls.push(args)
      if (args[1] === 'list') return [image(spec.image, 'sha256:cached-template')]
    },
    getKernel: async () => '/private/tmp/mock/bzImage',
  }
  await executeOperation('machineCreate', machine, false, deps)
  assert.deepEqual(calls, [
    ['image', 'list', '--verbose', '--format', 'json'],
    ['machine', 'create', '--progress', 'none', '--kernel', '/private/tmp/mock/bzImage', '--name=dev-machine', '--cpus=1', '--memory=1G', '--home-mount=none', spec.image],
  ])
})

test('Alpine keeps its bundled init, sets inittab and installs sudo in a separate cached template', amd64, async () => {
  const spec = machineSystems.find(s => s.id === 'alpine')
  const [base] = systemReferences(spec)
  assert.equal(base, 'docker.io/library/alpine:3.22')
  assert.equal(spec.image, 'localhost/container-machines/alpine:3.22-sudo-v2')
  const calls = []
  const cli = async args => {
    calls.push(args)
    if (args[1] === 'list') return [image(base, `sha256:${spec.digest}`)]
  }
  const results = await Promise.all(['first', 'second'].map(id => resolveMachine(cli, { ...machine, id, image: 'somewhere/other:latest' })))
  assert.deepEqual(results.map(row => row.image), [spec.image, spec.image])
  const name = calls[1][calls[1].indexOf('--name') + 1]
  assert.match(name, /^rootfs-/)
  const script = calls[1].at(-4)
  assert.match(script, /::sysinit:\/bin\/true/)
  assert.match(script, /apk add --no-cache sudo/)
  assert.match(script, /visudo -c/)
  assert.deepEqual(calls, [
    ['image', 'list', '--verbose', '--format', 'json'],
    ['run', '--progress', 'none', '--platform', 'linux/amd64', '--name', name,
      '--entrypoint', '/bin/sh', base, '-ec', script, 'machine-template', 'default', ''],
    ['commit', name, spec.image],
    ['delete', name],
  ])
  const cached = await resolveMachine(async args => {
    assert.deepEqual(args, ['image', 'list', '--verbose', '--format', 'json'])
    return [image(base, `sha256:${spec.digest}`), image(spec.image, 'sha256:cached-template')]
  }, machine)
  assert.equal(cached.image, spec.image)
})

test('Alpine pulls only its pinned source when the local tag differs, cleans up failed preparation and retries', amd64, async () => {
  const spec = machineSystems.find(s => s.id === 'alpine')
  const [base, pinned] = systemReferences(spec)
  const calls = []
  const cli = async args => {
    calls.push(args)
    if (args[1] === 'list') return [image(base, 'sha256:other')]
    if (args[0] === 'commit') throw new Error('commit failed')
  }
  await assert.rejects(resolveMachine(cli, machine), /commit failed/)
  assert.deepEqual(calls.map(args => args[0]), ['image', 'image', 'run', 'commit', 'delete'])
  assert.deepEqual(calls[1], ['image', 'pull', '--progress', 'none', '--platform', 'linux/amd64', pinned])
  assert.equal(calls[2].at(-6), pinned)
  assert.deepEqual(calls.at(-1), ['delete', calls.at(-2)[1]])
  const retried = await resolveMachine(async args => {
    assert.equal(args[1], 'list')
    return [image(spec.image, 'sha256:cached-template')]
  }, machine)
  assert.equal(retried.image, spec.image)
})

test('retries only builder cleanup when the runtime times out after a commit', amd64, async () => {
  const spec = machineSystems[0]
  const calls = []
  const result = await resolveMachine(async args => {
    calls.push(args)
    if (args[1] === 'list') return [image(systemReferences(spec)[0], `sha256:${spec.digest}`)]
    if (args[0] === 'delete' && calls.at(-2)[0] === 'commit') throw new Error('XPC timeout')
  }, machine)
  assert.equal(result.image, spec.image)
  assert.deepEqual(calls.map(args => args[0]), ['image', 'run', 'commit', 'delete', 'delete'])
  assert.deepEqual(calls.at(-1), calls.at(-2))
})

test('an incompatible Alpine template is left untouched', amd64, async () => {
  const spec = machineSystems.find(s => s.id === 'alpine')
  const unsupported = image(spec.image, 'sha256:unsupported')
  unsupported.variants[0].platform.architecture = 'arm64'
  await assert.rejects(resolveMachine(async args => {
    assert.equal(args[1], 'list')
    return [unsupported]
  }, machine), /linux\/amd64/)
})

test('prepared rootfs is reused, missing inputs are fetched by digest, and parallel requests share preparation', amd64, async () => {
  const system = machineSystems.find(s => s.id === 'ubuntu')
  const calls = []
  const cli = async args => {
    calls.push(args)
    if (args[1] === 'list') return [image('docker.io/library/ubuntu:24.04', 'sha256:different')]
  }
  const results = await Promise.all(['one', 'two'].map(id => resolveMachine(cli, { ...machine, id, system: 'ubuntu' })))
  assert.deepEqual(results.map(r => r.id), ['one', 'two'])
  assert.ok(results.every(r => r.image === system.image))
  assert.deepEqual(calls.filter(a => a[1] === 'pull').map(a => a.at(-1)), [systemReferences(system)[1], systemReferences(initProvider)[1]])
  const [copy, install] = calls.filter(a => a[0] === 'run')
  assert.deepEqual(copy.slice(-3), ['cp', '/bin/busybox', '/out/init'])
  assert.match(install.at(-4), /^install -m 755 \/source\/init \/sbin\/init\nprintf /)
  assert.match(install.at(-4), /apt-get .*install sudo ca-certificates/)
  assert.ok(copy.includes('--network') && !install.includes('--network'))
  assert.equal(calls.filter(a => a[0] === 'commit').length, 1)
  assert.equal(calls.at(-1)[0], 'delete')
  const cached = await resolveMachine(async args => {
    assert.equal(args[1], 'list')
    return [image(system.image, 'sha256:cached')]
  }, { ...machine, system: 'ubuntu' })
  assert.equal(cached.image, system.image)
})

test('failed init assembly cleans up the temporary container and permits retry', amd64, async () => {
  const calls = []
  const cli = async args => {
    calls.push(args)
    if (args[1] === 'list') return []
    if (args[0] === 'commit') throw new Error('commit failed')
  }
  const request = { ...machine, system: 'debian' }
  await assert.rejects(resolveMachine(cli, request), /commit failed/)
  assert.deepEqual(calls.at(-1), ['delete', calls.at(-2)[1]])
  const system = machineSystems.find(s => s.id === 'debian')
  assert.equal((await resolveMachine(async () => [image(system.image, 'sha256:cached')], request)).image, system.image)
})
