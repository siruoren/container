<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  AlertCircle, CheckCircle2, ChevronRight, CirclePower, LoaderCircle, Menu, Monitor,
  Moon, PanelLeft, RefreshCw, Search, Sun, X,
} from '@lucide/vue'
import type { OperationId } from '../operations'
import { containerAction, deleteImage, deleteVolume, pullImage, startSystem, stopSystem } from './api'
import HostArt from './HostArt.vue'
import Inventory from './Inventory.vue'
import { imageName, volumeName } from './inventory'
import Modal from './Modal.vue'
import { groups, pages, type DetailTab, type InventoryView, type View } from './navigation'
import Overview from './Overview.vue'
import QuickJump from './QuickJump.vue'
import { useRuntime } from './useRuntime'
import { useMachineCreation } from './useMachineCreation'

const RunDialog = defineAsyncComponent(() => import('./RunDialog.vue'))
const HttpExampleDialog = defineAsyncComponent(() => import('./HttpExampleDialog.vue'))
const MachineDialog = defineAsyncComponent(() => import('./MachineDialog.vue'))
const OperationDialog = defineAsyncComponent(() => import('./OperationDialog.vue'))
const ResourceWorkspace = defineAsyncComponent(() => import('./ResourceWorkspace.vue'))
const SoftwarePanel = defineAsyncComponent(() => import('./SoftwarePanel.vue'))
const DockerWorkspace = defineAsyncComponent(() => import('./workspaces/DockerWorkspace.vue'))
const { overview, running, customNetworks, systemVersion, containers, images, volumes,
  loading, error, warnings, updated, refreshKey, refresh } = useRuntime()
const imageNames = computed(() => images.value.map(imageName).filter(Boolean))
const platform = computed(() => `linux/${overview.value.host?.architecture || 'amd64'}`)
const ready = computed(() => !!overview.value.status && !error.value)
const status = computed(() => !ready.value ? (error.value ? '连接失败' : '连接中') : running.value ? '运行中' : '未启动')
const current = ref<View>('overview')
const page = computed(() => pages.find(item => item.id === current.value)!)
const inventory = computed(() => {
  const view = current.value
  return view === 'containers' || view === 'images' || view === 'volumes' ? view : undefined
})
const selectedId = ref<string>()
const tab = ref<DetailTab>()
const selected = computed(() => containers.value.find(c => c.id === selectedId.value))
const search = ref('')
const compact = ref(false)
const drawer = ref(false)
const mobile = window.matchMedia('(max-width: 860px)')
const dark = ref(window.matchMedia('(prefers-color-scheme: dark)').matches)
try {
  const theme = localStorage.getItem('container.theme')
  if (theme) dark.value = theme === 'dark'
} catch { /* 允许浏览器禁用本地存储。 */ }
watch(dark, value => {
  document.documentElement.dataset.theme = value ? 'dark' : 'light'
}, { immediate: true })
function toggleTheme() {
  dark.value = !dark.value
  try { localStorage.setItem('container.theme', dark.value ? 'dark' : 'light') } catch { /* 仅本次生效。 */ }
}

function navigate(view: View, target?: string, initialTab?: DetailTab) {
  drawer.value = false
  current.value = view
  selectedId.value = view === 'containers' ? target : undefined
  tab.value = initialTab
  search.value = view === 'images' || view === 'volumes' ? (target || '') : ''
  window.scrollTo(0, 0)
  nextTick(() => document.getElementById('workspace')?.focus({ preventScroll: true }))
}
function toggleNav() {
  if (!mobile.matches) { compact.value = !compact.value; return }
  drawer.value = !drawer.value
  nextTick(() => document.querySelector<HTMLElement>(drawer.value ? '.nav-link.active' : '.nav-trigger')?.focus())
}
function closeDrawer() { drawer.value = false }
function shortcut(event: KeyboardEvent) {
  if (event.key === 'Escape' && drawer.value) toggleNav()
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !dialog.value) {
    event.preventDefault()
    closeDrawer()
    dialog.value = { type: 'jump' }
  }
}
onMounted(() => {
  window.addEventListener('keydown', shortcut)
  mobile.addEventListener('change', closeDrawer)
})
onUnmounted(() => {
  window.removeEventListener('keydown', shortcut)
  mobile.removeEventListener('change', closeDrawer)
  window.clearTimeout(noticeTimer)
})

const notice = ref('')
const failure = ref('')
let noticeTimer: number
function completed(message: string) {
  failure.value = ''
  notice.value = message
  window.clearTimeout(noticeTimer)
  noticeTimer = window.setTimeout(() => { notice.value = '' }, 3500)
  void refresh()
}
type Dialog =
  | { type: 'jump' }
  | { type: 'run', image?: string }
  | { type: 'http' }
  | { type: 'machine' }
  | { type: 'operation', id: OperationId, values?: Record<string, string> }
  | { type: 'pull' }
  | { type: 'remove', view: InventoryView, target: string }
  | { type: 'stop' }
const dialog = ref<Dialog>()
const machineTarget = ref<{ id: string; terminal: boolean }>()
const { job, create, clear: clearJob, initialValues } = useMachineCreation(() => { void refresh() })
const creationStage = computed(() => job.value?.steps.find(step => step.status === 'running')?.label || '正在提交创建请求')
function closeCreation() {
  if (job.value?.status !== 'running') {
    clearJob()
    initialValues.value = undefined
  }
  close()
}
function openCreated(terminal: boolean) {
  if (!job.value?.created) return
  machineTarget.value = { id: job.value.name, terminal }
  navigate('machines')
  closeCreation()
}
const busy = ref(false)
const dialogError = ref('')
const reference = ref('')
const resources = { containers: '容器', images: '镜像', volumes: '存储卷' }
const title = computed(() => {
  const d = dialog.value
  if (d?.type === 'remove') return `删除${resources[d.view]}`
  return d?.type === 'pull' ? '拉取镜像' : '停止系统服务'
})
function close() {
  dialog.value = undefined
  reference.value = ''
  dialogError.value = ''
}
function operation(id: OperationId, values?: Record<string, string>) {
  dialog.value = id === 'machineCreate' ? { type: 'machine' } : { type: 'operation', id, values }
}
function launch(image?: string) {
  dialog.value = { type: 'run', image }
}
async function start() {
  busy.value = true
  failure.value = ''
  try {
    await startSystem()
    completed('系统服务已启动')
  } catch (reason) {
    failure.value = reason instanceof Error ? reason.message : String(reason)
  } finally { busy.value = false }
}
async function submit() {
  const d = dialog.value
  if (!d || busy.value) return
  busy.value = true
  dialogError.value = ''
  try {
    if (d.type === 'pull') {
      if (!reference.value.trim()) throw new Error('请输入镜像引用')
      await pullImage(reference.value.trim())
      completed(`已拉取 ${reference.value.trim()}`)
    } else if (d.type === 'remove') {
      if (d.view === 'containers') await containerAction(d.target, 'delete')
      if (d.view === 'images') await deleteImage(d.target)
      if (d.view === 'volumes') await deleteVolume(d.target)
      if (selectedId.value === d.target) selectedId.value = undefined
      completed(`已删除${resources[d.view]} ${d.target}`)
    } else if (d.type === 'stop') {
      await stopSystem()
      completed('系统服务已停止')
    }
    close()
  } catch (reason) {
    dialogError.value = reason instanceof Error ? reason.message : String(reason)
  } finally { busy.value = false }
}
</script>

<template>
  <div class="shell" :class="{ compact, 'drawer-open': drawer }">
    <div v-if="drawer" class="scrim" @click="toggleNav"></div>
    <aside class="sidebar" id="sidebar">
      <div class="brand">
        <svg width="33" height="36" viewBox="0 0 34 36" aria-hidden="true">
          <path fill="var(--accent)" d="M17 0 33 8.5 17 17 1 8.5Z" />
          <path fill="var(--accent)" d="M1 12 15.5 20v16L1 28Z" />
          <path fill="#939cf9" d="m33 12-14.5 8v16L33 28Z" />
          <path fill="var(--panel)" d="M8 16v6l3 1.5v-6ZM22 18v6l3-1.5v-6Z" />
        </svg>
        <strong>Container</strong>
        <button class="btn icon ghost mobile" aria-label="关闭导航" @click="toggleNav"><X /></button>
      </div>
      <nav aria-label="主导航">
        <section v-for="group in groups" :key="group.name">
          <h2>{{ group.name }}</h2>
          <button v-for="item in group.items" :key="item.id" class="nav-link" :class="{ active: current === item.id }"
            :aria-current="current === item.id ? 'page' : undefined" :aria-label="item.name" :title="item.name" @click="navigate(item.id)">
            <component :is="item.icon" :size="18" /><span>{{ item.name }}</span>
            <small v-if="running && item.id === 'containers'">{{ containers.length }}</small>
          </button>
        </section>
      </nav>
      <div class="service-control">
        <div><b>系统服务</b><span><i class="status-dot" :class="{ online: ready && running }"></i>{{ status }}</span></div>
        <button class="btn icon" :aria-label="running ? '停止系统服务' : '启动系统服务'" :title="running ? '停止系统服务' : '启动系统服务'"
          :disabled="!ready || busy" @click="closeDrawer(); running ? dialog = { type: 'stop' } : start()">
          <LoaderCircle v-if="busy" class="spin" /><CirclePower v-else />
        </button>
      </div>
    </aside>
    <div class="content" :inert="drawer">
      <div class="topbar">
        <div class="actions breadcrumb">
          <button class="btn icon ghost nav-trigger" aria-label="切换导航" aria-controls="sidebar" @click="toggleNav"><Menu class="mobile" /><PanelLeft class="desktop" /></button>
          <Monitor class="desktop" :size="16" /><span class="desktop">本机</span><ChevronRight class="desktop" :size="13" />
          <span>{{ page.group }}</span><ChevronRight :size="13" /><b>{{ page.name }}</b>
        </div>
        <div class="actions utilities">
          <button class="quick-jump" aria-label="快速跳转" title="快速跳转" @click="dialog = { type: 'jump' }"><Search :size="16" /><span>搜索页面与资源</span><kbd>⌘ K</kbd></button>
          <button class="btn icon ghost" aria-label="刷新" :title="updated ? `刷新 · 上次更新 ${updated}` : '刷新'" :disabled="loading" @click="refresh()"><RefreshCw :class="{ spin: loading }" /></button>
          <button class="btn icon ghost" :aria-label="dark ? '切换到浅色' : '切换到深色'" :title="dark ? '切换到浅色' : '切换到深色'" @click="toggleTheme"><Sun v-if="dark" /><Moon v-else /></button>
        </div>
      </div>
      <main id="workspace" tabindex="-1">
        <div v-if="failure" class="notice error dismiss" role="alert"><span>{{ failure }}</span><button aria-label="关闭提示" @click="failure = ''"><X :size="16" /></button></div>
        <div v-for="warning in warnings" :key="warning" class="notice error" role="alert">{{ warning }}</div>
        <button v-if="job && dialog?.type !== 'machine'" class="notice creation-notice" :class="{ error: job.status === 'failed' }" @click="dialog = { type: 'machine' }">
          <LoaderCircle v-if="job.status === 'running'" class="spin" :size="17" />
          <AlertCircle v-else-if="job.status === 'failed'" :size="17" /><CheckCircle2 v-else :size="17" />
          <span>{{ job.name }} · {{ job.status === 'running' ? creationStage : job.status === 'failed' ? '创建失败' : '已创建并启动' }}</span>
          <b>{{ job.status === 'running' ? '查看进度' : '查看结果' }}</b><ChevronRight :size="16" />
        </button>
        <section v-if="!ready" class="panel connection empty" aria-live="polite">
          <template v-if="error"><AlertCircle :size="30" /><h2>无法连接本机服务</h2><p>{{ error }}</p><button class="btn" :disabled="loading" @click="refresh()">重新连接</button></template>
          <template v-else><LoaderCircle class="spin" />正在读取运行环境…</template>
        </section>
        <section v-else-if="!running && current !== 'commands' && current !== 'devices' && current !== 'docker' && current !== 'software'" class="panel offline host-card">
          <HostArt />
          <div>
            <h1>系统服务未启动</h1>
            <p>启动本机服务后，即可查看和管理{{ current === 'overview' ? '容器、镜像和存储卷' : page.name }}。</p>
            <button class="btn primary" :disabled="busy" @click="start"><LoaderCircle v-if="busy" class="spin" /><CirclePower v-else />{{ busy ? '正在启动…' : '启动服务' }}</button>
          </div>
        </section>
        <Overview v-else-if="current === 'overview'" :overview="overview" :system-version="systemVersion" :containers="containers" :images="images.length" :volumes="volumes.length" :refresh-key="refreshKey" @navigate="navigate" @run="launch()" />
        <Inventory v-else-if="inventory" :key="inventory + search" :view="inventory" :containers="containers" :images="images" :volumes="volumes" :selected="selected" :tab="tab" :search="search"
          @run="launch" @http="dialog = { type: 'http' }" @inspect="(id, initial) => navigate('containers', id, initial)" @operation="operation" @pull="dialog = { type: 'pull' }"
          @remove="target => { if (inventory) dialog = { type: 'remove', view: inventory, target } }" @completed="completed" @failed="failure = $event" />
        <template v-else>
          <header class="page-title"><h1>{{ page.name }}</h1></header>
          <DockerWorkspace v-if="current === 'docker'" :refresh-key="refreshKey" @changed="refresh('inventory')" />
          <SoftwarePanel v-else-if="current === 'software'" @navigate="navigate" />
          <ResourceWorkspace v-else :key="current" :view="current" :overview="overview" :custom-networks="customNetworks" :refresh-key="refreshKey" :machine-target="machineTarget" @opened="machineTarget = undefined" @operation="operation" />
        </template>
      </main>
    </div>
    <div v-if="notice" role="status" class="toast"><CheckCircle2 :size="17" />{{ notice }}</div>
  </div>
  <QuickJump v-if="dialog?.type === 'jump'" :containers="containers.map(c => c.id)" :images="imageNames" :volumes="volumes.map(volumeName)" @close="close" @jump="(view, target) => { close(); navigate(view, target) }" />
  <RunDialog v-else-if="dialog?.type === 'run'" :platform="platform" :images="imageNames" :image="dialog.image"
    :names="containers.map(c => c.id)" :volumes="volumes.map(volumeName).filter(Boolean)" @close="close" @completed="close(); navigate('containers'); completed($event)" />
  <HttpExampleDialog v-else-if="dialog?.type === 'http'" :platform="platform" :containers="containers" @close="close" @started="refresh()" />
  <MachineDialog v-else-if="dialog?.type === 'machine'" :host="overview.host" :images="images" :job="job" :initial-values="initialValues"
    @create="create" @edit="clearJob" @open="openCreated" @close="closeCreation" />
  <OperationDialog v-else-if="dialog?.type === 'operation'" :id="dialog.id" :values="dialog.values" :custom-networks="customNetworks" @completed="completed" @close="close" />
  <Modal v-else-if="dialog" :title="title" :busy="busy" @close="close">
    <form id="resource-action" class="stack" @submit.prevent="submit">
      <label v-if="dialog.type === 'pull'" class="stack-field">镜像引用<input v-model="reference" required autofocus :disabled="busy" placeholder="例如 nginx:latest" spellcheck="false" /></label>
      <p v-else-if="dialog.type === 'stop'">停止服务会中断正在运行的容器和终端连接。确认停止本机服务？</p>
      <p v-else>确认删除{{ resources[dialog.view] }} <b class="mono">{{ dialog.target }}</b>？{{ dialog.view === 'volumes' ? '卷中的所有数据将被永久删除。' : '此操作无法撤销。' }}</p>
      <div v-if="dialogError" class="notice error" role="alert">{{ dialogError }}</div>
    </form>
    <template #footer>
      <button class="btn" :disabled="busy" @click="close">取消</button>
      <button type="submit" form="resource-action" class="btn" :class="dialog.type === 'pull' ? 'primary' : 'danger'" :disabled="busy">
        <LoaderCircle v-if="busy" class="spin" />{{ busy ? '正在执行…' : dialog.type === 'pull' ? title : `确认${title}` }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.creation-notice { width: 100%; display: flex; align-items: center; gap: 8px; text-align: left; }
.creation-notice span { flex: 1; overflow-wrap: anywhere; }
.creation-notice:hover { border-color: currentColor; }
</style>
