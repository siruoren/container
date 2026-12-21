import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { machineAction, mutateMachine } from '../machines.mjs'

// Keep both the inspect stub and CLI inside a disposable fixture. No container installation is needed.
const originalCLI = process.env.CONTAINER_CLI
const limit = 2 * 1024 * 1024
let root, home, request
before(async () => {
  root = await mkdtemp(process.platform === 'darwin' ? '/private/tmp/machine-files-' : '/tmp/machine-files-')
  home = join(root, 'guest', 'home', 'dev')
  await mkdir(home, { recursive: true })
  await copyFile(new URL('../machineFiles.mjs', import.meta.url), join(root, 'machineFiles.mjs'))
  await writeFile(join(root, 'machines.mjs'), `
    export { mutateMachine } from ${JSON.stringify(new URL('../machines.mjs', import.meta.url).href)}
    export async function runningMachine(id) {
      if (id === 'stopped') throw new Error('stopped')
      return { id, status: 'running', containerId: 'dev-123abc', userSetup: {
        uid: id === 'root' ? 0 : 501, gid: id === 'invalid' ? undefined : 20, home: '/home/dev',
      } }
    }
  `)
  const cli = join(root, 'fake-cli')
  // Run the actual guest script. Emulate the Linux flags on stock macOS without requiring Homebrew.
  await writeFile(cli, `#!/bin/sh
set -eu
cd "$(dirname "$0")/guest"
[ "$1" = exec ]; shift
interactive=no
if [ "$1" = -i ]; then interactive=yes; shift; fi
[ "$1 $2 $3 $4 $5 $6 $7 $8 $9" = '--uid 501 --gid 20 --workdir / dev-123abc /bin/sh -c' ]
shift 9
script=$1; shift
if [ "$2" = upload ]; then [ "$interactive" = yes ]; else [ "$interactive" = no ]; fi
exec /bin/sh -c '
id() { if [ "$1" = -u ]; then printf 501; else printf 20; fi; }
stat() {
  if [ "$2" = %d ] && [ -f .fake-mount ]; then printf 999999999; return; fi
${process.platform === 'darwin' ? `
  case "$2" in
    %d) format=%d ;;
    %s) format=%z ;;
    "%d %A %s") format="%d %Sp %z" ;;
    *) exit 1 ;;
  esac
  shift 2
  command stat -f "$format" "$@"
}
ln() { [ "$1" = -T ] && command ln "$2" "$3"; }
mv() { [ "$1" = -fT ] && command mv -f "$2" "$3"; }
` : `  command stat "$@"
}`}
if [ "$7" = truncated ]; then cat() { head -c 1; }; fi
'"$script" "$@"
`, { mode: 0o700 })
  process.env.CONTAINER_CLI = cli
  const { machineFileRequest } = await import(pathToFileURL(join(root, 'machineFiles.mjs')))
  request = (action, body) => machineFileRequest(action, { id: 'dev', ...body })
})

after(async () => {
  if (originalCLI === undefined) delete process.env.CONTAINER_CLI
  else process.env.CONTAINER_CLI = originalCLI
  if (root) await rm(root, { recursive: true, force: true })
})

test('lists hidden and special names losslessly and transfers binary data at the size limit', async () => {
  const directory = `-中文 '"$() [*]`
  const name = '  文 件\t\n$(touch unexpected); `touch unexpected` & \\  '
  const path = `/home/dev/${directory}/${name}`
  const bytes = Buffer.alloc(limit).map((_, i) => i % 256)
  const content = bytes.toString('base64')
  await mkdir(join(home, directory))
  await writeFile(join(home, '.profile'), '')
  await writeFile(join(home, '..dots'), '')
  const result = await request('list')
  assert.equal(result.path, '/home/dev')
  assert.deepEqual(result.entries.map(e => e.name).sort(), ['.profile', '..dots', directory].sort())
  assert.equal(result.entries.find(e => e.name === directory).type, 'directory')
  assert.deepEqual(await request('list', { path: `/home/dev/${directory}` }), { path: `/home/dev/${directory}`, entries: [] })
  assert.deepEqual(await request('upload', { path, content }), { path, size: limit })
  const { entries } = await request('list', { path: `/home/dev/${directory}/` })
  assert.deepEqual(entries, [{ name, type: 'file', permissions: '-rw-------', size: limit }])
  assert.ok(bytes.equals(await readFile(join(home, directory, name))))
  const download = await request('download', { path })
  assert.equal(download.size, limit)
  assert.ok(download.content === content)
})

test('prevents accidental overwrites, including races, and handles empty files', async () => {
  const path = '/home/dev/new'
  const submit = overwrite => request('upload', { path, content: 'AA==', overwrite })
  const first = submit(false)
  await assert.rejects(submit(false), /操作正在进行/)
  assert.deepEqual(await first, { path, size: 1 })
  assert.deepEqual(await submit(false), { path, exists: true })
  assert.deepEqual(await submit('true'), { path, exists: true })
  assert.deepEqual(await request('upload', { path, overwrite: true, content: '' }), { path, size: 0 })
  assert.deepEqual(await request('download', { path }), { path, size: 0, content: '' })
})

test('uploads and start/restart exclude each other on the same machine only', async () => {
  const path = '/home/dev/lock-test'
  const upload = () => request('upload', { path, content: 'AQ==' })
  const busy = /操作正在进行/
  for (const action of ['start', 'restart']) {
    const options = { id: 'dev', containerId: 'dev-123abc', confirmed: true, action }
    let running = action === 'restart'
    await machineAction(options, async ([command, operation]) => {
      assert.equal(command, 'machine')
      await assert.rejects(upload(), busy)
      if (operation === 'inspect') return [{ id: 'dev', status: running ? 'running' : 'stopped', containerId: running ? options.containerId : null }]
      running = operation === 'run'
    })
  }
  assert.ok(!(await readdir(home)).includes('lock-test'))
  const pending = upload()
  // Let the inspect stub resolve so the upload has started its child process.
  await Promise.resolve()
  await assert.rejects(machineAction({ id: 'dev', action: 'restart', confirmed: true, containerId: 'dev-123abc' },
    async () => assert.fail('restart should not reach its CLI')), busy)
  await mutateMachine('another-vm', async () => {})
  assert.deepEqual(await pending, { path, size: 1 })
  await mutateMachine('dev', async () => {})
})

test('refuses partial, oversized or malformed transfers and leaves existing files intact', async () => {
  const path = '/home/dev/truncated'
  await writeFile(join(home, 'truncated'), 'original')
  await assert.rejects(request('upload', { path, content: 'YWJj', overwrite: true }), /不完整/)
  await mutateMachine('dev', async () => {})
  assert.equal(await readFile(join(home, 'truncated'), 'utf8'), 'original')
  assert.ok(!(await readdir(home)).some(name => name.startsWith('.machine-upload.')))
  const large = Buffer.alloc(limit + 1)
  await writeFile(join(home, 'large'), large)
  await assert.rejects(request('download', { path: '/home/dev/large' }), /2 MiB/)
  await assert.rejects(request('upload', { path, content: large.toString('base64') }), /2 MiB/)
  for (const content of ['!', 'Zg', 'YQ==\n', undefined]) await assert.rejects(request('upload', { path, content }), /Base64|内容/)
})

test('rejects symlinks, directories as file targets, unsafe paths, missing users and stopped machines', async () => {
  await mkdir(join(home, 'mounted'))
  await writeFile(join(home, 'mounted', '.fake-mount'), '')
  await assert.rejects(request('list', { path: '/home/dev/mounted' }), /挂载点/)
  await assert.rejects(request('upload', { path: '/home/dev/mounted/file', content: '' }), /挂载点/)
  await symlink('.', join(home, 'link'))
  await symlink('missing', join(home, 'dangling'))
  assert.equal((await request('list')).entries.find(e => e.name === 'link').type, 'other')
  for (const path of ['/home/dev', '/home/dev/link', '/home/dev/dangling', '/home/dev/link/file']) {
    await assert.rejects(request('upload', { path, content: '', overwrite: true }), /普通文件/)
    await assert.rejects(request('download', { path }), /普通文件/)
  }
  for (const path of ['relative', '/a/../b', '/.', '/a\0b', '/\ud800', `/${'x'.repeat(256)}`]) {
    await assert.rejects(request('list', { path }), /路径/)
  }
  for (const id of ['root', 'invalid', 'stopped']) await assert.rejects(request('list', { id }), /用户|stopped/)
  await assert.rejects(request('remove'), /未知/)
})
