import type { ContainerRecord, ImageRecord, VolumeRecord } from './types'

export const imageName = (image: ImageRecord) => image.name || image.reference || ''
export const volumeName = (volume: VolumeRecord) => volume.name || volume.id || ''
export const state = (item: ContainerRecord) => (item.state ?? item.status ?? '').toLowerCase()
export const isRunning = (item: ContainerRecord) => ['started', 'running'].includes(state(item))

export function stateLabel(item: ContainerRecord) {
  const labels: Record<string, string> = {
    stopped: '已停止', exited: '已退出', created: '已创建', paused: '已暂停',
    stopping: '停止中', starting: '启动中', deleting: '删除中',
  }
  return isRunning(item) ? '运行中' : labels[state(item)] || state(item) || '未知'
}
