import {
  Activity, Box, Boxes, Cpu, Database, Hammer, HardDrive, Layers, LayoutDashboard,
  Monitor, Network, Package, PanelsTopLeft, SquareTerminal, Waypoints,
} from '@lucide/vue'

export const groups = [
  { name: '工作台', items: [
    { id: 'overview', name: '概览', icon: LayoutDashboard },
    { id: 'activity', name: '活动监视', icon: Activity },
    { id: 'docker', name: 'Docker', icon: PanelsTopLeft },
  ] },
  { name: '资源管理', items: [
    { id: 'containers', name: '容器', icon: Box },
    { id: 'images', name: '镜像', icon: Layers },
    { id: 'volumes', name: '存储卷', icon: HardDrive },
    { id: 'builds', name: '构建', icon: Hammer },
    { id: 'networks', name: '网络', icon: Network },
    { id: 'machines', name: 'Linux 虚拟机', icon: Monitor },
  ] },
  { name: 'Kubernetes', items: [
    { id: 'clusters', name: '集群', icon: Boxes },
    { id: 'pods', name: 'Pods', icon: Database },
    { id: 'services', name: '服务', icon: Waypoints },
  ] },
  { name: '系统', items: [
    { id: 'software', name: '软件', icon: Package },
    { id: 'commands', name: '运行时命令', icon: SquareTerminal },
    { id: 'devices', name: '设备与虚拟化', icon: Cpu },
  ] },
] as const

export const pages = groups.flatMap(group => group.items.map(item => ({ ...item, group: group.name })))
export type View = typeof pages[number]['id']
export type InventoryView = 'containers' | 'images' | 'volumes'
export type DetailTab = 'info' | 'logs' | 'terminal' | 'files' | 'stats'
