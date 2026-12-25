import type { OperationId } from '../operations'
import type { BuilderRecord, ClusterRecord, ContainerRecord, ContainerStats, DiskUsage, FileEntry, ImageRecord, MachineRecord, RunRequest, SystemOverview, UsbStatus, VolumeRecord } from './types'

/** 从启动入口的 URL fragment 读取本地会话令牌，避免令牌出现在服务日志或页面请求中。 */
export function sessionToken() {
  const token = location.hash.replace(/^#/, '')
  return /^[a-f0-9]{64}$/.test(token) ? token : ''
}

/** 统一处理本地控制桥接服务的 HTTP 响应。 */
export async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...options,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${sessionToken()}` },
  })
  const payload = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(payload.error || `请求失败（HTTP ${response.status}）`)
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

/** 读取 Mac 上的物理 USB 设备和接入服务状态。 */
export function fetchUsbDevices() {
  return request<UsbStatus>('/api/usb')
}

/** 只对用户已确认的单个设备和容器执行操作。 */
export function updateUsbDevice(action: 'attach' | 'detach', payload: { id: string; confirmed: true } & ({ container: string } | { machine: string })) {
  return request<{ ok: true }>(`/api/usb/${action}`, { method: 'POST', body: JSON.stringify(payload) })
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
  return request<BuilderRecord[]>('/api/builders')
}

/** 读取所有运行中容器的实时资源快照。 */
export function fetchAllStats() {
  return request<ContainerStats[] | null>('/api/stats')
}

/** 读取镜像、容器和卷的磁盘占用。 */
export function fetchDisk() {
  return request<DiskUsage>('/api/disk')
}

/** 读取本机 DNS 域名列表。 */
export function fetchDNS() {
  return request<unknown[]>('/api/dns')
}

/** 读取离线安装的软件组件清单。 */
export function fetchSoftware() {
  return request<{ items: SoftwareItem[]; mirrors: string[] }>('/api/software')
}

/** 保存 Docker Hub 镜像加速地址列表。 */
export function saveRegistryMirrors(mirrors: string[]) {
  return request<{ items: SoftwareItem[]; mirrors: string[] }>('/api/registry/mirrors', {
    method: 'POST',
    body: JSON.stringify({ mirrors }),
  })
}

export interface AutostartStatus {
  enabled: boolean
  label: string
  path: string
  detail: string
  canEnable: boolean
}

/** 查询开机自启动状态。 */
export function fetchAutostart() {
  return request<AutostartStatus>('/api/autostart')
}

/** 设置开机自启动（写入或移除用户级 LaunchAgent）。 */
export function setAutostart(enabled: boolean) {
  return request<AutostartStatus>('/api/autostart', {
    method: 'POST',
    body: JSON.stringify({ enabled }),
  })
}

export interface UninstallInventory {
  cli: boolean
  uninstaller: boolean
  console: boolean
  docker: boolean
  appData: boolean
  config: boolean
}

/** 查询本机可卸载的组件。 */
export function fetchUninstallInventory() {
  return request<UninstallInventory>('/api/uninstall')
}

export interface UninstallResult {
  ok: boolean
  steps: string[]
}

/** 一键卸载 container 及其配置缓存（需要管理员授权）。 */
export function uninstallApp(options: { removeConfig: boolean; removeData: boolean }) {
  return request<UninstallResult>('/api/uninstall', {
    method: 'POST',
    body: JSON.stringify(options),
  })
}

export interface SoftwareItem {
  id: string
  name: string
  status: 'ok' | 'missing' | 'unknown'
  detail: string
  view?: string
}

/** 读取本机自定义网络列表。 */
export function fetchNetworks() {
  return request<unknown[]>('/api/networks')
}

/** 创建但不启动容器。 */
export function createContainer(payload: RunRequest) {
  return request<{ result?: string }>('/api/containers/create', { method: 'POST', body: JSON.stringify(payload) })
}

/** 查询单个容器的实时资源统计。 */
export function fetchContainerStats(id: string) {
  return request<ContainerStats[]>(`/api/containers/${encodeURIComponent(id)}/stats`)
}

/** 列出容器内目录，返回结构化文件和目录条目。 */
export function listFiles(id: string, path: string) {
  return request<{ path: string; entries: FileEntry[] }>('/api/containers/files/list', {
    method: 'POST',
    body: JSON.stringify({ id, path }),
  })
}

/** 读取容器内文件内容并返回可下载的 Blob。 */
export async function downloadFile(id: string, path: string) {
  const response = await fetch('/api/containers/files/download', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${sessionToken()}` },
    body: JSON.stringify({ id, path }),
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { error?: string }
    throw new Error(payload.error ?? `下载失败 (${response.status})`)
  }
  return response.blob()
}

/** 把本地文件内容上传到运行中的容器。 */
export function uploadFile(id: string, path: string, content: string) {
  return request<{ path: string; size: number }>('/api/containers/files/upload', {
    method: 'POST',
    body: JSON.stringify({ id, path, content }),
  })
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
