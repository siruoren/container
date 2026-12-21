import { request } from './api'

export interface DockerContainer {
  id: string
  name: string
  image: string
  state: string
  status: string
  ports: string
  project?: string
  service?: string
}

export interface DockerStatus {
  /** Docker API 连接状态，断开连接不影响容器运行。 */
  running: boolean
  runtime: 'Apple container'
  context: string
  socket: string
  client?: string
  api?: string
  compose?: string
  buildx?: string
  reason?: string
  containers: DockerContainer[]
  images: Array<{ id: string; tags: string[]; size: number }>
  volumes: Array<{ name: string; driver: string }>
  networks: Array<{ id: string; name: string; driver: string }>
}

export type DockerOperation =
  | { action: 'start' | 'stop' }
  | { action: 'containerStart' | 'containerStop' | 'containerRestart' | 'containerDelete' | 'logs' | 'imageDelete' | 'volumeDelete' | 'networkDelete'; id: string }

export function fetchDocker() {
  return request<DockerStatus>('/api/docker')
}

// 上下文由本机服务固定，浏览器只提交动作和资源标识。
export function performDockerOperation(operation: DockerOperation) {
  return request<{ result: string }>('/api/docker', {
    method: 'POST',
    body: JSON.stringify({ ...operation, confirmed: true }),
  })
}
