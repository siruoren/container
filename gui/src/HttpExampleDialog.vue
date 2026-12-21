<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { ArrowUpRight, CheckCircle2, Globe, LoaderCircle, Play } from '@lucide/vue'
import { runContainer } from './api'
import { isRunning } from './inventory'
import Modal from './Modal.vue'
import type { ContainerRecord } from './types'

const props = defineProps<{ platform: string, containers: ContainerRecord[] }>()
const emit = defineEmits<{ close: []; started: [] }>()
const formId = useId()
function conflict(value: number) {
  return props.containers.some(item => item.id === `http-demo-${value}` ||
    (isRunning(item) && item.ports?.some(p => p.proto !== 'udp' && p.hostPort === value)))
}
let initial = 18081
while (initial < 65535 && conflict(initial)) initial++
const port = ref(initial)
const address = computed(() => `http://127.0.0.1:${port.value}/`)
const name = computed(() => `http-demo-${port.value}`)
const invalid = computed(() => {
  if (!Number.isInteger(port.value) || port.value < 1024 || port.value > 65535) return '端口范围为 1024–65535。'
  return conflict(port.value) ? '端口或示例名称已被占用，请换一个端口。' : ''
})
const busy = ref(false)
const done = ref(false)
const error = ref('')
async function deploy() {
  if (invalid.value || done.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await runContainer({ name: name.value, image: 'busybox:1.37.0-musl', platform: props.platform,
      cpus: '1', memory: '256M', detach: true, remove: true, env: [], publish: [`127.0.0.1:${port.value}:80`],
      command: ['sh', '-ec', 'mkdir -p /www && echo container-http > /www/index.html && exec httpd -f -p 80 -h /www'] })
    done.value = true
    emit('started')
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : String(reason)
  } finally { busy.value = false }
}
</script>

<template>
  <Modal title="运行 HTTP 示例" :busy="busy" @close="emit('close')">
    <form :id="formId" class="dialog-form" @submit.prevent="deploy" novalidate>
      <div class="demo-banner">
        <CheckCircle2 v-if="done" class="success" :size="25" /><Globe v-else :size="25" />
        <div><strong>{{ done ? '示例已启动' : '在本机试用端口转发' }}</strong>
          <p v-if="done">打开页面，查看 <code>container-http</code> 响应。</p>
          <p v-else>用 BusyBox 启动一个仅在本机访问的网页。</p>
        </div>
      </div>
      <label v-if="!done" class="dialog-field">主机端口
        <input v-model.number="port" type="number" min="1024" max="65535" inputmode="numeric" autofocus :disabled="busy" @input="error = ''" />
      </label>
      <div v-if="!done && (invalid || error)" role="alert" class="notice error">{{ invalid || error }}</div>
      <div v-else class="demo-address"><span>访问地址</span><code>{{ address }}</code></div>
      <p class="dialog-hint">在容器列表中停止 <b>{{ name }}</b> 即可自动删除示例。</p>
    </form>
    <template #footer>
      <button class="btn" :disabled="busy" @click="emit('close')">{{ done ? '完成' : '取消' }}</button>
      <a v-if="done" class="btn primary" :href="address" target="_blank" rel="noopener noreferrer">打开网页<ArrowUpRight /></a>
      <button v-else type="submit" class="btn primary" :form="formId" :disabled="busy || !!invalid">
        <LoaderCircle v-if="busy" class="spin" /><Play v-else />{{ busy ? '启动中…' : '启动示例' }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.demo-banner, .demo-address { display: flex; align-items: center; gap: 12px; }
.demo-banner svg, .demo-address code { color: var(--accent); }
.demo-banner .success { color: var(--success); }
.demo-banner p, .demo-address { font-size: 13px; color: var(--muted); }
.demo-address { justify-content: space-between; flex-wrap: wrap; background: var(--soft); padding: 12px; border-radius: 9px; }
</style>
