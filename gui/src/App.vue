<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import {
  containerAction,
  deleteImage,
  deleteVolume,
  fetchContainers,
  fetchImages,
  fetchOverview,
  fetchVolumes,
  performOperation,
  pullImage,
  runContainer,
  startSystem,
  stopSystem,
} from './api'
import { splitArguments } from './args'
import ContainerDetail from './ContainerDetail.vue'
import HeroAction from './HeroAction.vue'
import OperationsPanel from './OperationsPanel.vue'
import ResourceWorkspace from './ResourceWorkspace.vue'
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
const supportsCustomNetworks = computed(() => Number(overview.value.host?.operatingSystem?.match(/\d+/)?.[0] ?? 0) >= 26)
const httpPort = ref(18081)
const pendingAction = ref(false)
const imageReference = ref('python:3.12-slim')
const refreshTimer = ref<number | undefined>()
const runForm = reactive({
  image: 'python:3.12-slim',
  name: 'web-service',
  platform: 'linux/amd64',
  detach: true,
  remove: false,
})
const advancedOpen = ref(false)
const formText = reactive({
  publish: '127.0.0.1:18080:80',
  command: 'python -m http.server 80 --directory /www',
  env: '',
  volumes: '',
  tmpfs: '',
  labels: '',
  entrypoint: '',
  cpus: '4',
  memory: '1g',
  workdir: '/',
  readOnly: false,
  init: false,
})

const advancedViews = ['builds', 'networks', 'clusters', 'pods', 'services', 'machines', 'activity', 'commands', 'devices']
const workspaceViews = new Set(advancedViews)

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

/** 收集表单中用户填写的多行列表字段并生成运行请求。 */
function buildRunRequest(): RunRequest {
  let command: string[] = []
  try {
    command = splitArguments(formText.command)
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : '命令格式无效')
  }
  const publish = formText.publish.split(/[,\n]/).map((item) => item.trim()).filter(Boolean)
  const env = formText.env.split('\n').map((item) => item.trim()).filter(Boolean)
  const volumes = formText.volumes.split('\n').map((item) => item.trim()).filter(Boolean)
  const tmpfs = formText.tmpfs.split('\n').map((item) => item.trim()).filter(Boolean)
  const labels = formText.labels.split('\n').map((item) => item.trim()).filter(Boolean)
  return {
    image: runForm.image.trim(),
    name: runForm.name?.trim() || undefined,
    platform: runForm.platform?.trim() || undefined,
    detach: runForm.detach,
    remove: runForm.remove,
    publish,
    env,
    volumes,
    tmpfs,
    labels,
    entrypoint: formText.entrypoint.trim() || undefined,
    command,
    cpus: formText.cpus.trim() || undefined,
    memory: formText.memory.trim() || undefined,
    workdir: formText.workdir.trim() || undefined,
    readOnly: formText.readOnly,
    init: formText.init,
  }
}

/** 运行表单中的容器定义。 */
async function submitRun() {
  if (pendingAction.value) return
  pendingAction.value = true
  errorMessage.value = ''
  try {
    const request = buildRunRequest()
    if (!request.image) throw new Error('请输入镜像引用')
    await runContainer(request)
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
  formText.publish = `127.0.0.1:${httpPort.value}:80`
  formText.entrypoint = '/bin/sh'
  formText.command = `-c 'mkdir -p /www && printf "container-http\\n" >/www/index.html && exec python -u -m http.server 80 --directory /www'`
  formText.env = ''
  formText.volumes = ''
  formText.tmpfs = ''
  formText.labels = ''
  formText.workdir = '/'
  formText.readOnly = false
  formText.init = false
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

/** 选中容器并清除上一个容器的详情状态。 */
function inspectContainer(container: ContainerRecord) {
  selectedContainer.value = container
}

/** 对选中容器执行容器级操作（提交、信号、导出、清理等）。 */
async function containerOperation(action: string, confirmed = false) {
  if (!selectedContainer.value) return
  const id = selectedContainer.value.id
  const values: Record<string, string> = { id }
  try {
    if (action === 'commit') {
      const target = window.prompt('提交为镜像引用', `${id}:snapshot`)
      if (!target) return
      values.image = target
    } else if (action === 'signal') {
      const signal = window.prompt('发送信号', 'TERM')
      if (!signal) return
      values.signal = signal
    } else if (action === 'export') {
      const output = window.prompt('导出 tar 的宿主机绝对路径', `/tmp/${id}.tar`)
      if (!output) return
      values.path = output
    } else if (action === 'copy') {
      const source = window.prompt('源路径（容器:path 或本机绝对路径）', `${id}:/tmp/a`)
      if (!source) return
      const destination = window.prompt('目标路径', '/tmp/b')
      if (!destination) return
      values.source = source
      values.destination = destination
    }
    if (['commit', 'signal', 'export', 'copy', 'clean'].includes(action) && !window.confirm(`确认执行 ${action}？`)) return
    const { result } = await performOperation(action as Parameters<typeof performOperation>[0], values, action !== 'commit')
    showNotice(typeof result === 'string' && result ? result : '操作已完成')
    await refresh()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error)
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
            <label>发布端口<input v-model="formText.publish" placeholder="127.0.0.1:8080:80" /></label>
            <label>命令<input v-model="formText.command" placeholder="/bin/sh -c echo hi" /></label>
            <div class="check-row"><label><input v-model="runForm.detach" type="checkbox" /> 后台运行</label><label><input v-model="runForm.remove" type="checkbox" /> 退出后删除</label></div>
            <button class="small-button" type="button" @click="advancedOpen = !advancedOpen">{{ advancedOpen ? '收起高级选项' : '高级选项（环境、卷、资源）' }}</button>
            <div v-if="advancedOpen" class="advanced-fields">
              <div class="form-row"><label>CPU<input v-model="formText.cpus" placeholder="4" /></label><label>内存<input v-model="formText.memory" placeholder="1g" /></label></div>
              <div class="form-row"><label>工作目录<input v-model="formText.workdir" placeholder="/" /></label><label>Entrypoint<input v-model="formText.entrypoint" placeholder="/bin/sh" /></label></div>
              <label>环境变量（每行 KEY=VALUE）<textarea v-model="formText.env" rows="3" placeholder="FOO=bar"></textarea></label>
              <label>卷挂载（每行 卷名:/路径）<textarea v-model="formText.volumes" rows="2" placeholder="data-volume:/data"></textarea></label>
              <label>临时挂载 tmpfs（每行 路径）<textarea v-model="formText.tmpfs" rows="2" placeholder="/tmp"></textarea></label>
              <label>标签（每行 key=value）<textarea v-model="formText.labels" rows="2"></textarea></label>
              <div class="check-row"><label><input v-model="formText.readOnly" type="checkbox" /> 只读根文件系统</label><label><input v-model="formText.init" type="checkbox" /> 启用 init</label></div>
            </div>
            <button class="primary-button wide" :disabled="pendingAction" @click="submitRun">{{ pendingAction ? '启动中…' : '启动容器' }}</button>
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
        <ContainerDetail v-if="selectedContainer" :key="selectedContainer.id" :container="selectedContainer" />
        <article v-if="selectedContainer" class="panel table-panel">
          <div class="panel-heading"><div><span class="eyebrow">CONTAINER ACTIONS · {{ selectedContainer.id }}</span><h3>更多操作</h3></div></div>
          <div class="button-row padded">
            <button class="small-button" :disabled="pendingAction" @click="containerOperation('commit')">提交为镜像</button>
            <button class="small-button" :disabled="pendingAction" @click="containerOperation('copy')">复制文件</button>
            <button class="small-button" :disabled="pendingAction" @click="containerOperation('export')">导出文件系统</button>
            <button class="small-button" :disabled="pendingAction" @click="containerOperation('signal')">发送信号</button>
            <button class="small-button" :disabled="pendingAction" @click="containerOperation('clean')">清理容器操作</button>
          </div>
        </article>
      </section>

      <section v-else-if="activeView === 'images'" class="view-stack">
        <div class="section-intro"><div><span class="eyebrow">IMAGE LIBRARY</span><h2>镜像仓库</h2></div><p>拉取、检查和清理本地 OCI 镜像。</p></div>
        <article class="panel pull-panel"><div class="input-with-button"><input v-model="imageReference" placeholder="nginx:latest" @keyup.enter="pullSelectedImage" /><button class="primary-button" @click="pullSelectedImage">拉取镜像</button></div></article>
        <article class="panel table-panel"><div class="panel-heading"><div><span class="eyebrow">LOCAL IMAGES</span><h3>{{ images.length }} 个镜像</h3></div></div><div v-if="images.length" class="resource-table"><div v-for="(image, index) in images" :key="resourceName(image as Record<string, unknown>, String(index))" class="resource-row static"><div class="resource-main"><span class="image-mark">◉</span><strong>{{ resourceName(image as Record<string, unknown>, 'unnamed') }}</strong><small>{{ image.digest ?? 'local image' }}</small></div><span class="state-text">{{ image.platforms?.join(', ') ?? 'OCI' }}</span><div class="row-actions"><button @click="removeImage(image)">删除</button></div></div></div><div v-else class="empty-state"><span>◉</span><strong>镜像库为空</strong><p>输入镜像引用后开始拉取。</p></div></article>
        <OperationsPanel key="images-extra" group="images" :custom-networks="supportsCustomNetworks" @completed="refresh" />
      </section>

      <section v-else-if="activeView === 'volumes'" class="view-stack">
        <div class="section-intro"><div><span class="eyebrow">PERSISTENT STORAGE</span><h2>卷管理</h2></div><p>管理容器的持久化数据空间。</p></div>
        <article class="panel table-panel"><div class="panel-heading"><div><span class="eyebrow">LOCAL VOLUMES</span><h3>{{ volumes.length }} 个卷</h3></div></div><div v-if="volumes.length" class="resource-table"><div v-for="(volume, index) in volumes" :key="resourceName(volume as Record<string, unknown>, String(index))" class="resource-row static"><div class="resource-main"><span class="image-mark volume-mark">▱</span><strong>{{ resourceName(volume as Record<string, unknown>, 'unnamed') }}</strong><small>{{ volume.driver ?? 'local' }}</small></div><div class="row-actions"><button @click="removeVolume(volume)">删除</button></div></div></div><div v-else class="empty-state"><span>▱</span><strong>还没有卷</strong><p>创建容器时可通过卷挂载持久化数据。</p></div></article>
        <OperationsPanel key="volumes-extra" group="volumes" :custom-networks="supportsCustomNetworks" @completed="refresh" />
      </section>

      <ResourceWorkspace v-else-if="workspaceViews.has(activeView)" :key="activeView" :view="activeView" :custom-networks="supportsCustomNetworks" />
    </main>
  </div>
</template>
