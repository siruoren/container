<script setup lang="ts">
import { computed, onUnmounted, reactive, ref, watch } from 'vue'
import { fetchBuilders, fetchClusters, fetchDNS, fetchDisk, fetchMachines, fetchOverview, performOperation } from './api'
import { formatBytes, formatRatio } from './format'
import OperationsPanel from './OperationsPanel.vue'
import type { BuilderRecord, ClusterRecord, ContainerStats, DiskUsage, MachineRecord, SystemOverview } from './types'

const props = defineProps<{ view: string; customNetworks: boolean }>()
const loaded = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const launchOutput = ref('')
const clusters = ref<ClusterRecord[]>([])
const machines = ref<MachineRecord[]>([])
const builders = ref<BuilderRecord[]>([])
const stats = ref<ContainerStats[]>([])
const disk = ref<DiskUsage | null>(null)
const dns = ref<unknown[]>([])
const overview = ref<SystemOverview>({})
const clusterName = ref('')
const namespace = ref('default')
const kubeOutput = ref('')
const clusterCreate = reactive({ cluster: 'cluster-dev', workers: '', cpus: '2', memory: '3g', cni: '' })
const supportsCustomNetworks = computed(() => props.customNetworks)
let timer: number | undefined

/** 按所在分组加载对应资源列表。 */
async function refresh() {
  error.value = ''
  try {
    if (props.view === 'clusters') {
      clusters.value = await fetchClusters()
      overview.value = await fetchOverview()
    }
    if (props.view === 'machines') machines.value = await fetchMachines()
    if (props.view === 'builds') builders.value = await fetchBuilders()
    if (props.view === 'activity') {
      const [nextStats, nextDisk] = await Promise.all([fetchStats(), fetchDisk()])
      stats.value = nextStats
      disk.value = nextDisk
    }
    if (props.view === 'networks') dns.value = await fetchDNS()
    if (props.view === 'commands' || props.view === 'devices') overview.value = await fetchOverview()
    if (props.view === 'pods' || props.view === 'services') {
      const loadedClusters = await fetchClusters()
      clusters.value = loadedClusters
      if (!loadedClusters.some((cluster) => cluster.name === clusterName.value)) clusterName.value = loadedClusters[0]?.name ?? ''
    }
    loaded.value = true
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
  }
}

/** 安全读取资源统计，服务未启动时返回空列表。 */
async function fetchStats(): Promise<ContainerStats[]> {
  const response = await fetch('/api/stats', { headers: { authorization: `Bearer ${location.hash.replace(/^#/, '')}` } })
  if (!response.ok) return []
  const payload = await response.json() as ContainerStats[] | null
  return Array.isArray(payload) ? payload : []
}

/** 执行已登记操作并在完成后刷新面板。 */
async function runOperation(id: Parameters<typeof performOperation>[0], values: Record<string, string>, confirmed = false) {
  busy.value = true
  error.value = ''
  notice.value = ''
  launchOutput.value = ''
  try {
    const { result } = await performOperation(id, values, confirmed)
    const text = result === '' || result === null || result === undefined ? '操作已完成' : typeof result === 'string' ? result : JSON.stringify(result, null, 2)
    if (['clusterCreate', 'builderStart', 'build', 'machineCreate', 'hypervisor', 'version', 'propertyList'].includes(id)) launchOutput.value = text
    else notice.value = text
    await refresh()
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    busy.value = false
  }
}

/** 把操作结果统一格式化为可展示文本。 */
function resultText(result: unknown): string {
  if (typeof result === 'string') return result || '操作已完成'
  return JSON.stringify(result, null, 2)
}

/** 删除或停止资源前要求浏览器确认。 */
async function removeConfirmed(id: Parameters<typeof performOperation>[0], values: Record<string, string>, label: string) {
  if (!window.confirm(`确认${label}？`)) return
  await runOperation(id, values, true)
}

/** 把 kubeconfig 写入 appRoot 下的模板路径，避免覆盖用户的 ~/.kube/config。 */
async function writeTemplateConfig(name: string) {
  const root = overview.value.paths?.appRoot
  if (!root) {
    error.value = '尚未读取到运行时 appRoot'
    return
  }
  await runOperation('clusterConfig', { cluster: name, path: `${root.replace(/\/$/, '')}/kubeconfig-${name}` }, true)
}

/** 查询 Kubernetes Pods 或 Services 并把返回对象格式化为文本。 */
async function queryKubernetes(kind: 'pods' | 'services') {
  if (!clusterName.value) {
    error.value = '请先创建或选择一个集群'
    return
  }
  busy.value = true
  error.value = ''
  try {
    const { result } = await performOperation(kind, { cluster: clusterName.value, namespace: namespace.value })
    const data = result as { items?: Array<Record<string, unknown>> }
    const items = data?.items ?? []
    kubeOutput.value = items.length
      ? items.map((item) => {
          const metadata = item.metadata as Record<string, unknown> | undefined
          const status = item.status as Record<string, unknown> | undefined
          return `${String(metadata?.namespace ?? '-')}/${String(metadata?.name ?? '-')}  ${String(status?.phase ?? '-')}`
        }).join('\n')
      : '没有返回对象'
  } catch (failure) {
    kubeOutput.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    busy.value = false
  }
}

/** 读取某台机器的日志并显示在通知区。 */
async function machineLogs(id: string) {
  busy.value = true
  error.value = ''
  launchOutput.value = ''
  try {
    const { result } = await performOperation('machineLogs', { id })
    launchOutput.value = resultText(result)
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    busy.value = false
  }
}

/** 视图切换时重新加载资源；活动监视每 5 秒轮询一次。 */
watch(() => props.view, async () => {
  clusterName.value = ''
  kubeOutput.value = ''
  notice.value = ''
  launchOutput.value = ''
  error.value = ''
  loaded.value = false
  if (timer) window.clearInterval(timer)
  timer = undefined
  await refresh()
  if (props.view === 'activity') timer = window.setInterval(refresh, 5000)
}, { immediate: true })

onUnmounted(() => { if (timer) window.clearInterval(timer) })
</script>

<template>
  <section class="view-stack">
    <header class="section-intro">
      <div><span class="eyebrow">{{ view.toUpperCase() }}</span><h2>{{ view === 'clusters' ? '本地 Kubernetes 集群' : view === 'pods' ? '集群 Pods' : view === 'services' ? '集群 Services' : view === 'machines' ? 'Linux 机器' : view === 'builds' ? 'BuildKit 构建器' : view === 'activity' ? '活动监视' : view === 'networks' ? '网络与 DNS' : view === 'commands' ? '运行时命令' : '设备与虚拟化' }}</h2></div>
      <button class="small-button" :disabled="busy" @click="refresh">刷新</button>
    </header>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    <p v-if="notice" class="notice success pre-wrap">{{ notice }}</p>
    <div v-if="launchOutput" class="panel console-single padded-panel"><pre>{{ launchOutput }}</pre></div>

    <template v-if="view === 'clusters'">
      <div class="panel table-panel">
        <div class="panel-heading"><div><span class="eyebrow">CLUSTERS</span><h3>{{ clusters.length }} 个集群</h3></div></div>
        <div v-if="clusters.length" class="resource-table">
          <div v-for="cluster in clusters" :key="cluster.name" class="resource-row static">
            <div class="resource-main"><span class="status-dot" :class="cluster.state === 'running' ? 'running' : 'stopped'"></span><strong>{{ cluster.name }}</strong><small>v{{ cluster.version }} · CNI {{ cluster.cni ?? 'default' }}</small></div>
            <span class="state-text">{{ cluster.state }}</span>
            <div class="row-actions"><button :disabled="busy" @click="writeTemplateConfig(cluster.name)">导出 kubeconfig</button><button :disabled="busy" @click="removeConfirmed('clusterDelete', { cluster: cluster.name }, `删除集群 ${cluster.name}`)">删除</button></div>
          </div>
        </div>
        <div v-else-if="loaded" class="empty-state"><span>▦</span><strong>没有本地集群</strong><p>从下方创建单个控制面节点，或使用表单指定 Workers。</p></div>
        <div v-for="cluster in clusters" :key="`${cluster.name}-nodes`" class="node-list">
          <span class="eyebrow">{{ cluster.name }} NODES</span>
          <span v-for="node in cluster.nodes" :key="node.name" class="node-chip">{{ node.name }} · {{ node.status }}</span>
        </div>
      </div>
      <div class="content-grid">
        <form class="panel operation-card" @submit.prevent="runOperation('clusterCreate', clusterCreate, false)">
          <h3>创建集群</h3>
          <label>集群名称<input v-model="clusterCreate.cluster" required placeholder="cluster-dev" /></label>
          <div class="form-row"><label>CPU（可留空）<input v-model="clusterCreate.cpus" placeholder="2" /></label><label>内存（可留空）<input v-model="clusterCreate.memory" placeholder="3g" /></label></div>
          <div class="form-row"><label>Workers（可留空）<input v-model="clusterCreate.workers" placeholder="0 或 count=1" /></label><label>CNI（NONE 跳过）<input v-model="clusterCreate.cni" placeholder="NONE" /></label></div>
          <p class="muted">创建节点需要数分钟，首次拉取 kindest/node 较慢；无 CNI 时节点不会 Ready。</p>
          <button class="primary-button" :disabled="busy">{{ busy ? '执行中…' : '创建集群' }}</button>
        </form>
        <article class="panel operation-output">
          <h3>kubeconfig 说明</h3>
          <p class="muted-copy">集群引导会把条目写入 <code>~/.kube/config</code> 并设置 current-context。控制台的 Pods / Services 面板会从 <code>cluster write-config</code> 生成临时配置，再显式传递 context 给 kubectl。</p>
          <p class="muted-copy">点击集群行的“导出 kubeconfig”可把隔离模板写到当前运行时的 appRoot 目录，避免覆盖本机现有配置。</p>
        </article>
      </div>
    </template>

    <template v-else-if="view === 'pods' || view === 'services'">
      <article class="panel table-panel">
        <div class="query-row">
          <label>集群<select v-model="clusterName"><option value="" disabled>选择集群</option><option v-for="cluster in clusters" :key="cluster.name" :value="cluster.name">{{ cluster.name }}</option></select></label>
          <label>命名空间<input v-model="namespace" /></label>
          <button class="primary-button" :disabled="busy || !clusterName" @click="queryKubernetes(view === 'pods' ? 'pods' : 'services')">{{ busy ? '查询中…' : view === 'pods' ? '列出 Pods' : '列出 Services' }}</button>
        </div>
        <p v-if="loaded && !clusters.length" class="notice">还没有集群。请先在“集群”页创建。</p>
        <div v-if="kubeOutput" class="console-single"><pre>{{ kubeOutput }}</pre></div>
      </article>
      <OperationsPanel :key="view" :group="view" :custom-networks="true" @completed="refresh" />
    </template>

    <template v-else-if="view === 'machines'">
      <article class="panel table-panel">
        <div class="panel-heading"><div><span class="eyebrow">MACHINES</span><h3>{{ machines.length }} 台机器</h3></div></div>
        <div v-if="machines.length" class="resource-table">
          <div v-for="machine in machines" :key="machine.id" class="resource-row static">
            <div class="resource-main"><span class="status-dot" :class="machine.state === 'running' ? 'running' : 'stopped'"></span><strong>{{ machine.id }}<em v-if="machine.default" class="default-tag">default</em></strong><small>{{ machine.image ?? 'machine' }} · {{ machine.cpus ?? '—' }} CPU · {{ machine.memory ? formatBytes(machine.memory) : '—' }}</small></div>
            <span class="state-text">{{ machine.state ?? '—' }}</span>
            <div class="row-actions"><button :disabled="busy" @click="machineLogs(machine.id)">日志</button><button :disabled="busy" @click="runOperation('machineDefault', { id: machine.id })">设为默认</button><button :disabled="busy" @click="removeConfirmed('machineStop', { id: machine.id }, `停止机器 ${machine.id}`)">停止</button><button :disabled="busy" @click="removeConfirmed('machineDelete', { id: machine.id }, `删除机器 ${machine.id}`)">删除</button></div>
          </div>
        </div>
        <div v-else-if="loaded" class="empty-state"><span>▣</span><strong>还没有 Linux 机器</strong><p>从下方表单选择镜像并创建。</p></div>
      </article>
      <OperationsPanel :key="view" :group="view" :custom-networks="true" @completed="refresh" />
    </template>

    <template v-else-if="view === 'builds'">
      <article class="panel table-panel">
        <div class="panel-heading"><div><span class="eyebrow">BUILDER</span><h3>{{ builders.length ? 'BuildKit 运行中' : '构建器未启动' }}</h3></div></div>
        <div v-if="builders.length" class="resource-table">
          <div v-for="builder in builders" :key="builder.id" class="resource-row static">
            <div class="resource-main"><span class="status-dot running"></span><strong>{{ builder.id }}</strong><small>{{ builder.image }}</small></div>
            <span class="arch-tag">{{ builder.cpus ?? '—' }} CPU · {{ builder.memory ? formatBytes(builder.memory) : '—' }}</span>
            <span class="state-text">{{ builder.state ?? 'running' }}</span>
            <div class="row-actions"><button :disabled="busy" @click="removeConfirmed('builderStop', {}, '停止构建器')">停止</button><button :disabled="busy" @click="removeConfirmed('builderDelete', {}, '删除构建器')">删除</button></div>
          </div>
        </div>
        <div v-else class="empty-state"><span>⌁</span><strong>没有运行中的构建器</strong><p>启动构建器后才能执行 build。</p></div>
        <div class="button-row padded"><button class="primary-button" :disabled="busy" @click="runOperation('builderStart', {})">启动构建器</button></div>
      </article>
      <OperationsPanel :key="view" :group="view" :custom-networks="true" :only="['build']" @completed="refresh" />
    </template>

    <template v-else-if="view === 'networks'">
      <p v-if="!supportsCustomNetworks" class="notice">macOS 15 提供默认 NAT 与 DNS。创建和管理自定义网络需要 macOS 26 或更高版本。</p>
      <article class="panel table-panel">
        <div class="panel-heading"><div><span class="eyebrow">DNS DOMAINS</span><h3>{{ dns.length }} 个本地域名</h3></div></div>
        <pre class="inline-json">{{ JSON.stringify(dns, null, 2) }}</pre>
      </article>
      <OperationsPanel :key="view" :group="view" :custom-networks="supportsCustomNetworks" @completed="refresh" />
    </template>

    <template v-else-if="view === 'activity'">
      <div class="metric-grid">
        <article class="metric-card dark-card"><div class="metric-top"><span>运行中容器</span><span class="metric-icon">□</span></div><strong>{{ stats.length }}</strong><small>实时 CPU 与内存采样</small></article>
        <article class="metric-card orange-card"><div class="metric-top"><span>镜像磁盘占用</span><span class="metric-icon">◉</span></div><strong>{{ formatBytes(disk?.images?.sizeInBytes) }}</strong><small>{{ disk?.images?.total ?? 0 }} 个镜像，可回收 {{ formatBytes(disk?.images?.reclaimable) }}</small></article>
        <article class="metric-card light-card"><div class="metric-top"><span>卷磁盘占用</span><span class="metric-icon">▱</span></div><strong>{{ formatBytes(disk?.volumes?.sizeInBytes) }}</strong><small>{{ disk?.volumes?.total ?? 0 }} 个卷</small></article>
      </div>
      <article class="panel table-panel">
        <div class="panel-heading"><div><span class="eyebrow">CONTAINER STATS</span><h3>资源使用</h3></div><span class="sync-label">每 5 秒刷新</span></div>
        <div v-if="stats.length" class="resource-table">
          <div v-for="item in stats" :key="item.id" class="resource-row static">
            <div class="resource-main"><span class="status-dot running"></span><strong>{{ item.id }}</strong><small>CPU {{ formatRatio(item.cpuUtilization) }} · {{ item.numProcesses ?? 0 }} 进程</small></div>
            <span class="state-text wide">{{ formatBytes(item.memoryUsageBytes) }} / {{ formatBytes(item.memoryLimitBytes) }}</span>
            <span class="state-text wide">RX {{ formatBytes(item.networkRxBytes) }} · TX {{ formatBytes(item.networkTxBytes) }}</span>
            <span class="state-text wide">R {{ formatBytes(item.blockReadBytes) }} · W {{ formatBytes(item.blockWriteBytes) }}</span>
          </div>
        </div>
        <div v-else class="empty-state"><span>◒</span><strong>没有活动容器</strong><p>运行容器后将显示实时资源占用。</p></div>
      </article>
      <article class="panel table-panel">
        <div class="panel-heading"><div><span class="eyebrow">DISK USAGE</span><h3>磁盘明细</h3></div></div>
        <div class="detail-grid">
          <div><span>容器</span><strong>{{ disk?.containers?.active ?? 0 }} / {{ disk?.containers?.total ?? 0 }} · {{ formatBytes(disk?.containers?.sizeInBytes) }}</strong></div>
          <div><span>镜像</span><strong>{{ disk?.images?.active ?? 0 }} / {{ disk?.images?.total ?? 0 }} · {{ formatBytes(disk?.images?.sizeInBytes) }}</strong></div>
          <div><span>卷</span><strong>{{ disk?.volumes?.active ?? 0 }} / {{ disk?.volumes?.total ?? 0 }} · {{ formatBytes(disk?.volumes?.sizeInBytes) }}</strong></div>
        </div>
      </article>
    </template>

    <template v-else-if="view === 'commands'">
      <article class="panel table-panel">
        <div class="panel-heading"><div><span class="eyebrow">HOST</span><h3>运行时诊断</h3></div></div>
        <div class="runtime-list">
          <div><span>架构</span><strong>{{ overview.host?.architecture ?? '—' }}</strong></div>
          <div><span>逻辑核心</span><strong>{{ overview.host?.cpus ?? '—' }}</strong></div>
          <div><span>系统</span><strong>{{ overview.host?.operatingSystem ?? '—' }}</strong></div>
        </div>
      </article>
      <OperationsPanel :key="view" :group="view" :custom-networks="supportsCustomNetworks" @completed="refresh" />
    </template>

    <template v-else-if="view === 'devices'">
      <p class="notice">Apple container 提供虚拟设备与 VirtIO-fs 等虚拟化能力；当前运行时没有通用 USB 直通接口。</p>
      <article class="panel table-panel">
        <div class="panel-heading"><div><span class="eyebrow">VIRTUALIZATION</span><h3>硬件虚拟化探测</h3></div></div>
        <div class="runtime-list">
          <div><span>宿主架构</span><strong>{{ overview.host?.architecture ?? '—' }}</strong></div>
          <div><span>逻辑核心</span><strong>{{ overview.host?.cpus ?? '—' }}</strong></div>
          <div><span>推荐来宾</span><strong>linux/amd64 · bzImage</strong></div>
        </div>
        <div class="button-row padded"><button class="primary-button" :disabled="busy" @click="runOperation('hypervisor', {})">运行 sysctl 探测</button></div>
      </article>
      <OperationsPanel :key="view" :group="view" :custom-networks="supportsCustomNetworks" @completed="refresh" />
    </template>
  </section>
</template>
