import { randomBytes, timingSafeEqual } from 'node:crypto'

const token = randomBytes(32).toString('hex')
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
