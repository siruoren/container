<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowRight, Network, Plus } from '@lucide/vue'
import SelectField from '../SelectField.vue'
import RunRow from './RunRow.vue'

interface Port {
  id: number
  scope: string
  address: string
  host: string
  container: string
  protocol: 'tcp' | 'udp'
}

const scopes = [
  { value: '127.0.0.1', label: '仅本机' },
  { value: '0.0.0.0', label: '所有接口' },
  { value: '', label: '指定地址' },
]
const protocols = [{ value: 'tcp', label: 'TCP' }, { value: 'udp', label: 'UDP' }] as const
let nextId = 0
const ports = ref<Port[]>([])
function add() {
  ports.value.push({ id: ++nextId, scope: '127.0.0.1', address: '', host: '', container: '', protocol: 'tcp' })
}

function range(value: string) {
  if (!/^\d+(-\d+)?$/.test(value)) return
  const [start, end = start] = value.split('-').map(Number)
  if (start > 0 && start <= end && end <= 65535) return { start, end }
}

function hostError(port: Port, index: number) {
  const host = range(port.host)
  if (!host) return '主机端口应为 1 到 65535 之间的端口或连续范围'
  for (const other of ports.value.slice(0, index)) {
    const previous = range(other.host)
    if (previous && other.protocol === port.protocol && previous.start <= host.end && previous.end >= host.start) {
      return '相同协议的主机端口不能重叠'
    }
  }
}

function containerError(port: Port) {
  const target = range(port.container)
  const host = range(port.host)
  if (!target) return '容器端口应为 1 到 65535 之间的端口或连续范围'
  if (host && target.end - target.start !== host.end - host.start) return '主机与容器的端口数量需一致'
}

function addressError(value: string) {
  const parts = value.split('.')
  if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return '请输入有效的主机 IPv4 地址'
}

const values = computed(() => ports.value.map(port =>
  `${port.scope || port.address}:${port.host}:${port.container}${port.protocol === 'udp' ? '/udp' : ''}`,
))
defineExpose({ values })
</script>

<template>
  <div class="run-ports" role="group" aria-label="端口映射">
    <div class="run-line">
      <span class="run-title"><Network :size="16" aria-hidden="true" />端口映射</span>
      <button type="button" class="run-add" @click="add"><Plus :size="15" aria-hidden="true" />添加端口</button>
    </div>
    <RunRow v-for="(port, index) in ports" :key="port.id" title="端口映射" class="port-row" @remove="ports.splice(index, 1)">
      <label class="dialog-field scope">访问范围
        <SelectField v-model="port.scope" aria-label="访问范围" :options="scopes" />
      </label>
      <label class="dialog-field host">主机端口
        <input v-model.trim="port.host" placeholder="8080" :data-error="hostError(port, index)" />
      </label>
      <ArrowRight class="port-arrow" :size="16" aria-hidden="true" />
      <label class="dialog-field target">容器端口
        <input v-model.trim="port.container" placeholder="80" :data-error="containerError(port)" />
      </label>
      <label class="dialog-field protocol">协议
        <SelectField v-model="port.protocol" aria-label="协议" :options="protocols" />
      </label>
      <label v-if="!port.scope" class="dialog-field address">主机地址
        <input v-model.trim="port.address" placeholder="IPv4" :data-error="addressError(port.address)" />
      </label>
    </RunRow>
    <p v-if="ports.length" class="dialog-hint">支持连续范围，如 8080-8082 对应 80-82。<span v-if="ports.some(port => port.scope === '0.0.0.0')" class="warning">所有接口允许其他设备访问。</span></p>
  </div>
</template>

<style scoped>
.run-ports { display: grid; gap: 10px; min-width: 0; }
.port-row {
  grid-template-columns: 1.1fr 1fr 16px 1fr .72fr 32px;
  grid-template-areas: 'scope host arrow target protocol delete' 'address address address address address address';
  row-gap: 0;
}
.scope { grid-area: scope; }
.host { grid-area: host; }
.port-arrow { grid-area: arrow; align-self: end; margin-bottom: 11px; color: var(--muted); }
.target { grid-area: target; }
.protocol { grid-area: protocol; }
.address { grid-area: address; margin-top: 8px; }
.warning { color: var(--warning); }
@media (max-width: 580px) {
  .port-row {
    grid-template-columns: 1fr 16px 1fr 32px;
    grid-template-areas: 'scope scope protocol delete' 'address address address address' 'host arrow target target';
  }
  .host, .target { margin-top: 8px; }
}
</style>
