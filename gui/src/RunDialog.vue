<script setup lang="ts">
import { computed, nextTick, reactive, ref, useId, useTemplateRef, watch } from 'vue'
import { Check, Cpu, LoaderCircle, Minus, Play, Plus, SquareTerminal, Usb } from '@lucide/vue'
import { fetchUsbDevices, runContainer } from './api'
import { splitArguments } from './args'
import Modal from './Modal.vue'
import SelectField from './SelectField.vue'
import type { RunRequest } from './types'
import { useResource } from './workspaces/useResource'
import ImagePicker from './run/ImagePicker.vue'
import RunMounts from './run/RunMounts.vue'
import RunPairs from './run/RunPairs.vue'
import RunPorts from './run/RunPorts.vue'
import RunSection from './run/RunSection.vue'
import './run/run.css'

const props = withDefaults(defineProps<{
  platform: string
  images: string[]
  image?: string
  volumes?: string[]
  names?: string[]
}>(), { volumes: () => [], names: () => [] })
const emit = defineEmits<{ close: []; completed: [message: string] }>()
const formId = useId()
const config = useTemplateRef<HTMLFormElement>('config')
const ports = useTemplateRef<InstanceType<typeof RunPorts>>('ports')
const mounts = useTemplateRef<InstanceType<typeof RunMounts>>('mounts')
const env = useTemplateRef<InstanceType<typeof RunPairs>>('env')
const labels = useTemplateRef<InstanceType<typeof RunPairs>>('labels')
const busy = ref(false)
const error = ref('')
const attempted = ref(false)
const form = reactive({
  image: props.image ?? '', name: '', platform: props.platform,
  command: '', entrypoint: '', workdir: '', cpus: '4', memory: '1', unit: 'g',
  detach: true, remove: false, init: false, readOnly: false, usb: false,
})

const nameError = computed(() => {
  if (!form.name) return
  if (props.names.includes(form.name)) return '容器名称已存在，请换一个名称'
  // 与 CLI 使用的 ManagedContainer.nameValid 一致，首字符之后至少还需一个字符。
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{1,62}$/.test(form.name)) return '名称需为 2 到 63 个字符，以英文字母或数字开头，可包含点、短横线和下划线'
})
const workdirError = computed(() => {
  const path = form.workdir
  if (path && (!path.startsWith('/') || path.split('/').includes('..') || path.length > 1024)) {
    return '工作目录需为不含 .. 的容器绝对路径，最长 1024 个字符'
  }
})
const command = computed(() => {
  try { return { args: splitArguments(form.command) } }
  catch (failure) { return { error: failure instanceof Error ? failure.message : String(failure) } }
})
const units: Record<string, string> = { m: 'MiB', g: 'GiB' }
const memoryUnits = Object.entries(units).map(([value, label]) => ({ value, label }))
const memoryError = computed(() => {
  if (!form.memory) return
  if (!/^[1-9]\d{0,5}$/.test(form.memory)) return '内存请填写不超过 6 位的正整数'
  if (form.unit === 'm' && Number(form.memory) < 200) return '容器内存至少需要 200 MiB'
})
const resources = computed(() => [
  form.cpus && `${form.cpus} 核`, form.memory && `${form.memory} ${units[form.unit]}`, form.platform,
].filter(Boolean).join(' · '))
function stepCpu(delta: number) {
  form.cpus = String(Math.max(1, Math.min(9999, (Number(form.cpus) || 0) + delta)))
}

const usb = useResource(fetchUsbDevices)
const usbMismatch = computed(() => (form.platform || props.platform) !== 'linux/amd64')
const usbBlocked = computed(() => form.usb && (usbMismatch.value || usb.pending || !usb.data?.ready))
watch(() => form.usb, enabled => {
  if (enabled) usb.refresh()
  else usb.clear()
})

function buildRequest(): RunRequest {
  return {
    image: form.image.trim(), name: form.name || undefined, platform: form.platform || undefined,
    publish: ports.value!.values, env: env.value!.values, labels: labels.value!.values,
    volumes: mounts.value!.volumes, tmpfs: mounts.value!.tmpfs,
    command: command.value.args ?? [], entrypoint: form.entrypoint || undefined, workdir: form.workdir || undefined,
    cpus: form.cpus || undefined, memory: form.memory ? form.memory + form.unit : undefined,
    detach: form.detach, remove: form.remove, readOnly: form.readOnly, init: form.init, usb: form.usb || undefined,
  }
}

async function submit() {
  if (busy.value || usbBlocked.value) return
  attempted.value = true
  error.value = ''
  // 按表单顺序定位首个问题，包括已折叠分组中的字段。
  const invalid = config.value?.querySelector<HTMLElement>('[data-error]')
  if (invalid) {
    const section = invalid.closest('details')
    if (section) section.open = true
    error.value = invalid.dataset.error!
    await nextTick()
    invalid.focus({ preventScroll: true })
    invalid.scrollIntoView({ block: 'center' })
    return
  }
  busy.value = true
  try {
    const request = buildRequest()
    await runContainer(request)
    emit('completed', `${request.detach ? '已启动' : '运行结束'} ${request.name || request.image}`)
  } catch (failure) {
    error.value = (failure instanceof Error ? failure.message : String(failure)) || '创建容器失败，请稍后重试'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Modal title="新建容器" wide :busy="busy" @close="emit('close')">
    <form ref="config" :id="formId" class="dialog-form run-form" :class="{ attempted }" novalidate
      autocomplete="off" autocapitalize="off" spellcheck="false" @submit.prevent="submit"
      @input="error = ''" @change="error = ''" @click="($event.target as Element).closest('button:not([role=combobox])') && (error = '')">
      <fieldset class="dialog-fields" :disabled="busy" aria-label="容器配置">
        <ImagePicker v-model="form.image" :images="images" :autofocus="!image" @update:model-value="error = ''" />
        <label class="dialog-field">容器名称
          <input v-model.trim="form.name" :autofocus="!!image" placeholder="留空自动生成" :data-error="nameError" :aria-invalid="!!nameError" />
        </label>
        <p v-if="nameError && nameError !== error" class="run-name-error" aria-live="polite">{{ nameError }}</p>
        <RunPorts ref="ports" />
        <div class="run-switches">
          <label><input v-model="form.detach" type="checkbox" />后台运行</label>
          <label><input v-model="form.remove" type="checkbox" />退出后删除容器</label>
          <label><input v-model="form.usb" type="checkbox" />启用 USB 支持</label>
        </div>
        <p v-if="!form.detach" class="dialog-hint" role="status">前台运行会等到容器退出后再关闭窗口。长时间运行的服务建议使用后台模式。</p>
        <div v-if="form.usb" class="run-usb">
          <p class="dialog-hint"><Usb :size="16" aria-hidden="true" />使用 linux/amd64 专用内核。启动后可在「设备与虚拟化」中手动接入设备。</p>
          <div v-if="usbMismatch" class="notice error" role="alert">
            <span>USB 支持需要 linux/amd64 平台。</span>
            <button type="button" class="btn small" @click="form.platform = 'linux/amd64'">切换到 linux/amd64</button>
          </div>
          <p v-else-if="usb.pending" class="dialog-hint" role="status"><LoaderCircle class="spin" :size="15" aria-hidden="true" />正在检查 USB 支持…</p>
          <div v-else-if="usbBlocked" class="notice error" role="alert">
            <span>USB 支持尚未就绪。{{ usb.error || usb.data?.reason || '请检查 USB 服务和专用内核。' }}</span>
            <button type="button" class="btn small" @click="usb.refresh()">重新检查</button>
          </div>
          <p v-else class="dialog-hint run-ready" role="status"><Check :size="15" aria-hidden="true" />USB 支持已就绪</p>
        </div>
        <div class="run-settings">
          <RunSection title="启动设置" :icon="SquareTerminal" :hint="form.command.trim() || form.entrypoint ? '自定义启动' : '镜像默认命令'">
            <label class="dialog-field">启动命令与参数
              <textarea v-model="form.command" rows="2" :data-error="command.error" placeholder="使用引号保留参数内的空格"></textarea>
            </label>
            <div class="run-columns">
              <label class="dialog-field">入口程序<input v-model.trim="form.entrypoint" placeholder="使用镜像默认入口" /></label>
              <label class="dialog-field">工作目录
                <input v-model.trim="form.workdir" placeholder="使用镜像默认目录" :data-error="workdirError" />
              </label>
            </div>
            <p v-if="form.entrypoint" class="dialog-hint">自定义入口会替换镜像默认入口和命令。上方填写的内容将作为入口程序的参数。</p>
            <div class="run-switches">
              <label><input v-model="form.readOnly" type="checkbox" />只读根文件系统</label>
              <label><input v-model="form.init" type="checkbox" />启用 init 进程</label>
            </div>
          </RunSection>
          <RunPairs ref="env" environment />
          <RunMounts ref="mounts" :volumes="volumes" />
          <RunSection title="资源与平台" :icon="Cpu" :hint="resources">
            <div class="run-columns run-resources">
              <div class="dialog-field">
                <label :for="`${formId}-cpus`">CPU 核数</label>
                <div class="run-stepper">
                  <button type="button" aria-label="减少 CPU 核数" :disabled="Number(form.cpus) <= 1" @click="stepCpu(-1)"><Minus :size="14" /></button>
                  <input :id="`${formId}-cpus`" v-model.trim="form.cpus" inputmode="numeric" placeholder="默认"
                    :data-error="form.cpus && !/^[1-9]\d{0,3}$/.test(form.cpus) ? 'CPU 核数请填写 1 到 9999 之间的整数' : undefined" />
                  <span>核</span>
                  <button type="button" aria-label="增加 CPU 核数" :disabled="Number(form.cpus) >= 9999" @click="stepCpu(1)"><Plus :size="14" /></button>
                </div>
              </div>
              <div class="dialog-field">
                <label :for="`${formId}-memory`">内存</label>
                <div class="run-unit">
                  <input :id="`${formId}-memory`" v-model.trim="form.memory" inputmode="numeric" placeholder="默认" :data-error="memoryError" />
                  <SelectField v-model="form.unit" aria-label="内存单位" :options="memoryUnits" />
                </div>
              </div>
              <label class="dialog-field">平台
                <input v-model.trim="form.platform" :placeholder="platform" :data-error="form.platform && !/^[A-Za-z0-9][A-Za-z0-9_.@:/-]{0,127}$/.test(form.platform) ? '请填写有效平台，例如 linux/amd64' : undefined" />
              </label>
            </div>
          </RunSection>
          <RunPairs ref="labels" />
        </div>
      </fieldset>
    </form>
    <template #footer>
      <p v-if="error" class="run-error" role="alert">{{ error }}</p>
      <button type="button" class="btn" :disabled="busy" @click="emit('close')">取消</button>
      <button class="btn primary" type="submit" :form="formId" :disabled="busy || usbBlocked" aria-live="polite">
        <LoaderCircle v-if="busy" class="spin" :size="15" aria-hidden="true" /><Play v-else :size="15" aria-hidden="true" />
        {{ busy ? (form.detach ? '正在启动…' : '等待容器退出…') : '创建并运行' }}
      </button>
    </template>
  </Modal>
</template>
