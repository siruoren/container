<script setup lang="ts">
import { computed, ref } from 'vue'
import { Cpu, Download, Monitor, Settings2, Terminal, Usb } from '@lucide/vue'
import { performOperation } from '../api'
import { formatBytes } from '../format'
import type { SystemOverview } from '../types'
import RequestState from './RequestState.vue'
import { useResource, type WorkspaceEvents } from './useResource'

const props = defineProps<{ view: 'commands' | 'devices'; overview: SystemOverview; refreshKey: number }>()
const emit = defineEmits<WorkspaceEvents>()
const tab = ref<'version' | 'propertyList'>('version')
const command = computed(() => props.view === 'devices' ? 'hypervisor' : tab.value)
const output = useResource(async () => {
  const { result } = await performOperation(command.value, {})
  return typeof result === 'string' ? result.trim() : ''
}, () => props.refreshKey)

function selectTab(next: typeof tab.value) {
  if (next === tab.value) return
  tab.value = next
  output.clear()
  output.refresh()
}

// version 白名单命令返回 CLI 表格，格式未知时保留原始输出。
const versions = computed(() => {
  if (command.value !== 'version' || !output.data) return []
  const [header, ...lines] = output.data.split(/\r?\n/)
  if (!/^COMPONENT\s+VERSION\s+BUILD\s+COMMIT\s*$/.test(header)) return []
  const rows = lines.map(line => line.trim().split(/\s+/))
  return rows.every(row => row.length === 4) ? rows : []
})

const hardware = computed(() => {
  const fields = new Map<string, string>()
  if (command.value === 'hypervisor') {
    for (const line of output.data?.split('\n') ?? []) {
      const [name, value] = line.split(/:\s*/, 2)
      if (value) fields.set(name.trim(), value.trim())
    }
  }
  const architecture = fields.get('hw.machine') || props.overview.host?.architecture
  const guest = /^(arm64|aarch64)$/i.test(architecture ?? '') ? 'linux/arm64' : /^(x86_64|amd64)$/i.test(architecture ?? '') ? 'linux/amd64 · bzImage' : '—'
  return {
    architecture,
    guest,
    cores: fields.get('hw.logicalcpu') || props.overview.host?.cpus,
    memory: formatBytes(Number(fields.get('hw.memsize'))),
    support: fields.get('kern.hv_support'),
  }
})
</script>

<template>
  <template v-if="view === 'commands'">
    <article class="panel">
      <header class="panel-head">
        <div class="rw-heading"><Monitor :size="18" /><h3>宿主环境</h3></div>
        <button class="btn small" @click="emit('operation', 'kernelInstall')"><Download :size="15" />安装推荐内核</button>
      </header>
      <dl class="panel-body rw-properties">
        <div><dt>操作系统</dt><dd>{{ overview.host?.operatingSystem ?? '—' }}</dd></div>
        <div><dt>架构</dt><dd>{{ overview.host?.architecture ?? '—' }}</dd></div>
        <div><dt>逻辑核心</dt><dd>{{ overview.host?.cpus ?? '—' }}</dd></div>
      </dl>
    </article>
    <article class="panel" :aria-busy="output.pending">
      <header class="panel-head">
        <div class="actions" role="group" aria-label="运行时查询">
          <button class="btn small" :aria-pressed="tab === 'version'" @click="selectTab('version')"><Terminal :size="15" />组件版本</button>
          <button class="btn small" :aria-pressed="tab === 'propertyList'" @click="selectTab('propertyList')"><Settings2 :size="15" />系统属性</button>
        </div>
        <code class="muted">container system {{ tab === 'version' ? 'version' : 'property list' }}</code>
      </header>
      <RequestState :request="output">
        <div v-if="versions.length" class="table-scroll">
          <table class="rw-table" aria-label="运行时版本">
            <thead><tr><th>组件</th><th>版本</th><th>构建类型</th><th>提交</th></tr></thead>
            <tbody>
              <tr v-for="row in versions" :key="row[0]">
                <td class="rw-id">{{ row[0] }}</td><td data-label="版本">{{ row[1] }}</td>
                <td data-label="构建类型">{{ row[2] }}</td><td data-label="提交" class="mono">{{ row[3] }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <pre v-else-if="output.data" class="panel-body" tabindex="0">{{ output.data }}</pre>
        <div v-else class="empty">命令未返回内容</div>
      </RequestState>
    </article>
  </template>

  <template v-else>
    <article class="panel" :aria-busy="output.pending">
      <header class="panel-head">
        <div class="rw-heading"><Cpu :size="18" /><h3>硬件虚拟化</h3></div>
        <span v-if="hardware.support" class="badge" :class="{ good: hardware.support === '1' }">
          {{ hardware.support === '1' ? '支持虚拟化' : hardware.support === '0' ? '不支持虚拟化' : '未知' }}
        </span>
      </header>
      <dl class="panel-body rw-properties">
        <div><dt>宿主架构</dt><dd>{{ hardware.architecture ?? '—' }}</dd></div>
        <div><dt>逻辑核心</dt><dd>{{ hardware.cores ?? '—' }}</dd></div>
        <div><dt>物理内存</dt><dd>{{ hardware.memory }}</dd></div>
        <div><dt>推荐来宾</dt><dd>{{ hardware.guest }}</dd></div>
      </dl>
      <RequestState :request="output">
        <details v-if="output.data" class="panel-body">
          <summary>查看 sysctl 探测结果</summary><pre>{{ output.data }}</pre>
        </details>
        <div v-else class="empty">未获取到硬件信息</div>
      </RequestState>
    </article>
    <article class="panel">
      <header class="panel-head"><div class="rw-heading"><Usb :size="18" /><h3>设备支持</h3></div></header>
      <dl class="panel-body capabilities">
        <div><dt>VirtIO-fs 文件共享</dt><dd>通过目录挂载让容器访问主机文件。</dd></div>
        <div><dt>USB 直通</dt><dd>当前运行时未提供通用 USB 直通接口。</dd></div>
      </dl>
    </article>
  </template>
</template>

<style scoped>
.btn[aria-pressed="true"] { color: var(--accent); background: var(--accent-soft); border-color: transparent; }
code { font-size: 12px; overflow-wrap: anywhere; }
pre { margin: 0; font: 12px/1.8 var(--mono); max-height: 48vh; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
details { border-top: 1px solid var(--line); }
summary { cursor: pointer; color: var(--accent); font-size: 13px; }
details pre { margin-top: 12px; }
.capabilities { display: grid; gap: 16px; margin: 0; }
.capabilities div { display: flex; flex-wrap: wrap; gap: 6px; }
.capabilities dt { flex: 0 1 165px; font-weight: 500; }
.capabilities dd { margin: 0; color: var(--muted); }
</style>
