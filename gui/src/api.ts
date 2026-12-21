import type { OperationId } from '../operations'
import type { ClusterRecord, ContainerRecord, ContainerStats, DiskUsage, ImageRecord, MachineRecord, RunRequest, SystemOverview, VolumeRecord } from './types'

/** 从启动入口的 URL fragment 读取本地会话令牌，避免令牌出现在服务日志或页面请求中。 */
export function sessionToken() {
  const token = location.hash.replace(/^#/, '')
  return /^[a-f0-9]{64}$/.test(token) ? token : ''
}

/** 统一处理本地控制桥接服务的 HTTP 响应。 */
async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...options,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${sessionToken()}` },
  })
  const payload = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(payload.error ?? `Request failed with ${response.status}`)
  return payload
}

/** 读取系统状态和宿主机信息。 */
export function fetchOverview() {
  return request<SystemOverview>('/api/overview')
}

/** 读取全部容器，包括已停止容器。 */
export function fetchContainers() {
  return request<ContainerRecord[]>('/api/containers')
}

/** 读取本地镜像和平台信息。 */
export function fetchImages() {
  return request<ImageRecord[]>('/api/images')
}

/** 读取本地卷。 */
export function fetchVolumes() {
  return request<VolumeRecord[]>('/api/volumes')
}

/** 读取集群与节点信息。 */
export function fetchClusters() {
  return request<ClusterRecord[]>('/api/clusters')
}

/** 读取 Linux 机器列表。 */
export function fetchMachines() {
  return request<MachineRecord[]>('/api/machines')
}

/** 读取构建器状态。 */
export function fetchBuilders() {
  return request<unknown[]>('/api/builders')
}

/** 读取所有运行中容器的实时资源快照。 */
export function fetchAllStats() {
  return request<ContainerStats[] | null>('/api/stats')
}

/** 读取镜像、容器和卷的磁盘占用。 */
export function fetchDisk() {
  return request<DiskUsage>('/api/disk')
}

/** 启动 container 系统服务。 */
export function startSystem() {
  return request<unknown>('/api/system/start', { method: 'POST', body: '{}' })
}

/** 停止 container 系统服务。 */
export function stopSystem() {
  return request<unknown>('/api/system/stop', { method: 'POST', body: '{}' })
}

/** 创建并启动容器。 */
export function runContainer(payload: RunRequest) {
  return request<unknown>('/api/containers/run', { method: 'POST', body: JSON.stringify(payload) })
}

/** 执行容器生命周期操作。 */
export function containerAction(id: string, action: 'start' | 'stop' | 'delete') {
  return request<unknown>(`/api/containers/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: '{}' })
}

/** 在运行中的容器里执行一条命令。 */
export function execContainer(id: string, command: string[]) {
  return request<{ output?: string }>(`/api/containers/${encodeURIComponent(id)}/exec`, {
    method: 'POST',
    body: JSON.stringify({ command }),
  })
}

/** 读取容器最近的日志。 */
export function fetchLogs(id: string) {
  return request<{ logs?: string }>(`/api/containers/${encodeURIComponent(id)}/logs?lines=200`)
}

/** 拉取指定镜像。 */
export function pullImage(reference: string) {
  return request<unknown>(`/api/images/${encodeURIComponent(reference)}/pull`, { method: 'POST', body: '{}' })
}

/** 删除指定镜像。 */
export function deleteImage(reference: string) {
  return request<unknown>(`/api/images/${encodeURIComponent(reference)}/delete`, { method: 'POST', body: '{}' })
}

/** 删除指定卷。 */
export function deleteVolume(name: string) {
  return request<unknown>(`/api/volumes/${encodeURIComponent(name)}/delete`, { method: 'POST', body: '{}' })
}

/** 查询容器资源统计信息。 */
export function fetchStats(id: string) {
  return performOperation('stats', { id })
}

/** 查询一个容器的完整配置。 */
export function inspectResource(id: string) {
  return performOperation('inspect', { id })
}

/** 提交已登记的资源动作及其表单参数。 */
export function performOperation(id: OperationId, values: Record<string, string>, confirmed = false) {
  return request<{ result: unknown }>('/api/operations', { method: 'POST', body: JSON.stringify({ id, values, confirmed }) })
}
