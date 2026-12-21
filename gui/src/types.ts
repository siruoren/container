export interface ContainerRecord {
  id: string
  image?: string
  os?: string
  architecture?: string
  arch?: string
  state?: string
  status?: string
  ip?: string
  cpus?: number
  memory?: number
  started?: string
}

export interface ImageRecord {
  name?: string
  reference?: string
  digest?: string
  size?: number
  created?: string
  platforms?: string[]
}

export interface VolumeRecord {
  name?: string
  driver?: string
  created?: string
  size?: number
  id?: string
}

export interface ClusterRecord {
  name: string
  version?: string
  cni?: string
  state?: string
  nodes: Array<{ name: string; status?: string; roles?: string[] }>
}

export interface MachineRecord {
  id: string
  image?: string
  state?: string
  cpus?: number
  memory?: number
  created?: string
}

export interface ContainerStats {
  id: string
  cpuUtilization?: number
  cpuUsageUsec?: number
  memoryUsageBytes?: number
  memoryLimitBytes?: number
  blockReadBytes?: number
  blockWriteBytes?: number
  networkRxBytes?: number
  networkTxBytes?: number
  numProcesses?: number
}

export interface DiskUsage {
  containers: { active?: number; total?: number; sizeInBytes?: number; reclaimable?: number }
  images: { active?: number; total?: number; sizeInBytes?: number; reclaimable?: number }
  volumes: { active?: number; total?: number; sizeInBytes?: number; reclaimable?: number }
}

export interface SystemOverview {
  status?: string
  host?: {
    operatingSystem?: string
    architecture?: string
    cpus?: number
  }
  containers?: {
    total?: number
    running?: number
  }
  images?: {
    total?: number
  }
  resources?: {
    containersTotal?: number
    containersRunning?: number
    images?: number
  }
  paths?: {
    appRoot?: string
    installRoot?: string
  }
}

export interface RunRequest {
  image: string
  name?: string
  platform?: string
  detach: boolean
  remove: boolean
  publish: string[]
  env: string[]
  entrypoint?: string
  command: string[]
}
