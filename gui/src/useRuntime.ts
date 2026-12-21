import { computed, onMounted, onUnmounted, ref } from 'vue'
import { fetchContainers, fetchImages, fetchOverview, fetchVolumes } from './api'
import type { ContainerRecord, ImageRecord, SystemOverview, VolumeRecord } from './types'

export function useRuntime() {
  const overview = ref<SystemOverview>({})
  const containers = ref<ContainerRecord[]>([])
  const images = ref<ImageRecord[]>([])
  const volumes = ref<VolumeRecord[]>([])
  const running = computed(() => overview.value.status === 'running')
  const systemVersion = computed(() => overview.value.host?.operatingSystem?.match(/\d+(?:\.\d+)*/)?.[0])
  const customNetworks = computed(() => parseInt(systemVersion.value ?? '0') >= 26)
  const loading = ref(false)
  const error = ref('')
  const warnings = ref<string[]>([])
  const updated = ref('')
  const refreshKey = ref(0)
  let queued = false
  let timer: number

  // 一次只发出一轮查询。若操作在轮询期间完成，追加一次刷新获取变更后的数据。
  async function refresh(manual = true) {
    if (loading.value) {
      if (manual) queued = true
      return
    }
    loading.value = true
    try {
      const status = await fetchOverview()
      const issues: string[] = []
      if (status.status === 'running') {
        const [c, i, v] = await Promise.allSettled([fetchContainers(), fetchImages(), fetchVolumes()])
        if (c.status === 'fulfilled') containers.value = c.value
        else issues.push(`容器列表未更新 · ${c.reason}`)
        if (i.status === 'fulfilled') images.value = i.value
        else issues.push(`镜像列表未更新 · ${i.reason}`)
        if (v.status === 'fulfilled') volumes.value = v.value
        else issues.push(`存储卷列表未更新 · ${v.reason}`)
      } else {
        containers.value = []
        images.value = []
        volumes.value = []
      }
      overview.value = status
      warnings.value = issues
      updated.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
      error.value = ''
      if (manual) refreshKey.value++
    } catch (reason) {
      error.value = reason instanceof Error ? reason.message : String(reason)
    } finally {
      loading.value = false
      if (queued) {
        queued = false
        void refresh()
      }
    }
  }

  function poll() {
    if (!document.hidden) void refresh(false)
  }
  onMounted(() => {
    void refresh(false)
    timer = window.setInterval(poll, 10_000)
    document.addEventListener('visibilitychange', poll)
  })
  onUnmounted(() => {
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', poll)
  })
  return { overview, running, systemVersion, customNetworks, containers, images, volumes,
    loading, error, warnings, updated, refreshKey, refresh }
}
