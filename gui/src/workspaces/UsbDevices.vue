<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { LoaderCircle, Plug, RotateCw, Unplug, Usb } from '@lucide/vue'
import { fetchContainers, fetchUsbDevices, updateUsbDevice } from '../api'
import { isRunning } from '../inventory'
import Modal from '../Modal.vue'
import type { UsbDevice } from '../types'
import RequestState from './RequestState.vue'
import { useResource } from './useResource'

const props = defineProps<{ refreshKey: number; running: boolean }>()
// 主机返回 Linux usb_device_speed 枚举值。
const speedNames: Record<number, string> = { 1: '低速', 2: '全速', 3: '高速', 5: 'SuperSpeed', 6: 'SuperSpeed+' }
const usb = useResource(fetchUsbDevices)
const containers = useResource(async () => props.running ? await fetchContainers() : [])
const targets = computed(() => (containers.data ?? []).filter(isRunning).map(item => ({
  id: item.id,
  preferred: item.usb === true || item.labels?.['io.container.usb'] === 'true',
})).sort((a, b) => Number(b.preferred) - Number(a.preferred)))
const pending = computed(() => usb.pending || containers.pending)
const selected = shallowRef<UsbDevice>()
const container = ref('')
const confirmed = ref(false)
const busy = ref(false)
const failure = ref('')
const notice = ref('')

function refresh() {
  if (busy.value) return
  selected.value = undefined
  failure.value = ''
  notice.value = ''
  usb.refresh()
  containers.refresh()
}
watch([() => props.refreshKey, () => props.running], refresh, { immediate: true })

function available(device: UsbDevice) {
  if (busy.value || usb.pending) return false
  // 即便专用内核或容器列表不可用，已有会话也能按原归属释放。
  return !!device.container || (usb.data?.ready === true && !containers.pending && targets.value.length > 0)
}

function open(device: UsbDevice) {
  if (!available(device)) return
  selected.value = device
  container.value = device.container || targets.value.find(item => item.preferred)?.id || ''
  confirmed.value = false
  failure.value = ''
  notice.value = ''
}

async function submit() {
  const device = selected.value
  if (!device || !available(device) || !confirmed.value || !container.value) return
  const owner = device.container || container.value
  const action = device.container ? 'detach' : 'attach'
  busy.value = true
  try {
    await updateUsbDevice(action, { id: device.id, container: owner, confirmed: true })
    notice.value = device.container ? `已从 ${owner} 断开 ${device.name}` : `已将 ${device.name} 接入 ${owner}`
  } catch (error) {
    failure.value = `${device.container ? '断开' : '接入'} ${device.name} 失败。${error instanceof Error ? error.message : String(error)}`
  } finally {
    busy.value = false
    selected.value = undefined
    // 操作期间设备或容器可能已离线，失败后也重新读取实际归属。
    usb.refresh()
    containers.refresh()
  }
}
</script>

<template>
  <article class="panel" :aria-busy="pending || busy">
    <header class="panel-head">
      <div class="rw-heading">
        <Usb :size="18" /><h3>外接 USB 设备</h3>
        <span v-if="usb.data?.devices" class="badge">{{ usb.data.devices.length }} 台</span>
      </div>
      <button class="btn small" :disabled="pending || busy" aria-label="刷新 USB 设备" @click="refresh">
        <RotateCw :class="{ spin: pending }" />{{ pending ? '刷新中…' : '刷新' }}
      </button>
    </header>
    <p v-if="failure" class="notice error usb-message" role="alert">{{ failure }}</p>
    <p v-else-if="notice" class="notice usb-message" role="status">{{ notice }}</p>
    <RequestState :request="usb">
      <p v-if="!usb.data?.ready" class="notice error usb-message" role="alert">USB 支持尚未就绪。{{ usb.data?.reason || '请检查 USB 服务和专用内核。' }}</p>
      <p v-else-if="!running" class="notice usb-message">请先启动系统服务，再接入 USB 设备。</p>
      <p v-else-if="containers.error" class="notice error usb-message" role="alert">无法读取容器列表。{{ containers.error }}</p>
      <p v-else-if="!pending && !targets.length && usb.data.devices?.length" class="notice usb-message">没有运行中的容器。请启动支持 USB 的容器后刷新。</p>
      <div v-if="usb.data?.devices?.length" class="table-scroll">
        <table class="rw-table" aria-label="外接 USB 设备">
          <thead><tr><th>设备</th><th>位置</th><th>速率</th><th>连接状态</th><th class="rw-end">操作</th></tr></thead>
          <tbody>
            <tr v-for="device in usb.data.devices" :key="device.id">
              <td class="rw-id">{{ device.name }}<span class="rw-sub mono">{{ device.vendorId }}:{{ device.productId }}</span></td>
              <td data-label="位置" class="mono">{{ device.location || '—' }}</td>
              <td data-label="速率">{{ speedNames[device.speed] || '—' }}</td>
              <td data-label="连接状态">
                <div class="actions">
                  <span class="badge" :class="{ good: device.container }">{{ device.container ? '已接入' : '未接入' }}</span>
                  <span v-if="device.container" class="mono">{{ device.container }}</span>
                </div>
              </td>
              <td class="rw-row-actions">
                <div class="actions">
                  <button class="btn small" :disabled="!available(device)" aria-haspopup="dialog" @click="open(device)">
                    <template v-if="device.container"><Unplug />断开</template>
                    <template v-else><Plug />接入</template>
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else-if="usb.data?.ready" class="empty" role="status"><Usb :size="24" />未检测到外接 USB 设备，请连接设备后刷新。</div>
    </RequestState>
  </article>

  <Modal v-if="selected" :title="selected.container ? '断开 USB 设备' : '接入 USB 设备'" :busy="busy" @keydown.stop @close="selected = undefined">
    <div class="dialog-form">
      <div>
        <strong>{{ selected.name }}</strong>
        <p class="rw-sub mono">{{ selected.vendorId }}:{{ selected.productId }} · 位置 {{ selected.location || selected.id }}</p>
      </div>
      <p v-if="selected.container">从容器 <strong class="mono">{{ selected.container }}</strong> 断开此设备前，请先停止容器对设备的读写。</p>
      <template v-else>
        <label class="dialog-field">目标容器
          <select v-model="container" :disabled="busy" @change="confirmed = false">
            <option disabled value="">请选择运行中的容器</option>
            <option v-for="target in targets" :key="target.id" :value="target.id">{{ target.id }}{{ target.preferred ? ' · 已启用 USB' : '' }}</option>
          </select>
        </label>
        <p class="dialog-hint">未标记的容器需要自带支持 USB 的 Linux 内核和 USB 助手。</p>
        <p class="notice error">接入后，此设备可能会从 Mac 断开。请先停止读写，勿接入 Mac 仍需使用的键盘、鼠标或存储设备。</p>
        <p>确认后，macOS 可能会弹出管理员授权窗口。仅 USB 助手会获得管理员权限，用于接入所选设备。</p>
      </template>
      <label class="dialog-check">
        <input v-model="confirmed" type="checkbox" :disabled="busy || !container" />
        我已核对设备和容器，确认{{ selected.container ? '可以断开此设备' : 'Mac 可暂时停用此设备' }}
      </label>
    </div>
    <template #footer>
      <button class="btn" :disabled="busy" @click="selected = undefined">取消</button>
      <button class="btn danger" :disabled="busy || !container || !confirmed" @click="submit">
        <LoaderCircle v-if="busy" class="spin" />{{ busy ? '正在处理…' : selected.container ? '确认断开' : '确认接入' }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.usb-message { margin: 0 20px 16px; }
</style>
