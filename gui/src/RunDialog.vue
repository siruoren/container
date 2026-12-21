<script setup lang="ts">
import { computed, nextTick, reactive, ref, useId, watch } from 'vue'
import { Box, ChevronDown, Globe, Play, SlidersHorizontal, Usb } from '@lucide/vue'
import { fetchUsbDevices, runContainer } from './api'
import { splitArguments } from './args'
import Modal from './Modal.vue'
import type { RunRequest } from './types'
import { useResource } from './workspaces/useResource'

const props = defineProps<{ platform: string; images: string[]; image?: string; example?: boolean }>()
const emit = defineEmits<{ close: []; completed: [message: string] }>()
const formId = useId()
const imageListId = useId()
const busy = ref(false)
const error = ref('')
const errorBox = ref<HTMLElement>()
const advanced = ref<HTMLDetailsElement>()
const example = ref(!!props.example)
const port = ref(18081)

// 两个模板各自保留草稿，切换时不会覆盖用户已填的参数。
const custom = reactive({
  image: props.image ?? '', name: '', platform: props.platform,
  publish: '', command: '', entrypoint: '', workdir: '',
  env: '', volumes: '', tmpfs: '', labels: '', cpus: '4', memory: '1g',
  detach: true, remove: false, init: false, readOnly: false, usb: false,
})
const http = reactive({
  ...custom,
  image: 'python:3.12-slim', name: `http-demo-${port.value}`,
  workdir: '/', entrypoint: '/bin/sh',
  command: `-c 'mkdir -p /www && printf "container-http\\n" >/www/index.html && exec python -u -m http.server 80 --directory /www'`,
})
const form = computed(() => example.value ? http : custom)
const usb = useResource(fetchUsbDevices)
const usbBlocked = computed(() => form.value.usb && (usb.pending || !usb.data?.ready))

watch(() => form.value.usb, enabled => {
  if (enabled) usb.refresh()
  else usb.clear()
})

watch(port, (value, previous) => {
  if (http.name === `http-demo-${previous}`) http.name = `http-demo-${value}`
})
watch(example, () => { error.value = '' })

function entries(text: string, separator = /\n/) {
  return text.split(separator).map(item => item.trim()).filter(Boolean)
}

function buildRequest(): RunRequest {
  const input = form.value
  const image = input.image.trim()
  if (!image) throw new Error('请输入镜像引用')
  return {
    image,
    name: input.name.trim() || undefined,
    platform: input.platform.trim() || undefined,
    publish: example.value ? [`127.0.0.1:${port.value}:80`] : entries(input.publish, /[,\n]/),
    command: splitArguments(input.command),
    entrypoint: input.entrypoint.trim() || undefined,
    workdir: input.workdir.trim() || undefined,
    cpus: input.cpus.trim() || undefined,
    memory: input.memory.trim() || undefined,
    env: entries(input.env),
    volumes: entries(input.volumes),
    tmpfs: entries(input.tmpfs),
    labels: entries(input.labels),
    detach: input.detach,
    remove: input.remove,
    readOnly: input.readOnly,
    init: input.init,
    usb: input.usb || undefined,
  }
}

async function submit() {
  if (busy.value || usbBlocked.value) return
  error.value = ''
  busy.value = true
  try {
    const request = buildRequest()
    await runContainer(request)
    emit('completed', `${request.detach ? '已启动' : '运行结束'} ${request.name || request.image}`)
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
    await nextTick()
    errorBox.value?.focus()
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Modal title="新建容器" wide :busy="busy" @close="emit('close')">
    <form :id="formId" class="dialog-form" autocomplete="off" autocapitalize="off" spellcheck="false" @submit.prevent="submit">
      <fieldset class="dialog-fields" :disabled="busy" aria-label="容器配置">
        <div class="run-templates" role="group" aria-label="配置模板">
          <button type="button" :aria-pressed="!example" @click="example = false">
            <Box :size="16" aria-hidden="true" />自定义
          </button>
          <button type="button" :aria-pressed="example" @click="example = true">
            <Globe :size="16" aria-hidden="true" />HTTP 示例
          </button>
        </div>
        <label class="dialog-field">
          <span>镜像 <small class="dialog-hint">必填</small></span>
          <input v-model="form.image" :list="imageListId" required :autofocus="!example && !image" placeholder="选择本地镜像或输入镜像引用" />
        </label>
        <datalist :id="imageListId"><option v-for="item in images" :key="item" :value="item" /></datalist>
        <div class="run-pair">
          <label class="dialog-field">容器名称
            <input v-model="form.name" :autofocus="!example && !!image" placeholder="留空自动生成" />
          </label>
          <label class="dialog-field">平台
            <input v-model="form.platform" placeholder="linux/amd64" />
          </label>
        </div>
        <div v-if="example" class="run-pair run-http">
          <label class="dialog-field">主机端口
            <input v-model.number="port" type="number" required min="1024" max="65535" autofocus />
          </label>
          <div class="run-address">
            <span class="dialog-hint">仅限本机访问，映射到容器端口 80</span>
            <code>http://127.0.0.1:{{ port }}/</code>
          </div>
        </div>
        <label v-else class="dialog-field">
          <span>端口映射 <small class="dialog-hint">多条用逗号或换行分隔</small></span>
          <textarea v-model="form.publish" rows="1" placeholder="127.0.0.1:8080:80"></textarea>
        </label>
        <label class="dialog-field">启动命令与参数
          <textarea v-model="form.command" :rows="example ? 3 : 1" placeholder="留空使用镜像默认命令，可用引号保留空格"></textarea>
        </label>
        <div class="run-checks">
          <label class="dialog-check"><input v-model="form.detach" type="checkbox" />后台运行</label>
          <label class="dialog-check"><input v-model="form.remove" type="checkbox" />退出后删除容器</label>
          <label class="dialog-check"><input v-model="form.usb" type="checkbox" />启用 USB 支持</label>
        </div>
        <template v-if="form.usb">
          <p class="dialog-hint run-usb"><Usb :size="16" aria-hidden="true" />使用专用 Linux 内核（linux/amd64）。启动后，请在「设备与虚拟化」页手动接入 USB 设备。</p>
          <p v-if="usb.pending" class="dialog-hint" role="status">正在检查 USB 支持…</p>
          <div v-else-if="usbBlocked" class="notice error run-usb" role="alert">
            <span>USB 支持尚未就绪。{{ usb.error || usb.data?.reason || '请检查 USB 服务和专用内核。' }}</span>
            <button type="button" class="btn small" @click="usb.refresh()">重新检查</button>
          </div>
        </template>
        <p v-if="!form.detach" class="dialog-hint" role="status">前台运行会等待容器退出。长时间运行的服务建议使用后台模式。</p>
        <details ref="advanced" class="run-advanced" @invalid.capture="advanced && (advanced.open = true)">
          <summary>
            <SlidersHorizontal :size="16" aria-hidden="true" />高级选项
            <span class="dialog-hint">资源、启动设置、环境变量与挂载</span>
            <ChevronDown class="run-arrow" :size="16" aria-hidden="true" />
          </summary>
          <div class="run-pair">
            <label class="dialog-field">CPU 核数
              <input v-model="form.cpus" inputmode="numeric" pattern="[1-9][0-9]{0,3}" title="请输入 1 到 9999 之间的整数" placeholder="使用默认值" />
            </label>
            <label class="dialog-field">内存
              <input v-model="form.memory" pattern="[1-9][0-9]{0,5}[KMGTPkmgtp]?" title="请输入正整数，可带 K、M、G、T 或 P 后缀" placeholder="例如 512m 或 2g" />
            </label>
            <label class="dialog-field">工作目录
              <input v-model="form.workdir" placeholder="/app" />
            </label>
            <label class="dialog-field">入口程序（Entrypoint）
              <input v-model="form.entrypoint" placeholder="/bin/sh" />
            </label>
            <label class="dialog-field">环境变量（每行一项）
              <textarea v-model="form.env" rows="3" placeholder="APP_ENV=production"></textarea>
            </label>
            <label class="dialog-field">卷挂载（每行一项）
              <textarea v-model="form.volumes" rows="3" placeholder="data-volume:/data"></textarea>
            </label>
            <label class="dialog-field">临时挂载 tmpfs（每行一项）
              <textarea v-model="form.tmpfs" rows="2" placeholder="/tmp"></textarea>
            </label>
            <label class="dialog-field">标签（每行一项）
              <textarea v-model="form.labels" rows="2" placeholder="team=dev"></textarea>
            </label>
          </div>
          <div class="run-checks">
            <label class="dialog-check"><input v-model="form.readOnly" type="checkbox" />只读根文件系统</label>
            <label class="dialog-check"><input v-model="form.init" type="checkbox" />启用 init 进程</label>
          </div>
        </details>
      </fieldset>
      <p v-if="error" ref="errorBox" tabindex="-1" class="notice error" role="alert">{{ error }}</p>
    </form>
    <template #footer>
      <button type="button" class="btn" :disabled="busy" @click="emit('close')">取消</button>
      <button class="btn primary" type="submit" :form="formId" :disabled="busy || usbBlocked" aria-live="polite">
        <Play :size="15" aria-hidden="true" />{{ busy ? '运行中…' : '创建并运行' }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.run-templates {
  display: flex;
  gap: 4px;
  padding: 4px;
  background: var(--soft);
  border-radius: 10px;
}
.run-templates button,
.run-advanced summary {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 550;
  cursor: pointer;
}
.run-templates button {
  flex: 1;
  justify-content: center;
  min-height: 34px;
  color: var(--muted);
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
}
.run-templates button[aria-pressed='true'] {
  border-color: var(--line);
  background: var(--panel);
  color: var(--accent);
  box-shadow: 0 1px 3px rgb(12 18 37 / 6%);
}
.run-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.run-http { align-items: end; }
.run-address { display: grid; gap: 4px; padding-block: 4px; }
.run-address code { font: 13px var(--mono); color: var(--accent); }
.run-checks { display: flex; flex-wrap: wrap; gap: 12px 24px; }
.run-usb { display: flex; gap: 8px; align-items: center; }
.run-usb .btn { margin-left: auto; }
.run-advanced { border-top: 1px solid var(--line); }
.run-advanced summary { list-style: none; padding-top: 16px; }
.run-advanced summary::-webkit-details-marker { display: none; }
.run-arrow { margin-left: auto; }
.run-advanced[open] .run-arrow { transform: rotate(180deg); }
.run-advanced .run-pair { margin-block: 16px; }
@media (max-width: 560px) {
  .run-pair { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .run-advanced summary .dialog-hint { display: none; }
}
</style>
