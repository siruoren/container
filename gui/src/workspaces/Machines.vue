<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, FileText, LoaderCircle, Monitor, Play, Plus, RotateCw, Settings2, Square, SquareTerminal, Star, Trash2 } from '@lucide/vue'
import ActionMenu from '../ActionMenu.vue'
import { fetchMachines, request } from '../api'
import { formatBytes, formatDate } from '../format'
import MachineDetail from '../machines/MachineDetail.vue'
import Modal from '../Modal.vue'
import type { MachineDetails, MachineRecord, SystemOverview } from '../types'
import RequestState from './RequestState.vue'
import StatusBadge from './StatusBadge.vue'
import { useResource, type WorkspaceEvents } from './useResource'

const props = defineProps<{ refreshKey: number; host?: SystemOverview['host']; target?: { id: string; terminal: boolean } }>()
const emit = defineEmits<WorkspaceEvents & { opened: [] }>()
const machines = useResource(fetchMachines, () => props.refreshKey)
const selected = ref('')
const initial = ref<'info' | 'terminal' | 'logs' | 'settings'>('info')
const machine = shallowRef<MachineDetails>()
const inspect = (id: string) => request<MachineDetails>(`/api/machines/${encodeURIComponent(id)}/details`)
const details = useResource(() => inspect(selected.value))
// Keep the last view mounted through a failed refresh, including the PTY and settings draft.
watch(() => details.data, value => { if (value && value.id === selected.value) machine.value = value })
watch(() => props.refreshKey, () => { if (selected.value) void details.refresh() })
const isDefault = computed(() => machines.data?.some(row => row.id === selected.value && row.default))
const busy = ref(false)
const notice = ref('')
const error = ref('')
const titles = { start: '启动虚拟机', stop: '停止虚拟机', restart: '重启虚拟机', default: '设为默认虚拟机', delete: '删除虚拟机' }
type Action = keyof typeof titles
const confirmation = shallowRef<{ action: Action; id: string; containerId?: string }>()

function select(id = '', tab: typeof initial.value = 'info') {
  details.clear()
  machine.value = undefined
  selected.value = id
  initial.value = tab
  error.value = notice.value = ''
  if (id) void details.refresh()
  else void machines.refresh()
}

watch(() => props.target, target => {
  if (!target) return
  select(target.id, target.terminal ? 'terminal' : 'info')
  emit('opened')
}, { immediate: true })

async function ask(action: Action, target: MachineRecord | MachineDetails) {
  if (busy.value || confirmation.value) return
  notice.value = error.value = ''
  busy.value = true
  try {
    const changesInstance = action === 'stop' || action === 'restart'
    const info = changesInstance && !('containerId' in target) ? await inspect(target.id) : target
    const containerId = 'containerId' in info && typeof info.containerId === 'string' ? info.containerId : undefined
    if (changesInstance && (!containerId || info.state !== 'running')) throw new Error('虚拟机状态已变化，请刷新后重试。')
    confirmation.value = { id: target.id, action, containerId }
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : String(reason)
  } finally {
    busy.value = false
  }
}

async function confirmAction() {
  const pending = confirmation.value
  if (!pending || busy.value) return
  busy.value = true
  try {
    await request('/api/machines/action', { method: 'POST', body: JSON.stringify({ ...pending, confirmed: true }) })
    if (pending.action === 'delete' && selected.value) select()
    const result = { start: '已启动', stop: '已停止', restart: '已重启', default: '已设为默认', delete: '已删除' }
    notice.value = `${pending.id} ${result[pending.action]}`
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : String(reason)
  } finally {
    // A failed restart may already have stopped the guest.
    confirmation.value = undefined
    await Promise.all([machines.refresh(), selected.value && details.refresh()])
    busy.value = false
  }
}

async function saved(restart: boolean) {
  const previous = machine.value
  if (!previous) return
  notice.value = '已保存启动设置。'
  error.value = ''
  busy.value = true
  await Promise.all([details.refresh(), machines.refresh()])
  busy.value = false
  if (!restart || !details.data) return
  if (!previous.containerId || previous.containerId !== details.data.containerId) {
    error.value = '保存期间虚拟机状态已变化，请重新确认是否需要重启。'
    return
  }
  await ask('restart', details.data)
}
</script>

<template>
  <button v-if="selected" class="link vm-back" :disabled="busy" @click="select()"><ArrowLeft :size="16" />返回虚拟机列表</button>
  <p v-if="error" class="notice error" role="alert">{{ error }}</p>
  <p v-else-if="notice" class="notice" role="status">{{ notice }}</p>
  <template v-if="selected">
    <RequestState v-if="!machine || details.error" :request="details" />
    <MachineDetail v-if="machine" :key="selected" :machine="machine" :host="host" :initial="initial" :refresh-key="refreshKey"
      :is-default="isDefault" :busy="busy" :stale="!!details.error" @action="ask($event, machine)" @busy="busy = $event" @saved="saved" @packages-changed="details.refresh()" />
  </template>
  <article v-else class="panel" :aria-busy="machines.pending || busy">
    <header class="panel-head">
      <div class="rw-heading"><Monitor :size="18" /><h3>本地虚拟机</h3><span v-if="machines.data" class="badge">{{ machines.data.length }}</span></div>
      <button class="btn primary" :disabled="busy" @click="emit('operation', 'machineCreate')"><Plus :size="16" />新建虚拟机</button>
    </header>
    <RequestState :request="machines" empty="暂无 Linux 虚拟机。选择系统和资源配置即可创建。">
      <div class="table-scroll">
        <table class="rw-table" aria-label="本地 Linux 虚拟机">
          <thead><tr><th>虚拟机</th><th>状态</th><th>IP 地址</th><th>启动配置</th><th class="rw-end">操作</th></tr></thead>
          <tbody>
            <tr v-for="row in machines.data" :key="row.id">
              <td class="rw-id">
                <div class="actions"><button class="link vm-name" :disabled="busy" @click="select(row.id)">{{ row.id }}</button><span v-if="row.default" class="badge">默认</span></div>
                <span v-if="row.created" class="rw-sub">{{ formatDate(row.created) }} 创建</span>
              </td>
              <td data-label="状态"><StatusBadge :state="row.state" /></td>
              <td class="mono" data-label="IP 地址">{{ row.ip || '—' }}</td>
              <td data-label="启动配置"><div>{{ row.cpus ?? '—' }} 核 · {{ formatBytes(row.memory) }}<span class="rw-sub">宿主机占用 {{ formatBytes(row.diskSize) }}</span></div></td>
              <td class="rw-row-actions">
                <div class="actions">
                  <button v-if="row.state === 'running'" class="btn small primary" :disabled="busy" @click="select(row.id, 'terminal')"><SquareTerminal />打开终端</button>
                  <button v-else-if="row.state === 'stopped'" class="btn small primary" :disabled="busy" @click="ask('start', row)"><Play />启动</button>
                  <button class="btn small" :disabled="busy" @click="select(row.id)">详情</button>
                  <ActionMenu :label="`管理机器 ${row.id}`">
                    <button :disabled="busy" @click="select(row.id, 'settings')"><Settings2 />设置</button>
                    <button :disabled="busy" @click="select(row.id, 'logs')"><FileText />日志</button>
                    <button v-if="!row.default" :disabled="busy" @click="ask('default', row)"><Star />设为默认</button>
                    <template v-if="row.state === 'running'">
                      <button :disabled="busy" @click="ask('restart', row)"><RotateCw />重启</button>
                      <button :disabled="busy" @click="ask('stop', row)"><Square />停止</button>
                    </template>
                    <button v-if="row.state === 'stopped'" class="destructive" :disabled="busy" @click="ask('delete', row)"><Trash2 />删除虚拟机</button>
                  </ActionMenu>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </RequestState>
  </article>
  <Modal v-if="confirmation" :title="titles[confirmation.action]" :busy="busy" @keydown.stop @close="confirmation = undefined">
    <div class="dialog-form">
      <strong class="mono">{{ confirmation.id }}</strong>
      <p v-if="confirmation.action === 'delete'" class="notice error">将永久删除这台虚拟机及其磁盘上的所有文件。此操作无法撤销。</p>
      <p v-else-if="confirmation.action === 'default'">未指定名称时，命令行会默认使用这台虚拟机。</p>
      <p v-else-if="confirmation.action === 'start'">将按已保存的设置启动这台虚拟机。</p>
      <p v-else>会中断当前进程、终端和 USB 连接，请先保存工作。{{ confirmation.action === 'restart' ? '重启后使用已保存的设置。' : '虚拟机磁盘上的文件会保留。' }}</p>
    </div>
    <template #footer>
      <button class="btn" :disabled="busy" @click="confirmation = undefined">取消</button>
      <button class="btn" :class="['stop', 'delete'].includes(confirmation.action) ? 'danger' : 'primary'" :disabled="busy" @click="confirmAction">
        <LoaderCircle v-if="busy" class="spin" />{{ busy ? '正在处理…' : `确认${titles[confirmation.action]}` }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.vm-back { justify-self: start; display: inline-flex; align-items: center; gap: 6px; }
.vm-name { overflow-wrap: anywhere; text-align: left; font: inherit; }
</style>
