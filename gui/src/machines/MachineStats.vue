<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { Activity, CircleAlert, Cpu, Database, HardDrive, MemoryStick, Network, Pause, Play, RefreshCw, Workflow } from '@lucide/vue'
import { request } from '../api'
import { formatBytes, formatRatio } from '../format'
import type { ContainerStats, MachineDetails } from '../types'

interface Sample extends ContainerStats {
  containerId: string
  sampledAt: number
  diskSize?: number
  filesystem?: { totalBytes: number; usedBytes: number; availableBytes: number }
}

type Entry = Sample & { time: string; date: string; gap: boolean }
type Metric = 'cpuUtilization' | 'memoryUsageBytes'
const props = defineProps<{ id: string; active?: MachineDetails['active'] }>()
const history = shallowRef<Entry[]>([])
const current = computed(() => history.value.at(-1))
const error = ref('')
const paused = ref(false)
const visible = ref(false)
const pending = shallowRef<AbortController>()
const selection = shallowRef<{ key: Metric; entry: Entry }>()
const interval = 5000
let interrupted = false
const clock = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hour12: false })

async function refresh() {
  const id = props.id
  if (!id || pending.value || !visible.value) return
  const controller = new AbortController()
  pending.value = controller
  try {
    const sample = await request<Sample>(`/api/machines/${encodeURIComponent(id)}/stats`, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]), cache: 'no-store',
    })
    if (controller.signal.aborted || id !== props.id) return
    if (sample?.id !== id || !sample.containerId) throw new Error('虚拟机采样结果无效')
    // 暂停、页面隐藏、请求失败或长时间未采样都会断开折线。重启后丢弃上个实例的历史。
    const last = current.value
    const sameInstance = last?.containerId === sample.containerId
    if (!sameInstance) selection.value = undefined
    const sampledAt = sample.sampledAt ?? Date.now()
    const time = clock.format(sampledAt)
    const date = new Date(sampledAt).toLocaleDateString('zh-CN')
    const gap = interrupted || (sameInstance && sampledAt - last.sampledAt > interval * 2)
    history.value = [...(sameInstance ? history.value.slice(-29) : []), { ...sample, sampledAt, time, date, gap }]
    interrupted = false
    error.value = ''
  } catch (failure) {
    if (controller.signal.aborted || id !== props.id) return
    interrupted = true
    error.value = `${clock.format(Date.now())} 采样失败。${failure instanceof Error ? failure.message : String(failure)}`
  } finally {
    if (pending.value === controller) pending.value = undefined
  }
}

function syncVisibility() { visible.value = !document.hidden }
onMounted(() => {
  document.addEventListener('visibilitychange', syncVisibility)
  syncVisibility()
})
onUnmounted(() => document.removeEventListener('visibilitychange', syncVisibility))

watch([() => props.id, paused, visible], ([id, stopped, shown], [lastId], onCleanup) => {
  if (id !== lastId) {
    history.value = []
    selection.value = undefined
    error.value = ''
  }
  if (stopped || !shown) interrupted = true
  let timer: number | undefined
  if (id && shown && !stopped) {
    refresh()
    timer = window.setInterval(refresh, interval)
  }
  // 暂停期间也允许手动刷新，同样在切换机器或离开页面时取消。
  onCleanup(() => {
    window.clearInterval(timer)
    pending.value?.abort()
    pending.value = undefined
  })
})

// 横轴按采样顺序排列。轮询推进时保留正在查看的那次采样，直到它离开窗口。
const index = computed(() => selection.value ? Math.max(0, history.value.indexOf(selection.value.entry)) : history.value.length - 1)
const selected = computed(() => history.value[index.value])
function select(key: Metric, position: number) {
  const entry = history.value[Math.max(0, Math.min(position, history.value.length - 1))]
  if (entry) selection.value = { key, entry }
}
function pointAt(key: Metric, event: PointerEvent) {
  const { left, width } = (event.currentTarget as HTMLElement).getBoundingClientRect()
  select(key, Math.round((event.clientX - left) / width * (history.value.length - 1)))
}
function clearSelection(key: Metric) {
  if (selection.value?.key === key) selection.value = undefined
}
function navigate(key: Metric, event: KeyboardEvent) {
  const position = index.value
  switch (event.key) {
    case 'Home': select(key, 0); break
    case 'End': select(key, history.value.length - 1); break
    case 'ArrowLeft': case 'ArrowDown': select(key, position - 1); break
    case 'ArrowRight': case 'ArrowUp': select(key, position + 1); break
    case 'Escape': selection.value = undefined; break
    default: return
  }
  event.preventDefault()
  event.stopPropagation()
}

function trend(key: Metric, limit?: number) {
  const entries = history.value
  const peak = Math.max(0, ...entries.map(entry => entry[key] ?? 0))
  const max = Math.max(limit || 0, key === 'cpuUtilization' ? Math.ceil(peak) : peak)
  const points = entries.map((entry, i) => {
    const value = entry[key]
    const x = entries.length === 1 ? 100 : i * 100 / (entries.length - 1)
    const y = value == null ? undefined : 100 - value / (max || 1) * 100
    return { x, y, start: entry.gap || entries[i - 1]?.[key] == null }
  })
  const path = points.map(({ x, y, start }) => y == null ? '' : `${start ? 'M' : 'L'}${x} ${y}`).join(' ')
  const dots = points.filter(({ y, start }, i) => y != null && (i === points.length - 1 ||
    (start && (points[i + 1].start || points[i + 1].y == null))))
  return { key, max: max || undefined, points, path, dots }
}

const charts = computed(() => {
  const sample = current.value
  // active 来自运行实例，保存后尚未生效的启动配置不能参与缩放或百分比计算。
  const cpus = props.active?.cpus
  const limit = sample?.memoryLimitBytes || props.active?.memory
  const used = sample?.memoryUsageBytes
  return [
    { name: 'CPU 使用率', icon: Cpu, format: formatRatio, ...trend('cpuUtilization', cpus),
      detail: `运行中 ${cpus ?? '—'} 核 · 100% 表示一个核心` },
    { name: '内存占用', icon: MemoryStick, format: formatBytes, ...trend('memoryUsageBytes', limit),
      detail: `上限 ${formatBytes(limit)} · 已用 ${formatRatio(limit && used != null ? used / limit : undefined)}` },
  ]
})

const counters = computed(() => {
  const s = current.value
  const cpuTime = s?.cpuUsageUsec == null ? '—' : `${(s.cpuUsageUsec / 1e6).toFixed(2)} s`
  return [
    { name: '网络流量', icon: Network, rows: [['累计接收', formatBytes(s?.networkRxBytes)], ['累计发送', formatBytes(s?.networkTxBytes)]] },
    { name: '块设备 I/O', icon: Database, rows: [['累计读取', formatBytes(s?.blockReadBytes)], ['累计写入', formatBytes(s?.blockWriteBytes)]] },
    { name: '进程与计算', icon: Workflow, rows: [['进程数', s?.numProcesses ?? '—'], ['累计 CPU 时间', cpuTime]] },
  ]
})
</script>

<template>
  <section class="panel machine-stats" aria-label="虚拟机资源监控">
    <header class="panel-head">
      <h3><Activity :size="17" />资源监控</h3>
      <div class="actions">
        <small>{{ paused ? '已暂停' : '每 5 秒刷新' }}</small>
        <button type="button" class="btn small" @click="paused = !paused">
          <component :is="paused ? Play : Pause" />{{ paused ? '继续' : '暂停' }}
        </button>
        <button type="button" class="btn small" :disabled="!!pending" @click="refresh">
          <RefreshCw :class="{ spin: pending }" />手动刷新
        </button>
      </div>
    </header>
    <div class="panel-body" :aria-busy="!!pending">
      <p v-if="error" class="notice error" role="alert"><CircleAlert :size="16" />{{ error }}<span v-if="current"> 仍显示 {{ current.time }} 的采样。</span></p>
      <template v-if="current">
        <div class="metrics">
          <div v-for="chart in charts" :key="chart.key" class="metric-chart" :class="chart.key">
            <h4><component :is="chart.icon" :size="16" />{{ chart.name }}</h4>
            <div class="reading" :class="{ inspecting: selection?.key === chart.key }">
              <strong>{{ chart.format(current[chart.key]) }}</strong>
              <small>{{ chart.detail }}</small>
              <div v-if="selection?.key === chart.key" class="readout" role="tooltip">
                <small>{{ selected.date }} {{ selected.time }}</small>
                <div v-for="metric in charts" :key="metric.key" :class="metric.key">
                  <span>{{ metric.name }}</span><b>{{ metric.format(selected[metric.key]) }}</b>
                </div>
              </div>
            </div>
            <div class="axis">
              <small>{{ chart.format(chart.max) }}</small>
              <small>0</small>
              <div class="plot" role="slider" tabindex="0" :aria-label="`${chart.name}趋势`"
                :aria-valuemin="1" :aria-valuemax="history.length" :aria-valuenow="index + 1"
                :aria-valuetext="`${selected.date} ${selected.time}，CPU ${formatRatio(selected.cpuUtilization)}，内存 ${formatBytes(selected.memoryUsageBytes)}`"
                @pointermove="pointAt(chart.key, $event)" @pointerdown="pointAt(chart.key, $event)"
                @pointerleave="$event.pointerType === 'mouse' && clearSelection(chart.key)" @blur="clearSelection(chart.key)"
                @focus="!selection && select(chart.key, history.length - 1)" @keydown="navigate(chart.key, $event)">
                <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
                  <path d="M0 0H100 M0 50H100 M0 100H100" fill="none" stroke="var(--line)" vector-effect="non-scaling-stroke" />
                  <path :d="chart.path" class="series" fill="none" stroke="var(--series)" stroke-width="2"
                    stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
                </svg>
                <i v-for="dot in chart.dots" :key="dot.x" class="dot" :style="{ left: `${dot.x}%`, top: `${dot.y}%` }" />
                <div v-if="selection" class="crosshair" :style="{ left: `${chart.points[index].x}%` }">
                  <i v-if="chart.points[index].y != null" class="dot" :style="{ top: `${chart.points[index].y}%` }" />
                </div>
              </div>
            </div>
            <div class="times"><small v-if="history.length > 1">{{ history[0].time }}</small><small>{{ current.time }}</small></div>
          </div>
          <div>
            <h4><HardDrive :size="16" />磁盘 · 根文件系统 /</h4>
            <dl>
              <div><dt>总容量</dt><dd>{{ formatBytes(current.filesystem?.totalBytes) }}</dd></div>
              <div><dt>已用</dt><dd>{{ formatBytes(current.filesystem?.usedBytes) }}</dd></div>
              <div><dt>可用</dt><dd>{{ formatBytes(current.filesystem?.availableBytes) }}</dd></div>
              <div class="host"><dt>宿主机镜像占用</dt><dd>{{ formatBytes(current.diskSize) }}</dd></div>
            </dl>
          </div>
          <div v-for="group in counters" :key="group.name">
            <h4><component :is="group.icon" :size="16" />{{ group.name }}</h4>
            <dl><div v-for="[label, value] in group.rows" :key="label"><dt>{{ label }}</dt><dd>{{ value }}</dd></div></dl>
          </div>
        </div>
        <footer>
          <small>按采样顺序排列 · 聚焦曲线后按 ← → 查看数值</small>
          <small>最近采样 {{ current.time }}</small>
        </footer>
        <details>
          <summary>采样明细（最近 {{ history.length }} 次）</summary>
          <table aria-label="虚拟机采样明细">
            <thead><tr><th scope="col">采样时间</th><th scope="col">CPU 使用率</th><th scope="col">内存占用</th></tr></thead>
            <tbody>
              <tr v-for="(entry, i) in history" :key="entry.sampledAt" :class="{ selected: selection && i === index }">
                <th scope="row"><small>{{ entry.date }}</small> {{ entry.time }}</th>
                <td>{{ formatRatio(entry.cpuUtilization) }}</td><td>{{ formatBytes(entry.memoryUsageBytes) }}</td>
              </tr>
            </tbody>
          </table>
        </details>
      </template>
      <p v-else-if="!error" class="muted" role="status">{{ pending ? '正在采集虚拟机资源数据…' : '暂无采样数据' }}</p>
    </div>
  </section>
</template>

<style scoped>
.machine-stats { container-type: inline-size; --cpu: #257de0; --memory: #e76624; }
:root[data-theme='dark'] .machine-stats { --cpu: #338ced; --memory: #e76624; }
.cpuUtilization { --series: var(--cpu); }
.memoryUsageBytes { --series: var(--memory); }
.notice { margin-bottom: 12px; }
.notice svg { display: inline-block; vertical-align: -3px; margin-right: 6px; }
.panel-head, .actions { flex-wrap: wrap; }
h3, h4 { display: flex; align-items: center; gap: 8px; }
h4 { font-size: 13px; font-weight: 600; }
h4 svg, h3 svg, dt { color: var(--muted); }
.panel-body { padding-top: 0; }
.metrics { display: grid; gap: 12px; grid-template-columns: repeat(3, minmax(0, 1fr)); }
.metrics > div { border: 1px solid var(--line); padding: 15px; border-radius: 10px; overflow-wrap: anywhere; }
.metric-chart { display: flex; flex-direction: column; }
.metric-chart h4 svg { color: var(--series); }
.metric-chart strong { font-size: 22px; font-weight: 600; font-variant-numeric: proportional-nums; margin-top: 6px; }
.axis { display: grid; grid-template-columns: auto minmax(0, 1fr); grid-template-rows: 1fr 1fr; position: relative; gap: 0 10px; margin: auto 0 8px; padding: 16px 7px 0 0; }
.axis > small { line-height: 1; text-align: right; transform: translateY(-50%); align-self: start; }
.axis > small + small { align-self: end; transform: translateY(50%); }
.plot { grid-area: 1 / 2 / 3; position: relative; height: 56px; cursor: crosshair; touch-action: pan-y; }
.plot svg { width: 100%; height: 100%; overflow: visible; }
.dot, .crosshair { position: absolute; pointer-events: none; }
.dot { width: 8px; height: 8px; transform: translate(-50%, -50%); border-radius: 50%; background: var(--series); box-shadow: 0 0 0 2px var(--panel); }
.crosshair { inset-block: 0; width: 1px; background: var(--muted); }
.reading { display: flex; flex-direction: column; position: relative; min-height: 66px; }
.inspecting > :is(strong, small) { visibility: hidden; }
.readout { position: absolute; top: 5px; width: min(210px, 100%); padding: 4px 8px; border-radius: 8px; border: 1px solid var(--line); background: var(--panel); box-shadow: var(--shadow); pointer-events: none; font-size: 12px; line-height: 1.4; }
.readout div, .times { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; }
.readout span { color: var(--muted); }
.readout span::before { content: ''; display: inline-block; width: 12px; height: 2px; margin: 0 6px 3px 0; background: var(--series); }
.times small:last-child { margin-left: auto; }
.panel-body[aria-busy='true'] .plot { opacity: .95; }
summary { cursor: pointer; font-size: 13px; font-weight: 550; margin-top: 12px; }
table { margin-top: 8px; font-variant-numeric: tabular-nums; }
th, td { padding: 8px 10px; white-space: normal; }
th:not(:first-child), td { text-align: right; }
tbody th { font-weight: normal; background: transparent; color: var(--ink); }
.selected { background: var(--accent-soft); }
@media print, (forced-colors: active) {
  .machine-stats { --cpu: CanvasText; --memory: CanvasText; }
  .memoryUsageBytes .series { stroke-dasharray: 5 3; }
  .dot, .crosshair { background: CanvasText; forced-color-adjust: none; }
  .memoryUsageBytes .dot { border-radius: 0; }
}
dl { display: grid; gap: 6px; margin-top: 12px; font-size: 13px; }
dl > div, footer { display: flex; gap: 8px; justify-content: space-between; flex-wrap: wrap; }
dd { font-weight: 550; }
.host { border-top: 1px solid var(--line); padding-top: 7px; }
footer { margin-top: 12px; }
@container (max-width: 715px) { .metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@container (max-width: 490px) {
  .metrics { grid-template-columns: minmax(0, 1fr); }
  .actions { gap: 6px; }
  .actions small { margin-right: auto; }
  th, td { padding-inline: 3px; font-size: 12px; }
  tbody th small { display: block; }
}
</style>
