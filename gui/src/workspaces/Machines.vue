<script setup lang="ts">
import { Monitor, Plus, Square, Star, Trash2 } from '@lucide/vue'
import ActionMenu from '../ActionMenu.vue'
import { fetchMachines } from '../api'
import { formatBytes, formatDate } from '../format'
import RequestState from './RequestState.vue'
import StatusBadge from './StatusBadge.vue'
import { useResource, type WorkspaceEvents } from './useResource'

const props = defineProps<{ refreshKey: number }>()
const emit = defineEmits<WorkspaceEvents>()
const machines = useResource(fetchMachines, () => props.refreshKey)
</script>

<template>
  <article class="panel" :aria-busy="machines.pending">
    <header class="panel-head">
      <div class="rw-heading"><Monitor :size="18" /><h3>本地机器</h3><span v-if="machines.data" class="badge">{{ machines.data.length }}</span></div>
      <button class="btn primary" @click="emit('operation', 'machineCreate')"><Plus :size="16" />创建机器</button>
    </header>
    <RequestState :request="machines" empty="尚未创建 Linux 机器">
      <div class="table-scroll">
        <table class="rw-table" aria-label="本地 Linux 机器">
          <thead><tr><th>机器</th><th>状态</th><th>IP 地址</th><th>资源分配</th><th class="rw-end">操作</th></tr></thead>
          <tbody>
            <tr v-for="machine in machines.data" :key="machine.id">
              <td class="rw-id">
                <div class="actions">{{ machine.id }}<span v-if="machine.default" class="badge">默认</span></div>
                <span v-if="machine.image" class="rw-sub">{{ machine.image }}</span>
                <span v-if="machine.created" class="rw-sub">{{ formatDate(machine.created) }} 创建</span>
              </td>
              <td data-label="状态"><StatusBadge :state="machine.state" /></td>
              <td class="mono" data-label="IP 地址">{{ machine.ip ?? '—' }}</td>
              <td data-label="资源分配">
                <div>{{ machine.cpus ?? '—' }} CPU · {{ formatBytes(machine.memory) }}<span class="rw-sub">磁盘 {{ formatBytes(machine.diskSize) }}</span></div>
              </td>
              <td class="rw-row-actions">
                <div class="actions">
                  <button class="btn small" @click="emit('operation', 'machineInspect', { id: machine.id })">检查</button>
                  <button class="btn small" @click="emit('operation', 'machineLogs', { id: machine.id })">日志</button>
                  <ActionMenu :label="`管理机器 ${machine.id}`">
                    <button v-if="!machine.default" :disabled="machines.pending" @click="emit('operation', 'machineDefault', { id: machine.id })"><Star :size="15" />设为默认</button>
                    <button v-if="machine.state !== 'stopped'" :disabled="machines.pending || machine.state === 'stopping'" @click="emit('operation', 'machineStop', { id: machine.id })"><Square :size="15" />停止机器</button>
                    <button class="destructive" :disabled="machines.pending" @click="emit('operation', 'machineDelete', { id: machine.id })"><Trash2 :size="15" />删除机器</button>
                  </ActionMenu>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </RequestState>
  </article>
</template>
