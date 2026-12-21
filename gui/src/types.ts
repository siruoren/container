export interface ContainerRecord {
  id: string
  image?: string
  imageDigest?: string
  os?: string
  architecture?: string
  arch?: string
  state?: string
  status?: string
  ip?: string
  cpus?: number
  memory?: number
  started?: string
  created?: string
  ports?: Array<{ hostAddress?: string; hostPort?: number; containerPort?: number; proto?: string }>
  env?: string[]
  mounts?: Array<{ destination?: string; source?: string; type?: string }>
  command?: string[]
  workdir?: string
  readOnly?: boolean
  networks?: Array<{ network?: string; ipv4Address?: string; hostname?: string; macAddress?: string }>
  labels?: Record<string, string>
  usb?: boolean
}

export interface UsbDevice {
  id: string
  name: string
  vendorId: string
  productId: string
  location: string
  speed: number
  container?: string
}

export interface UsbStatus {
  devices: UsbDevice[]
  ready: boolean
  reason?: string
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
  ip?: string
  created?: string
  diskSize?: number
  default?: boolean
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
  cpus?: string
  memory?: string
  workdir?: string
  volumes?: string[]
  tmpfs?: string[]
  labels?: string[]
  readOnly?: boolean
  init?: boolean
  usb?: boolean
}

export interface FileEntry {
  name: string
  permissions: string
  size: number
  type: 'directory' | 'file' | 'other'
}

export interface BuilderRecord {
  id: string
  image?: string
  state?: string
  ip?: string
  cpus?: number
  memory?: number
}
