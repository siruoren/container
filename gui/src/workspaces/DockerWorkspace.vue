<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { CheckCircle2, LoaderCircle, Plug, RefreshCw, SquareTerminal, Unplug } from '@lucide/vue'
import { fetchDocker, performDockerOperation, type DockerOperation } from '../dockerApi'
import Modal from '../Modal.vue'
import DockerCopy from './DockerCopy.vue'
import DockerResources from './DockerResources.vue'
import RequestState from './RequestState.vue'
import { useResource } from './useResource'

const props = defineProps<{ refreshKey: number }>()
const emit = defineEmits<{ changed: [] }>()
const docker = useResource(fetchDocker, () => props.refreshKey)
const status = computed(() => docker.data)
const versions = computed(() => ({
  'Docker CLI': status.value?.client,
  Compose: status.value?.compose,
  Buildx: status.value?.buildx,
  'Docker API': status.value?.api,
}))
// 命令始终显式指定本机 Apple container 上下文。
const cli = computed(() => status.value?.context === 'container-intel' ? 'docker --context container-intel' : '')
const composeCommand = computed(() => cli.value ? `${cli.value} compose up -d` : '')
const showCommands = ref(false)
const actions = {
  start: ['连接 Docker API', '允许官方 Docker CLI 和 Compose 通过本机 API 管理 Apple container 资源。Docker 默认上下文保持不变。'],
  stop: ['断开 Docker API', '使用此上下文的 Docker CLI 和 Compose 将无法访问本机 API。正在运行的容器和服务会继续运行。'],
  containerStart: ['启动容器', '将使用此容器现有的配置启动。'],
  containerStop: ['停止容器', '此容器提供的服务将中断。'],
  containerRestart: ['重启容器', '此容器提供的服务将短暂中断。'],
  containerDelete: ['删除容器', '容器可写层中的数据将永久删除。'],
  imageDelete: ['删除镜像', '按镜像 ID 删除本地镜像。仍被容器引用或有多个标签时，删除可能失败。'],
  volumeDelete: ['删除存储卷', '卷中的数据将永久删除，无法撤销。'],
  networkDelete: ['删除网络', '删除前请先断开所有连接到该网络的容器。'],
  logs: ['容器日志', ''],
}
const selected = shallowRef<{ operation: DockerOperation; name: string }>()
const logs = useResource(async () => {
  const operation = selected.value?.operation
  if (operation?.action === 'logs') return (await performDockerOperation(operation)).result
})
const busy = ref(false)
const blocked = computed(() => busy.value || (docker.pending && !status.value))
const failure = ref('')
const notice = ref('')
let noticeTimer: number
let pollTimer: number
function poll() {
  if (!document.hidden && !docker.pending && !busy.value && !selected.value && !showCommands.value) void docker.refresh()
}
onMounted(() => {
  pollTimer = window.setInterval(poll, 10_000)
  document.addEventListener('visibilitychange', poll)
})
onUnmounted(() => {
  window.clearTimeout(noticeTimer)
  window.clearInterval(pollTimer)
  document.removeEventListener('visibilitychange', poll)
})

function open(operation: DockerOperation, name: string) {
  if (blocked.value || selected.value) return
  failure.value = ''
  notice.value = ''
  selected.value = { operation, name }
  if (operation.action === 'logs') logs.refresh()
}

function close() {
  selected.value = undefined
  logs.clear()
  // 写入失败时操作可能已部分完成，退出弹窗后重新读取状态。
  if (failure.value) docker.refresh()
}

async function submit() {
  const target = selected.value
  if (!target || target.operation.action === 'logs' || busy.value) return
  busy.value = true
  failure.value = ''
  try {
    await performDockerOperation(target.operation)
    close()
    notice.value = `${actions[target.operation.action][0]}成功 · ${target.name}`
    window.clearTimeout(noticeTimer)
    noticeTimer = window.setTimeout(() => { notice.value = '' }, 3500)
    docker.refresh()
    if ('id' in target.operation) emit('changed')
  } catch (error) {
    failure.value = error instanceof Error ? error.message : String(error)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="stack docker-workspace" :aria-busy="docker.pending || busy">
    <article class="panel">
      <header class="panel-head">
        <div class="actions">
          <h2>Docker CLI 与 Compose</h2>
          <span v-if="status" class="badge" :class="{ good: status.running }"><i class="status-dot"></i>{{ status.running ? 'API 已连接' : 'API 未连接' }}</span>
        </div>
        <div class="actions">
          <button class="btn icon" aria-label="刷新 Docker 状态" title="刷新 Docker 状态" :disabled="blocked" @click="docker.refresh()"><RefreshCw :class="{ spin: docker.pending }" /></button>
          <button v-if="cli" class="btn" aria-haspopup="dialog" @click="showCommands = true"><SquareTerminal />命令示例</button>
          <button v-if="status" class="btn" :class="{ primary: !status.running }" :disabled="blocked" aria-haspopup="dialog"
            @click="open({ action: status.running ? 'stop' : 'start' }, status.context)">
            <Unplug v-if="status.running" /><Plug v-else />{{ actions[status.running ? 'stop' : 'start'][0] }}
          </button>
        </div>
      </header>
      <RequestState :request="docker">
        <div v-if="status" class="panel-body docker-connection">
          <p>官方 Docker 客户端和 Compose 通过本机 API 访问 <strong>{{ status.runtime }}</strong>，与「资源管理」共用容器、镜像、存储卷和网络。</p>
          <p v-if="status.reason" class="notice error" role="alert">{{ status.reason }}</p>
          <details>
            <summary>连接详情与版本</summary>
            <dl>
              <div v-for="(version, label) in versions" :key="label">
                <dt>{{ label }}</dt><dd class="mono">{{ version || '—' }}</dd>
              </div>
            </dl>
            <div class="connection-info">
              <DockerCopy label="Context" :text="status.context" />
              <DockerCopy label="API Socket" :text="status.socket" />
            </div>
          </details>
        </div>
      </RequestState>
    </article>
    <DockerResources v-if="status?.running" :status="status" :disabled="blocked" :compose-command="composeCommand" @operation="open" />
    <p v-else-if="status && !status.reason" class="notice">连接 Docker API 后即可查看 Compose 项目。断开连接不影响正在运行的容器。</p>
    <div v-if="notice" role="status" class="toast"><CheckCircle2 :size="17" />{{ notice }}</div>
  </section>

  <Modal v-if="showCommands && cli" title="Docker 命令示例" wide @keydown.stop @close="showCommands = false">
    <div class="dialog-form">
      <p>连接 Docker API 后，在 Mac 终端进入包含 compose.yaml 的项目目录。以下命令保留默认上下文。</p>
      <DockerCopy label="启动 Compose 项目" :text="composeCommand" />
      <DockerCopy label="查看项目状态" :text="`${cli} compose ps`" />
      <p>在任意目录中查看本机资源和客户端信息。</p>
      <DockerCopy label="列出 Compose 项目" :text="`${cli} compose ls --all`" />
      <DockerCopy label="列出全部容器" :text="`${cli} ps -a`" />
      <DockerCopy label="查看版本" :text="`${cli} version`" />
      <DockerCopy label="查看构建器" :text="`${cli} buildx ls`" />
    </div>
  </Modal>
  <Modal v-if="selected" :title="actions[selected.operation.action][0]" :busy="busy" :wide="selected.operation.action === 'logs'" @keydown.stop @close="close">
    <div class="dialog-form">
      <div>
        <strong>{{ selected.name }}</strong>
        <p v-if="'id' in selected.operation && selected.operation.id !== selected.name" class="mono muted">{{ selected.operation.id }}</p>
      </div>
      <RequestState v-if="selected.operation.action === 'logs'" :request="logs">
        <pre v-if="logs.data" class="logs">{{ logs.data }}</pre>
        <p v-else class="muted">暂无日志</p>
      </RequestState>
      <template v-else>
        <p>{{ actions[selected.operation.action][1] }}</p>
        <p v-if="failure" class="notice error" role="alert">{{ failure }}</p>
      </template>
    </div>
    <template #footer>
      <button v-if="selected.operation.action === 'logs'" class="btn" :disabled="logs.pending" @click="logs.refresh()"><RefreshCw :class="{ spin: logs.pending }" />刷新日志</button>
      <template v-else>
        <button class="btn" :disabled="busy" @click="close">取消</button>
        <button class="btn" :class="selected.operation.action.endsWith('Delete') || selected.operation.action === 'stop' ? 'danger' : 'primary'" :disabled="busy" @click="submit">
          <LoaderCircle v-if="busy" class="spin" />{{ busy ? '正在执行…' : failure ? '重试' : `确认${actions[selected.operation.action][0]}` }}
        </button>
      </template>
    </template>
  </Modal>
</template>

<style scoped>
.docker-workspace { grid-template-columns: minmax(0, 1fr); }
.panel-head, .actions { flex-wrap: wrap; }
.docker-connection { padding-top: 0; font-size: 13px; display: grid; gap: 12px; overflow-wrap: anywhere; }
summary { width: fit-content; cursor: pointer; color: var(--accent); font-weight: 550; }
dl { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-block: 14px; }
dt { font-size: 12px; color: var(--muted); margin-bottom: 4px; }
dd { font-weight: 550; }
.connection-info { display: flex; align-items: center; gap: 0 20px; flex-wrap: wrap; border-top: 1px solid var(--line); padding-top: 10px; }
.logs { white-space: pre-wrap; min-width: 0; overflow-wrap: anywhere; background: var(--soft); border-radius: 8px; padding: 14px; }
@container main (max-width: 650px) {
  dl { grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); }
  .connection-info { display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr); }
}
</style>
