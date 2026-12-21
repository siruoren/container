<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { byteRatio, formatBytes, formatRatio } from './format'
import type { ContainerStats } from './types'

const props = defineProps<{ id?: string; compact?: boolean; autoPoll?: boolean }>()
const stats = ref<ContainerStats | null>(null)
const history = ref<Array<{ cpu: number; memory: number }>>([])
const error = ref('')
const lastUpdated = ref('')
let timer: number | undefined

/** 读取容器统计并更新 CPU、内存和 I/O 数值与趋势。 */
async function load() {
  try {
    const path = props.id ? `/api/containers/${encodeURIComponent(props.id)}/stats` : '/api/stats'
    const response = await fetch(path, { headers: { authorization: `Bearer ${location.hash.replace(/^#/, '')}` } })
    const payload = await response.json() as ContainerStats[] | { error?: string } | null
    if (!response.ok) throw new Error((payload as { error?: string })?.error ?? `统计读取失败 (${response.status})`)
    const list = Array.isArray(payload) ? payload : []
    const next = props.id ? list.find((item) => item.id === props.id) ?? list[0] ?? null : list[0] ?? null
    stats.value = next
    error.value = ''
    lastUpdated.value = new Date().toLocaleTimeString()
    if (next) {
      history.value = [...history.value.slice(-29), {
        cpu: Math.min(100, (next.cpuUtilization ?? 0) * 100),
        memory: byteRatio(next.memoryUsageBytes, next.memoryLimitBytes) * 100,
      }]
    } else {
      history.value = []
    }
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
  }
}

/** 清理轮询定时器。 */
function stopPolling() {
  if (timer) window.clearInterval(timer)
  timer = undefined
}

/** 先立即读取一次，再按需启动周期刷新。 */
function startPolling() {
  stopPolling()
  load()
  if (props.autoPoll !== false) timer = window.setInterval(load, 5000)
}

watch(() => props.id, startPolling)
onMounted(startPolling)
onUnmounted(stopPolling)
</script>

<template>
  <div class="stats-card" :class="{ compact }">
    <div class="stats-head">
      <span class="eyebrow">{{ id ? `STATS · ${id}` : 'ALL RUNNING CONTAINERS' }}</span>
      <button class="small-button" @click="load">刷新</button>
    </div>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    <template v-else-if="stats">
      <div class="stats-grid">
        <div><span>CPU</span><strong>{{ formatRatio(stats.cpuUtilization) }}</strong></div>
        <div><span>内存</span><strong>{{ formatBytes(stats.memoryUsageBytes) }}</strong><small>/ {{ formatBytes(stats.memoryLimitBytes) }}</small></div>
        <div><span>进程</span><strong>{{ stats.numProcesses ?? '—' }}</strong></div>
        <div><span>网络 RX / TX</span><strong>{{ formatBytes(stats.networkRxBytes) }} / {{ formatBytes(stats.networkTxBytes) }}</strong></div>
        <div><span>块 I/O 读 / 写</span><strong>{{ formatBytes(stats.blockReadBytes) }} / {{ formatBytes(stats.blockWriteBytes) }}</strong></div>
        <div><span>CPU 累计</span><strong>{{ ((stats.cpuUsageUsec ?? 0) / 1e6).toFixed(1) }} s</strong></div>
      </div>
      <div class="meter-row">
        <label>内存占用 <span>{{ formatBytes(stats.memoryUsageBytes) }}</span></label>
        <div class="meter"><span class="meter-fill orange" :style="{ width: `${byteRatio(stats.memoryUsageBytes, stats.memoryLimitBytes) * 100}%` }"></span></div>
      </div>
      <div v-if="history.length > 1" class="spark-chart" aria-label="CPU 与内存趋势">
        <div class="spark-bars">
          <span v-for="(point, index) in history" :key="index" class="spark-bar" :style="{ height: `${Math.max(4, point.cpu)}%` }" :title="`CPU ${point.cpu.toFixed(1)}%`"></span>
        </div>
        <small>最近 {{ history.length }} 次采样 · {{ lastUpdated }}</small>
      </div>
      <small v-else class="muted">刷新后显示趋势。</small>
    </template>
    <p v-else class="muted">没有运行中的容器可供统计。</p>
  </div>
</template>
