<script setup lang="ts">
import { Globe, Info, Network, Plus, Trash2 } from '@lucide/vue'
import { fetchDNS, fetchNetworks } from '../api'
import RequestState from './RequestState.vue'
import { useResource, type WorkspaceEvents } from './useResource'

interface NetworkRecord {
  id: string
  configuration?: { mode?: string; labels?: Record<string, string> }
  status?: { ipv4Subnet?: string; ipv4Gateway?: string; ipv6Subnet?: string }
}

const props = defineProps<{ refreshKey: number; customNetworks: boolean }>()
const emit = defineEmits<WorkspaceEvents>()
const dns = useResource(async () => (await fetchDNS()).filter((domain): domain is string => typeof domain === 'string'), () => props.refreshKey)
const networks = useResource(async () => {
  if (!props.customNetworks) return []
  const rows = await fetchNetworks() as NetworkRecord[]
  return rows.map(({ id, configuration, status }) => ({
    id,
    mode: configuration?.mode === 'nat' ? 'NAT' : configuration?.mode === 'hostOnly' ? '仅主机' : configuration?.mode,
    builtin: configuration?.labels?.['com.apple.container.resource.role'] === 'builtin',
    ...status,
  }))
}, () => [props.refreshKey, props.customNetworks])
</script>

<template>
  <article v-if="customNetworks" class="panel" :aria-busy="networks.pending">
    <header class="panel-head">
      <div class="rw-heading"><Network :size="18" /><h3>容器网络</h3><span v-if="networks.data" class="badge">{{ networks.data.length }}</span></div>
      <button class="btn primary" @click="emit('operation', 'networkCreate')"><Plus :size="16" />创建网络</button>
    </header>
    <RequestState :request="networks" empty="暂无容器网络">
      <div class="table-scroll">
        <table class="rw-table" aria-label="容器网络">
          <thead><tr><th>名称</th><th>模式</th><th>子网</th><th>IPv4 网关</th><th class="rw-end">操作</th></tr></thead>
          <tbody>
            <tr v-for="network in networks.data" :key="network.id">
              <td class="rw-id"><div class="actions">{{ network.id }}<span v-if="network.builtin" class="badge">内置</span></div></td>
              <td data-label="模式">{{ network.mode ?? '—' }}</td>
              <td data-label="子网" class="mono"><div>{{ network.ipv4Subnet ?? '—' }}<span v-if="network.ipv6Subnet" class="rw-sub">{{ network.ipv6Subnet }}</span></div></td>
              <td data-label="IPv4 网关" class="mono">{{ network.ipv4Gateway ?? '—' }}</td>
              <td class="rw-row-actions">
                <div class="actions">
                  <button class="btn small" @click="emit('operation', 'networkInspect', { id: network.id })">检查</button>
                  <button v-if="!network.builtin" class="btn icon ghost destructive" title="删除网络" :aria-label="`删除网络 ${network.id}`" :disabled="networks.pending" @click="emit('operation', 'networkDelete', { id: network.id })"><Trash2 :size="15" /></button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </RequestState>
  </article>
  <article v-else class="panel">
    <div class="panel-body">
      <div class="rw-heading"><Network :size="18" /><h3>默认 NAT 网络</h3></div>
      <p class="rw-note"><Info :size="16" />macOS 15 支持默认 NAT 和本地 DNS。自定义网络需要 macOS 26 或更高版本。</p>
    </div>
  </article>
  <article class="panel" :aria-busy="dns.pending">
    <header class="panel-head">
      <div class="rw-heading"><Globe :size="18" /><h3>本地 DNS 域名</h3><span v-if="dns.data" class="badge">{{ dns.data.length }}</span></div>
    </header>
    <RequestState :request="dns" empty="尚未配置本地域名">
      <ul class="panel-body domains">
        <li v-for="domain in dns.data" :key="domain" class="mono">{{ domain }}</li>
      </ul>
    </RequestState>
  </article>
</template>

<style scoped>
.rw-note { margin-top: 12px; }
.domains { display: flex; gap: 10px; flex-wrap: wrap; list-style: none; margin: 0; }
.domains li { border-radius: 6px; background: var(--soft); padding: 6px 10px; overflow-wrap: anywhere; }
</style>
