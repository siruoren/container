<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { Cpu, FolderLock, LoaderCircle, MemoryStick, Minus, Plus, RotateCw, Save, Usb } from '@lucide/vue'
import { request } from '../api'
import { formatBytes } from '../format'
import type { MachineDetails, SystemOverview } from '../types'
import MachinePackages from './MachinePackages.vue'

const props = defineProps<{ machine: MachineDetails; host?: SystemOverview['host'] }>()
const emit = defineEmits<{ busy: [busy: boolean]; saved: [restart: boolean]; packagesChanged: [] }>()
const formId = useId()
const MiB = 2 ** 20
const access = {
  none: { label: '不共享', hint: '虚拟机使用自己的主目录，无法通过此挂载访问 Mac 文件。' },
  ro: { label: '只读', hint: '虚拟机可读取 Mac 主目录中的文件，包括隐藏文件，但不能修改或删除它们。' },
  rw: { label: '读写', hint: '虚拟机可读取、修改或删除 Mac 主目录中的文件，包括隐藏文件。仅对可信系统开放读写权限。' },
}
const resources = computed(() => [
  { key: 'cpus', label: '处理器', icon: Cpu, unit: '核', min: 1, max: props.host?.cpus, step: 1 },
  { key: 'memoryMiB', label: '内存', icon: MemoryStick, unit: 'MiB', min: 1024, max: props.host?.memory === undefined ? undefined : Math.floor(props.host.memory / MiB), step: 512 },
] as const)
const saving = ref(false)
const managingPackages = ref(false)
const busy = computed(() => saving.value || managingPackages.value)
watch(busy, value => emit('busy', value), { flush: 'sync' })
const error = ref('')
const running = computed(() => props.machine.state === 'running')
const snapshot = computed(() => ({
  cpus: props.machine.cpus,
  memoryMiB: props.machine.memory === undefined ? undefined : props.machine.memory / MiB,
  homeMount: props.machine.homeMount,
  usb: props.machine.usb,
}))
type Setting = keyof typeof snapshot.value
const keys = Object.keys(snapshot.value) as Setting[]
const current = ref({ ...snapshot.value })
const draft = ref({ ...current.value })
const changed = computed(() => keys.some(key => draft.value[key] !== current.value[key]))
function reset() {
  draft.value = { ...current.value }
  error.value = ''
}
watch(() => props.machine.id, () => {
  current.value = { ...snapshot.value }
  reset()
})
// 刷新时只同步尚未编辑的字段，保留等待详情响应期间的新修改。
function syncSetting<K extends Setting>(key: K) {
  watch(() => snapshot.value[key], value => {
    if (draft.value[key] === current.value[key]) draft.value[key] = value
    current.value[key] = value
  })
}
keys.forEach(syncSetting)

const builtIn = computed(() => props.machine.active?.usb ?? current.value.usb)
const canSwitchKernel = computed(() => !props.machine.customKernel && !current.value.usb && !builtIn.value
  && (!props.machine.platform || props.machine.platform === 'linux/amd64'))
watch(canSwitchKernel, allowed => {
  if (!allowed) draft.value.usb = current.value.usb
})
const issue = computed(() => {
  if (!running.value && props.machine.state !== 'stopped') return '请等待虚拟机状态稳定后再保存。'
  for (const { key, label, min, max, unit } of resources.value) {
    const value = draft.value[key]
    const unchangedMemory = key === 'memoryMiB' && value === current.value.memoryMiB
    if (value === undefined || (!unchangedMemory && !Number.isInteger(value)) || value < min || (max !== undefined && value > max)) {
      const range = max === undefined ? `至少 ${min}` : `可分配 ${min}–${max}`
      return `${label}${range} ${unit}，请输入整数。`
    }
  }
  return ''
})
function adjust(resource: typeof resources.value[number], direction: number) {
  const { key, step, min, max } = resource
  const value = draft.value[key]
  const next = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) + direction * step : min
  draft.value[key] = Math.min(max ?? Infinity, Math.max(min, next))
  error.value = ''
}
async function save(restart: boolean) {
  if (busy.value || issue.value || !changed.value || (restart && !running.value)) return
  const { id } = props.machine
  const { cpus, memoryMiB, homeMount, usb } = draft.value
  saving.value = true
  error.value = ''
  try {
    await request<{ ok: true }>('/api/machines/settings', {
      method: 'POST',
      body: JSON.stringify({ id, cpus, memoryMiB, homeMount, usb: canSwitchKernel.value && usb ? true : undefined }),
    })
    // POST 已确认这些启动值。等父级刷新前即可继续编辑或还原。
    if (props.machine.id === id) current.value = { cpus, memoryMiB, homeMount, usb }
  } catch (reason) {
    if (props.machine.id === id) error.value = reason instanceof Error ? reason.message : String(reason)
    return
  } finally {
    saving.value = false
  }
  if (props.machine.id === id) emit('saved', restart)
}
</script>

<template>
  <div class="stack">
    <form class="panel machine-settings" :aria-busy="saving" novalidate @submit.prevent="save(false)" @input="error = ''">
      <fieldset :disabled="busy">
        <section class="panel-body">
          <div class="settings-row">
            <h3>硬件配置</h3>
            <small v-if="host?.cpus && host.memory">本机共 {{ host.cpus }} 核 · {{ formatBytes(host.memory) }}</small>
          </div>
          <div class="resources">
            <div v-for="resource in resources" :key="resource.key" class="settings-row">
              <label :for="`${formId}-${resource.key}`"><component :is="resource.icon" :size="16" />{{ resource.label }}</label>
              <div class="counter">
                <button type="button" :aria-label="`减少${resource.label}`" :disabled="(draft[resource.key] ?? 0) <= resource.min" @click="adjust(resource, -1)"><Minus :size="15" /></button>
                <input :id="`${formId}-${resource.key}`" v-model.number="draft[resource.key]" type="number" inputmode="numeric" :min="resource.min" :max="resource.max" :aria-describedby="`${formId}-${resource.key}-unit`" />
                <span :id="`${formId}-${resource.key}-unit`">{{ resource.unit }}</span>
                <button type="button" :aria-label="`增加${resource.label}`" :disabled="resource.max !== undefined && (draft[resource.key] ?? 0) >= resource.max" @click="adjust(resource, 1)"><Plus :size="15" /></button>
              </div>
            </div>
          </div>
        </section>
        <section class="panel-body">
          <div class="settings-row">
            <h3><FolderLock :size="17" />共享 Mac 主目录</h3>
            <div class="permissions" role="group" aria-label="主目录权限">
              <button v-for="(mode, key) in access" :key="key" type="button" :aria-pressed="draft.homeMount === key" @click="draft.homeMount = key; error = ''">{{ mode.label }}</button>
            </div>
          </div>
          <p aria-live="polite" :class="{ destructive: draft.homeMount === 'rw' }">{{ access[draft.homeMount].hint }}</p>
        </section>
        <section class="panel-body">
          <div class="settings-row">
            <h3><Usb :size="17" />USB / HID 驱动</h3>
            <span v-if="builtIn" class="badge good">已内置</span>
            <span v-else-if="machine.customKernel" class="badge">自定义内核</span>
            <span v-else-if="current.usb" class="badge">待重启</span>
            <button v-else-if="canSwitchKernel" class="btn small" type="button" @click="draft.usb = !draft.usb; error = ''">
              {{ draft.usb ? '取消内核更改' : '使用内置驱动的内核' }}
            </button>
            <span v-else class="badge">未内置</span>
          </div>
          <p v-if="machine.customKernel">保存其他设置会保留自定义内核。运行时可在「USB 设备」中查看接入能力。</p>
          <p v-else-if="builtIn">需要使用外设时，请在「USB 设备」中选择并确认接入。虚拟机不会自动占用设备。</p>
          <p v-else-if="current.usb">已保存内核设置，重启虚拟机后可在「USB 设备」中接入外设。</p>
          <p v-else-if="canSwitchKernel" aria-live="polite">
            {{ draft.usb ? `已选择内置驱动的内核，保存并${running ? '重启' : '启动'}虚拟机后生效。` : '当前内核未内置 USB / HID 驱动。切换内核不会自动接入设备。' }}
          </p>
          <p v-else>内置驱动的内核仅适用于 Intel Mac 上的 linux/amd64 虚拟机。</p>
        </section>
      </fieldset>
      <footer class="panel-body settings-row">
        <span v-if="error || issue" class="feedback destructive" role="alert">{{ error || issue }}</span>
        <span v-else class="feedback muted" role="status">{{ saving ? '正在保存…' : '以上设置将在下次启动时生效。' }}</span>
        <div class="actions">
          <button class="btn ghost" type="button" :disabled="busy || !changed" @click="reset">还原</button>
          <button class="btn primary" type="submit" :disabled="busy || !changed || !!issue"><LoaderCircle v-if="saving" class="spin" /><Save v-else />保存</button>
          <button v-if="running" class="btn" type="button" :disabled="busy || !changed || !!issue" @click="save(true)"><RotateCw />保存并重启</button>
        </div>
      </footer>
    </form>
    <MachinePackages :machine="machine" :region="host?.region" :disabled="saving"
      @busy="managingPackages = $event" @changed="emit('packagesChanged')" />
  </div>
</template>

<style scoped>
fieldset { border: 0; padding: 0; margin: 0; min-width: 0; }
section + section, footer { border-top: 1px solid var(--line); }
.settings-row, h3, label, .counter { display: flex; align-items: center; gap: 7px; }
.settings-row { justify-content: space-between; gap: 12px; flex-wrap: wrap; }
label { font-size: 13px; font-weight: 550; }
p { color: var(--muted); font-size: 13px; margin-top: 9px; overflow-wrap: anywhere; }
p.destructive { color: var(--danger); }
.resources { margin-top: 16px; display: grid; gap: 14px 32px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); }
.counter { gap: 0; border: 1px solid var(--line); border-radius: 8px; }
.counter:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.counter button { width: 34px; height: 34px; display: grid; place-items: center; border-radius: 7px; }
.counter button:hover:not(:disabled) { background: var(--soft); }
.machine-settings .counter input[type=number] { width: 68px; appearance: textfield; border: 0; padding: 3px 6px; text-align: right; font-weight: 600; outline: none; }
.counter input::-webkit-inner-spin-button, .counter input::-webkit-outer-spin-button { appearance: none; margin: 0; }
.counter span { width: 32px; color: var(--muted); font-size: 12px; }
.permissions { display: flex; gap: 2px; background: var(--soft); padding: 3px; border-radius: 8px; }
.permissions button { font-size: 13px; padding: 5px 14px; border-radius: 6px; color: var(--muted); font-weight: 520; }
.permissions button[aria-pressed=true] { color: var(--accent); background: var(--panel); box-shadow: 0 1px 4px #181c381c; }
.permissions button:hover:not(:disabled) { color: var(--accent); }
.feedback { flex: 1 1 180px; font-size: 13px; overflow-wrap: anywhere; white-space: pre-wrap; }
.actions { flex-wrap: wrap; justify-content: flex-end; margin-left: auto; }
@media (max-width: 620px) {
  .permissions, .feedback { flex-basis: 100%; }
  .permissions button { flex: 1; padding-inline: 5px; }
  .actions { gap: 5px; }
  .btn { padding-inline: 8px; }
}
</style>
