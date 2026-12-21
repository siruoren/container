import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { WebSocket } from 'ws'
import { sessionURL } from '../session.mjs'
import { attachTerminal } from '../terminal.mjs'

// Exercise real WS and PTY transports against a disposable CLI, without invoking container.
const fixture = String.raw`#!/usr/bin/env node
const { appendFileSync } = require('node:fs')
const log = value => appendFileSync(__filename + '.log', JSON.stringify(value) + '\n')
const args = process.argv.slice(2)
if (args[1] === 'inspect') {
  const id = args[2]
  const machine = { id, status: 'running', containerId: id + '-a17b09', userSetup: { uid: 1500, gid: 1600, home: '/home/dev' } }
  if (id === 'pending') process.on('SIGTERM', () => { log('aborted'); process.exit() })
  log(args)
  if (id === 'bad-json') return console.log('no data')
  if (id === 'missing') process.exit(1)
  if (id === 'other') machine.id = 'unrelated'
  if (id === 'stopped' || id === 'stopping') machine.status = id
  if (id === 'no-guest') delete machine.containerId
  if (id === 'wrong-guest') machine.containerId = 'other-a17b09'
  if (id === 'bad-guest') machine.containerId = id + '-INVALID'
  if (id === 'no-user') delete machine.userSetup
  if (id === 'root-user') machine.userSetup.uid = 0
  if (id === 'bad-group') machine.userSetup.gid = -1
  if (id === 'bad-home') machine.userSetup.home = '--root'
  setTimeout(() => console.log(JSON.stringify([machine])), id === 'pending' ? 5000 : 20)
} else {
  log(args)
  if (!process.stdin.isTTY || !process.stdout.isTTY) process.exit(2)
  if (args.includes('just-stopped-a17b09')) {
    console.error('container is not running')
    process.exitCode = 1
    return
  }
  setTimeout(() => process.exit(3), 5000).unref()
  process.on('SIGHUP', () => { log('hung up'); process.exit() })
  process.stdin.setRawMode(true)
  process.stdin.on('data', data => {
    if (String(data) === 'exit') process.exit()
    process.stdout.write('input=' + data)
  })
  const size = () => process.stdout.write(process.stdout.columns + 'x' + process.stdout.rows + ' ')
  process.stdout.on('resize', size)
  size()
}
`

async function setup(t) {
  const dir = await mkdtemp(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'gui-pty-'))
  const cli = join(dir, 'fixture.cjs')
  const server = createServer()
  const clients = []
  t.after(async () => {
    for (const client of clients) client.terminate()
    await new Promise(resolve => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  })
  await writeFile(cli, fixture, { mode: 0o700 })
  await writeFile(cli + '.log', '')
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const host = `127.0.0.1:${server.address().port}`
  const origin = `http://${host}`
  const token = new URL(sessionURL(origin)).hash.slice(1)
  attachTerminal(server, host, origin, cli)
  function connect(path, options = {}, query = `?token=${token}`) {
    const ws = new WebSocket(`ws://${host}/api/terminal/${path}${query}`, { origin, ...options })
    clients.push(ws)
    const frames = []
    ws.on('message', frame => frames.push(frame.toString()))
    return { ws, frames, send: data => ws.send(JSON.stringify(data)) }
  }
  async function calls() {
    return (await readFile(cli + '.log', 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  }
  // A cold CLI launch can exceed node:test's default one-second wait on macOS.
  const waitFor = check => t.waitFor(check, { timeout: 5000 })
  return { connect, calls, token, waitFor }
}

test('only a same-origin authenticated request with a valid target and explicit role can upgrade', async t => {
  const { connect, calls, token } = await setup(t)
  const path = 'machine/dev-vm/user'
  for (const [target, options, query] of [
    [path, { origin: 'http://localhost' }], [path, { headers: { host: 'localhost' } }],
    [path, {}, ''], [path, {}, '?token=wrong'], [path, {}, `?token=${token}&root=true`],
    [path, {}, `?token=${token}&token=${token}`], ['machine/dev-vm'], ['machine/dev-vm/ROOT'],
    ['machine/dev-vm/root/extra'], ['machine/-bad/user'], ['machine/x/user'], ['machine/bad-/user'],
    ['machine/bad.name/root'], ['machine/dev%2Fvm/root'], [`machine/${'a'.repeat(58)}/user`],
  ]) {
    const { ws } = connect(target, options, query)
    const [error] = await once(ws, 'error')
    assert.match(error.message, /403/, target)
  }
  assert.deepEqual(await calls(), [])
})

test('user and root PTYs use login shell argv, relay size and input, and end on exit or disconnect', async t => {
  const { connect, calls, waitFor } = await setup(t)
  for (const role of ['user', 'root']) {
    const { ws, frames, send } = connect(`machine/dev-vm/${role}`)
    const closed = once(ws, 'close')
    await once(ws, 'open')
    send({ cols: 110, rows: 33 })
    send({ cols: 501, rows: 0 })
    await waitFor(() => assert.match(frames.join(''), /^ready110x33 /))
    send({ cols: 120, rows: 45 })
    await waitFor(() => assert.match(frames.join(''), /120x45 /))
    send({ input: 'hello' })
    await waitFor(() => assert.match(frames.join(''), /input=hello/))
    if (role === 'user') send({ input: 'exit' })
    else ws.close(1000)
    assert.equal((await closed)[0], 1000)
  }
  const inspect = ['machine', 'inspect', 'dev-vm']
  const guest = ['dev-vm-a17b09', '/sbin.machine/init', '-s']
  const user = ['exec', '--interactive', '--tty', '--uid', '1500', '--gid', '1600', '--workdir', '/home/dev', ...guest]
  const root = ['exec', '--interactive', '--tty', '--uid', '0', '--gid', '0', '--workdir', '/', ...guest]
  await waitFor(async () => assert.deepEqual(await calls(), [inspect, user, inspect, root, 'hung up']))
})

test('unavailable machines, mismatched instances and invalid identities never reach exec', async t => {
  const { connect, calls } = await setup(t)
  const ids = ['stopped', 'stopping', 'no-guest', 'wrong-guest', 'bad-guest', 'bad-json', 'missing', 'other',
    'no-user', 'root-user', 'bad-group', 'bad-home']
  for (const id of ids) {
    const { ws, frames } = connect(`machine/${id}/${id === 'stopped' ? 'root' : 'user'}`)
    const [code, reason] = await once(ws, 'close')
    assert.ok([1008, 1011].includes(code))
    assert.ok(reason.length)
    assert.deepEqual(frames, [])
  }
  assert.deepEqual(await calls(), ids.map(id => ['machine', 'inspect', id]))
})

test('a stop after inspect fails on the bound instance without booting or retrying', async t => {
  const { connect, calls } = await setup(t)
  const { ws, frames } = connect('machine/just-stopped/root')
  const [code, reason] = await once(ws, 'close')
  assert.equal(code, 1011)
  assert.ok(reason.length)
  assert.equal(frames[0], 'ready')
  assert.match(frames.slice(1).join(''), /container is not running/)
  assert.deepEqual(await calls(), [
    ['machine', 'inspect', 'just-stopped'],
    ['exec', '--interactive', '--tty', '--uid', '0', '--gid', '0', '--workdir', '/', 'just-stopped-a17b09', '/sbin.machine/init', '-s'],
  ])
})

test('disconnect during inspection aborts it without spawning a PTY', async t => {
  const { connect, calls, waitFor } = await setup(t)
  const { ws } = connect('machine/pending/root')
  const inspect = ['machine', 'inspect', 'pending']
  await waitFor(async () => assert.deepEqual(await calls(), [inspect]))
  ws.close()
  await waitFor(async () => assert.deepEqual(await calls(), [inspect, 'aborted']))
})

test('container shell keeps its original route and output protocol and rejects malformed input', async t => {
  const { connect, calls, waitFor } = await setup(t)
  const { ws, frames } = connect('old_container.1')
  await waitFor(() => assert.equal(frames.join(''), '80x24 '))
  ws.send('{')
  assert.equal((await once(ws, 'close'))[0], 1007)
  await waitFor(async () => assert.deepEqual(await calls(), [
    ['exec', '--interactive', '--tty', 'old_container.1', '/bin/sh'], 'hung up',
  ]))
})
