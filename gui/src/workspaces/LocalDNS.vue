<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Globe, Plus, RotateCw, Trash2 } from '@lucide/vue'
import { fetchDNS, request } from '../api'
import Modal from '../Modal.vue'
import RequestState from './RequestState.vue'
import { useResource } from './useResource'

interface Settings {
  domains: { name: string; managed: boolean }[]
  defaultDomain: string | null
  activeDomain: string | null
  readOnly?: string
}
const titles = {
  create: '添加本地 DNS 域名', delete: '删除本地 DNS 域名',
  setDefault: '设置默认 DNS 域', clearDefault: '清除默认 DNS 域',
}
type Action = keyof typeof titles
const props = defineProps<{ refreshKey: number }>()
const settings = useResource<Settings>(async () => {
  // Older bridges expose only /api/dns. Keep that list available read-only.
  const data = await request<Settings>('/api/dns/settings').catch(() => null)
  if (Array.isArray(data?.domains) && data && 'defaultDomain' in data && 'activeDomain' in data) return data
  const names = (await fetchDNS()).filter((name): name is string => typeof name === 'string')
  return {
    domains: names.map(name => ({ name, managed: false })), defaultDomain: null, activeDomain: null,
    readOnly: '当前控制台只能列出域名，无法读取 DNS 设置。',
  }
}, () => props.refreshKey)

const action = ref<Action>()
const domain = ref('')
const addingMachine = ref(false)
const machineDomain = computed(() => settings.data?.domains.find(row => row.name === 'machine'))
const previous = ref<string | null>(null)
const confirmed = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const admin = computed(() => action.value === 'create' || action.value === 'delete')
const disabled = computed(() => busy.value || settings.pending || !settings.data || !!settings.data.readOnly)
const validation = computed(() => {
  if (action.value !== 'create') return ''
  const name = domain.value
  if (addingMachine.value) return machineDomain.value ? '此域名已添加。' : ''
  if (name.length > 238 || !(name === 'test' || name.endsWith('.test')) ||
      name.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    return '请输入 test 或其子域名，例如 dev.test。每段限 1 至 63 个小写字母、数字或中间的短横线。'
  }
  if (settings.data?.domains.some(row => row.name === name)) return '此域名已添加。'
  return ''
})
watch(domain, () => { confirmed.value = false; error.value = '' })

function open(next: Action, name: string) {
  if (disabled.value) return
  addingMachine.value = next === 'create' && name === 'machine'
  previous.value = settings.data?.defaultDomain ?? null
  action.value = next
  domain.value = name
  confirmed.value = false
  error.value = notice.value = ''
}

async function submit() {
  if (!action.value || disabled.value || !confirmed.value || validation.value) return
  const operation = action.value
  busy.value = true
  error.value = ''
  try {
    const result = await request<{ ok: true }>('/api/dns/action', {
      method: 'POST',
      body: JSON.stringify({ action: operation, domain: domain.value, confirmed: true,
        ...(operation === 'setDefault' ? { previous: previous.value } : {}),
      }),
    })
    if (result?.ok !== true) throw new Error('未收到 DNS 操作结果，请刷新后核对。')
    notice.value = operation === 'create' && domain.value === 'machine' ? '虚拟机域名已启用，可以用「虚拟机名.machine」访问运行中的虚拟机。'
      : operation === 'create' ? `已添加 ${domain.value}。接下来可将它设为默认域。`
      : operation === 'delete' ? `已删除 ${domain.value} 的本机解析规则。`
      : '已保存默认域设置。请在方便时重启容器服务，重启会中断正在运行的容器。'
    action.value = undefined
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    confirmed.value = false
    await settings.refresh()
    busy.value = false
  }
}
</script>

<template>
  <article class="panel dns" :aria-busy="settings.pending">
    <header class="panel-head">
      <div class="rw-heading"><Globe :size="18" /><h3>本地 DNS 域名</h3><span v-if="settings.data" class="badge">{{ settings.data.domains.length }}</span></div>
      <button class="btn primary" :disabled="disabled" @click="open('create', 'test')"><Plus :size="16" />添加域名</button>
    </header>
    <div class="panel-body intro">
      <p>添加 <code>test</code> 并设为默认域，重启容器服务后，就能在这台 Mac 上用 <code>http://web.test:8080</code> 访问新建的 <code>web</code> 容器（服务需监听 8080 端口）。</p>
      <p class="rw-sub">添加或删除域名需要管理员授权，影响这台 Mac 上所有应用对该后缀的查询。其他设备不会获得解析规则，也不会自动开放端口。</p>
    </div>
    <RequestState :request="settings">
      <div v-if="settings.data" class="panel-body details">
        <p v-if="notice" role="status" class="notice">{{ notice }}</p>
        <div v-if="settings.data.readOnly" class="line notice">
          <span>{{ settings.data.readOnly }}</span>
          <button class="btn small" :disabled="settings.pending" @click="settings.refresh()"><RotateCw :size="14" />重试</button>
        </div>
        <div v-else class="defaults">
          <div class="line">
            <dl class="rw-properties">
              <div><dt>已保存的默认域</dt><dd>{{ settings.data.defaultDomain ?? '未设置' }}</dd></div>
              <div><dt>服务当前使用</dt><dd>{{ settings.data.activeDomain ?? '未设置' }}</dd></div>
            </dl>
            <button v-if="settings.data.defaultDomain" class="btn small" :disabled="disabled" @click="open('clearDefault', settings.data.defaultDomain)">清除默认域</button>
          </div>
          <p class="rw-sub">默认域在容器服务重启后生效。已有容器保留原名称，使用新域名需重新创建。</p>
        </div>
        <div class="line vm-domain">
          <div>
            <h3>Linux 虚拟机</h3>
            <p class="rw-sub">使用 <code>虚拟机名.machine</code> 访问运行中的机器。无需设置容器默认域或重启服务。</p>
          </div>
          <span v-if="machineDomain" class="badge" :class="{ good: machineDomain.managed }">{{ machineDomain.managed ? '已启用' : '已有自定义规则' }}</span>
          <button v-else class="btn small" :disabled="disabled" @click="open('create', 'machine')">启用虚拟机域名</button>
        </div>
        <p v-if="!settings.data.domains.length" class="empty-state">尚未配置本地域名</p>
        <ul v-else aria-label="本地 DNS 域名">
          <li v-for="row in settings.data.domains" :key="row.name" class="line">
            <div class="actions">
              <code>{{ row.name }}</code>
              <span v-if="row.name === settings.data.defaultDomain" class="badge good">默认域</span>
              <span v-if="row.name === settings.data.activeDomain" class="badge">当前生效</span>
            </div>
            <div v-if="row.managed && !settings.data.readOnly" class="actions">
              <button v-if="row.name !== 'machine' && row.name !== settings.data.defaultDomain" class="btn small" :disabled="disabled" @click="open('setDefault', row.name)">设为默认</button>
              <button v-if="row.name !== settings.data.defaultDomain && row.name !== settings.data.activeDomain" class="btn icon ghost destructive" title="删除域名" :aria-label="`删除域名 ${row.name}`" :disabled="disabled" @click="open('delete', row.name)"><Trash2 :size="15" /></button>
              <span v-else class="rw-sub">更换或清除默认域并重启服务后可删除</span>
            </div>
            <span v-else class="badge">只读</span>
          </li>
        </ul>
        <p v-if="settings.data.domains.some(row => !row.managed) && !settings.data.readOnly" class="rw-sub">仅管理 machine、test 及 test 子域的常规配置。其他域名、localhost 映射和自定义解析规则均为只读。</p>
      </div>
    </RequestState>
  </article>

  <Modal v-if="action" :title="titles[action]" :busy="busy" @close="action = undefined">
    <div class="dialog-form dns-dialog">
      <template v-if="addingMachine">
        <p>将这台 Mac 上所有应用对 <code>*.machine</code> 的查询交给本机容器服务。其他设备的 DNS 设置不会改变。</p>
        <p class="dialog-hint">虚拟机使用自己的服务端口。启用后，可按虚拟机名称访问，例如 <code>http://dev.machine:8080</code>。</p>
      </template>
      <template v-else-if="action === 'create'">
        <label class="dialog-field">域名<input v-model="domain" autofocus autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="test" :disabled="busy" :aria-invalid="!!validation" /></label>
        <p class="dialog-hint">建议使用 test，也可使用 dev.test 等子域。公共域名和 .local 不可用。</p>
        <p v-if="validation" class="notice error" role="alert">{{ validation }}</p>
        <p v-else>这台 Mac 的所有应用将通过容器服务查询 <code>*.{{ domain }}</code>。添加后还需为容器设置默认域。</p>
      </template>
      <p v-else-if="action === 'delete'">删除本机对 <code>*.{{ domain }}</code> 的解析规则后，依赖这些名称的应用可能无法访问{{ domain === 'machine' ? '虚拟机' : '容器' }}。运行状态与磁盘数据会保留。</p>
      <p v-else-if="action === 'setDefault'">将当前用户的默认域从 <strong>{{ previous ?? '未设置' }}</strong> 改为 <strong>{{ domain }}</strong>。新建的 <code>web</code> 容器将使用 <code>web.{{ domain }}</code>。</p>
      <p v-else>清除当前用户保存的默认域 <strong>{{ domain }}</strong>，恢复安装时的默认设置。保留 Mac 上的解析规则。</p>
      <p v-if="admin" class="notice">确认后，macOS 会请求一次管理员授权。请在系统窗口中授权，控制台不会接收或保存密码。</p>
      <p v-else class="notice">只修改当前用户 config.toml 中的 [dns] 设置。请自行安排重启容器服务，重启会中断正在运行的容器。已有容器不会自动改名。</p>
      <label class="dialog-check"><input v-model="confirmed" type="checkbox" :disabled="busy || !!validation" />我确认{{ titles[action] }}</label>
      <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    </div>
    <template #footer>
      <button class="btn" :disabled="busy" @click="action = undefined">取消</button>
      <button class="btn" :class="action === 'delete' ? 'danger' : 'primary'" :disabled="disabled || !confirmed || !!validation" @click="submit">{{ busy ? '正在处理…' : admin ? '确认并授权' : '确认保存' }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.dns, .dns-dialog { overflow-wrap: anywhere; line-height: 1.65; }
.dns p, .dns-dialog p { margin: 0; }
.dns .intro, .dns .details { padding-top: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
.defaults { display: grid; gap: 6px; padding: 14px; border-radius: 10px; background: var(--soft); }
.defaults dl { flex: 1 1 300px; }
.vm-domain { padding-block: 8px; }
.vm-domain > div { flex: 1 1 260px; }
.line { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; }
.line > * { min-width: 0; }
.dns ul { margin: 0; padding: 0; list-style: none; }
.dns li { border-top: 1px solid var(--line); padding: 12px 0; }
.dns li:last-child { padding-bottom: 0; }
.empty-state { text-align: center; color: var(--muted); padding: 14px 0; }
</style>
