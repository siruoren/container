import { onScopeDispose, shallowReactive, watch, type WatchSource } from 'vue'
import type { OperationId } from '../../operations'

export type WorkspaceEvents = { operation: [id: OperationId, values?: Record<string, string>] }

/** 保留刷新期间的快照。切换查询条件、重新请求或离开页面时，旧响应失效。 */
export function useResource<T>(load: () => Promise<T>, source?: WatchSource) {
  let generation = 0
  const request = shallowReactive({
    data: undefined as T | undefined,
    pending: false,
    error: '',
    updatedAt: undefined as Date | undefined,
    refresh,
    clear,
  })

  function clear() {
    generation++
    request.pending = false
    request.data = undefined
    request.updatedAt = undefined
    request.error = ''
  }

  async function refresh() {
    const current = ++generation
    request.pending = true
    request.error = ''
    try {
      const data = await load()
      if (current !== generation) return
      request.data = data
      request.updatedAt = new Date()
    } catch (error) {
      if (current !== generation) return
      request.data = undefined
      request.updatedAt = undefined
      request.error = (error instanceof Error ? error.message : String(error)) || '请求失败'
    } finally {
      if (current === generation) request.pending = false
    }
  }

  if (source) watch(source, refresh, { immediate: true })
  onScopeDispose(() => { generation++ })
  return request
}
