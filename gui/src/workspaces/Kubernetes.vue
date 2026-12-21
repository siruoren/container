<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Database, Plus, Search, Trash2, Waypoints } from '@lucide/vue'
import { fetchClusters, performOperation } from '../api'
import SelectField from '../SelectField.vue'
import RequestState from './RequestState.vue'
import { useResource, type WorkspaceEvents } from './useResource'

interface KubernetesItem {
  metadata: { name: string; namespace?: string; deletionTimestamp?: string }
  spec?: {
    nodeName?: string
    containers?: unknown[]
    type?: string
    clusterIP?: string
    externalIPs?: string[]
    externalName?: string
    ports?: Array<{ port: number; nodePort?: number; protocol?: string }>
  }
  status?: {
    phase?: string
    podIP?: string
    containerStatuses?: Array<{ ready: boolean; restartCount: number; state?: { waiting?: { reason?: string } } }>
    loadBalancer?: { ingress?: Array<{ ip?: string; hostname?: string }> }
  }
}

const props = defineProps<{ kind: 'pods' | 'services'; refreshKey: number }>()
const emit = defineEmits<WorkspaceEvents>()
const cluster = ref('')
const namespace = ref('default')
const clusters = useResource(fetchClusters, () => props.refreshKey)
const clusterOptions = computed(() => (clusters.data ?? []).map(({ name }) => ({ value: name, label: name })))
const objects = useResource(async () => {
  const scope = { cluster: cluster.value, namespace: namespace.value.trim() }
  const { result } = await performOperation(props.kind, scope)
  const items = (result as { items?: KubernetesItem[] } | null)?.items
  if (!Array.isArray(items)) throw new Error('未收到有效的 Kubernetes 资源列表')
  return items.map(({ metadata, spec, status }) => {
    const containers = status?.containerStatuses ?? []
    const ready = containers.filter(item => item.ready).length
    const total = spec?.containers?.length ?? containers.length
    const waiting = containers.find(item => item.state?.waiting?.reason)?.state?.waiting?.reason
    const phase = metadata.deletionTimestamp ? 'Terminating' : waiting ?? status?.phase
    const ingress = status?.loadBalancer?.ingress?.map(entry => entry.ip || entry.hostname).filter(Boolean) ?? []
    return {
      // 操作始终使用该行实际查询时的目标，避免读取仍在编辑的输入框。
      target: { ...scope, namespace: metadata.namespace || scope.namespace, id: metadata.name },
      node: spec?.nodeName,
      phase,
      podIP: status?.podIP,
      ready: total ? `${ready}/${total}` : '—',
      healthy: (phase === 'Running' && ready === total) || phase === 'Succeeded',
      restarts: containers.length ? containers.reduce((sum, item) => sum + item.restartCount, 0) : '—',
      type: spec?.type,
      clusterIP: spec?.clusterIP,
      external: spec?.externalName || [...(spec?.externalIPs ?? []), ...ingress].join(', '),
      ports: spec?.ports?.map(port => `${port.port}${port.nodePort ? `:${port.nodePort}` : ''}/${port.protocol ?? 'TCP'}`).join(', '),
    }
  })
})

function query() {
  if (cluster.value && namespace.value.trim() && !clusters.pending) objects.refresh()
}

watch([namespace, cluster], objects.clear, { flush: 'sync' })
watch(() => clusters.updatedAt, () => {
  const list = clusters.data ?? []
  if (!list.some(item => item.name === cluster.value)) {
    cluster.value = list.find(item => item.state === 'running')?.name ?? list[0]?.name ?? ''
  }
  query()
})
</script>

<template>
  <article class="panel" :aria-busy="clusters.pending || objects.pending">
    <header class="panel-head">
      <div class="rw-heading">
        <Database v-if="kind === 'pods'" :size="18" /><Waypoints v-else :size="18" />
        <h3>{{ kind === 'pods' ? 'Pods' : 'Services' }}</h3>
        <span v-if="objects.data" class="badge">{{ objects.data.length }}</span>
      </div>
      <button v-if="clusters.data?.length === 0" class="btn primary" @click="emit('operation', 'clusterCreate', { cpus: '2', memory: '3G' })"><Plus :size="16" />创建集群</button>
    </header>
    <RequestState :request="clusters" empty="创建本地集群后即可查询资源">
      <form class="panel-body scope" @submit.prevent="query">
        <label>集群
          <SelectField v-model="cluster" aria-label="集群" :options="clusterOptions" :disabled="clusters.pending" @change="query" />
        </label>
        <label>命名空间<input v-model="namespace" required autocomplete="off" placeholder="default" spellcheck="false" /></label>
        <button class="btn primary" :disabled="clusters.pending || objects.pending || !cluster || !namespace.trim()"><Search :size="15" />{{ objects.pending ? '查询中…' : '查询' }}</button>
      </form>
      <RequestState :request="objects" :empty="`此命名空间内暂无 ${kind === 'pods' ? 'Pod' : 'Service'}`">
        <div v-if="!objects.data" class="empty">输入命名空间后按回车查询</div>
        <div v-else class="table-scroll">
          <table class="rw-table" :aria-label="kind === 'pods' ? 'Pods' : 'Services'">
            <thead><tr>
              <th>名称</th>
              <template v-if="kind === 'pods'"><th>状态</th><th>就绪</th><th>重启</th><th>Pod IP</th></template>
              <template v-else><th>类型</th><th>集群 IP</th><th>外部地址</th><th>端口</th></template>
              <th class="rw-end">操作</th>
            </tr></thead>
            <tbody>
              <tr v-for="item in objects.data" :key="item.target.id">
                <td class="rw-id">{{ item.target.id }}<span v-if="kind === 'pods' && item.node" class="rw-sub">{{ item.node }}</span></td>
                <template v-if="kind === 'pods'">
                  <td data-label="状态"><span class="badge phase" :class="{ good: item.healthy }">{{ item.phase ?? '—' }}</span></td>
                  <td data-label="就绪">{{ item.ready }}</td>
                  <td data-label="重启">{{ item.restarts }}</td>
                  <td data-label="Pod IP" class="mono">{{ item.podIP ?? '—' }}</td>
                </template>
                <template v-else>
                  <td data-label="类型">{{ item.type ?? '—' }}</td>
                  <td data-label="集群 IP" class="mono">{{ item.clusterIP ?? '—' }}</td>
                  <td data-label="外部地址" class="mono">{{ item.external || '—' }}</td>
                  <td data-label="端口" class="mono">{{ item.ports || '—' }}</td>
                </template>
                <td class="rw-row-actions">
                  <div class="actions">
                    <button v-if="kind === 'pods'" class="btn small" @click="emit('operation', 'podLogs', item.target)">日志</button>
                    <button class="btn icon ghost destructive" title="删除" :aria-label="`删除 ${item.target.id}`" :disabled="clusters.pending || objects.pending" @click="emit('operation', kind === 'pods' ? 'podDelete' : 'serviceDelete', item.target)"><Trash2 :size="15" /></button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </RequestState>
    </RequestState>
  </article>
</template>

<style scoped>
.scope { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)) auto; align-items: end; gap: 12px; }
.scope label { display: grid; gap: 7px; min-width: 0; color: var(--muted); font-size: 12px; }
.scope input { width: 100%; min-width: 0; }
.phase { white-space: normal; }
@container workspace (max-width: 490px) {
  .scope { grid-template-columns: minmax(0, 1fr); }
}
</style>
