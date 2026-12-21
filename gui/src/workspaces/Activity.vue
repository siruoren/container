<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Activity, HardDrive, ScrollText, Search } from '@lucide/vue'
import { fetchAllStats, fetchDisk } from '../api'
import { byteRatio, formatBytes, formatRatio } from '../format'
import SelectField from '../SelectField.vue'
import RequestState from './RequestState.vue'
import { useResource, type WorkspaceEvents } from './useResource'

const props = defineProps<{ refreshKey: number }>()
const emit = defineEmits<WorkspaceEvents>()
const stats = useResource(async () => (await fetchAllStats()) ?? [], () => props.refreshKey)
const disk = useResource(fetchDisk, () => props.refreshKey)
const filter = ref('')
const order = ref<'id' | 'cpuUtilization' | 'memoryUsageBytes'>('id')
const orders = [
  { value: 'id', label: '按名称排序' },
  { value: 'cpuUtilization', label: 'CPU 从高到低' },
  { value: 'memoryUsageBytes', label: '内存从高到低' },
] as const
const visible = computed(() => {
  const key = order.value
  const term = filter.value.trim().toLowerCase()
  return (stats.data ?? [])
    .filter(item => item.id.toLowerCase().includes(term))
    .sort((a, b) => key === 'id' ? a.id.localeCompare(b.id) : (b[key] ?? -1) - (a[key] ?? -1))
})
const segments = computed(() => [
  { label: '镜像', color: 'var(--accent)', ...disk.data?.images },
  { label: '容器', color: 'var(--success)', ...disk.data?.containers },
  { label: '存储卷', color: 'var(--warning)', ...disk.data?.volumes },
])
const total = computed(() => segments.value.every(item => item.sizeInBytes != null)
  ? segments.value.reduce((sum, item) => sum + (item.sizeInBytes ?? 0), 0) : undefined)

// 两项采样互不阻塞，慢请求不会与下一轮自动采样重叠。
let timer: number | undefined
onMounted(() => {
  timer = window.setInterval(() => {
    if (!stats.pending) stats.refresh()
    if (!disk.pending) disk.refresh()
  }, 5000)
})
onBeforeUnmount(() => window.clearInterval(timer))
</script>

<template>
  <article class="panel" :aria-busy="stats.pending">
    <header class="panel-head">
      <div class="rw-heading">
        <Activity :size="18" /><h3>实时资源使用</h3>
        <span v-if="stats.data" class="badge">{{ stats.data.length }} 个容器</span>
      </div>
      <div class="actions">
        <span class="sync muted"><template v-if="stats.updatedAt">{{ stats.updatedAt.toLocaleTimeString() }} · </template>每 5 秒更新</span>
        <button class="btn small" @click="emit('operation', 'systemLogs')"><ScrollText :size="15" />系统日志</button>
      </div>
    </header>
    <RequestState :request="stats" empty="暂无活动容器">
      <div class="panel-body filters">
        <label><Search :size="15" /><input v-model="filter" type="search" aria-label="筛选容器" placeholder="筛选容器" /></label>
        <SelectField v-model="order" class="sort" aria-label="容器排序" :options="orders" />
      </div>
      <div v-if="visible.length" class="table-scroll">
        <table class="rw-table" aria-label="容器资源使用">
          <thead><tr><th>容器</th><th>CPU</th><th>内存 / 上限</th><th>网络收发</th><th>磁盘读写</th></tr></thead>
          <tbody>
            <tr v-for="item in visible" :key="item.id">
              <td class="rw-id">{{ item.id }}<span class="rw-sub">{{ item.numProcesses ?? '—' }} 个进程</span></td>
              <td data-label="CPU">{{ formatRatio(item.cpuUtilization) }}</td>
              <td data-label="内存 / 上限">
                <div class="usage">
                  {{ formatBytes(item.memoryUsageBytes) }} / {{ formatBytes(item.memoryLimitBytes) }}
                  <div v-if="item.memoryLimitBytes && item.memoryUsageBytes != null" class="meter" aria-hidden="true">
                    <span :style="{ width: `${byteRatio(item.memoryUsageBytes, item.memoryLimitBytes) * 100}%` }" />
                  </div>
                </div>
              </td>
              <td data-label="网络收发"><div>收 {{ formatBytes(item.networkRxBytes) }}<span class="rw-sub">发 {{ formatBytes(item.networkTxBytes) }}</span></div></td>
              <td data-label="磁盘读写"><div>读 {{ formatBytes(item.blockReadBytes) }}<span class="rw-sub">写 {{ formatBytes(item.blockWriteBytes) }}</span></div></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="empty">没有匹配的容器<button class="btn small" @click="filter = ''">清除筛选</button></div>
    </RequestState>
  </article>

  <article class="panel" :aria-busy="disk.pending">
    <header class="panel-head">
      <div class="rw-heading"><HardDrive :size="18" /><h3>磁盘占用</h3></div>
      <strong v-if="disk.data">{{ formatBytes(total) }}</strong>
    </header>
    <RequestState :request="disk">
      <div class="panel-body">
        <div v-if="total" class="meter split" aria-hidden="true">
          <span v-for="part in segments" :key="part.label" :style="{ background: part.color, width: `${byteRatio(part.sizeInBytes, total) * 100}%` }" />
        </div>
        <div class="breakdown">
          <div v-for="part in segments" :key="part.label">
            <div class="legend"><i :style="{ background: part.color }" />{{ part.label }} <strong>{{ formatBytes(part.sizeInBytes) }}</strong></div>
            <span class="rw-sub">活跃 {{ part.active ?? '—' }} / {{ part.total ?? '—' }} · 可回收 {{ formatBytes(part.reclaimable) }}</span>
          </div>
        </div>
      </div>
    </RequestState>
  </article>
</template>

<style scoped>
.panel { font-variant-numeric: tabular-nums; }
.sync { font-size: 12px; }
.filters { display: flex; gap: 8px; flex-wrap: wrap; padding-block: 14px; }
.filters label { flex: 1 1 180px; min-width: 0; position: relative; }
.filters label svg { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); color: var(--muted); }
.filters input { width: 100%; padding-left: 32px; }
.filters :deep(.sort) { width: 148px; }
@container workspace (max-width: 380px) {
  .filters :deep(.sort) { width: 100%; }
}
.meter { width: 100%; display: flex; height: 5px; margin-top: 8px; background: var(--line); overflow: hidden; border-radius: 6px; }
.meter span { background: var(--accent); }
.usage { width: 100%; }
.split { margin: 0 0 18px; height: 10px; }
.breakdown { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; }
.legend { display: flex; align-items: center; gap: 8px; font-size: 13px; }
.legend i { width: 9px; height: 9px; border-radius: 3px; }
@container workspace (max-width: 650px) {
  .breakdown { grid-template-columns: minmax(0, 1fr); }
  .legend strong { margin-left: auto; }
}
</style>
