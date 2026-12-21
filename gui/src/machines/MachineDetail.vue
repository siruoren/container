<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { Activity, FileText, FolderOpen, Monitor, Play, RotateCw, Settings2, Shield, Square, SquareTerminal, Star, Trash2, Usb } from '@lucide/vue'
import { systemForImage } from '../../machineSystems'
import ActionMenu from '../ActionMenu.vue'
import ContainerTerminal from '../ContainerTerminal.vue'
import Modal from '../Modal.vue'
import { formatBytes, formatDate } from '../format'
import type { MachineDetails, SystemOverview } from '../types'
import StatusBadge from '../workspaces/StatusBadge.vue'
import UsbDevices from '../workspaces/UsbDevices.vue'
import MachineFiles from './MachineFiles.vue'
import MachineLogs from './MachineLogs.vue'
import MachineSettings from './MachineSettings.vue'
import MachineStats from './MachineStats.vue'
import '../container-detail.css'

const tabs = [
  { id: 'info', label: '概览', icon: Monitor },
  { id: 'terminal', label: '终端', icon: SquareTerminal },
  { id: 'files', label: '文件', icon: FolderOpen },
  { id: 'stats', label: '监控', icon: Activity },
  { id: 'logs', label: '日志', icon: FileText },
  { id: 'usb', label: 'USB 设备', icon: Usb },
  { id: 'settings', label: '设置', icon: Settings2 },
] as const
type Tab = typeof tabs[number]['id']
const props = defineProps<{
  machine: MachineDetails; host?: SystemOverview['host']; initial: Tab; refreshKey: number
  busy: boolean; stale: boolean; isDefault?: boolean
}>()
const emit = defineEmits<{
  action: [action: 'start' | 'restart' | 'stop' | 'default' | 'delete']
  busy: [value: boolean]; saved: [restart: boolean]; packagesChanged: []
}>()
const uid = useId()
const tab = ref<Tab>(props.initial)
const running = computed(() => props.machine.state === 'running' && !!props.machine.containerId)
const locked = computed(() => props.stale || props.busy)
const userOpen = ref(props.initial === 'terminal' && running.value)
const rootOpen = ref(false)
const rootPrompt = ref(false)
const settingsOpen = ref(props.initial === 'settings')
const requiresRun = (id: Tab) => ['terminal', 'files', 'stats'].includes(id)
const system = computed(() => systemForImage(props.machine.image))
const access = { none: '不共享', ro: '只读', rw: '读写' }
const pending = computed(() => {
  const { active, cpus, memory, homeMount, usb, customKernel } = props.machine
  if (!active) return []
  return [
    active.cpus !== cpus && `处理器 ${active.cpus} → ${cpus} 核`,
    active.memory !== memory && `内存 ${formatBytes(active.memory)} → ${formatBytes(memory)}`,
    active.homeMount !== homeMount && `主目录 ${access[active.homeMount]} → ${access[homeMount]}`,
    !customKernel && usb && !active.usb && 'USB / HID 内置驱动',
  ].filter(Boolean)
})
const resources = computed(() => props.machine.active ?? props.machine)

function show(id: Tab) {
  if (props.busy || (!running.value && requiresRun(id))) return
  if (id === 'terminal' && !rootOpen.value) userOpen.value = true
  if (id === 'settings') settingsOpen.value = true
  tab.value = id
}
function openRoot() {
  rootPrompt.value = false
  if (locked.value || !running.value) return
  rootOpen.value = true
  show('terminal')
}
function leaveRoot() {
  rootOpen.value = false
  show('terminal')
}
watch(() => props.machine.containerId, () => {
  userOpen.value = rootOpen.value = rootPrompt.value = false
  if (requiresRun(tab.value)) tab.value = 'info'
})
// Moving keyboard focus over the terminal tab must not start a shell.
function focusTab(event: KeyboardEvent, index: number) {
  const keys: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, Home: 1, End: -1 }
  if (!(event.key in keys)) return
  event.preventDefault()
  let i = event.key === 'Home' ? -1 : event.key === 'End' ? tabs.length : index
  do { i = (i + keys[event.key] + tabs.length) % tabs.length } while (!running.value && requiresRun(tabs[i].id))
  document.getElementById(`${uid}-${tabs[i].id}`)?.focus()
}
</script>

<template>
  <section class="cd-workspace stack vm-detail">
    <header class="vm-header">
      <div>
        <div class="rw-heading"><h2>{{ machine.id }}</h2><StatusBadge :state="machine.state" /><span v-if="isDefault" class="badge">默认</span></div>
        <p class="rw-sub">{{ system ? `${system.name} ${system.version}` : machine.image }} · {{ machine.platform }}<span v-if="machine.ip"> · {{ machine.ip }}</span></p>
      </div>
      <div class="actions">
        <template v-if="running">
          <button v-if="rootOpen" class="btn" :disabled="busy" @click="leaveRoot"><Shield />退出 Root 并返回用户终端</button>
          <button v-else-if="tab !== 'terminal'" class="btn primary" :disabled="locked" @click="show('terminal')"><SquareTerminal />打开终端</button>
          <button v-if="!rootOpen" class="btn" :disabled="locked" aria-haspopup="dialog" @click="rootPrompt = true"><Shield />Root 终端</button>
          <button class="btn" :disabled="locked" @click="emit('action', 'restart')"><RotateCw />重启</button>
          <button class="btn" :disabled="locked" @click="emit('action', 'stop')"><Square />停止</button>
        </template>
        <button v-else-if="machine.state === 'stopped'" class="btn primary" :disabled="locked" @click="emit('action', 'start')"><Play />启动</button>
        <ActionMenu v-if="!isDefault || machine.state === 'stopped'" :label="`管理机器 ${machine.id}`">
          <button v-if="!isDefault" :disabled="locked" @click="emit('action', 'default')"><Star />设为默认</button>
          <button v-if="machine.state === 'stopped'" class="destructive" :disabled="locked" @click="emit('action', 'delete')"><Trash2 />删除虚拟机</button>
        </ActionMenu>
      </div>
    </header>
    <p v-if="pending.length" class="notice" role="status">重启后生效 · {{ pending.join('，') }}</p>
    <div role="tablist" aria-label="虚拟机详情" class="cd-tabs vm-tabs">
      <button v-for="(entry, index) in tabs" :id="`${uid}-${entry.id}`" :key="entry.id" role="tab"
        :aria-selected="entry.id === tab" :aria-controls="`${uid}-panel`" :tabindex="entry.id === tab ? 0 : -1"
        :disabled="busy || (!running && requiresRun(entry.id))" @click="show(entry.id)" @keydown="focusTab($event, index)">
        <component :is="entry.icon" :size="16" />{{ entry.id === 'terminal' && rootOpen ? 'Root 终端' : entry.label }}
      </button>
    </div>
    <div :id="`${uid}-panel`" role="tabpanel" :aria-labelledby="`${uid}-${tab}`" class="stack" tabindex="0">
      <template v-if="tab === 'info'">
        <div v-if="!running" class="notice">启动后可以使用终端、文件和监控。关机期间仍可编辑启动设置。</div>
        <div class="cd-overview">
          <article class="panel">
            <header class="panel-head"><h3>系统信息</h3></header>
            <dl class="panel-body cd-facts">
              <div><dt>登录用户</dt><dd>{{ machine.username || '—' }}</dd></div>
              <div><dt>Linux 主目录</dt><dd>{{ machine.home || '—' }}</dd></div>
              <div><dt>创建时间</dt><dd>{{ formatDate(machine.created) }}</dd></div>
              <div><dt>启动时间</dt><dd>{{ running ? formatDate(machine.started) : '—' }}</dd></div>
              <div class="cd-wide"><dt>系统镜像</dt><dd class="mono">{{ machine.image || '—' }}</dd></div>
            </dl>
          </article>
          <article class="panel">
            <header class="panel-head"><h3>{{ running ? '当前运行配置' : '启动配置' }}</h3><button class="link" :disabled="busy" @click="show('settings')">编辑设置</button></header>
            <dl class="panel-body cd-facts">
              <div><dt>处理器</dt><dd>{{ resources.cpus }} 核</dd></div>
              <div><dt>内存</dt><dd>{{ formatBytes(resources.memory) }}</dd></div>
              <div><dt>Mac 主目录</dt><dd>{{ access[resources.homeMount] }}</dd></div>
              <div><dt>USB / HID</dt><dd>{{ resources.usb ? '已内置' : !running && machine.customKernel ? '启动后检测' : '未内置' }}</dd></div>
              <div class="cd-wide"><dt>宿主机镜像占用</dt><dd>{{ formatBytes(machine.diskSize) }}</dd></div>
            </dl>
          </article>
        </div>
      </template>
      <div v-if="running && (userOpen || rootOpen)" v-show="tab === 'terminal'" class="stack">
        <ContainerTerminal v-if="userOpen" v-show="!rootOpen" :key="`user-${machine.containerId}`" :id="machine.id" machine auto-connect />
        <ContainerTerminal v-if="rootOpen" :key="`root-${machine.containerId}`" :id="machine.id" machine root auto-connect />
        <p class="rw-note">切换页签会保留会话，离开详情页会断开终端。断开终端不会关闭虚拟机。</p>
      </div>
      <MachineFiles v-if="running && tab === 'files'" :key="machine.containerId" :id="machine.id" :home="machine.home" />
      <MachineStats v-if="running && tab === 'stats'" :key="machine.containerId" :id="machine.id" :active="machine.active" />
      <MachineLogs v-if="tab === 'logs'" :id="machine.id" :refresh-key="refreshKey" :key="machine.containerId" />
      <UsbDevices v-if="tab === 'usb'" :key="machine.containerId" :machine="machine" :running="running" :refresh-key="refreshKey" @busy="emit('busy', $event)" @settings="show('settings')" />
      <MachineSettings v-if="settingsOpen" v-show="tab === 'settings'" :machine="machine" :host="host" :inert="busy || stale" @busy="emit('busy', $event)" @saved="emit('saved', $event)" @packages-changed="emit('packagesChanged')" />
    </div>
    <Modal v-if="rootPrompt" title="打开 Root 终端" @keydown.stop @close="rootPrompt = false">
      <div class="dialog-form">
        <p>将以管理员身份进入 <strong>{{ machine.id }}</strong>，可以安装软件、修改系统和删除文件。</p>
        <p v-if="machine.active?.homeMount === 'rw'" class="notice error">这台虚拟机还能修改已共享的 Mac 主目录文件。</p>
      </div>
      <template #footer>
        <button class="btn" @click="rootPrompt = false">取消</button>
        <button class="btn primary" :disabled="locked" @click="openRoot">确认打开 Root 终端</button>
      </template>
    </Modal>
  </section>
</template>

<style scoped>
.vm-header { display: flex; justify-content: space-between; gap: 14px; align-items: center; flex-wrap: wrap; }
.vm-header h2 { font-size: 21px; line-height: 1.3; margin: 0; overflow-wrap: anywhere; }
.vm-header .rw-sub { margin-top: 5px; }
.vm-tabs { gap: clamp(4px, 1.2cqi, 18px); }
.vm-tabs button:disabled { opacity: .5; cursor: not-allowed; }
.vm-detail [role='tabpanel']:focus-visible { outline-offset: 3px; }
@container detail (max-width: 710px) {
  .vm-tabs { gap: 2px; }
  .vm-tabs button { padding-inline: 2px; flex: 1; flex-direction: column; gap: 4px; font-size: 13px; }
}
@container detail (max-width: 480px) {
  .vm-header { position: relative; }
  .vm-header .rw-heading { padding-right: 38px; }
  .vm-header :deep(button[popovertarget]) { position: absolute; top: -4px; right: 0; }
  .vm-header .actions { gap: 5px; }
  .vm-header .actions > .btn:not(.icon) { padding-inline: 7px; gap: 4px; }
}
@container detail (max-width: 415px) {
  .vm-tabs { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .vm-tabs button { flex-direction: row; font-size: 12px; padding-block: 8px; }
  .vm-tabs button svg { display: none; }
  .vm-header .btn { font-size: 12px; padding-inline: 9px; }
  .cd-facts { grid-template-columns: minmax(0, 1fr); }
}
</style>
