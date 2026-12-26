import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

// 安装时可写入 ~/.local/share/container-intel/console/console.token 固定访问
// 令牌；文件不存在或内容非法时每次启动随机生成。
function loadFixedSession() {
  try {
    const raw = readFileSync(
      join(homedir(), '.local/share/container-intel/console/console.token'),
      'utf8',
    ).trim()
    return /^[a-f0-9]{64}$/.test(raw) ? raw : null
  } catch {
    return null
  }
}

const token = loadFixedSession() ?? randomBytes(32).toString('hex')
const tokenBytes = Buffer.from(token)

/** 返回当前服务进程的一次启动入口。 */
export function sessionURL(origin) {
  return `${origin}/#${token}`
}

/** 校验 API 和 WebSocket 共用的本地访问令牌。 */
export function hasSession(candidate) {
  if (typeof candidate !== 'string' || !/^[a-f0-9]{64}$/.test(candidate)) return false
  return timingSafeEqual(Buffer.from(candidate), tokenBytes)
}
