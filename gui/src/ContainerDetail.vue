<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { execContainer } from './api'
import { splitArguments } from './args'
import ContainerTerminal from './ContainerTerminal.vue'
import FileBrowser from './FileBrowser.vue'
import { formatBytes, formatDate } from './format'
import StatsCard from './StatsCard.vue'
import type { ContainerRecord } from './types'

const props = defineProps<{ container: ContainerRecord }>()
const activeTab = ref<'info' | 'stats' | 'logs' | 'terminal' | 'files'>('info')
const inspectOutput = ref('')
const logs = ref('')
const execCommand = ref('uname -m')
const execOutput = ref('')
const busy = ref(false)
const error = ref('')
const tabs = [
  { id: 'info', label: 'Info' },
  { id: 'stats', label: 'Stats' },
  { id: 'logs', label: 'Logs' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'files', label: 'Files' },
] as const

const state = computed(() => String(props.container.state ?? props.container.status ?? 'unknown').toLowerCase())
const isRunning = computed(() => state.value === 'running')
const ports = computed(() => (props.container.ports ?? []).map((port) => `${port.hostAddress ?? '0.0.0.0'}:${port.hostPort} → ${port.containerPort}/${port.proto ?? 'tcp'}`))

/** 读取容器完整 inspect JSON 并保存到本地调试视图。 */
async function loadInspect() {
  busy.value = true
  error.value = ''
  try {
    const response = await fetch('/api/operations', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${location.hash.replace(/^#/, '')}` },
      body: JSON.stringify({ id: 'inspect', values: { id: props.container.id }, confirmed: false }),
    })
    const payload = await response.json() as { result?: unknown; error?: string }
    if (!response.ok) throw new Error(payload.error ?? 'inspect failed')
    inspectOutput.value = JSON.stringify(payload.result, null, 2)
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    busy.value = false
  }
}

/** 按所选详情页加载该页的外部数据。 */
async function openTab(next: typeof activeTab.value) {
  activeTab.value = next
  error.value = ''
  if (next === 'info' && !inspectOutput.value) await loadInspect()
  if (next === 'logs') await loadLogs()
}

/** 获取容器最近 200 行日志。 */
async function loadLogs() {
  busy.value = true
  error.value = ''
  try {
    const response = await fetch(`/api/containers/${encodeURIComponent(props.container.id)}/logs?lines=200`, {
      headers: { authorization: `Bearer ${location.hash.replace(/^#/, '')}` },
    })
    const payload = await response.json() as { logs?: string; error?: string }
    if (!response.ok) throw new Error(payload.error ?? '日志读取失败')
    logs.value = payload.logs || '暂无日志'
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    busy.value = false
  }
}

/** 在运行中的容器内执行用户输入的命令。 */
async function runExec() {
  if (!isRunning.value) return
  busy.value = true
  error.value = ''
  try {
    const command = splitArguments(execCommand.value)
    if (!command.length) throw new Error('请输入命令')
    const result = await execContainer(props.container.id, command)
    execOutput.value = result.output || '(无输出)'
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    busy.value = false
  }
}

onMounted(() => {
  loadInspect()
})
</script>

<template>
  <article class="panel detail-panel">
    <div class="panel-heading">
      <div><span class="eyebrow">INSPECT · {{ container.id }}</span><h3>容器详情</h3></div>
      <span class="status-badge" :class="isRunning ? 'online' : 'offline'">{{ state }}</span>
    </div>
    <div class="detail-tabs">
      <button v-for="tab in tabs" :key="tab.id" :class="{ active: activeTab === tab.id }" @click="openTab(tab.id)">{{ tab.label }}</button>
    </div>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>

    <template v-if="activeTab === 'info'">
      <div class="detail-grid">
        <div><span>镜像</span><strong>{{ container.image ?? '—' }}</strong></div>
        <div><span>平台</span><strong>{{ container.os ?? 'linux' }}/{{ container.architecture ?? '—' }}</strong></div>
        <div><span>状态</span><strong>{{ state }}</strong></div>
        <div><span>IP 地址</span><strong>{{ container.ip ?? '—' }}</strong></div>
        <div><span>CPU</span><strong>{{ container.cpus ?? '—' }}</strong></div>
        <div><span>内存</span><strong>{{ container.memory ? formatBytes(container.memory) : '—' }}</strong></div>
        <div><span>工作目录</span><strong>{{ container.workdir ?? '—' }}</strong></div>
        <div><span>创建时间</span><strong>{{ formatDate(container.created) }}</strong></div>
        <div><span>启动时间</span><strong>{{ formatDate(container.started) }}</strong></div>
      </div>
      <div v-if="ports.length" class="detail-list"><span class="eyebrow">PUBLISHED PORTS</span><p v-for="port in ports" :key="port">{{ port }}</p></div>
      <div v-if="container.command?.length" class="detail-list"><span class="eyebrow">COMMAND</span><pre>{{ container.command.join(' ') }}</pre></div>
      <div v-if="container.env?.length" class="detail-list"><span class="eyebrow">ENVIRONMENT</span><p v-for="item in container.env" :key="item">{{ item }}</p></div>
      <button class="small-button detail-command" :disabled="busy" @click="loadInspect">刷新完整配置</button>
      <div v-if="inspectOutput" class="console-single"><pre>{{ inspectOutput }}</pre></div>
    </template>

    <template v-else-if="activeTab === 'stats'">
      <StatsCard v-if="isRunning" :id="container.id" />
      <p v-else class="notice">容器未运行。</p>
    </template>

    <template v-else-if="activeTab === 'logs'">
      <div class="console-single">
        <button class="small-button" :disabled="busy" @click="loadLogs">刷新日志</button>
        <pre>{{ logs || '暂无日志' }}</pre>
      </div>
    </template>

    <template v-else-if="activeTab === 'terminal'">
      <ContainerTerminal v-if="isRunning" :key="container.id" :id="container.id" />
      <p v-else class="notice">启动容器后可打开终端。</p>
    </template>

    <template v-else-if="activeTab === 'files'">
      <FileBrowser :id="container.id" :running="isRunning" />
    </template>

    <div class="detail-actions">
      <span class="eyebrow">EXEC</span>
      <form class="exec-line" @submit.prevent="runExec">
        <label for="container-exec-command">命令</label>
        <input id="container-exec-command" v-model="execCommand" :disabled="busy || !isRunning" />
        <button class="small-button" :disabled="busy || !isRunning">执行</button>
      </form>
      <pre v-if="execOutput" class="inline-output">{{ execOutput }}</pre>
    </div>
  </article>
</template>
