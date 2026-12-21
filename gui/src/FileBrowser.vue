<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { downloadFile, listFiles, uploadFile } from './api'
import { formatBytes } from './format'
import type { FileEntry } from './types'

const props = defineProps<{ id: string; running: boolean }>()
const path = ref('/')
const entries = ref<FileEntry[]>([])
const error = ref('')
const notice = ref('')
const busy = ref(false)
const uploadPath = ref('')
const uploadInput = ref<HTMLInputElement>()

/** 按指定路径列出容器内文件并记录当前目录。 */
async function load(target = path.value) {
  if (!props.running) return
  busy.value = true
  error.value = ''
  try {
    const result = await listFiles(props.id, target)
    path.value = result.path
    entries.value = result.entries
    uploadPath.value = result.path === '/' ? '/upload.txt' : `${result.path.replace(/\/$/, '')}/upload.txt`
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
    entries.value = []
  } finally {
    busy.value = false
  }
}

/** 进入子目录或把文件路径填入上传目标。 */
function openEntry(entry: FileEntry) {
  if (entry.type === 'directory') {
    const base = path.value.replace(/\/$/, '')
    load(`${base}/${entry.name}`)
  } else {
    const base = path.value.replace(/\/$/, '')
    uploadPath.value = `${base}/${entry.name}`
  }
}

/** 返回当前目录的上一级。 */
function parent() {
  if (path.value === '/') return
  const parts = path.value.split('/').filter(Boolean)
  parts.pop()
  load(`/${parts.join('/')}`)
}

/** 把选中文件读为 base64 并上传到容器。 */
async function uploadSelected(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  const target = uploadPath.value.trim()
  if (!target.startsWith('/')) {
    error.value = '上传目标必须是容器内绝对路径'
    return
  }
  busy.value = true
  error.value = ''
  try {
    const content = btoa(Array.from(new Uint8Array(await file.arrayBuffer()), (byte) => String.fromCharCode(byte)).join(''))
    const result = await uploadFile(props.id, target, content)
    notice.value = `已上传 ${result.path}（${formatBytes(result.size)}）`
    uploadPath.value = '/upload.txt'
    if (uploadInput.value) uploadInput.value.value = ''
    await load(target.slice(0, target.lastIndexOf('/')) || '/')
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    busy.value = false
  }
}

/** 下载选中文件并触发浏览器保存。 */
async function downloadSelected(entry: FileEntry) {
  const base = path.value.replace(/\/$/, '')
  const target = `${base}/${entry.name}`
  busy.value = true
  error.value = ''
  try {
    const blob = await downloadFile(props.id, target)
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = entry.name
    anchor.click()
    URL.revokeObjectURL(url)
    notice.value = `已下载 ${target}`
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    busy.value = false
  }
}

watch(() => props.id, () => load('/'))
onMounted(() => load('/'))
</script>

<template>
  <div class="files-panel">
    <p v-if="!running" class="notice">启动容器后可浏览和管理文件。</p>
    <template v-else>
      <form class="exec-line" @submit.prevent="load()">
        <label for="container-file-path">目录</label>
        <input id="container-file-path" v-model="path" required />
        <button class="small-button" :disabled="busy">打开</button>
        <button class="small-button" type="button" :disabled="busy || path === '/'" @click="parent">上一级</button>
        <button class="small-button" type="button" :disabled="busy" @click="load()">刷新</button>
      </form>
      <p v-if="error" class="notice error" role="alert">{{ error }}</p>
      <p v-if="notice" class="notice success">{{ notice }}</p>
      <div class="file-table">
        <div v-for="entry in entries" :key="entry.name" class="file-row">
          <button class="file-name" @click="openEntry(entry)">
            <span>{{ entry.type === 'directory' ? '▸' : entry.type === 'file' ? '▫' : '◇' }}</span>
            <strong>{{ entry.name }}</strong>
          </button>
          <span class="file-perm">{{ entry.permissions }}</span>
          <span class="file-size">{{ entry.type === 'directory' ? '—' : formatBytes(entry.size) }}</span>
          <button v-if="entry.type !== 'directory'" class="small-button" :disabled="busy" @click="downloadSelected(entry)">下载</button>
        </div>
        <p v-if="!entries.length && !busy" class="muted">目录为空。</p>
      </div>
      <div class="upload-line">
        <label>上传到<input v-model="uploadPath" placeholder="/tmp/file.txt" /></label>
        <input ref="uploadInput" type="file" :disabled="busy" @change="uploadSelected" />
      </div>
    </template>
  </div>
</template>
