<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Check, Download, LoaderCircle, RotateCcw, Shield } from '@lucide/vue'
import { mirrorOptions } from '../../machineMirrors'
import { machineSystems } from '../../machineSystems'
import { request } from '../api'
import Modal from '../Modal.vue'
import type { MachineDetails } from '../types'
import MachineSourcePicker from './MachineSourcePicker.vue'

const props = defineProps<{ machine: MachineDetails; region?: string; disabled: boolean }>()
const emit = defineEmits<{ busy: [value: boolean]; changed: [] }>()
const running = computed(() => props.machine.state === 'running' && !!props.machine.containerId)
const packages = computed(() => running.value ? props.machine.packages : undefined)
const system = computed(() => machineSystems.find(os => os.id === packages.value?.system))
const options = computed(() => system.value ? mirrorOptions(system.value.id, props.region) : [])
const current = computed(() => options.value.find(option => option.id === packages.value?.mirror))
const mirror = ref('')
const canRestore = computed(() => !!current.value && current.value.id !== 'default' && packages.value?.canRestore)
const canApply = computed(() => !!current.value && mirror.value !== current.value.id && (mirror.value !== 'default' || canRestore.value))
const prompts = {
  apply: { title: '切换软件源', confirm: '确认切换', progress: '正在切换软件源…' },
  restore: { title: '恢复默认软件源', confirm: '确认恢复', progress: '正在恢复默认软件源…' },
  sudo: { title: '补装 sudo', confirm: '确认补装', progress: '正在安装 sudo…' },
}
const action = ref<keyof typeof prompts>()
const target = computed(() => {
  if (action.value === 'sudo') return current.value
  const id = action.value === 'restore' ? 'default' : mirror.value
  return options.value.find(option => option.id === id)
})
const busy = ref(false)
const error = ref('')
const result = ref('')
function clearFeedback() {
  error.value = result.value = ''
}
// A refresh may replace the running instance while a confirmation is open.
watch([() => props.machine.id, () => props.machine.containerId, () => packages.value?.system], () => {
  clearFeedback()
  mirror.value = packages.value?.mirror ?? ''
  action.value = undefined
}, { immediate: true })
watch([() => packages.value?.mirror, () => packages.value?.sudo, () => packages.value?.canRestore], ([value], [previous]) => {
  if (value !== previous) mirror.value = value ?? ''
  action.value = undefined
})

async function confirm() {
  const { id, containerId } = props.machine
  const pending = action.value
  if (props.disabled || busy.value || !pending || !packages.value || !system.value || !containerId) return
  const source = target.value
  if (pending === 'sudo') {
    if (packages.value.sudo) return
  } else if (!source || !(pending === 'restore' ? canRestore.value : canApply.value)) return
  clearFeedback()
  busy.value = true
  emit('busy', true)
  try {
    const change = pending === 'sudo' ? { action: 'sudo' } : { action: 'mirror', mirror: source?.id }
    await request<{ ok: true }>('/api/machines/packages', {
      method: 'POST', body: JSON.stringify({ id, containerId, ...change, confirmed: true }),
    })
    if (containerId !== props.machine.containerId) return
    result.value = pending === 'sudo' ? '已验证登录用户可使用免密 sudo。'
      : pending === 'restore' ? '已恢复默认软件源。' : `软件源已切换至 ${source?.name}。`
  } catch (reason) {
    if (containerId === props.machine.containerId) error.value = reason instanceof Error ? reason.message : String(reason)
    return
  } finally {
    action.value = undefined
    busy.value = false
    emit('busy', false)
  }
  emit('changed')
}
</script>

<template>
  <section class="panel panel-body packages" aria-label="软件管理" :aria-busy="busy">
    <header class="package-row">
      <h3>软件管理</h3>
      <small v-if="system">{{ system.name }} {{ system.version }} · {{ system.packages }} · 无需重启</small>
    </header>
    <p v-if="!running">请启动虚拟机后再管理软件源和 sudo。</p>
    <p v-else-if="!packages || !system">此系统暂不支持在这里管理软件源和 sudo。</p>
    <template v-else>
      <fieldset :disabled="disabled || busy">
        <MachineSourcePicker v-if="current" v-model="mirror" :options="options" :disable-default="current.id !== 'default' && !canRestore" @update:model-value="clearFeedback">
          <div class="actions">
            <button type="button" class="btn primary" :disabled="!canApply" aria-haspopup="dialog" @click="action = mirror === 'default' ? 'restore' : 'apply'">立即应用</button>
            <button type="button" class="btn" :disabled="!canRestore" aria-haspopup="dialog" @click="action = 'restore'"><RotateCcw />恢复默认</button>
          </div>
        </MachineSourcePicker>
        <p v-else>检测到自定义软件源。为保留现有配置，无法在这里切换或恢复软件源。</p>
        <small v-if="current && mirror !== current.id">当前使用 {{ current.name }}，确认后立即切换。</small>
        <div class="package-row sudo">
          <span v-if="packages.sudo" class="installed"><Check :size="16" />已安装 sudo</span>
          <template v-else>
            <div>
              <h4><Shield :size="16" />尚未安装 sudo</h4>
              <p>需联网下载，补装后登录用户可使用免密 sudo。</p>
            </div>
            <button type="button" class="btn" aria-haspopup="dialog" @click="action = 'sudo'"><Download />补装 sudo</button>
          </template>
        </div>
      </fieldset>
      <p v-if="error" role="alert" class="notice error">{{ error }}</p>
      <p v-else-if="result" role="status" class="installed"><Check :size="16" />{{ result }}</p>
      <Modal v-if="action" :title="prompts[action].title" :busy="busy" @keydown.stop @close="action = undefined">
        <div class="dialog-form">
          <p v-if="action === 'sudo'">将从当前软件源（{{ current?.name ?? '自定义软件源' }}）联网下载并安装 sudo。</p>
          <p v-else>将把虚拟机 <strong>{{ machine.id }}</strong> 的软件源从 {{ current?.name }} 切换至 <strong>{{ target?.name }}</strong>。</p>
          <div v-if="target" class="stack-field muted">
            <p>软件包 · <span class="mono">{{ target.url }}</span></p>
            <p v-if="target.security">安全更新 · <span class="mono">{{ target.security }}</span></p>
          </div>
          <p v-if="action === 'sudo'" class="notice error">补装后，虚拟机 <strong>{{ machine.id }}</strong> 的登录用户 {{ machine.username }} 可通过免密 sudo 以 root 权限执行任意命令。</p>
          <p v-else>虚拟机会联网下载并验证软件索引，验证通过后立即切换。请只使用可信的软件源。</p>
        </div>
        <template #footer>
          <button type="button" class="btn" :disabled="busy" @click="action = undefined">取消</button>
          <button type="button" class="btn primary" :disabled="busy || disabled" @click="confirm">
            <LoaderCircle v-if="busy" class="spin" />{{ busy ? prompts[action].progress : prompts[action].confirm }}
          </button>
        </template>
      </Modal>
    </template>
  </section>
</template>

<style scoped>
.packages { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; font-size: 13px; overflow-wrap: anywhere; }
.package-row, h4, .installed { display: flex; align-items: center; gap: 7px; }
.package-row { justify-content: space-between; flex-wrap: wrap; gap: 10px; }
.packages > p:not(.notice, .installed), .sudo p { color: var(--muted); }
fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
.actions { flex-wrap: wrap; }
.sudo { border-top: 1px solid var(--line); margin-top: 16px; padding-top: 16px; }
.sudo p { margin-top: 5px; }
.installed { color: var(--success); }
</style>
