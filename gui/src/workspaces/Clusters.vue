<script setup lang="ts">
import { FileOutput, Info, Network, Plus, Server, Trash2 } from '@lucide/vue'
import { fetchClusters } from '../api'
import type { ClusterRecord } from '../types'
import RequestState from './RequestState.vue'
import StatusBadge from './StatusBadge.vue'
import { useResource, type WorkspaceEvents } from './useResource'

const props = defineProps<{ refreshKey: number; appRoot?: string }>()
const emit = defineEmits<WorkspaceEvents>()
const clusters = useResource(fetchClusters, () => props.refreshKey)

function exportConfig(cluster: string) {
  const path = props.appRoot ? `${props.appRoot.replace(/\/$/, '')}/kubeconfig-${cluster}` : ''
  emit('operation', 'clusterConfig', { cluster, path })
}

function nodeDetails(node: ClusterRecord['nodes'][number] & { addresses?: string[] }) {
  return [...(node.roles ?? []), ...(node.addresses ?? [])].join(' · ')
}
</script>

<template>
  <article class="panel" :aria-busy="clusters.pending">
    <header class="panel-head">
      <div class="rw-heading"><Network :size="18" /><h3>集群与节点</h3><span v-if="clusters.data" class="badge">{{ clusters.data.length }}</span></div>
      <button class="btn primary" @click="emit('operation', 'clusterCreate', { cpus: '2', memory: '3G' })"><Plus :size="16" />创建集群</button>
    </header>
    <RequestState :request="clusters" empty="还没有本地集群">
      <section v-for="cluster in clusters.data" :key="cluster.name" class="panel-body cluster">
        <header>
          <div>
            <div class="rw-heading"><strong>{{ cluster.name }}</strong><StatusBadge :state="cluster.state" /></div>
            <span class="rw-sub">Kubernetes {{ cluster.version ? `v${cluster.version.replace(/^v/, '')}` : '—' }} · CNI {{ cluster.cni || '默认' }} · {{ cluster.nodes.length }} 个节点</span>
          </div>
          <div class="actions">
            <button class="btn small" :disabled="clusters.pending" @click="exportConfig(cluster.name)"><FileOutput :size="14" />导出 kubeconfig</button>
            <button class="btn icon ghost destructive" title="删除集群" :aria-label="`删除集群 ${cluster.name}`" :disabled="clusters.pending" @click="emit('operation', 'clusterDelete', { cluster: cluster.name })"><Trash2 :size="15" /></button>
          </div>
        </header>
        <ul v-if="cluster.nodes.length">
          <li v-for="node in cluster.nodes" :key="node.name">
            <Server :size="16" class="muted" />
            <div>{{ node.name }}<span v-if="nodeDetails(node)" class="rw-sub mono">{{ nodeDetails(node) }}</span></div>
            <StatusBadge :state="node.status" />
          </li>
        </ul>
      </section>
    </RequestState>
  </article>
  <p class="rw-note"><Info :size="16" /><span>创建集群会更新 <code>~/.kube/config</code> 并切换当前上下文。导出时可选择独立文件，Pods 与 Services 查询使用临时配置。</span></p>
</template>

<style scoped>
.cluster + .cluster { border-top: 1px solid var(--line); }
.cluster header { display: flex; gap: 14px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
.cluster header > div { min-width: 0; overflow-wrap: anywhere; }
.cluster ul { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); margin: 16px 0 0; padding: 0; gap: 8px; }
.cluster li { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 10px; align-items: center; padding: 12px; border-radius: 9px; background: var(--soft); overflow-wrap: anywhere; font-size: 13px; }
</style>
