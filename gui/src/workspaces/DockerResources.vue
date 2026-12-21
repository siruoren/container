<script setup lang="ts">
import { computed, ref } from 'vue'
import { FileText, Inbox, Play, RotateCw, Search, Square, Trash2, X } from '@lucide/vue'
import type { DockerContainer, DockerOperation, DockerStatus } from '../dockerApi'
import { formatBytes } from '../format'
import DockerCopy from './DockerCopy.vue'

const props = defineProps<{ status: DockerStatus; disabled: boolean; composeCommand: string }>()
const emit = defineEmits<{ operation: [operation: DockerOperation, name: string] }>()
const tabs = {
  projects: { name: 'Compose 项目', fields: '项目、服务或容器', columns: ['项目', '运行容器 / 总数', '服务'] },
  containers: { name: '容器', fields: '容器、镜像、项目或端口', columns: ['名称 / 镜像', '状态', '端口'] },
  images: { name: '镜像', fields: '镜像标签或 ID', columns: ['镜像标签', '镜像 ID', '大小'] },
  volumes: { name: '存储卷', fields: '卷名称或驱动', columns: ['卷名称', '驱动'] },
  networks: { name: '网络', fields: '网络名称、ID 或驱动', columns: ['网络名称', '驱动'] },
}
type Tab = keyof typeof tabs
const tab = ref<Tab>('projects')
const query = ref('')
const project = ref('')
const filter = ref('全部')
const states: Record<string, string> = {
  running: '运行中', created: '已创建', paused: '已暂停', exited: '已退出', restarting: '重启中',
  removing: '删除中', dead: '异常', stopped: '已停止',
}
const canStart = (state: string) => ['created', 'exited', 'stopped'].includes(state)
const canStop = (state: string) => ['running', 'paused', 'restarting'].includes(state)
const shortId = (id: string) => id.replace(/^sha256:/, '').slice(0, 12)

const projects = computed(() => {
  const groups = new Map<string, DockerContainer[]>()
  for (const item of props.status.containers) {
    if (!item.project) continue
    const members = groups.get(item.project) ?? []
    members.push(item)
    groups.set(item.project, members)
  }
  return Array.from(groups, ([name, members]) => ({
    name, members,
    running: members.filter(item => item.state === 'running').length,
    services: [...new Set(members.map(item => item.service).filter(Boolean))].join('、'),
  }))
})

function select(kind: Tab, scope = '') {
  tab.value = kind
  project.value = scope
  query.value = ''
  filter.value = '全部'
}
const filtered = computed(() => query.value.trim() || project.value || filter.value !== '全部')
const listed = computed(() => {
  const kind = tab.value
  const text = query.value.trim().toLowerCase()
  const matches = (...values: (string | undefined)[]) => !text || values.some(value => value?.toLowerCase().includes(text))
  switch (kind) {
    case 'containers':
      return { kind, rows: props.status.containers.filter(item =>
        (!project.value || item.project === project.value) &&
        (filter.value === '全部' || (item.state === 'running') === (filter.value === '运行中')) &&
        matches(item.name, item.image, item.id, item.project, item.service, item.ports, item.status, item.state, states[item.state])
      ) }
    case 'images':
      return { kind, rows: props.status.images.filter(item => matches(item.id, ...item.tags)) }
    case 'volumes':
      return { kind, rows: props.status.volumes.filter(item => matches(item.name, item.driver)) }
    case 'networks':
      return { kind, rows: props.status.networks.filter(item => matches(item.id, item.name, item.driver)) }
    case 'projects':
      return { kind, rows: projects.value.filter(item => matches(item.name, item.services) || item.members.some(c => matches(c.name, c.id))) }
  }
})
</script>

<template>
  <article class="panel" aria-label="Compose 项目与共享资源">
    <div class="resource-tabs" role="group" aria-label="共享资源类型">
      <button v-for="(option, key) in tabs" :key="key" :aria-label="option.name" :aria-pressed="key === tab" @click="key !== tab && select(key)">
        {{ option.name }} <span>{{ key === 'projects' ? projects.length : status[key].length }}</span>
      </button>
    </div>
    <div v-if="tab !== 'projects' || projects.length" class="panel-head inventory-tools">
      <label class="search-field">
        <Search :size="16" /><input v-model="query" type="search" :aria-label="`搜索${tabs[tab].name}`" :placeholder="`搜索${tabs[tab].fields}`" />
      </label>
      <button v-if="project" class="link" :aria-label="`取消项目筛选 ${project}`" @click="project = ''">项目 {{ project }}<X /></button>
      <div v-if="tab === 'containers'" class="segmented" role="group" aria-label="容器状态">
        <button v-for="option in ['全部', '运行中', '未运行']" :key="option" :aria-pressed="filter === option" @click="filter = option">{{ option }}</button>
      </div>
      <small v-else>共 {{ listed.rows.length }} 项</small>
    </div>
    <div v-if="!listed.rows.length" class="empty" role="status">
      <Inbox :size="28" />
      <h3>{{ filtered ? '没有匹配的' : '暂无' }}{{ tabs[tab].name }}</h3>
      <button v-if="filtered" class="btn small" @click="select(tab)">清除筛选</button>
      <button v-else-if="tab === 'projects' && status.containers.length" class="btn small" @click="select('containers')">查看全部容器</button>
    </div>
    <div v-else class="table-scroll">
      <table :aria-label="tabs[tab].name">
        <thead><tr><th v-for="column in tabs[tab].columns" :key="column">{{ column }}</th><th>操作</th></tr></thead>
        <tbody v-if="listed.kind === 'containers'">
          <tr v-for="item in listed.rows" :key="item.id">
            <td><b>{{ item.name }}</b><small class="mono"><span v-if="item.id !== item.name" :title="item.id">{{ shortId(item.id) }} · </span>{{ item.image }}</small>
              <small v-if="item.project">{{ item.project }}<template v-if="item.service"> / {{ item.service }}</template></small>
            </td>
            <td data-label="状态">
              <div><span class="badge" :class="{ good: item.state === 'running' }">{{ states[item.state] || item.state }}</span><small>{{ item.status }}</small></div>
            </td>
            <td data-label="端口" class="mono">{{ item.ports || '—' }}</td>
            <td><div class="actions">
              <button class="btn small" :disabled="disabled" @click="emit('operation', { action: 'logs', id: item.id }, item.name)"><FileText />日志</button>
              <button v-if="canStart(item.state)" class="btn small" :disabled="disabled" @click="emit('operation', { action: 'containerStart', id: item.id }, item.name)"><Play />启动</button>
              <button v-if="canStop(item.state)" class="btn small" :disabled="disabled" @click="emit('operation', { action: 'containerStop', id: item.id }, item.name)"><Square />停止</button>
              <button v-if="item.state === 'running'" class="btn small" :disabled="disabled" @click="emit('operation', { action: 'containerRestart', id: item.id }, item.name)"><RotateCw />重启</button>
              <button v-if="canStart(item.state) || item.state === 'dead'" class="btn icon ghost destructive" :disabled="disabled" :aria-label="`删除容器 ${item.name}`" title="删除容器" @click="emit('operation', { action: 'containerDelete', id: item.id }, item.name)"><Trash2 /></button>
            </div></td>
          </tr>
        </tbody>
        <tbody v-else-if="listed.kind === 'images'">
          <tr v-for="item in listed.rows" :key="item.id">
            <td><b>{{ item.tags.join('、') || '无标签' }}</b></td>
            <td data-label="镜像 ID" class="mono" :title="item.id">{{ shortId(item.id) }}</td>
            <td data-label="大小">{{ formatBytes(item.size) }}</td>
            <td><button class="btn icon ghost destructive" :disabled="disabled" :aria-label="`删除镜像 ${item.tags[0] || shortId(item.id)}`" title="删除镜像" @click="emit('operation', { action: 'imageDelete', id: item.id }, item.tags.join('、') || item.id)"><Trash2 /></button></td>
          </tr>
        </tbody>
        <tbody v-else-if="listed.kind === 'volumes'">
          <tr v-for="item in listed.rows" :key="item.name">
            <td><b>{{ item.name }}</b></td>
            <td data-label="驱动" class="mono">{{ item.driver }}</td>
            <td><button class="btn icon ghost destructive" :disabled="disabled" :aria-label="`删除存储卷 ${item.name}`" title="删除存储卷" @click="emit('operation', { action: 'volumeDelete', id: item.name }, item.name)"><Trash2 /></button></td>
          </tr>
        </tbody>
        <tbody v-else-if="listed.kind === 'networks'">
          <tr v-for="item in listed.rows" :key="item.id">
            <td><b>{{ item.name }}</b><small v-if="item.id !== item.name" class="mono" :title="item.id">{{ shortId(item.id) }}</small></td>
            <td data-label="驱动" class="mono">{{ item.driver }}</td>
            <td><small v-if="item.name === 'default'">内置网络</small>
              <button v-else class="btn icon ghost destructive" :disabled="disabled" :aria-label="`删除网络 ${item.name}`" title="删除网络" @click="emit('operation', { action: 'networkDelete', id: item.id }, item.name)"><Trash2 /></button>
            </td>
          </tr>
        </tbody>
        <tbody v-else>
          <tr v-for="item in listed.rows" :key="item.name">
            <td><b>{{ item.name }}</b></td>
            <td data-label="运行容器 / 总数"><span class="badge" :class="{ good: item.running === item.members.length }">{{ item.running }} / {{ item.members.length }}</span></td>
            <td data-label="服务">{{ item.services || '—' }}</td>
            <td><button class="btn small" @click="select('containers', item.name)">查看容器</button></td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-if="tab === 'projects' && composeCommand" class="panel-body compose">
      <p>在 Mac 终端进入包含 compose.yaml 的目录，启动后这里会按项目名自动归组。</p>
      <DockerCopy label="启动 Compose 项目" :text="composeCommand" />
    </div>
  </article>
</template>

<style scoped>
.resource-tabs { display: flex; flex-wrap: wrap; gap: 4px; padding: 9px 12px; border-bottom: 1px solid var(--line); }
.resource-tabs button { display: inline-flex; gap: 8px; align-items: center; padding: 8px 11px; font-size: 13px; border-radius: 8px; color: var(--muted); }
.resource-tabs button:hover { background: var(--soft); }
.resource-tabs [aria-pressed='true'] { color: var(--accent); background: var(--accent-soft); font-weight: 600; }
.resource-tabs span { font: 12px var(--mono); }
.compose { border-top: 1px solid var(--line); font-size: 13px; }
.compose p { margin-bottom: 6px; color: var(--muted); }
.inventory-tools .link { overflow-wrap: anywhere; }
.empty { border-top: 1px solid var(--line); }
td { overflow-wrap: anywhere; }
td small { display: block; margin-top: 3px; }
@container main (width > 780px) {
  td:first-child { width: 36%; }
  th:last-child, td:last-child { width: 1%; text-align: right; white-space: nowrap; }
}
@container main (max-width: 780px) {
  table, tbody { display: block; }
  thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  tr { display: grid; gap: 10px; grid-template-columns: minmax(0, 1fr); padding: 16px; border-top: 1px solid var(--line); }
  td { min-width: 0; padding: 0; border: 0; }
  td[data-label] { display: grid; grid-template-columns: 80px minmax(0, 1fr); gap: 8px; justify-items: start; align-items: center; }
  td[data-label]::before { content: attr(data-label); color: var(--muted); font: 12px system-ui; }
  .actions { flex-wrap: wrap; }
}
</style>
