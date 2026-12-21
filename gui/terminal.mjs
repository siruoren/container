import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { spawn } from 'node-pty'
import { WebSocket, WebSocketServer } from 'ws'
import { runningMachine } from './machines.mjs'
import { machineNamePattern } from './machineSystems.ts'
import { hasSession } from './session.mjs'

const exec = promisify(execFile)

function terminalTarget(url) {
  // 校验原始路径，避免 URL 规范化将带有 .. 的机器路径解析为容器路径。
  const [path, query, extra] = url.split('?')
  const params = new URLSearchParams(query)
  if (extra !== undefined || params.size !== 1 || !hasSession(params.get('token'))) return
  const container = /^\/api\/terminal\/([A-Za-z0-9][A-Za-z0-9_.-]{0,127})$/.exec(path)
  if (container) return { id: container[1] }
  const machine = /^\/api\/terminal\/machine\/([^/]+)\/(user|root)$/.exec(path)
  if (machine && machineNamePattern.test(machine[1])) return { id: machine[1], role: machine[2] }
}

/** 同源浏览器可以为指定容器或虚拟机开启一个独立的 Linux PTY 会话。 */
export function attachTerminal(server, host, origin, cli = process.env.CONTAINER_CLI ?? 'container') {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })
  server.on('upgrade', (request, socket, head) => {
    // 浏览器的 WebSocket 无法附加 Authorization 头，因此在同源检查之外单独校验查询参数中的启动令牌。
    const target = terminalTarget(request.url ?? '')
    if (!target || request.headers.host !== host || request.headers.origin !== origin || sockets.clients.size >= 8) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    sockets.handleUpgrade(request, socket, head, (connection) => openTerminal(connection, target, cli))
  })
}

// machine run 会自动开机。绑定本次启动的 containerId，停机或重启后 exec 只会失败。
async function machineShell(cli, id, role, signal) {
  const { containerId, userSetup } = await runningMachine(id, async args => {
    const { stdout } = await exec(cli, args, {
      signal, timeout: 10_000, maxBuffer: 1024 * 1024, env: { ...process.env, NO_COLOR: '1' },
    })
    return JSON.parse(stdout)
  })
  // 机器的 init 进程以 Root 运行。始终指定 UID 和 GID，禁止普通用户回落到 init 身份。
  const { uid, gid, home } = role === 'root' ? { uid: 0, gid: 0, home: '/' } : userSetup ?? {}
  if (![uid, gid].every(value => Number.isInteger(value) && value >= 0 && value < 4294967295) ||
      (role !== 'root' && uid === 0) || typeof home !== 'string' || !home.startsWith('/') || /[\u0000-\u001f]/.test(home)) return
  // 和 MachineRun.swift 一样，由来宾的 init -s 从 /etc/passwd 选择登录 Shell。
  return ['exec', '--interactive', '--tty', '--uid', String(uid), '--gid', String(gid), '--workdir', home,
    containerId, '/sbin.machine/init', '-s']
}

/** 将 WebSocket 输入与窗口大小转发到 Linux shell。 */
async function openTerminal(connection, { id, role }, cli) {
  const controller = new AbortController()
  let terminal
  let size = { cols: 80, rows: 24 }
  connection.on('error', () => connection.terminate())
  connection.on('close', () => {
    controller.abort()
    terminal?.kill()
  })
  connection.on('message', (payload) => {
    if (connection.readyState !== WebSocket.OPEN) return
    let message
    try {
      message = JSON.parse(payload.toString())
    } catch {
      connection.close(1007)
      return
    }
    try {
      const { input, cols, rows } = message ?? {}
      if (typeof input === 'string') terminal?.write(input)
      else if (Number.isInteger(cols) && Number.isInteger(rows) && cols >= 2 && cols <= 300 && rows >= 2 && rows <= 100) {
        size = { cols, rows }
        terminal?.resize(cols, rows)
      }
    } catch {
      connection.close(1011, '终端读写失败。')
    }
  })

  let args
  if (role) {
    try {
      args = await machineShell(cli, id, role, controller.signal)
      if (connection.readyState !== WebSocket.OPEN) return
      if (!args) return connection.close(1008, '无法以普通用户登录，请检查虚拟机用户配置。')
    } catch {
      if (!controller.signal.aborted) connection.close(1011, '无法确认运行实例，请检查虚拟机是否已启动。')
      return
    }
  } else {
    args = ['exec', '--interactive', '--tty', id, '/bin/sh']
  }
  try {
    terminal = spawn(cli, args, { name: 'xterm-256color', ...size, cwd: process.cwd(), env: process.env })
  } catch {
    connection.close(1011, '无法启动终端进程，请检查本机 CLI。')
    return
  }

  terminal.onExit(({ exitCode, signal }) => {
    terminal = undefined
    if (role && (exitCode || signal)) connection.close(1011, '虚拟机终端进程异常退出。')
    else connection.close(1000)
  })
  terminal.on('error', () => connection.close(1011, '终端读写失败。'))
  // 仅虚拟机在首帧通知前端检查已通过、PTY 已创建。后续帧和原有容器协议均为原始输出。
  if (role) connection.send('ready')
  terminal.onData((output) => {
    if (connection.readyState !== WebSocket.OPEN) return
    if (connection.bufferedAmount > 1024 * 1024) connection.terminate()
    else connection.send(output)
  })
}
