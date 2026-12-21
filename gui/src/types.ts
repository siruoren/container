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
  machine?: string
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
  amd64Digest?: string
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

export interface MachineCreation {
  id: string
  name: string
  status: 'running' | 'succeeded' | 'failed'
  startedAt: number
  finishedAt?: number
  system: string
  mirror?: string
  steps: {
    id: string; label: string; detail?: string
    status: 'pending' | 'running' | 'done' | 'skipped' | 'failed'
    startedAt?: number; finishedAt?: number
  }[]
  error?: string
  hint?: string
  created?: boolean
  ip?: string
  connectionError?: string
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

export interface MachineDetails extends MachineRecord {
  packages?: { system: string; mirror: string; sudo: boolean; canRestore: boolean }
  homeMount: 'none' | 'ro' | 'rw'
  usb: boolean
  customKernel: boolean
  containerId?: string
  home?: string
  username?: string
  platform?: string
  started?: string
  active?: {
    cpus: number
    memory: number
    homeMount: 'none' | 'ro' | 'rw'
    usb: boolean
  }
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
    region?: string
    operatingSystem?: string
    architecture?: string
    cpus?: number
    memory?: number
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
