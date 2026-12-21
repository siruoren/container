<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Activity, Cpu, HardDrive, MemoryStick, Network, RefreshCw, Workflow } from '@lucide/vue'
import { fetchAllStats, fetchContainerStats } from './api'
import { formatBytes, formatRatio } from './format'
import type { ContainerStats } from './types'

const props = withDefaults(defineProps<{ id?: string; compact?: boolean; autoPoll?: boolean }>(), { autoPoll: true })
const history = ref<Array<{ stats: ContainerStats; time: string }>>([])
const current = computed(() => history.value.at(-1))
const stats = computed(() => current.value?.stats)
const busy = ref(false)
const error = ref('')
const polling = ref(props.autoPoll)
let generation = 0

const charts = computed(() => {
  const samples = history.value
  const limit = stats.value?.memoryLimitBytes
  const memory = stats.value?.memoryUsageBytes
  // CPU 按单核计，超过一个核心时同步扩展纵轴。
  const cpuMax = Math.max(1, ...samples.map(({ stats }) => Math.ceil(stats.cpuUtilization ?? 0)))
  const memoryMax = Math.max(limit || 0, ...samples.map(({ stats }) => stats.memoryUsageBytes ?? 0))
  return [
    { key: 'cpuUtilization', title: 'CPU 使用率', icon: Cpu, format: formatRatio, max: cpuMax, subtitle: '100% 表示占满一个核心' },
    { key: 'memoryUsageBytes', title: '内存占用', icon: MemoryStick, format: formatBytes, max: memoryMax,
      subtitle: limit ? `上限 ${formatBytes(limit)}${memory == null ? '' : ` · 已用 ${formatRatio(memory / limit)}`}` : '未提供内存上限' },
  ] as const
})
const metrics = computed(() => {
  const sample = stats.value
  const seconds = sample?.cpuUsageUsec == null ? '—' : `${(sample.cpuUsageUsec / 1e6).toFixed(1)} s`
  return [
    { title: '进程与计算', icon: Workflow, rows: [['进程数', sample?.numProcesses ?? '—'], ['累计 CPU 时间', seconds]] },
    { title: '网络流量', icon: Network, rows: [['接收', formatBytes(sample?.networkRxBytes)], ['发送', formatBytes(sample?.networkTxBytes)]] },
    { title: '块设备 I/O', icon: HardDrive, rows: [['读取', formatBytes(sample?.blockReadBytes)], ['写入', formatBytes(sample?.blockWriteBytes)]] },
  ]
})

async function load() {
  if (busy.value) return
  const request = generation
  busy.value = true
  try {
    const list = props.id ? await fetchContainerStats(props.id) : await fetchAllStats()
    if (request !== generation) return
    const next = props.id ? list?.find(item => item.id === props.id) : list?.[0]
    if (next?.id !== stats.value?.id) history.value = []
    if (next) {
      history.value.push({ stats: next, time: new Date().toLocaleTimeString() })
      if (history.value.length > 30) history.value.shift()
    }
    error.value = ''
  } catch (failure) {
    if (request === generation) error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    if (request === generation) busy.value = false
  }
}

watch(() => props.id, (_, __, onCleanup) => {
  history.value = []
  error.value = ''
  busy.value = false
  load()
  onCleanup(() => { generation++ })
}, { immediate: true })
watch(() => props.autoPoll, enabled => { polling.value = enabled })
watch(polling, (enabled, _, onCleanup) => {
  if (!enabled) return
  const timer = window.setInterval(() => { if (!document.hidden) load() }, 5000)
  onCleanup(() => window.clearInterval(timer))
}, { immediate: true })
</script>

<template>
  <section class="panel cd-stats" :class="{ 'cd-compact': compact }">
    <div class="panel-head cd-head">
      <h3><Activity :size="17" />资源统计<span v-if="!id && stats" class="muted">{{ stats.id }}</span></h3>
      <div class="actions">
        <label class="cd-check"><input v-model="polling" type="checkbox" />每 5 秒刷新</label>
        <button class="btn small" :disabled="busy" @click="load"><RefreshCw :size="14" :class="{ 'cd-spin': busy }" />刷新</button>
      </div>
    </div>
    <div class="panel-body cd-stat-body">
      <p v-if="error" role="alert" class="notice error">{{ error }}</p>
      <template v-if="stats">
        <div class="cd-charts">
          <div v-for="chart in charts" :key="chart.key" class="cd-chart" :class="{ 'cd-memory': chart.key === 'memoryUsageBytes' }">
            <h4><component :is="chart.icon" :size="17" />{{ chart.title }}</h4>
            <strong>{{ chart.format(stats[chart.key]) }}</strong>
            <span class="muted">{{ chart.subtitle }}</span>
            <div v-if="!compact" class="cd-plot" :aria-label="`${chart.title}趋势`" role="img">
              <span class="cd-scale">{{ chart.max ? chart.format(chart.max) : '—' }}</span>
              <div class="cd-samples">
                <div v-for="({ stats: sample, time }, index) in history" :key="index"
                  :title="`${time} · ${chart.format(sample[chart.key])}`">
                  <span v-if="sample[chart.key] != null" :style="{ height: `${((sample[chart.key] ?? 0) / (chart.max || 1)) * 100}%` }"></span>
                </div>
              </div>
              <span class="cd-scale">0</span>
            </div>
          </div>
        </div>
        <div class="cd-metrics">
          <div v-for="metric in metrics" :key="metric.title">
            <h4><component :is="metric.icon" :size="16" />{{ metric.title }}</h4>
            <dl><div v-for="[label, value] in metric.rows" :key="label"><dt>{{ label }}</dt><dd>{{ value }}</dd></div></dl>
          </div>
        </div>
        <div class="cd-tools muted"><span>最近 {{ history.length }} 次采样</span><span>更新于 {{ current?.time }}</span></div>
      </template>
      <div v-else-if="!error" class="cd-empty" role="status"><Activity :size="26" />{{ busy ? '正在采集资源数据…' : '暂无统计数据' }}</div>
    </div>
  </section>
</template>
