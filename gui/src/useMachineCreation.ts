import { onScopeDispose, shallowRef } from 'vue'
import { sessionToken } from './api'
import type { MachineCreation } from './types'

const key = 'container.machineCreation'
const endpoint = '/api/machine-creations'

export function useMachineCreation(onComplete: () => void) {
  const job = shallowRef<MachineCreation>()
  const initialValues = shallowRef<Record<string, string>>()
  let timer: number | undefined
  let controller: AbortController | undefined

  function clear() {
    window.clearTimeout(timer)
    controller?.abort()
    job.value = undefined
    try { sessionStorage.removeItem(key) } catch { /* Storage is optional. */ }
  }
  onScopeDispose(() => { window.clearTimeout(timer); controller?.abort() })

  function report(next: MachineCreation) {
    job.value = next
    if (next.status === 'running') {
      timer = window.setTimeout(() => void update(next.id), next.connectionError ? 2500 : 650)
    } else {
      onComplete()
    }
  }

  async function update(id: string, values?: Record<string, string>) {
    const cancel = new AbortController()
    controller = cancel
    try {
      const res = await fetch(values ? endpoint : `${endpoint}/${id}`, {
        method: values ? 'POST' : 'GET', cache: 'no-store',
        headers: { authorization: `Bearer ${sessionToken()}`, 'content-type': 'application/json' },
        body: values ? JSON.stringify({ id, values }) : undefined,
        signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(12000)]),
      })
      const data = await res.json()
      if (cancel.signal.aborted || job.value?.id !== id) return
      if (!res.ok && res.status < 500) {
        report({ ...job.value, status: 'failed', finishedAt: Date.now(), error: data.error || '无法获取创建记录。',
          hint: res.status === 404 ? '请检查虚拟机列表，确认机器是否已创建。' : '请核对创建设置后重试。' })
        return
      }
      if (!res.ok || data?.id !== id || !Array.isArray(data.steps)) throw new Error('无法更新创建进度')
      report(data)
    } catch {
      // Lost POST responses are recovered by task ID. Never send a second create request.
      if (!cancel.signal.aborted && job.value?.id === id) report({ ...job.value, connectionError: '正在尝试重新连接本机控制台。' })
    }
  }

  function create(values: Record<string, string>) {
    if (job.value?.status === 'running') return
    clear()
    initialValues.value = { ...values }
    const id = crypto.randomUUID()
    const pending: MachineCreation = { id, name: values.id, system: 'Linux', startedAt: Date.now(), status: 'running', steps: [] }
    job.value = pending
    try { sessionStorage.setItem(key, JSON.stringify({ ...pending, values })) } catch { /* The page can still poll. */ }
    void update(id, values)
  }

  try {
    const pending = JSON.parse(sessionStorage.getItem(key) || 'null')
    if (/^[a-f\d-]{36}$/.test(pending?.id) && typeof pending?.name === 'string' && Number.isFinite(pending?.startedAt)) {
      if (pending.values?.id === pending.name && Object.values(pending.values).every(value => typeof value === 'string')) {
        initialValues.value = pending.values
      }
      job.value = { id: pending.id, name: pending.name, system: 'Linux', startedAt: pending.startedAt, status: 'running', steps: [] }
      void update(pending.id)
    }
  } catch { /* A fresh page without a saved task needs no recovery. */ }
  return { job, initialValues, create, clear }
}
