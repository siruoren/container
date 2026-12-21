// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { constants } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

const execs = new Map()
const attachments = new Map()
const exits = new Map()
const maxRecentExits = 1024
const retention = 5 * 60_000

function forgetExit(id) {
  clearTimeout(exits.get(id)?.timer)
  exits.delete(id)
}

// Swift's status snapshot has no exit code. A new native container can reuse
// the same ID, so only reuse a result for the same creation date.
export function attachedExitCode(id, created) {
  const result = exits.get(id)
  if (result?.created === created) return result?.code
}

const flag = value => /^(1|true|t|yes)$/i.test(value ?? '')
const warning = Buffer.from('Warning! Running debug build. Performance may be degraded.\n')
const terminalWarning = Buffer.from('\x1b[33mWarning!\x1b[0m Running debug build. Performance may be degraded.\r\n')

function loadPty({ fail }) {
  try {
    const pty = createRequire(import.meta.url)(process.env.CONTAINER_DOCKER_PTY || '../../gui/node_modules/node-pty')
    if (typeof pty.spawn === 'function') return pty
  } catch { /* The optional native module may not be installed for this Node version. */ }
  fail(501, 'Interactive TTY requires node-pty. Install the GUI dependencies or set CONTAINER_DOCKER_PTY to the node-pty module path.')
}

function consoleSize(dimensions) {
  if (!Array.isArray(dimensions)) return
  const [rows, cols] = dimensions
  if ([rows, cols].every(value => Number.isInteger(value) && value > 0 && value <= 65535)) return { rows, cols }
}

function resize(ctx, item, created = item?.created) {
  const size = consoleSize(['h', 'w'].map(key => {
    const value = ctx.query.get(key)
    return /^\d+$/.test(value) ? Number(value) : 0
  }))
  if (!size) ctx.fail(400, 'Invalid terminal height or width')
  if (!item?.pty || item.created !== created) ctx.fail(409, 'No interactive terminal is attached')
  // docker run may resize between /attach and /start.
  item.size = size
  item.terminal?.resize(size.cols, size.rows)
  ctx.send(200)
}

function expire(map, id, item, cleanup) {
  return setTimeout(() => {
    if (map.get(id) !== item) return
    map.delete(id)
    cleanup?.()
  }, retention).unref()
}

function openStream({ socket, res }, tty) {
  const type = tty ? 'application/vnd.docker.raw-stream' : 'application/vnd.docker.multiplexed-stream'
  if (socket) {
    // Docker closes its write half even when it still needs to read all output.
    socket.allowHalfOpen = true
    socket.write(`HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Type: ${type}\r\n\r\n`)
    return socket
  }
  res.writeHead(200, { 'Content-Type': type })
  res.flushHeaders()
  return res
}

function write(target, tty, stream, data) {
  if (!data.length || target.destroyed || target.writableEnded) return true
  if (tty) return target.write(data)
  const header = Buffer.alloc(8)
  header[0] = stream
  header.writeUInt32BE(data.length, 4)
  return target.write(Buffer.concat([header, data]))
}

function forward(source, target, tty, channel, banner) {
  if (!channel) return source.resume()
  const resume = () => source.resume()
  function output(data) {
    if (!write(target, tty, channel, data)) {
      source.pause()
      target.once('drain', resume)
    }
  }
  // Only remove the CLI's initial debug banner. Stderr can be arbitrary bytes.
  let prefix = Buffer.alloc(0)
  function receive(data) {
    if (banner) {
      if (typeof data === 'string') data = Buffer.from(data)
      if (prefix.length) data = Buffer.concat([prefix, data])
      if (data.length < banner.length && data.equals(banner.subarray(0, data.length))) {
        prefix = data
        return
      }
      if (data.subarray(0, banner.length).equals(banner)) data = data.subarray(banner.length)
      banner = undefined
    }
    output(data)
  }
  const finish = () => { if (banner) output(prefix) }
  if (source.onData) {
    source.onData(receive)
    source.onExit(finish)
  } else {
    source.on('data', receive)
    source.once('end', finish)
  }
  target.once('close', resume)
}

function launchTerminal(ctx, args, item, onExit) {
  const { socket, head, cli } = ctx
  let terminal
  try {
    terminal = item.pty.spawn(cli, args, { name: 'xterm-256color', encoding: null, ...item.size,
      cwd: process.cwd(), env: { ...process.env, NO_COLOR: '1' } })
  } catch (error) {
    ctx.fail(500, `Cannot start interactive terminal with node-pty: ${error.message}`)
  }
  item.terminal = terminal
  const target = item.target ?? openStream(ctx, true)
  forward(terminal, target, true, 1, terminalWarning)
  const close = () => terminal.kill()
  const input = data => terminal.write(data)
  const eof = () => input('\x04')
  target.once('close', close)
  terminal.on('error', close)
  terminal.onExit(({ exitCode, signal }) => {
    socket?.off('data', input)
    socket?.off('end', eof)
    target.off('close', close)
    delete item.terminal
    delete item.pty
    onExit(signal ? 128 + signal : exitCode)
    target.end()
  })
  if (target.destroyed) return close()
  if (head?.length) input(head)
  if (!socket || socket.readableEnded) eof()
  else socket.on('data', input).once('end', eof)
}

async function launch(ctx, args, io, onExit) {
  if (io.pty) return launchTerminal(ctx, args, io, onExit)
  const { socket, head, cli } = ctx
  const child = spawn(cli, args, { env: { ...process.env, NO_COLOR: '1' }, stdio: [io.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] })
  await once(child, 'spawn')
  const target = io.target ?? openStream(ctx, io.tty)
  forward(child.stdout, target, io.tty, io.stdout)
  forward(child.stderr, target, io.tty, io.stderr, warning)
  if (child.stdin) {
    // A command can exit or close its input before the client finishes writing.
    child.stdin.on('error', () => socket?.unpipe(child.stdin))
    if (head?.length) child.stdin.write(head)
    if (socket && !socket.destroyed) {
      socket.pipe(child.stdin)
      socket.once('close', () => child.stdin.end())
    } else child.stdin.end()
  } else socket?.resume()
  child.once('close', (code, signal) => {
    if (child.stdin) socket?.unpipe(child.stdin)
    onExit?.(code ?? 128 + (constants.signals[signal] ?? 0))
    target.end()
  })
  return child
}

async function logs(ctx, container, attach = false) {
  const { query, fail } = ctx
  const stdout = flag(query.get('stdout'))
  const stderr = flag(query.get('stderr'))
  if (!stdout && !stderr) fail(400, 'Select stdout or stderr')
  if (flag(query.get('timestamps')) || query.get('since') || query.get('until')) fail(501, 'Native logs do not contain timestamps')
  const args = ['logs']
  const follow = container.State.Running && flag(query.get(attach ? 'stream' : 'follow'))
  const tail = attach && !flag(query.get('logs')) ? '0' : query.get('tail')
  if (tail && tail !== 'all') {
    if (!/^-?\d+$/.test(tail) || !Number.isSafeInteger(Number(tail))) fail(400, 'Invalid log tail')
    if (Number(tail) >= 0) args.push('-n', String(Number(tail)))
  }
  if (follow) args.push('--follow')
  // RuntimeService writes both descriptors into one file. Emit the merged
  // bytes once, on stdout when selected. CLI diagnostics stay on stderr.
  const child = await launch(ctx, [...args, container.Id], { tty: container.Config.Tty, stdout: stdout ? 1 : 2, stderr: 2 })
  const target = ctx.socket ?? ctx.res
  const stop = () => { if (child.exitCode == null && !child.killed) child.kill() }
  target.once('close', stop)
  if (target.destroyed) stop()
  // Native logs --follow watches a file and outlives the container process.
  if (follow) {
    let timer
    const check = async () => {
      const current = await ctx.inspect(container.Id).catch(() => null)
      if (!current?.State.Running) stop()
      else if (!target.destroyed && child.exitCode == null && !child.killed) timer = setTimeout(check, 1000).unref()
    }
    timer = setTimeout(check, 1000).unref()
    child.once('close', () => clearTimeout(timer))
  }
}

function options(ctx, config) {
  const string = value => typeof value === 'string' && !value.includes('\0')
  if (!Array.isArray(config.Cmd) || !config.Cmd.every(string) || !config.Cmd[0]) ctx.fail(400, 'Expected a nonempty exec command')
  if (config.Privileged) ctx.fail(501, 'Native exec does not support privileged mode')
  if (!Array.isArray(config.Env ?? []) || config.Env?.some(v => !string(v) || v.indexOf('=') <= 0)) ctx.fail(400, 'Expected NAME=value for each exec environment variable')
  const args = []
  for (const [value, flag] of [[config.User, '--user'], [config.WorkingDir, '--workdir']]) {
    if (!string(value ?? '')) ctx.fail(400, `Invalid ${flag}`)
    if (value) args.push(`${flag}=${value}`)
  }
  for (const env of config.Env ?? []) args.push(`--env=${env}`)
  if (config.Tty) args.push('--tty')
  if (config.AttachStdin) args.push('--interactive')
  return args
}

async function createExec(ctx, container) {
  if (!container.State.Running) ctx.fail(409, `Container ${container.Id} is not running`)
  const config = await ctx.body()
  const args = options(ctx, config)
  const id = randomBytes(32).toString('hex')
  const info = {
    ID: id, ContainerID: container.Id, Running: false, ExitCode: null, Pid: 0, CanRemove: false,
    OpenStdin: !!config.AttachStdin, OpenStdout: !!config.AttachStdout, OpenStderr: !!config.AttachStderr,
    ProcessConfig: { privileged: false, tty: !!config.Tty, entrypoint: config.Cmd[0], arguments: config.Cmd.slice(1), user: config.User ?? '' },
  }
  const item = { args: [...args, container.Id, ...config.Cmd], info, created: container.Created, size: consoleSize(config.ConsoleSize) }
  execs.set(id, item)
  item.timer = expire(execs, id, item)
  ctx.send(201, { Id: id })
}

// Node 22 places the HTTP payload of upgrade requests at the front of head
// (possibly split across reads). Newer versions expose it via IncomingMessage.
async function execBody(ctx) {
  const { req, socket, fail } = ctx
  if (!socket || !req.complete || req.readableLength) return ctx.body()
  if (req.headers['transfer-encoding']) fail(411, 'Content-Length required for exec upgrade')
  const length = Number(req.headers['content-length'] || 0)
  if (!length) return {}
  if (length > 4 * 1024 * 1024) fail(413, 'Request body too large')
  const chunks = [ctx.head]
  let size = ctx.head.length
  if (size < length) {
    for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
      chunks.push(chunk)
      size += chunk.length
      if (size >= length) break
    }
    if (size < length) fail(400, 'Incomplete exec body')
  }
  const data = Buffer.concat(chunks)
  ctx.head = data.subarray(length)
  let body
  try { body = JSON.parse(data.subarray(0, length)) } catch { fail(400, 'Invalid JSON') }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Expected a JSON object')
  return body
}

async function startExec(ctx, item) {
  const { Detach, ConsoleSize } = await execBody(ctx)
  const { info, args } = item
  if (!args) ctx.fail(409, 'Exec has already started')
  if (info.OpenStdin && info.ProcessConfig.tty && !Detach) {
    item.pty = loadPty(ctx)
    item.size = consoleSize(ConsoleSize) ?? item.size
  }
  clearTimeout(item.timer)
  delete item.args
  info.Running = true
  const finish = code => {
    delete item.pty
    info.Running = false
    info.ExitCode = code
    info.CanRemove = true
    expire(execs, info.ID, item)
  }
  try {
    const current = await ctx.inspect(info.ContainerID)
    if (current.Id !== info.ContainerID || current.Created !== item.created || !current.State.Running) {
      ctx.fail(409, `Container ${info.ContainerID} was replaced or stopped`)
    }
    if (Detach) {
      await ctx.run(['exec', '--detach', ...args])
      // The detached CLI does not report a process ID or final status.
      finish(null)
      ctx.send(200)
    } else {
      await launch(ctx, ['exec', ...args], item.pty ? item : { tty: info.ProcessConfig.tty, stdin: info.OpenStdin,
        stdout: info.OpenStdout && 1, stderr: info.OpenStderr && 2 }, finish)
    }
  } catch (error) {
    finish(127)
    throw error
  }
}

async function attach(ctx, container) {
  const { query, fail } = ctx
  const { Id: id, Config } = container
  const stdin = flag(query.get('stdin'))
  if (!flag(query.get('stream'))) return logs(ctx, container, true)
  if (container.State.Running) {
    if (stdin && Config.OpenStdin) fail(501, 'Cannot attach stdin to a running native container')
    return logs(ctx, container, true)
  }
  if (attachments.has(id)) fail(409, 'Container already has an attached start')
  const pty = stdin && Config.Tty ? loadPty(ctx) : undefined
  const target = openStream(ctx, Config.Tty)
  const item = { ctx, target, created: container.Created, tty: Config.Tty, stdin, pty, size: consoleSize(container.HostConfig?.ConsoleSize),
    stdout: flag(query.get('stdout')) && 1, stderr: flag(query.get('stderr')) && 2 }
  item.exit = new Promise(resolve => { item.finish = resolve })
  attachments.set(id, item)
  const cancel = () => {
    if (item.started) return
    clearTimeout(item.timer)
    if (attachments.get(id) === item) attachments.delete(id)
    item.finish(125)
    target.end()
  }
  item.timer = expire(attachments, id, item, cancel)
  target.once('close', cancel)
}

// The lifecycle handler owns POST /start. An attach only reserves its I/O.
export async function startAttached(ctx, id) {
  forgetExit(id)
  const item = attachments.get(id)
  if (!item) return false
  if (item.started) ctx.fail(409, 'Container start already in progress')
  item.started = true
  clearTimeout(item.timer)
  const finish = code => {
    attachments.delete(id)
    item.finish(code)
  }
  try {
    const current = await ctx.inspect(id)
    if (current.Id !== id || current.Created !== item.created || current.State.Running) {
      ctx.fail(409, `Container ${id} was replaced or started`)
    }
    const args = ['start', '--attach']
    if (item.stdin) args.push('--interactive')
    await launch(item.ctx, [...args, id], item, code => {
      if (exits.size >= maxRecentExits) forgetExit(exits.keys().next().value)
      const result = { code, created: item.created }
      exits.set(id, result)
      result.timer = expire(exits, id, result)
      finish(code)
    })
    return true
  } catch (error) {
    finish(125)
    write(item.target, item.tty, 2, Buffer.from(`${error.message}\n`))
    item.target.end()
    throw error
  }
}

export function waitForExit(id) { return attachments.get(id)?.exit }

async function wait(ctx, container) {
  const { query, res } = ctx
  const condition = query.get('condition') || 'not-running'
  if (!['not-running', 'next-exit', 'removed'].includes(condition)) ctx.fail(400, 'Invalid wait condition')
  const { Id: id } = container
  const previous = exits.get(id)
  let state = container.State
  let active = state.Running
  let code
  // The Docker client sends /start only after it receives these headers.
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.flushHeaders()
  try {
    while (!res.destroyed) {
      const attached = waitForExit(id)
      if (attached) {
        code = await attached
        if (condition !== 'removed') break
      } else {
        if (!state.Running && (condition === 'not-running' || (condition === 'next-exit' && active))) break
        await delay(400)
      }
      if (res.destroyed) return
      try {
        const current = await ctx.inspect(id)
        if (current.Created !== container.Created) ctx.fail(404, `Container ${id} was replaced`)
        state = current.State
      } catch (error) {
        if (error.status === 404 && condition === 'removed') break
        throw error
      }
      active ||= state.Running || state.StartedAt !== container.State.StartedAt ||
        (state.Status === 'exited' && container.State.Status !== 'exited') || (exits.has(id) && exits.get(id) !== previous)
    }
    res.end(JSON.stringify({ StatusCode: code ?? state.ExitCode ?? attachedExitCode(id, container.Created) ?? 0 }))
  } catch (error) {
    res.end(JSON.stringify({ StatusCode: -1, Error: { Message: error.message } }))
  }
}

export async function streamRoute(ctx) {
  const { path, method, res } = ctx
  const exec = path.match(/^\/exec\/([^/]+)\/(start|json|resize)$/)
  if (exec && method === (exec[2] === 'json' ? 'GET' : 'POST') && (res || exec[2] === 'start')) {
    const item = execs.get(exec[1])
    if (!item) ctx.fail(404, `No such exec instance: ${exec[1]}`)
    if (exec[2] === 'json') ctx.send(200, item.info)
    else if (exec[2] === 'resize') resize(ctx, item)
    else await startExec(ctx, item)
    return true
  }
  const match = path.match(/^\/containers\/([^/]+)\/(logs|exec|attach|wait|resize)$/)
  if (!match || method !== (match[2] === 'logs' ? 'GET' : 'POST') || (!res && match[2] !== 'attach')) return false
  const container = await ctx.inspect(match[1])
  switch (match[2]) {
    case 'logs': await logs(ctx, container); break
    case 'exec': await createExec(ctx, container); break
    case 'attach': await attach(ctx, container); break
    case 'resize': resize(ctx, attachments.get(container.Id), container.Created); break
    case 'wait': await wait(ctx, container); break
  }
  return true
}
