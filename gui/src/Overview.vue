<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ArrowRight, ArrowUpRight, Box, Globe, HardDrive, Layers, Plus, Server } from '@lucide/vue'
import { fetchDisk } from './api'
import HostArt from './HostArt.vue'
import { formatBytes } from './format'
import { isRunning, stateLabel } from './inventory'
import type { View } from './navigation'
import type { ContainerRecord, DiskUsage, SystemOverview } from './types'

const props = defineProps<{
  overview: SystemOverview
  systemVersion?: string
  containers: ContainerRecord[]
  images: number
  volumes: number
  refreshKey: number
}>()
const emit = defineEmits<{ navigate: [view: View, id?: string], run: [example?: boolean] }>()
const running = computed(() => props.containers.filter(isRunning).length)
const recent = computed(() => [...props.containers].sort((a, b) =>
  (Date.parse(b.created || '') || 0) - (Date.parse(a.created || '') || 0)
).slice(0, 6))
const disk = ref<DiskUsage>()
const diskError = ref('')
const cards = computed(() => [
  { id: 'containers', name: '运行中容器', value: running.value, icon: Box, size: disk.value?.containers?.sizeInBytes },
  { id: 'images', name: '本地镜像', value: props.images, icon: Layers, size: disk.value?.images?.sizeInBytes },
  { id: 'volumes', name: '存储卷', value: props.volumes, icon: HardDrive, size: disk.value?.volumes?.sizeInBytes },
] as const)
const total = computed(() => cards.value.reduce((sum, item) => sum + (item.size ?? 0), 0))
const slices = computed(() => {
  let offset = 0
  return cards.value.map(item => {
    const length = total.value ? 100 * (item.size ?? 0) / total.value : 0
    const slice = { ...item, length, offset }
    offset += length
    return slice
  })
})
let timer: number
let request = 0
async function loadDisk() {
  const key = ++request
  try {
    const usage = await fetchDisk()
    if (key !== request) return
    disk.value = usage
    diskError.value = ''
  } catch (reason) {
    if (key === request) diskError.value = reason instanceof Error ? reason.message : String(reason)
  }
}
watch(() => props.refreshKey, loadDisk, { immediate: true })
onMounted(() => { timer = window.setInterval(() => { if (!document.hidden) void loadDisk() }, 60_000) })
onUnmounted(() => window.clearInterval(timer))
</script>

<template>
  <header class="page-title">
    <h1>运行概览</h1>
    <div class="actions">
      <button class="btn" @click="emit('run', true)"><Globe />部署 HTTP 示例</button>
      <button class="btn primary" @click="emit('run')"><Plus />新建容器</button>
    </div>
  </header>
  <div class="stack">
    <section class="overview-metrics" aria-label="资源概况">
      <article class="panel host-card">
        <HostArt />
        <div><h3><Server :size="17" />本机运行环境</h3>
          <strong>macOS {{ systemVersion }}</strong>
          <p>{{ overview.host?.architecture || '—' }} · {{ overview.host?.cpus ?? '—' }} 核 CPU</p>
        </div>
      </article>
      <button v-for="card in cards" :key="card.id" class="panel metric" :class="card.id" @click="emit('navigate', card.id)">
        <span class="actions"><i class="tile"><component :is="card.icon" :size="19" /></i><ArrowUpRight :size="16" /></span>
        <strong>{{ card.value }}<small v-if="card.id === 'containers'"> / {{ containers.length }}</small></strong>
        {{ card.name }}
      </button>
    </section>
    <div class="overview-grid">
      <section class="panel">
        <header class="panel-head"><h2>最近创建的容器</h2><button class="link" @click="emit('navigate', 'containers')">全部容器<ArrowRight /></button></header>
        <table v-if="recent.length" class="recent">
          <thead><tr><th>名称 / 镜像</th><th>状态</th><th class="secondary-col">主机端口</th></tr></thead>
          <tbody><tr v-for="item in recent" :key="item.id">
            <td><button class="resource-link" @click="emit('navigate', 'containers', item.id)"><Box /><span><b>{{ item.id }}</b><small>{{ item.image }}</small></span></button></td>
            <td><span class="badge" :class="{good: isRunning(item)}">{{ stateLabel(item) }}</span></td>
            <td class="mono secondary-col">{{ item.ports?.map(p => p.hostPort).join(', ') || '—' }}</td>
          </tr></tbody>
        </table>
        <div v-else class="empty"><Box :size="32" /><h3>暂无容器</h3><button class="link" @click="emit('run')">创建第一个容器<ArrowRight /></button></div>
      </section>
      <section class="panel disk-card">
        <header class="panel-head"><h2>磁盘占用</h2><button class="link" @click="emit('navigate', 'activity')">活动监视<ArrowRight /></button></header>
        <div v-if="diskError" class="empty"><p>{{ diskError }}</p><button class="btn small" @click="loadDisk">重新读取</button></div>
        <div v-else class="panel-body">
          <div class="donut">
            <svg viewBox="0 0 120 120" fill="none" stroke-width="12" aria-hidden="true">
              <circle cx="60" cy="60" r="52" stroke="var(--soft)" />
              <circle v-for="s in slices" :key="s.id" cx="60" cy="60" r="52" pathLength="100" :class="s.id" stroke="var(--tone)" :stroke-dasharray="`${s.length} 100`" :stroke-dashoffset="-s.offset" />
            </svg>
            <div><small>合计</small><strong>{{ disk ? formatBytes(total) : '—' }}</strong></div>
          </div>
          <div v-for="item in cards" :key="item.id" class="disk-line" :class="item.id">
            <span>{{ item.id === 'containers' ? '容器' : item.name }}</span><b>{{ formatBytes(item.size) }}</b>
          </div>
        </div>
      </section>
    </div>
    <div v-if="overview.paths?.appRoot" class="app-path muted">数据目录 <span class="mono">{{ overview.paths.appRoot }}</span></div>
  </div>
</template>
