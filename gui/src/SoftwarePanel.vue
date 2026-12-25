<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  Boxes, CircleAlert, CircleCheck, CircleDashed, Cpu, Globe, Layers, Package,
  Plug, PanelsTopLeft, Plus, Power, Trash2, X,
} from '@lucide/vue'
import { fetchAutostart, fetchSoftware, saveRegistryMirrors, setAutostart, uninstallApp,
  type AutostartStatus, type SoftwareItem } from './api'
import Modal from './Modal.vue'

defineEmits<{ (event: 'navigate', view: string): void }>()

const items = ref<SoftwareItem[]>([])
const mirrors = ref<string[]>([])
const loaded = ref(false)
const autostart = ref<AutostartStatus | null>(null)
const toggling = ref(false)

const confirming = ref(false)
const removeConfig = ref(true)
const removeData = ref(true)
const uninstalling = ref(false)
const uninstallSteps = ref<string[]>([])
const uninstallDone = ref(false)

const icons: Record<string, typeof Package> = {
  container: Package,
  kernel: Cpu,
  docker: PanelsTopLeft,
  compose: Layers,
  buildx: Layers,
  plugins: Plug,
  mirror: Globe,
  'cluster-shim': Boxes,
}

const statusText: Record<SoftwareItem['status'], string> = {
  ok: '已安装',
  missing: '未安装',
  unknown: '未配置',
}

const KNOWN_MIRRORS = [
  'docker.1ms.run',
  'proxy.1panel.live',
  'docker.1panel.live',
  'dockerhub.azk8s.cn',
  'hub-mirror.c.163.com',
]

const editing = ref(false)
const draft = ref('')
const saving = ref(false)
const failure = ref('')

const mirrorItem = computed(() => items.value.find(item => item.id === 'mirror'))

async function load() {
  try {
    const data = await fetchSoftware()
    items.value = data.items
    mirrors.value = data.mirrors
  } catch {
    items.value = []
  } finally {
    loaded.value = true
  }
  try {
    autostart.value = await fetchAutostart()
  } catch {
    autostart.value = null
  }
}

async function toggleAutostart() {
  if (!autostart.value || toggling.value) return
  toggling.value = true
  try {
    autostart.value = await setAutostart(!autostart.value.enabled)
  } finally {
    toggling.value = false
  }
}

async function runUninstall() {
  if (uninstalling.value) return
  uninstalling.value = true
  uninstallSteps.value = []
  try {
    const result = await uninstallApp({ removeConfig: removeConfig.value, removeData: removeData.value })
    uninstallSteps.value = result.steps
    uninstallDone.value = true
    if (result.ok) await load()
  } catch (error) {
    uninstallSteps.value = [error instanceof Error ? error.message : String(error)]
    uninstallDone.value = true
  } finally {
    uninstalling.value = false
  }
}

function openEditor() {
  draft.value = mirrors.value.join('\n')
  failure.value = ''
  editing.value = true
}

function addKnown(mirror: string) {
  const current = draft.value.split('\n').map(line => line.trim()).filter(Boolean)
  if (!current.includes(mirror)) current.push(mirror)
  draft.value = current.join('\n')
}

async function save() {
  const parsed = draft.value.split('\n').map(line => line.trim().replace(/^https?:\/\//, '').replace(/\/$/, ''))
    .filter(Boolean)
  saving.value = true
  failure.value = ''
  try {
    const data = await saveRegistryMirrors(parsed)
    items.value = data.items
    mirrors.value = data.mirrors
    editing.value = false
  } catch (error) {
    failure.value = error instanceof Error ? error.message : String(error)
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <section class="panel software" aria-label="软件">
    <p v-if="loaded && !items.length" class="software-empty">暂未检测到软件组件，请先运行离线包安装脚本。</p>
    <div v-else class="software-grid">
      <article v-if="autostart" class="software-card" :class="autostart.enabled ? 'ok' : 'unknown'">
        <header class="software-head">
          <span class="software-icon" aria-hidden="true"><Power :size="22" /></span>
          <h3>开机自启动</h3>
          <span class="software-status" :class="autostart.enabled ? 'ok' : 'unknown'">
            <CircleCheck v-if="autostart.enabled" :size="14" />
            <CircleDashed v-else :size="14" />
            {{ autostart.enabled ? '已开启' : '未开启' }}
          </span>
        </header>
        <p class="software-detail">{{ autostart.detail }}</p>
        <footer class="software-actions">
          <button
            class="btn"
            :class="{ primary: !autostart.enabled }"
            type="button"
            :disabled="toggling || (!autostart.enabled && !autostart.canEnable)"
            @click="toggleAutostart"
          >
            {{ toggling ? '正在切换…' : autostart.enabled ? '关闭自启动' : '开启自启动' }}
          </button>
        </footer>
      </article>
      <article
        v-for="item in items"
        :key="item.id"
        class="software-card"
        :class="[item.status, { clickable: item.view }]"
        :tabindex="item.view ? 0 : undefined"
        :role="item.view ? 'button' : undefined"
        @click="item.view && $emit('navigate', item.view)"
        @keydown.enter="item.view && $emit('navigate', item.view)"
      >
        <header class="software-head">
          <span class="software-icon" aria-hidden="true">
            <component :is="icons[item.id] ?? Package" :size="22" />
          </span>
          <h3>{{ item.name }}</h3>
          <span class="software-status" :class="item.status">
            <CircleCheck v-if="item.status === 'ok'" :size="14" />
            <CircleAlert v-else-if="item.status === 'missing'" :size="14" />
            <CircleDashed v-else :size="14" />
            {{ statusText[item.status] }}
          </span>
        </header>
        <p class="software-detail">{{ item.detail }}</p>
        <footer v-if="item.view || item.id === 'mirror'" class="software-actions">
          <button v-if="item.view" class="software-open" type="button" @click.stop="$emit('navigate', item.view)">打开相关页面 →</button>
          <button v-if="item.id === 'mirror'" class="software-open" type="button" @click.stop="openEditor">配置镜像加速</button>
        </footer>
      </article>
    </div>

    <Modal :title="'镜像加速配置'" :busy="saving" @close="editing = false">
      <div class="stack">
        <p class="mirror-hint">拉取 Docker Hub 镜像时自动探测下列地址并使用第一个可连通的；全部不可达时直连 Docker Hub。每行一个域名。</p>
        <textarea v-model="draft" class="mirror-editor" rows="6" spellcheck="false" aria-label="镜像加速地址列表" />
        <div class="mirror-chips" role="group" aria-label="常用镜像加速站">
          <button
            v-for="mirror in KNOWN_MIRRORS"
            :key="mirror"
            class="mirror-chip"
            type="button"
            @click="addKnown(mirror)"
          ><Plus :size="13" />{{ mirror }}</button>
        </div>
        <p v-if="failure" class="mirror-failure" role="alert">{{ failure }}</p>
        <div class="mirror-buttons">
          <button class="btn" type="button" :disabled="saving" @click="editing = false">取消</button>
          <button class="btn primary" type="button" :disabled="saving" @click="save">{{ saving ? '正在保存…' : '保存' }}</button>
        </div>
      </div>
    </Modal>
    <div class="uninstall-zone">
      <button class="btn danger" type="button" @click="confirming = true; uninstallDone = false; uninstallSteps = []">
        <Trash2 :size="15" />一键卸载
      </button>
      <span class="uninstall-hint">移除程序、开机自启动，并可选清理配置与镜像缓存</span>
    </div>

    <Modal title="一键卸载 container" :busy="uninstalling" @close="!uninstalling && (confirming = false)">
      <div class="stack">
        <template v-if="!uninstallDone">
          <p class="uninstall-hint">将执行以下操作：</p>
          <ul class="uninstall-list">
            <li>停止 container 服务并移除开机自启动</li>
            <li>弹出管理员密码授权，移除 /usr/local 中的程序文件与插件</li>
            <li>移除 Web 控制台与 Docker 工具链（含内置 Node 运行时）</li>
          </ul>
          <label class="uninstall-option">
            <input v-model="removeConfig" type="checkbox" :disabled="uninstalling" />
            删除配置文件（~/.config/container，含镜像加速设置）
          </label>
          <label class="uninstall-option">
            <input v-model="removeData" type="checkbox" :disabled="uninstalling" />
            删除容器、镜像与内核缓存（不可恢复）
          </label>
          <p class="uninstall-hint">卸载过程中请勿关闭本页面；macOS 会弹出管理员密码输入框。</p>
          <div class="mirror-buttons">
            <button class="btn" type="button" :disabled="uninstalling" @click="confirming = false">取消</button>
            <button class="btn danger" type="button" :disabled="uninstalling" @click="runUninstall">
              {{ uninstalling ? '正在卸载…' : '确认卸载' }}
            </button>
          </div>
        </template>
        <template v-else>
          <ul class="uninstall-list">
            <li v-for="step in uninstallSteps" :key="step">{{ step }}</li>
          </ul>
          <div class="mirror-buttons">
            <button class="btn primary" type="button" @click="confirming = false">完成</button>
          </div>
        </template>
      </div>
    </Modal>
  </section>
</template>

<style scoped>
.software {
  padding: 18px;
}

.software-empty {
  margin: 0;
  color: var(--muted, #6b7280);
}

.software-grid {
  display: grid;
  gap: 14px;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
}

.software-card {
  border: 1px solid var(--border, #e5e7eb);
  border-radius: 12px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.software-card.clickable {
  cursor: pointer;
  transition: border-color 0.15s ease, transform 0.15s ease;
}

.software-card.clickable:hover,
.software-card.clickable:focus-visible {
  border-color: var(--accent, #2563eb);
  transform: translateY(-1px);
}

.software-head {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.software-head h3 {
  margin: 0;
  font-size: 14px;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.software-icon {
  display: inline-flex;
  color: var(--accent, #2563eb);
}

.software-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  white-space: nowrap;
}

.software-status.ok {
  color: #16a34a;
}

.software-status.missing {
  color: #dc2626;
}

.software-status.unknown {
  color: #d97706;
}

.software-actions {
  display: flex;
  gap: 10px;
}

.software-detail {
  margin: 0;
  font-size: 12px;
  color: var(--muted, #6b7280);
  word-break: break-all;
}

.software-open {
  font-size: 12px;
  color: var(--accent, #2563eb);
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
}

.mirror-hint {
  margin: 0;
  font-size: 13px;
  color: var(--muted, #6b7280);
}

.mirror-editor {
  width: 100%;
  resize: vertical;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 13px;
}

.mirror-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.mirror-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--border, #e5e7eb);
  background: none;
  cursor: pointer;
}

.mirror-chip:hover {
  border-color: var(--accent, #2563eb);
}

.mirror-failure {
  margin: 0;
  font-size: 13px;
  color: #dc2626;
}

.mirror-buttons {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

.uninstall-zone {
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px solid var(--border, #e5e7eb);
  display: flex;
  align-items: center;
  gap: 12px;
}

.uninstall-hint {
  margin: 0;
  font-size: 12px;
  color: var(--muted, #6b7280);
}

.uninstall-list {
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.uninstall-option {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}

.btn.danger {
  color: #dc2626;
  border-color: #dc2626;
}

.btn.danger:hover {
  background: rgba(220, 38, 38, 0.08);
}
</style>
