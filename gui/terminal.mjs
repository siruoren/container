import { spawn } from 'node-pty'
import { WebSocket, WebSocketServer } from 'ws'
import { hasSession } from './session.mjs'

/** 同源浏览器可以为指定容器开启一个独立的 Linux PTY 会话。 */
export function attachTerminal(server, host, origin) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })
  server.on('upgrade', (request, socket, head) => {
    // 浏览器的 WebSocket 无法附加 Authorization 头，因此在同源检查之外单独校验查询参数中的启动令牌。
    const url = new URL(request.url ?? '/', origin)
    const match = /^\/api\/terminal\/([A-Za-z0-9][A-Za-z0-9_.-]{0,127})$/.exec(url.pathname)
    if (!match || !hasSession(url.searchParams.get('token')) || request.headers.host !== host ||
        request.headers.origin !== origin || sockets.clients.size >= 8) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    sockets.handleUpgrade(request, socket, head, (connection) => openTerminal(connection, match[1]))
  })
}

/** 将 WebSocket 输入与窗口大小转发到容器内的 shell。 */
function openTerminal(connection, id) {
  let terminal
  try {
    terminal = spawn(process.env.CONTAINER_CLI ?? 'container', ['exec', '--interactive', '--tty', id, '/bin/sh'], {
      name: 'xterm-256color', cols: 80, rows: 24, cwd: process.cwd(), env: process.env,
    })
  } catch (error) {
    connection.send(String(error))
    connection.close(1011)
    return
  }

  let exited = false
  terminal.onExit(() => {
    exited = true
    connection.close()
  })
  terminal.onData((output) => {
    if (connection.readyState !== WebSocket.OPEN) return
    if (connection.bufferedAmount > 1024 * 1024) connection.terminate()
    else connection.send(output)
  })
  connection.on('message', (payload) => {
    try {
      const { input, cols, rows } = JSON.parse(payload.toString())
      if (typeof input === 'string') terminal.write(input)
      else if (Number.isInteger(cols) && Number.isInteger(rows) && cols >= 2 && cols <= 300 && rows >= 2 && rows <= 100) {
        terminal.resize(cols, rows)
      }
    } catch {
      connection.close(1007)
    }
  })
  connection.on('error', () => connection.terminate())
  connection.on('close', () => {
    if (!exited) terminal.kill()
  })
}
