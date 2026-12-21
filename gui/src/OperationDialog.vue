<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { CircleCheck, Copy, Terminal, TriangleAlert } from '@lucide/vue'
import { operations, type Operation, type OperationId } from '../operations'
import { performOperation } from './api'
import Modal from './Modal.vue'

const props = defineProps<{ id: OperationId; values?: Record<string, string>; customNetworks: boolean }>()
const emit = defineEmits<{ close: []; completed: [message: string] }>()
const operation = computed<Operation>(() => operations[props.id])
const blocked = computed(() => operation.value.macOS26 && !props.customNetworks)
const destructive = computed(() => /Delete$|Prune$/.test(props.id) || props.id === 'prune' || props.id === 'signal')
const formId = useId()
const input = ref<Record<string, string>>({})
const confirmed = ref(false)
const busy = ref(false)
const output = ref<string>()
const error = ref('')
const feedback = ref<HTMLElement>()
const copyStatus = ref('')

const warnings: Partial<Record<OperationId, string>> = {
  copy: '复制可能覆盖目标位置的同名文件。请核对源路径和目标路径。',
  export: '文件系统会导出为本机 tar 归档。请确认目标文件可以写入。',
  signal: '信号可能终止容器内的主进程，导致服务中断。',
  clean: '将回收运行中容器的可写文件系统和块设备挂载中未使用的磁盘空间。',
  prune: '将删除所有已停止的容器，容器可写层中的数据将丢失。',
  imagePush: '将把镜像上传到指定仓库。请核对仓库地址、标签和镜像内容。',
  imageSave: '镜像会保存为本机 OCI 归档。请核对目标路径，避免覆盖已有文件。',
  imagePrune: '默认清理没有标签的悬空镜像，并回收未引用的数据。',
  volumePrune: '新版默认只删除未被容器引用的匿名卷。旧版 CLI 可能同时删除未被引用的具名卷。请先备份重要数据，删除后无法恢复。',
  builderStop: '停止构建器可能中断正在执行的镜像构建。',
  builderDelete: '将删除本机构建器。请先确认没有正在进行的构建。',
  networkDelete: '将删除指定的自定义网络。请先检查使用此网络的容器。',
  clusterDelete: '将删除集群及其节点，集群内的工作负载会中断。请先备份数据。',
  clusterConfig: '将向本机 kubeconfig 文件写入集群访问配置。请确认文件路径和访问权限。',
  podDelete: '将请求删除指定命名空间中的 Pod，控制器可能自动重建它。',
  serviceDelete: '将请求删除指定命名空间中的 Service，依赖它的访问可能中断。',
  machineStop: '停止机器会中断其中运行的进程和连接。',
  machineDelete: '将删除指定机器。请先备份需要保留的文件。',
  kernelInstall: '将安装推荐的 Linux 内核并更新系统内核设置。',
}

function placeholder(key: string) {
  if (key === 'path') {
    if (props.id === 'build') return '/Users/me/project'
    if (props.id === 'clusterConfig') return '/Users/me/.kube/config'
    return props.id === 'export' ? '/tmp/container.tar' : '/tmp/image.tar'
  }
  if (key === 'id' && props.id === 'stats') return '留空查看全部运行中的容器'
  if (key === 'image' && props.id === 'build') return 'my-app:latest'
  const examples: Record<string, string> = {
    image: 'alpine:3.22', target: 'my-image:latest', platform: 'linux/amd64',
    file: '/Users/me/project/Dockerfile', source: 'my-container:/tmp/data', destination: '/tmp/data',
    workers: '2 或 count=2,cpus=2,memory=4G', cpus: '2', memory: '4G', cni: 'NONE',
  }
  return examples[key]
}

watch([() => props.id, () => props.values], () => {
  const fields = operation.value.fields ?? []
  input.value = Object.fromEntries(fields.map(field => [field.key, props.values?.[field.key] ?? field.initial ?? '']))
  confirmed.value = false
  output.value = undefined
  error.value = ''
  copyStatus.value = ''
}, { immediate: true })

// 修改操作对象或参数后，之前的确认不再有效。
watch(input, () => { confirmed.value = false }, { deep: true })

async function submit() {
  if (busy.value || blocked.value || output.value !== undefined) return
  if (operation.value.confirm && !confirmed.value) return
  busy.value = true
  error.value = ''
  try {
    const { result } = await performOperation(props.id, input.value, confirmed.value)
    output.value = typeof result === 'string' ? result : JSON.stringify(result, null, 2) ?? ''
    emit('completed', `已完成「${operation.value.label}」`)
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    busy.value = false
    confirmed.value = false
    await nextTick()
    feedback.value?.focus()
  }
}

async function copyOutput() {
  if (!output.value) return
  try {
    await navigator.clipboard.writeText(output.value)
    copyStatus.value = '已复制'
  } catch {
    copyStatus.value = '请手动选择并复制输出'
  }
}
</script>

<template>
  <Modal :title="operation.label" :busy="busy" :wide="!!output" @close="emit('close')">
    <section v-if="output !== undefined" class="operation-result">
      <h3 ref="feedback" tabindex="-1" role="status"><CircleCheck :size="18" aria-hidden="true" />执行成功</h3>
      <pre v-if="output" tabindex="0" aria-label="命令输出">{{ output }}</pre>
      <p v-else class="dialog-hint">命令没有返回输出。</p>
    </section>
    <p v-else-if="blocked" class="notice error" role="alert">自定义网络需要 macOS 26 或更高版本。</p>
    <form v-else :id="formId" class="dialog-form" autocomplete="off" autocapitalize="off" spellcheck="false" @submit.prevent="submit">
      <div class="operation-command">
        <Terminal :size="16" aria-hidden="true" />
        <code v-if="id === 'hypervisor'">sysctl kern.hv_support hw.machine hw.logicalcpu hw.memsize</code>
        <code v-else>{{ operation.kubernetes ? 'kubectl' : 'container' }} {{ operation.command.join(' ') }}</code>
      </div>
      <fieldset v-if="operation.fields?.length" class="dialog-fields" :disabled="busy" aria-label="操作参数">
        <label v-for="(field, index) in operation.fields" :key="field.key" class="dialog-field">
          {{ field.label }}
          <select v-if="field.key === 'homeMount'" v-model="input[field.key]" :name="field.key">
            <option value="none">不挂载</option>
            <option value="ro">只读（ro）</option>
            <option value="rw">允许读写（rw）</option>
          </select>
          <input
            v-else v-model.trim="input[field.key]" :name="field.key" :placeholder="placeholder(field.key)"
            :autofocus="index === 0" :required="!field.optional" maxlength="4096"
            :pattern="field.key === 'path' ? '/.*' : '.*\\S.*'"
            :title="field.key === 'path' ? '请输入以 / 开头的本机绝对路径' : undefined"
          />
        </label>
      </fieldset>
      <div v-if="operation.confirm" class="operation-confirm">
        <p v-if="warnings[id]"><TriangleAlert :size="16" aria-hidden="true" />{{ warnings[id] }}</p>
        <label class="dialog-check">
          <input v-model="confirmed" type="checkbox" :disabled="busy" required />我确认{{ operation.label }}
        </label>
      </div>
      <p v-if="error" ref="feedback" class="notice error" tabindex="-1" role="alert">{{ error }}</p>
    </form>
    <template #footer>
      <template v-if="output !== undefined || blocked">
        <span v-if="copyStatus" class="dialog-hint" role="status">{{ copyStatus }}</span>
        <button v-if="output" type="button" class="btn" @click="copyOutput"><Copy :size="15" aria-hidden="true" />复制输出</button>
        <button type="button" class="btn primary" @click="emit('close')">关闭</button>
      </template>
      <template v-else>
        <button type="button" class="btn" :disabled="busy" @click="emit('close')">取消</button>
        <button
          type="submit" :form="formId" class="btn" :class="destructive ? 'danger' : 'primary'"
          :disabled="busy || (operation.confirm && !confirmed)" aria-live="polite"
        >{{ busy ? '执行中…' : '执行操作' }}</button>
      </template>
    </template>
  </Modal>
</template>

<style scoped>
.operation-command,
.operation-confirm,
.operation-result pre {
  border-radius: 10px;
  padding: 12px 14px;
  background: var(--soft);
  border: 1px solid var(--line);
}
.operation-command,
.operation-confirm p,
.operation-result h3 { display: flex; align-items: center; gap: 8px; margin: 0; }
.operation-command svg, .operation-confirm svg { flex: none; }
.operation-command { color: var(--muted); }
.operation-command code, .operation-result pre { font: 12px/1.65 var(--mono); }
.operation-confirm { background: color-mix(in srgb, var(--warning) 7%, var(--panel)); }
.operation-confirm p { align-items: flex-start; font-size: 13px; line-height: 1.6; margin-bottom: 12px; }
.operation-confirm svg { color: var(--warning); margin-top: 2px; }
.operation-result { display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr); }
.operation-result h3 { font-size: 14px; color: var(--success); }
.operation-result pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
