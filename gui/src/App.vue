<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import {
  containerAction,
  deleteImage,
  deleteVolume,
  execContainer,
  fetchContainers,
  fetchImages,
  fetchLogs,
  fetchOverview,
  fetchVolumes,
  fetchStats,
  inspectResource,
  pullImage,
  runContainer,
  startSystem,
  stopSystem,
} from './api'
import ContainerTerminal from './ContainerTerminal.vue'
import HeroAction from './HeroAction.vue'
import OperationsPanel from './OperationsPanel.vue'
import type { ContainerRecord, ImageRecord, RunRequest, SystemOverview, VolumeRecord } from './types'

const activeView = ref('overview')
const loading = ref(false)
const errorMessage = ref('')
const notice = ref('')
const overview = ref<SystemOverview>({})
const containers = ref<ContainerRecord[]>([])
const images = ref<ImageRecord[]>([])
const volumes = ref<VolumeRecord[]>([])
const selectedContainer = ref<ContainerRecord | null>(null)
const detailTab = ref<'info' | 'stats' | 'logs' | 'terminal' | 'files'>('info')
const logs = ref('')
const statsOutput = ref('')
const supportsCustomNetworks = computed(() => Number(overview.value.host?.operatingSystem?.match(/\d+/)?.[0] ?? 0) >= 26)
const filePath = ref('/')
const fileOutput = ref('')
const inspectOutput = ref('')
const httpPort = ref(18081)
const pendingAction = ref(false)
const imageReference = ref('python:3.12-slim')
const refreshTimer = ref<number | undefined>()
const runForm = reactive<RunRequest>({
  image: 'python:3.12-slim',
  name: 'web-service',
  platform: 'linux/amd64',
  detach: true,
  remove: false,
  publish: ['127.0.0.1:18080:80'],
  env: [],
  command: ['python', '-m', 'http.server', '80', '--directory', '/www'],
})

const detailTabs = [
  { id: 'info', label: 'Info' },
  { id: 'stats', label: 'Stats' },
  { id: 'logs', label: 'Logs' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'files', label: 'Files' },
] as const

const navigation = [
  { id: 'overview', label: '概览', symbol: '◈' },
  { id: 'containers', label: '容器', symbol: '□' },
  { id: 'volumes', label: '卷', symbol: '▱' },
  { id: 'images', label: '镜像', symbol: '◉' },
  { id: 'builds', label: '构建', symbol: '⌁' },
  { id: 'networks', label: '网络', symbol: '⌘' },
  { id: 'clusters', label: '集群', symbol: '▦' },
  { id: 'pods', label: 'Pods', symbol: '◇' },
  { id: 'services', label: '服务', symbol: '⇄' },
  { id: 'machines', label: '机器', symbol: '▣' },
  { id: 'activity', label: '活动监视', symbol: '◒' },
  { id: 'commands', label: '命令', symbol: '›_' },
  { id: 'devices', label: '设备', symbol: '⌗' },
]

/** 把 CLI 的可变 JSON 结果归一化为数组。 */
function normalizeList<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[]
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    for (const key of ['items', 'containers', 'images', 'volumes', 'data']) {
      if (Array.isArray(record[key])) return record[key] as T[]
    }
  }
  return []
}

/** 将 CLI 字段差异转换为界面显示名称。 */
function resourceName(resource: Record<string, unknown>, fallback: string): string {
  return String(resource.name ?? resource.reference ?? resource.id ?? fallback)
}

/** 读取所有控制台数据并保留当前选中资源。 */
async function refresh() {
  loading.value = true
  errorMessage.value = ''
  try {
    overview.value = await fetchOverview()
    if (overview.value.status !== 'running') {
      containers.value = []
      images.value = []
      volumes.value = []
      selectedContainer.value = null
      return
    }
    const [nextContainers, nextImages, nextVolumes] = await Promise.all([
      fetchContainers(),
      fetchImages(),
      fetchVolumes(),
    ])
    containers.value = normalizeList<ContainerRecord>(nextContainers)
    images.value = normalizeList<ImageRecord>(nextImages)
    volumes.value = normalizeList<VolumeRecord>(nextVolumes)
    if (selectedContainer.value) {
      selectedContainer.value = containers.value.find((item) => item.id === selectedContainer.value?.id) ?? null
    }
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error)
  } finally {
    loading.value = false
  }
}

/** 显示一次性操作反馈并自动清除。 */
function showNotice(message: string) {
  notice.value = message
  window.setTimeout(() => {
    if (notice.value === message) notice.value = ''
  }, 4000)
}

/** 启动或停止 container 系统服务。 */
async function toggleSystem() {
  try {
    if (overview.value.status === 'running') {
      await stopSystem()
      showNotice('系统服务已停止')
    } else {
      await startSystem()
      showNotice('系统服务已启动')
    }
    await refresh()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error)
  }
}

/** 运行表单中的容器定义。 */
async function submitRun() {
  if (pendingAction.value) return
  pendingAction.value = true
  try {
    await runContainer({ ...runForm, publish: runForm.publish.filter(Boolean) })
    showNotice(`已启动 ${runForm.name || runForm.image}`)
    activeView.value = 'containers'
    await refresh()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error)
  } finally {
    pendingAction.value = false
  }
}

/** 运行面向 Intel 主机的 HTTP 服务示例。 */
async function deployHTTPExample() {
  runForm.image = 'python:3.12-slim'
  runForm.name = `http-demo-${httpPort.value}`
  runForm.platform = `linux/${overview.value.host?.architecture ?? 'amd64'}`
  runForm.detach = true
  runForm.remove = false
  runForm.publish = [`127.0.0.1:${httpPort.value}:80`]
  runForm.entrypoint = '/bin/sh'
  runForm.command = ['-c', 'mkdir -p /www && printf "container-http\\n" >/www/index.html && exec python -u -m http.server 80 --directory /www']
  await submitRun()
}

/** 执行容器生命周期动作。 */
async function applyContainerAction(container: ContainerRecord, action: 'start' | 'stop' | 'delete') {
  try {
    await containerAction(container.id, action)
    showNotice(`${container.id} 已${action === 'start' ? '启动' : action === 'stop' ? '停止' : '删除'}`)
    await refresh()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error)
  }
}

/** 打开容器详情并加载最近日志。 */
async function inspectContainer(container: ContainerRecord) {
  selectedContainer.value = container
  detailTab.value = 'info'
  logs.value = ''
  inspectOutput.value = ''
  statsOutput.value = ''
  fileOutput.value = ''
  try {
    const result = await fetchLogs(container.id)
    if (selectedContainer.value?.id === container.id) logs.value = result.logs ?? '暂无日志'
  } catch (error) {
    logs.value = error instanceof Error ? error.message : String(error)
  }
}

/** 拉取用户输入的镜像。 */
async function pullSelectedImage() {
  try {
    await pullImage(imageReference.value)
    showNotice(`镜像 ${imageReference.value} 已拉取`)
    await refresh()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error)
  }
}

/** 删除镜像并刷新镜像列表。 */
async function removeImage(image: ImageRecord) {
  const reference = resourceName(image as Record<string, unknown>, '')
  try {
    await deleteImage(reference)
    showNotice(`镜像 ${reference} 已删除`)
    await refresh()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error)
  }
}

/** 删除卷并刷新卷列表。 */
async function removeVolume(volume: VolumeRecord) {
  const name = resourceName(volume as Record<string, unknown>, '')
  try {
    await deleteVolume(name)
    showNotice(`卷 ${name} 已删除`)
    await refresh()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error)
  }
}

/** 加载选中容器的资源统计。 */
async function loadStats() {
  if (!selectedContainer.value) return
  try {
    const { result } = await fetchStats(selectedContainer.value.id)
    statsOutput.value = JSON.stringify(result, null, 2)
  } catch (error) {
    statsOutput.value = error instanceof Error ? error.message : String(error)
  }
}

/** 加载选中容器的完整配置。 */
async function loadInspect() {
  if (!selectedContainer.value) return
  try {
    const result = await inspectResource(selectedContainer.value.id)
    inspectOutput.value = JSON.stringify(result.result, null, 2)
  } catch (error) {
    inspectOutput.value = error instanceof Error ? error.message : String(error)
  }
}

/** 列出运行中容器的指定目录，路径作为单个参数传入。 */
async function listFiles() {
  if (!selectedContainer.value || !filePath.value.startsWith('/')) {
    fileOutput.value = '请输入容器内的绝对路径'
    return
  }
  try {
    const result = await execContainer(selectedContainer.value.id, ['ls', '-la', '--', filePath.value])
    fileOutput.value = result.output || '目录为空'
  } catch (error) {
    fileOutput.value = error instanceof Error ? error.message : String(error)
  }
}

/** 计算当前运行容器数量。 */
const runningContainers = computed(() => overview.value.resources?.containersRunning ?? containers.value.filter((item) => ['running', 'started'].includes(String(item.state ?? item.status).toLowerCase())).length)

/** 计算当前视图标题。 */
const viewTitle = computed(() => navigation.find((item) => item.id === activeView.value)?.label ?? '概览')

onMounted(() => {
  refresh()
  refreshTimer.value = window.setInterval(refresh, 10000)
})

onUnmounted(() => {
  if (refreshTimer.value) window.clearInterval(refreshTimer.value)
})
</script>

<template>
  <div class="shell">
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-mark">C</div>
        <div>
          <strong>Container</strong>
          <span>Control plane</span>
        </div>
      </div>
      <div class="host-pill">
        <span class="pulse" :class="{ offline: overview.status !== 'running' }"></span>
        <span>{{ overview.host?.architecture ?? 'amd64' }} · macOS</span>
        <span class="host-state">{{ overview.status === 'running' ? '在线' : '离线' }}</span>
      </div>
      <nav class="nav-list" aria-label="主导航">
        <button v-for="item in navigation" :key="item.id" class="nav-item" :class="{ active: activeView === item.id }" @click="activeView = item.id">
          <span class="nav-symbol">{{ item.symbol }}</span>
          <span>{{ item.label }}</span>
          <span v-if="item.id === 'containers'" class="nav-count">{{ containers.length }}</span>
        </button>
      </nav>
      <div class="sidebar-bottom">
        <div class="tip-card">
          <span class="eyebrow">Intel ready</span>
          <strong>linux/amd64</strong>
          <p>Virtualization.framework · bzImage</p>
        </div>
        <button class="system-toggle" @click="toggleSystem">
          <span class="toggle-dot"></span>
          {{ overview.status === 'running' ? '停止系统服务' : '启动系统服务' }}
        </button>
      </div>
    </aside>

    <main class="main-content">
      <header class="topbar">
        <div>
          <span class="breadcrumb">Workspace /</span>
          <h1>{{ viewTitle }}</h1>
        </div>
        <div class="top-actions">
          <span v-if="loading" class="sync-label">同步中…</span>
          <button class="icon-button" title="刷新" @click="refresh">↻</button>
          <HeroAction label="新建容器" @press="activeView = 'containers'; runForm.name = ''" />
        </div>
      </header>

      <div v-if="notice" class="notice success">{{ notice }}</div>
      <div v-if="errorMessage" class="notice error">{{ errorMessage }}</div>

      <section v-if="activeView === 'overview'" class="view-stack">
        <div class="hero-row">
          <h2>本机运行环境</h2>
          <span v-if="overview.host?.operatingSystem" class="hero-chip">{{ overview.host.operatingSystem }}</span>
        </div>
        <div class="metric-grid">
          <article class="metric-card dark-card">
            <div class="metric-top"><span>运行中容器</span><span class="metric-icon">□</span></div>
            <strong>{{ runningContainers }}</strong>
            <small>共 {{ containers.length }} 个容器</small>
          </article>
          <article class="metric-card orange-card">
            <div class="metric-top"><span>本地镜像</span><span class="metric-icon">◉</span></div>
            <strong>{{ images.length }}</strong>
            <small>按 linux/amd64 选择平台</small>
          </article>
          <article class="metric-card light-card">
            <div class="metric-top"><span>CPU 分配</span><span class="metric-icon">⌁</span></div>
            <strong>{{ overview.host?.cpus ?? '—' }}</strong>
            <small>宿主机逻辑核心</small>
          </article>
        </div>
        <div class="content-grid">
          <article class="panel quick-panel">
            <div class="panel-heading"><h3>部署 HTTP 服务</h3></div>
            <p>使用 Python 镜像启动服务，并发布到本机回环地址。</p>
            <form class="input-with-button" @submit.prevent="deployHTTPExample">
              <label>主机端口 <input v-model.number="httpPort" type="number" min="1024" max="65535" required /></label>
              <button class="primary-button" :disabled="pendingAction || overview.status !== 'running'">部署示例服务</button>
              <a v-if="containers.some(item => item.id === `http-demo-${httpPort}` && item.state === 'running')" :href="`http://127.0.0.1:${httpPort}/`" target="_blank" rel="noopener noreferrer">打开服务</a>
            </form>
          </article>
          <article class="panel activity-panel">
            <div class="panel-heading"><div><span class="eyebrow">RUNTIME</span><h3>运行状态</h3></div><span class="status-badge" :class="overview.status === 'running' ? 'online' : 'offline'">{{ overview.status === 'running' ? 'ONLINE' : 'OFFLINE' }}</span></div>
            <div class="runtime-list">
              <div><span>Host architecture</span><strong>{{ overview.host?.architecture ?? 'amd64' }}</strong></div>
              <div><span>Application root</span><strong class="path-value">{{ overview.paths?.appRoot ?? '—' }}</strong></div>
              <div><span>Kernel</span><strong>kata amd64 bzImage</strong></div>
            </div>
          </article>
        </div>
      </section>

      <section v-else-if="activeView === 'containers'" class="view-stack">
        <div class="section-intro"><div><span class="eyebrow">CONTAINER INVENTORY</span><h2>容器工作区</h2></div><p>查看状态、日志、执行命令和生命周期操作。</p></div>
        <div class="content-grid container-grid">
          <article class="panel run-panel">
            <div class="panel-heading"><div><span class="eyebrow">CREATE</span><h3>运行容器</h3></div></div>
            <label>镜像<input v-model="runForm.image" placeholder="alpine:3.20" /></label>
            <div class="form-row"><label>名称<input v-model="runForm.name" placeholder="my-container" /></label><label>平台<input v-model="runForm.platform" placeholder="linux/amd64" /></label></div>
            <label>发布端口<input v-model="runForm.publish[0]" placeholder="127.0.0.1:8080:80" /></label>
            <label>命令<input :value="runForm.command.join(' ')" placeholder="/bin/sh" @input="runForm.command = ($event.target as HTMLInputElement).value.split(/\s+/).filter(Boolean)" /></label>
            <div class="check-row"><label><input v-model="runForm.detach" type="checkbox" /> 后台运行</label><label><input v-model="runForm.remove" type="checkbox" /> 退出后删除</label></div>
            <button class="primary-button wide" @click="submitRun">启动容器</button>
          </article>
          <article class="panel table-panel">
            <div class="panel-heading"><div><span class="eyebrow">ALL CONTAINERS</span><h3>{{ containers.length }} 个容器</h3></div></div>
            <div v-if="containers.length" class="resource-table">
              <div v-for="container in containers" :key="container.id" class="resource-row" :class="{ selected: selectedContainer?.id === container.id }" @click="inspectContainer(container)">
                <div class="resource-main"><span class="status-dot" :class="String(container.state ?? container.status).toLowerCase()"></span><strong>{{ container.id }}</strong><small>{{ container.image }}</small></div>
                <span class="arch-tag">{{ container.architecture ?? container.arch ?? 'amd64' }}</span>
                <span class="state-text">{{ container.state ?? container.status }}</span>
                <div class="row-actions"><button v-if="String(container.state).toLowerCase() !== 'running'" @click.stop="applyContainerAction(container, 'start')">启动</button><button v-else @click.stop="applyContainerAction(container, 'stop')">停止</button><button @click.stop="applyContainerAction(container, 'delete')">删除</button></div>
              </div>
            </div>
            <div v-else class="empty-state"><span>□</span><strong>还没有容器</strong><p>从左侧表单或概览页部署第一个服务。</p></div>
          </article>
        </div>
        <article v-if="selectedContainer" class="panel detail-panel">
          <div class="panel-heading"><div><span class="eyebrow">INSPECT · {{ selectedContainer.id }}</span><h3>容器详情</h3></div><span class="status-badge online">{{ selectedContainer.state ?? selectedContainer.status }}</span></div>
          <div class="detail-tabs"><button v-for="tab in detailTabs" :key="tab.id" :class="{ active: detailTab === tab.id }" @click="detailTab = tab.id">{{ tab.label }}</button></div>
          <div v-if="detailTab === 'info'" class="detail-grid"><div><span>地址</span><strong>{{ selectedContainer.ip ?? '—' }}</strong></div><div><span>架构</span><strong>{{ selectedContainer.architecture ?? selectedContainer.arch ?? 'amd64' }}</strong></div><div><span>镜像</span><strong>{{ selectedContainer.image }}</strong></div><div><span>CPU</span><strong>{{ selectedContainer.cpus ?? '—' }}</strong></div><div><span>内存</span><strong>{{ selectedContainer.memory ? `${Math.round(selectedContainer.memory / 1048576)} MiB` : '—' }}</strong></div><div><span>启动时间</span><strong>{{ selectedContainer.started ?? '—' }}</strong></div><button class="small-button detail-command" @click="loadInspect">加载完整配置</button></div>
          <div v-if="detailTab === 'info' && inspectOutput" class="console-single"><pre>{{ inspectOutput }}</pre></div>
          <div v-if="detailTab === 'stats'" class="console-single"><div class="console-title">RESOURCE STATS</div><button class="small-button" @click="loadStats">刷新统计</button><pre>{{ statsOutput || '点击刷新统计读取 CPU、内存、网络和进程数据' }}</pre></div>
          <div v-else-if="detailTab === 'logs'" class="console-single"><div class="console-title">CONTAINER LOGS</div><pre>{{ logs || '暂无日志' }}</pre></div>
          <template v-else-if="detailTab === 'terminal'">
            <ContainerTerminal v-if="selectedContainer.state === 'running'" :key="selectedContainer.id" :id="selectedContainer.id" />
            <p v-else class="notice">启动容器后可打开终端。</p>
          </template>
          <div v-else-if="detailTab === 'files'" class="console-single">
            <form class="exec-line" @submit.prevent="listFiles">
              <label for="container-path">目录</label>
              <input id="container-path" v-model="filePath" required />
              <button class="small-button" :disabled="selectedContainer.state !== 'running'">列出文件</button>
            </form>
            <pre v-if="fileOutput">{{ fileOutput }}</pre>
          </div>
        </article>
      </section>

      <section v-else-if="activeView === 'images'" class="view-stack">
        <div class="section-intro"><div><span class="eyebrow">IMAGE LIBRARY</span><h2>镜像仓库</h2></div><p>拉取、检查和清理本地 OCI 镜像。</p></div>
        <article class="panel pull-panel"><div class="input-with-button"><input v-model="imageReference" placeholder="nginx:latest" @keyup.enter="pullSelectedImage" /><button class="primary-button" @click="pullSelectedImage">拉取镜像</button></div></article>
        <article class="panel table-panel"><div class="panel-heading"><div><span class="eyebrow">LOCAL IMAGES</span><h3>{{ images.length }} 个镜像</h3></div></div><div v-if="images.length" class="resource-table"><div v-for="(image, index) in images" :key="resourceName(image as Record<string, unknown>, String(index))" class="resource-row"><div class="resource-main"><span class="image-mark">◉</span><strong>{{ resourceName(image as Record<string, unknown>, 'unnamed') }}</strong><small>{{ image.digest ?? 'local image' }}</small></div><span class="state-text">{{ image.platforms?.join(', ') ?? 'OCI' }}</span><div class="row-actions"><button @click="removeImage(image)">删除</button></div></div></div><div v-else class="empty-state"><span>◉</span><strong>镜像库为空</strong><p>输入镜像引用后开始拉取。</p></div></article>
      </section>

      <section v-else-if="activeView === 'volumes'" class="view-stack">
        <div class="section-intro"><div><span class="eyebrow">PERSISTENT STORAGE</span><h2>卷管理</h2></div><p>管理容器的持久化数据空间。</p></div>
        <article class="panel table-panel"><div class="panel-heading"><div><span class="eyebrow">LOCAL VOLUMES</span><h3>{{ volumes.length }} 个卷</h3></div></div><div v-if="volumes.length" class="resource-table"><div v-for="(volume, index) in volumes" :key="resourceName(volume as Record<string, unknown>, String(index))" class="resource-row"><div class="resource-main"><span class="image-mark volume-mark">▱</span><strong>{{ resourceName(volume as Record<string, unknown>, 'unnamed') }}</strong><small>{{ volume.driver ?? 'local' }}</small></div><div class="row-actions"><button @click="removeVolume(volume)">删除</button></div></div></div><div v-else class="empty-state"><span>▱</span><strong>还没有卷</strong><p>创建容器时可通过卷挂载持久化数据。</p></div></article>
      </section>

      <p v-if="activeView === 'networks' && !supportsCustomNetworks" class="notice">
        macOS 15 提供默认 NAT。创建和管理自定义网络需要 macOS 26。
      </p>
      <p v-if="activeView === 'pods' || activeView === 'services'" class="notice">
        需要运行中的本地集群及本机 kubectl。
      </p>
      <p v-if="activeView === 'devices'" class="notice">
        Apple container 提供虚拟设备。当前运行时没有通用 USB 直通接口。
      </p>
      <OperationsPanel v-if="activeView !== 'overview'" :key="activeView" :group="activeView"
        :custom-networks="supportsCustomNetworks" @completed="refresh" />
    </main>
  </div>
</template>
