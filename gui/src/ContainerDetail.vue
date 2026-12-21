<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, useTemplateRef, watch } from 'vue'
import {
  Activity, ArrowDownToLine, ArrowRight, Box, Braces, Check, ChevronRight, ClipboardCopy,
  FileText, FolderOpen, HardDrive, ListTree, Network, Play, RefreshCw, Search, Settings2,
  SquareTerminal, Tags, WrapText,
} from '@lucide/vue'
import { execContainer, fetchLogs, inspectResource } from './api'
import { splitArguments } from './args'
import ContainerTerminal from './ContainerTerminal.vue'
import FileBrowser from './FileBrowser.vue'
import { formatBytes, formatDate } from './format'
import { isRunning as containerRunning } from './inventory'
import type { DetailTab } from './navigation'
import StatsCard from './StatsCard.vue'
import type { ContainerRecord } from './types'
import './container-detail.css'

const tabs = [
  { id: 'info', label: '概览', icon: Box },
  { id: 'stats', label: '统计', icon: Activity },
  { id: 'logs', label: '日志', icon: FileText },
  { id: 'terminal', label: '终端', icon: SquareTerminal },
  { id: 'files', label: '文件', icon: FolderOpen },
] as const
const props = defineProps<{ container: ContainerRecord; initialTab?: DetailTab }>()
const uid = useId()
const activeTab = ref<DetailTab>(props.initialTab ?? 'info')
const isRunning = computed(() => containerRunning(props.container))
const needsRuntime = computed(() => tabs.find(tab => tab.id === activeTab.value && !['info', 'logs'].includes(tab.id)))

function navigateTabs(event: KeyboardEvent, index: number) {
  const positions: Record<string, number> = {
    ArrowLeft: (index + tabs.length - 1) % tabs.length,
    ArrowRight: (index + 1) % tabs.length,
    Home: 0, End: tabs.length - 1,
  }
  const next = positions[event.key]
  if (next === undefined) return
  event.preventDefault()
  activeTab.value = tabs[next].id
  document.getElementById(`${uid}-${activeTab.value}`)?.focus()
}

const details = computed(() => {
  const c = props.container
  return [
    ['平台', [c.os, c.architecture || c.arch].filter(Boolean).join('/')],
    ['工作目录', c.workdir],
    ['CPU 配额', c.cpus == null ? '' : `${c.cpus} 核`],
    ['内存上限', formatBytes(c.memory)],
    ['创建时间', formatDate(c.created)],
    ['启动时间', formatDate(c.started)],
  ]
})
const command = computed(() => props.container.command?.map(arg => !arg || /[\s'"\\]/.test(arg) ? JSON.stringify(arg) : arg).join(' '))
const networks = computed(() => props.container.networks?.length ? props.container.networks : [{ ipv4Address: props.container.ip }])

// Swift 的枚举类型可能编码成以类型名为键的对象。
function mountType(type: unknown) {
  if (type && typeof type === 'object') return Object.keys(type)[0]
  return String(type || '')
}
function portRange(port: number | undefined, mapping: NonNullable<ContainerRecord['ports']>[number] & { count?: number }) {
  if (port == null) return '—'
  return mapping.count && mapping.count > 1 ? `${port}–${port + mapping.count - 1}` : port
}
const groups = computed(() => [
  { title: '存储挂载', icon: HardDrive,
    note: props.container.readOnly == null ? '' : `根文件系统${props.container.readOnly ? '只读' : '可读写'}`,
    rows: (props.container.mounts ?? []).map(mount => [mount.destination, mount.source, mountType(mount.type)]) },
  { title: '环境变量', icon: ListTree, rows: (props.container.env ?? []).map(item => {
    const split = item.indexOf('=')
    return split < 0 ? [item, ''] : [item.slice(0, split), item.slice(split + 1)]
  }) },
  { title: '标签', icon: Tags, rows: Object.entries(props.container.labels ?? {}) },
])

const inspectOutput = ref('')
const inspectBusy = ref(false)
const inspectError = ref('')
const execCommand = ref('uname -m')
const execOutput = ref('')
const execBusy = ref(false)
const execError = ref('')
const logs = ref('')
const logBusy = ref(false)
const logError = ref('')
const logUpdated = ref('')
const logSearch = ref('')
const wrapLogs = ref(true)
const autoRefresh = ref(false)
const logView = useTemplateRef<HTMLDivElement>('logView')
const copied = ref('')
const copyError = ref('')
let copyTimer: number | undefined
let copyRequest = 0
let inspectRequest = 0
let execRequest = 0
let logRequest = 0

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function resetCopy() {
  copyRequest++
  window.clearTimeout(copyTimer)
  copied.value = copyError.value = ''
}
async function copy(text: string, target: string) {
  resetCopy()
  const request = copyRequest
  try {
    await navigator.clipboard.writeText(text)
    if (request !== copyRequest) return
    copied.value = target
    copyTimer = window.setTimeout(resetCopy, 1800)
  } catch {
    if (request === copyRequest) copyError.value = '无法访问剪贴板，请选中文本后手动复制。'
  }
}

async function loadInspect() {
  if (inspectBusy.value) return
  const request = ++inspectRequest
  inspectBusy.value = true
  inspectError.value = ''
  try {
    const { result } = await inspectResource(props.container.id)
    if (request === inspectRequest) inspectOutput.value = result == null ? '' : JSON.stringify(result, null, 2)
  } catch (error) {
    if (request === inspectRequest) inspectError.value = message(error)
  } finally {
    if (request === inspectRequest) inspectBusy.value = false
  }
}

async function runExec() {
  if (execBusy.value || !isRunning.value) return
  const request = ++execRequest
  execBusy.value = true
  execOutput.value = execError.value = ''
  try {
    const args = splitArguments(execCommand.value)
    if (!args.length) throw new Error('请输入命令')
    const { output } = await execContainer(props.container.id, args)
    if (request === execRequest) execOutput.value = output || '命令已执行，无输出。'
  } catch (error) {
    if (request === execRequest) execError.value = message(error)
  } finally {
    if (request === execRequest) execBusy.value = false
  }
}

const logLines = computed(() => {
  if (!logs.value) return []
  const query = logSearch.value.trim().toLowerCase()
  return logs.value.split(/\r?\n/).map((text, i) => ({ text, number: i + 1 }))
    .filter(line => !query || line.text.toLowerCase().includes(query))
})
function scrollToEnd() {
  if (logView.value) logView.value.scrollTop = logView.value.scrollHeight
}
async function loadLogs() {
  if (logBusy.value) return
  const request = ++logRequest
  logBusy.value = true
  logError.value = ''
  try {
    const result = await fetchLogs(props.container.id)
    if (request !== logRequest) return
    const view = logView.value
    const follow = !view || view.scrollHeight - view.clientHeight - view.scrollTop < 24
    logs.value = result.logs ?? ''
    logUpdated.value = new Date().toLocaleTimeString()
    await nextTick()
    if (request === logRequest && follow) scrollToEnd()
  } catch (error) {
    if (request === logRequest) logError.value = message(error)
  } finally {
    if (request === logRequest) logBusy.value = false
  }
}

watch([() => props.container.id, () => props.initialTab], () => {
  activeTab.value = props.initialTab ?? 'info'
})
watch([() => props.container.id, isRunning], () => {
  inspectRequest++
  execRequest++
  inspectBusy.value = execBusy.value = false
  inspectOutput.value = inspectError.value = execError.value = execOutput.value = ''
  execCommand.value = 'uname -m'
  autoRefresh.value = false
  logSearch.value = ''
})
watch([activeTab, () => props.container.id, isRunning], () => {
  resetCopy()
  logRequest++
  logBusy.value = false
  logs.value = logError.value = logUpdated.value = ''
  if (activeTab.value === 'logs') loadLogs()
}, { immediate: true })
watch([activeTab, autoRefresh, isRunning], (_, __, onCleanup) => {
  if (activeTab.value !== 'logs' || !autoRefresh.value || !isRunning.value) return
  const timer = window.setInterval(() => { if (!document.hidden) loadLogs() }, 5000)
  onCleanup(() => window.clearInterval(timer))
})
onBeforeUnmount(() => {
  resetCopy()
  inspectRequest++
  execRequest++
  logRequest++
})
</script>

<template>
  <div class="cd-workspace stack">
    <div class="cd-tabs" role="tablist" aria-label="容器详情">
      <button v-for="(tab, index) in tabs" :id="`${uid}-${tab.id}`" :key="tab.id" type="button" role="tab"
        :aria-selected="tab.id === activeTab" :aria-controls="`${uid}-panel`" :tabindex="tab.id === activeTab ? 0 : -1"
        @click="activeTab = tab.id" @keydown="navigateTabs($event, index)">
        <component :is="tab.icon" :size="17" aria-hidden="true" />{{ tab.label }}
      </button>
    </div>

    <div :id="`${uid}-panel`" class="stack" role="tabpanel" :aria-labelledby="`${uid}-${activeTab}`">
      <p v-if="copyError" role="alert" class="notice error">{{ copyError }}</p>
      <template v-if="activeTab === 'info'">
        <div class="cd-overview">
          <section class="panel">
            <div class="panel-head cd-head">
              <h3><Settings2 :size="17" />运行配置</h3>
              <button class="btn small" @click="copy(container.id, 'id')">
                <Check v-if="copied === 'id'" :size="14" /><ClipboardCopy v-else :size="14" />{{ copied === 'id' ? '已复制' : '复制 ID' }}
              </button>
            </div>
            <dl class="panel-body cd-facts">
              <div class="cd-wide"><dt>镜像</dt><dd class="mono">{{ container.image || '—' }}</dd></div>
              <div v-for="[label, value] in details" :key="label"><dt>{{ label }}</dt><dd>{{ value || '—' }}</dd></div>
              <div class="cd-wide"><dt>启动命令</dt><dd class="cd-command">{{ command || '—' }}</dd></div>
            </dl>
          </section>
          <section class="panel">
            <div class="panel-head cd-head"><h3><Network :size="17" />网络与端口</h3></div>
            <div class="panel-body cd-connections">
              <dl v-for="(net, index) in networks" :key="index" class="cd-network">
                <div><dt>网络</dt><dd>{{ net.network || '—' }}</dd></div>
                <div><dt>IP 地址</dt><dd class="mono">{{ net.ipv4Address || '—' }}</dd></div>
                <div v-if="net.hostname"><dt>主机名</dt><dd>{{ net.hostname }}</dd></div>
                <div v-if="net.macAddress"><dt>MAC 地址</dt><dd class="mono">{{ net.macAddress }}</dd></div>
              </dl>
              <div class="cd-ports">
                <span class="muted">端口映射</span>
                <div v-for="(port, index) in container.ports" :key="index" class="cd-port mono">
                  <span>{{ port.hostAddress || '0.0.0.0' }}:{{ portRange(port.hostPort, port) }}</span>
                  <ArrowRight :size="14" aria-label="映射到" /><span>{{ portRange(port.containerPort, port) }}/{{ port.proto || 'tcp' }}</span>
                </div>
                <p v-if="!container.ports?.length" class="cd-placeholder">未发布端口</p>
              </div>
            </div>
          </section>
        </div>
        <section :key="`${container.id}-${isRunning}`" class="panel cd-disclosures">
          <details v-for="group in groups" :key="group.title">
            <summary><component :is="group.icon" :size="17" />{{ group.title }}<span>{{ group.rows.length }}</span><ChevronRight :size="16" /></summary>
            <div v-if="group.note" class="cd-rootfs">{{ group.note }}</div>
            <dl v-if="group.rows.length" class="cd-pairs">
              <div v-for="([key, value, type], index) in group.rows" :key="index">
                <dt>{{ key || '—' }}</dt><dd>{{ value || '—' }}<small v-if="type">{{ type }}</small></dd>
              </div>
            </dl>
            <p v-else class="cd-placeholder">未配置{{ group.title }}</p>
          </details>
          <details @toggle="($event.currentTarget as HTMLDetailsElement).open && !inspectOutput && loadInspect()">
            <summary><Braces :size="17" />完整配置<span>JSON</span><ChevronRight :size="16" /></summary>
            <div class="panel-body cd-inspect">
              <div class="cd-tools">
                <span class="mono muted">{{ container.imageDigest }}</span>
                <div class="actions">
                  <button class="btn small" :disabled="!inspectOutput" @click="copy(inspectOutput, 'json')"><ClipboardCopy :size="14" />{{ copied === 'json' ? '已复制' : '复制' }}</button>
                  <button class="btn small" :disabled="inspectBusy" @click="loadInspect"><RefreshCw :size="14" />刷新</button>
                </div>
              </div>
              <p v-if="inspectError" class="notice error" role="alert">{{ inspectError }}</p>
              <pre v-if="inspectOutput" class="cd-output" tabindex="0">{{ inspectOutput }}</pre>
              <p v-else-if="!inspectError" class="cd-placeholder">{{ inspectBusy ? '正在读取配置…' : '暂无配置数据' }}</p>
            </div>
          </details>
        </section>
      </template>

      <section v-else-if="needsRuntime && !isRunning" class="panel cd-empty">
        <component :is="needsRuntime.icon" :size="28" /><strong>容器未运行</strong>
        <span>启动容器后可{{ activeTab === 'stats' ? '查看资源统计' : activeTab === 'files' ? '浏览和传输文件' : '连接终端并执行命令' }}。</span>
      </section>
      <StatsCard v-else-if="activeTab === 'stats'" :id="container.id" />
      <section v-else-if="activeTab === 'logs'" class="panel cd-logs">
        <div class="panel-head cd-head">
          <h3>容器日志<span class="muted">最近 200 行</span></h3>
          <div class="actions">
            <label v-if="isRunning" class="cd-check"><input v-model="autoRefresh" type="checkbox" />每 5 秒刷新</label>
            <button class="btn small" :disabled="logBusy" @click="loadLogs"><RefreshCw :size="14" :class="{ 'cd-spin': logBusy }" />刷新</button>
          </div>
        </div>
        <div class="cd-tools cd-log-tools">
          <label class="cd-search"><Search :size="15" /><input v-model="logSearch" type="search" placeholder="筛选日志" aria-label="筛选日志" /></label>
          <div class="actions">
            <button class="btn icon" aria-label="自动换行" title="自动换行" :aria-pressed="wrapLogs" @click="wrapLogs = !wrapLogs"><WrapText :size="16" /></button>
            <button class="btn icon" :disabled="!logLines.length" aria-label="复制可见日志" title="复制可见日志" @click="copy(logLines.map(line => line.text).join('\n'), 'logs')">
              <Check v-if="copied === 'logs'" :size="16" /><ClipboardCopy v-else :size="16" />
            </button>
            <button class="btn icon" :disabled="!logLines.length" aria-label="滚动到底部" title="滚动到底部" @click="scrollToEnd"><ArrowDownToLine :size="16" /></button>
          </div>
        </div>
        <p v-if="logError" role="alert" class="notice error cd-log-error">{{ logError }}</p>
        <div ref="logView" class="cd-log-view" :class="{ 'cd-wrap': wrapLogs }" role="region" aria-label="日志内容" tabindex="0" :aria-busy="logBusy">
          <div v-for="line in logLines" :key="line.number" class="cd-log-line"><span aria-hidden="true">{{ line.number }}</span><code>{{ line.text }}</code></div>
          <div v-if="!logLines.length" class="cd-log-empty">{{ logs ? '没有匹配的日志' : logBusy ? '正在读取日志…' : logError ? '日志读取失败' : '暂无日志' }}</div>
        </div>
        <div class="cd-tools cd-log-footer"><span>显示 {{ logLines.length }} 行</span><span role="status">{{ copied === 'logs' ? '已复制' : logUpdated ? `更新于 ${logUpdated}` : '' }}</span></div>
      </section>
      <FileBrowser v-else-if="activeTab === 'files'" :key="container.id" :id="container.id" :running="isRunning" />

      <!-- 保留已打开的 shell，离开容器或停止运行时销毁会话。 -->
      <div v-if="isRunning" v-show="activeTab === 'terminal'" :key="container.id" class="stack">
        <ContainerTerminal :id="container.id" />
        <section class="panel">
          <div class="panel-head cd-head"><h3><Play :size="16" />单次执行</h3></div>
          <div class="panel-body cd-exec">
            <form class="actions" @submit.prevent="runExec">
              <input v-model="execCommand" aria-label="容器命令" class="mono" placeholder="输入命令和参数" :disabled="execBusy" spellcheck="false" />
              <button class="btn primary" :disabled="execBusy || !execCommand.trim()">{{ execBusy ? '执行中…' : '执行' }}</button>
            </form>
            <p v-if="execError" class="notice error" role="alert">{{ execError }}</p>
            <pre v-if="execOutput" class="cd-output" tabindex="0">{{ execOutput }}</pre>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>
