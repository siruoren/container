<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef } from 'vue'
import { CheckCircle2, CirclePower, LoaderCircle, RefreshCw, Server, SquareTerminal } from '@lucide/vue'
import { fetchDocker, performDockerOperation, type DockerOperation } from '../dockerApi'
import Modal from '../Modal.vue'
import DockerCopy from './DockerCopy.vue'
import DockerResources from './DockerResources.vue'
import RequestState from './RequestState.vue'
import { useResource } from './useResource'

const props = defineProps<{ refreshKey: number }>()
const docker = useResource(fetchDocker, () => props.refreshKey)
const status = computed(() => docker.data)
const versions = computed(() => ({
  Engine: status.value?.engine,
  API: status.value?.api,
  'Docker Client': status.value?.client,
  Compose: status.value?.compose,
  Buildx: status.value?.buildx,
}))
// 只生成显式指定专用 context 的命令，不允许回退到默认引擎。
const cli = computed(() => {
  const context = status.value?.context
  return context && context !== 'default' && /^[\w.-]+$/.test(context) ? `docker --context ${context}` : ''
})
const composeCommand = computed(() => cli.value ? `${cli.value} compose up -d` : '')
const showCommands = ref(false)
const actions = {
  start: ['启动 Docker 引擎', '在本机启动专用引擎，保留 Docker CLI 的默认上下文。'],
  stop: ['停止 Docker 引擎', '该引擎中的容器和 Compose 服务可能会中断。'],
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
const failure = ref('')
const notice = ref('')
let noticeTimer: number
onUnmounted(() => window.clearTimeout(noticeTimer))

function open(operation: DockerOperation, name: string) {
  if (busy.value || docker.pending || selected.value) return
  failure.value = ''
  notice.value = ''
  selected.value = { operation, name }
  if (operation.action === 'logs') logs.refresh()
}

function close() {
  selected.value = undefined
  logs.clear()
  // 写入失败时引擎可能已部分完成操作，退出弹窗后重新读取状态。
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
          <Server :size="18" class="engine-icon" /><h2>本机 Docker 引擎</h2>
          <span v-if="status" class="badge" :class="{ good: status.running }"><i class="status-dot"></i>{{ status.running ? '运行中' : '未启动' }}</span>
        </div>
        <div class="actions">
          <button class="btn icon" aria-label="刷新 Docker 状态" title="刷新 Docker 状态" :disabled="docker.pending || busy" @click="docker.refresh()"><RefreshCw :class="{ spin: docker.pending }" /></button>
          <button v-if="cli" class="btn" aria-haspopup="dialog" @click="showCommands = true"><SquareTerminal />命令示例</button>
          <button v-if="status" class="btn" :class="{ primary: !status.running }" :disabled="docker.pending || busy" aria-haspopup="dialog"
            @click="open({ action: status.running ? 'stop' : 'start' }, status.context)">
            <CirclePower />{{ status.running ? '停止 Docker 引擎' : '启动 Docker 引擎' }}
          </button>
        </div>
      </header>
      <RequestState :request="docker">
        <div v-if="status" class="panel-body engine">
          <p class="muted">此处仅管理本机专用 Docker 引擎。原生容器由「容器」页面管理，Docker 默认上下文保持不变。</p>
          <p v-if="status.reason" class="notice error" role="alert">{{ status.reason }}</p>
          <dl>
            <div v-for="(version, label) in versions" :key="label">
              <dt>{{ label }}</dt><dd class="mono">{{ version || '—' }}</dd>
            </div>
          </dl>
          <div class="connection-info">
            <DockerCopy label="Context" :text="status.context" />
            <DockerCopy label="API Socket" :text="status.socket" />
          </div>
        </div>
      </RequestState>
    </article>
    <DockerResources v-if="status?.running" :status="status" :disabled="busy || docker.pending" :compose-command="composeCommand" @operation="open" />
    <p v-else-if="status && !status.reason" class="notice">启动 Docker 引擎后，即可查看容器、镜像、存储卷、网络和 Compose 项目。</p>
    <div v-if="notice" role="status" class="toast"><CheckCircle2 :size="17" />{{ notice }}</div>
  </section>

  <Modal v-if="showCommands && cli" title="Docker 命令示例" wide @keydown.stop @close="showCommands = false">
    <div class="dialog-form">
      <p>启动引擎后，在 Mac 终端中执行。每条命令都指定本机专用上下文。</p>
      <DockerCopy label="查看版本" :text="`${cli} version`" />
      <DockerCopy label="列出容器" :text="`${cli} ps -a`" />
      <DockerCopy label="运行示例" :text="`${cli} run --rm hello-world`" />
      <DockerCopy label="查看构建器" :text="`${cli} buildx ls`" />
      <p>在包含 compose.yaml 的项目目录中执行以下命令。浏览器不会读取或启动本地项目。</p>
      <DockerCopy label="启动 Compose 项目" :text="composeCommand" />
      <DockerCopy label="查看项目状态" :text="`${cli} compose ps`" />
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
.engine-icon { color: var(--accent); }
.engine { padding-top: 0; font-size: 13px; display: grid; gap: 16px; overflow-wrap: anywhere; }
dl { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 12px; }
dt { font-size: 12px; color: var(--muted); margin-bottom: 4px; }
dd { font-weight: 550; }
.connection-info { display: flex; align-items: center; gap: 0 20px; flex-wrap: wrap; border-top: 1px solid var(--line); padding-top: 10px; }
.logs { white-space: pre-wrap; min-width: 0; overflow-wrap: anywhere; background: var(--soft); border-radius: 8px; padding: 14px; }
@container main (max-width: 650px) {
  dl { grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); }
  .connection-info { display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr); }
}
</style>
