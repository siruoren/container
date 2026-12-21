<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from 'vue'
import {
  ArrowUp, Check, ChevronRight, Download, File, FileSymlink, Folder, FolderOpen, FolderRoot,
  LoaderCircle, Pencil, RefreshCw, Search, Upload, X,
} from '@lucide/vue'
import { downloadFile, listFiles, uploadFile } from './api'
import { formatBytes } from './format'
import type { FileEntry } from './types'

const props = defineProps<{ id: string; running: boolean }>()
const uploadLimit = 2 * 1024 * 1024
const downloadLimit = 4 * 1024 * 1024
const names = new Intl.Collator('zh-CN', { numeric: true })
const path = ref('/')
const draft = ref('')
const editing = ref(false)
const pathInput = useTemplateRef<HTMLInputElement>('pathInput')
const entries = ref<FileEntry[]>([])
const loaded = ref(false)
const search = ref('')
const error = ref('')
const notice = ref('')
const loading = ref(false)
const downloading = ref('')
const uploading = ref(false)
const busy = computed(() => loading.value || uploading.value || !!downloading.value)
const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
const selected = shallowRef<File>()
const target = ref('')
const uploadOpen = ref(false)
const uploadPanel = useTemplateRef<HTMLFormElement>('uploadPanel')
let generation = 0

const crumbs = computed(() => {
  const parts = path.value.split('/').filter(Boolean)
  return parts.map((name, i) => ({ name, path: `/${parts.slice(0, i + 1).join('/')}` }))
})
const filtered = computed(() => {
  const query = search.value.trim().toLowerCase()
  return entries.value.filter(entry => entry.name.toLowerCase().includes(query))
})
const parent = (value: string) => value.slice(0, value.lastIndexOf('/')) || '/'
const child = (name: string) => `${path.value === '/' ? '' : path.value}/${name}`
const normalizedTarget = computed(() => target.value.replace(/\/+/g, '/'))
const existing = computed(() => entries.value.find(entry => child(entry.name) === normalizedTarget.value))

function resetUpload() {
  selected.value = undefined
  target.value = ''
  uploadOpen.value = false
  if (fileInput.value) fileInput.value.value = ''
}
function editPath() {
  draft.value = path.value
  editing.value = true
  nextTick(() => pathInput.value?.select())
}

// 仅在成功后切换目录，输入失败时仍能从原目录继续浏览。
async function load(directory: string, keepNotice = false) {
  if (!props.running || busy.value) return
  const request = generation
  loading.value = true
  error.value = ''
  if (!keepNotice) notice.value = ''
  try {
    if (!directory.startsWith('/')) throw new Error('请输入以 / 开头的绝对路径。')
    const result = await listFiles(props.id, directory)
    if (request !== generation) return
    // ls 收到文件路径时返回一行绝对路径，而不是目录内容。
    if (result.entries.some(entry => entry.name.startsWith('/'))) throw new Error('该路径是文件，请输入目录路径。')
    const next = '/' + result.path.split('/').filter(part => part && part !== '.').join('/')
    if (next !== path.value) {
      search.value = ''
      resetUpload()
    }
    path.value = next
    entries.value = result.entries.sort((a, b) => Number(b.type === 'directory') - Number(a.type === 'directory') || names.compare(a.name, b.name))
    editing.value = false
    loaded.value = true
  } catch (failure) {
    if (request === generation) error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    if (request === generation) loading.value = false
  }
}

function beginUpload(name?: string) {
  if (busy.value) return
  resetUpload()
  error.value = notice.value = ''
  uploadOpen.value = true
  if (name) target.value = child(name)
  nextTick(() => uploadPanel.value?.scrollIntoView({ block: 'nearest' }))
}
function chooseFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  input.value = ''
  if (!target.value || (selected.value && target.value === child(selected.value.name))) target.value = child(file.name)
  selected.value = file
  error.value = file.size > uploadLimit ? '上传文件不能超过 2 MiB。' : ''
}
function encode(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(new Error('无法读取所选文件。'))
    reader.readAsDataURL(file)
  })
}
async function upload() {
  const file = selected.value
  if (!props.running || busy.value || !file || file.size > uploadLimit) return
  const destination = normalizedTarget.value
  if (!destination.startsWith('/') || destination.endsWith('/') || existing.value?.type === 'directory' || destination.split('/').some(part => part === '.' || part === '..')) {
    error.value = '请填写包含文件名的绝对路径，路径中不能使用 . 或 .. 目录。'
    return
  }
  const request = generation
  uploading.value = true
  error.value = notice.value = ''
  try {
    const content = await encode(file)
    if (request !== generation) return
    const result = await uploadFile(props.id, destination, content)
    if (request !== generation) return
    notice.value = `已上传 ${result.path}（${formatBytes(result.size)}）`
    resetUpload()
    search.value = ''
    uploading.value = false
    await load(parent(result.path), true)
  } catch (failure) {
    if (request === generation) error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    if (request === generation) uploading.value = false
  }
}
async function download(entry: FileEntry) {
  if (!props.running || busy.value) return
  const request = generation
  error.value = notice.value = ''
  if (entry.size > downloadLimit && entry.type === 'file') {
    error.value = '文件超过 4 MiB，无法在浏览器内下载。'
    return
  }
  downloading.value = entry.name
  try {
    const blob = await downloadFile(props.id, child(entry.name))
    if (request !== generation) return
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = entry.name
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    notice.value = `已开始下载 ${entry.name}`
  } catch (failure) {
    if (request === generation) error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    if (request === generation) downloading.value = ''
  }
}

watch([() => props.id, () => props.running], (_, __, onCleanup) => {
  onCleanup(() => { generation++ })
  resetUpload()
  path.value = '/'
  entries.value = []
  loaded.value = loading.value = uploading.value = editing.value = false
  error.value = notice.value = search.value = downloading.value = ''
  if (props.running) load('/')
}, { immediate: true })
</script>

<template>
  <section class="panel cd-files">
    <p v-if="!running" class="cd-empty">启动容器后可浏览和传输文件。</p>
    <template v-else>
      <div class="panel-head cd-head">
        <h3><FolderOpen :size="17" />容器文件<span v-if="loaded" class="muted">{{ entries.length }} 项</span></h3>
        <div class="actions">
          <button class="btn icon" aria-label="刷新目录" title="刷新目录" :disabled="busy" @click="load(path)"><RefreshCw :class="{ 'cd-spin': loading }" :size="15" /></button>
          <button class="btn small primary" :disabled="busy || uploadOpen" @click="beginUpload()"><Upload :size="15" />上传文件</button>
        </div>
      </div>
      <div class="cd-tools cd-file-tools">
        <form v-if="editing" class="actions cd-path-form" @submit.prevent="load(draft)" @keydown.esc="editing = false">
          <input ref="pathInput" v-model="draft" class="mono" aria-label="目录路径" required spellcheck="false" :disabled="busy" />
          <button class="btn small" :disabled="busy">打开</button>
          <button class="btn icon" type="button" aria-label="取消编辑路径" :disabled="busy" @click="editing = false"><X :size="16" /></button>
        </form>
        <div v-else class="actions cd-path-form">
          <button class="btn icon" aria-label="上一级" title="上一级" :disabled="busy || path === '/'" @click="load(parent(path))"><ArrowUp :size="16" /></button>
          <nav class="cd-crumbs" aria-label="当前路径">
            <button :disabled="busy" :aria-current="path === '/' ? 'page' : undefined" @click="load('/')"><FolderRoot :size="16" />根目录</button>
            <template v-for="part in crumbs" :key="part.path">
              <ChevronRight :size="13" /><button :disabled="busy" :aria-current="part.path === path ? 'page' : undefined" @click="load(part.path)">{{ part.name }}</button>
            </template>
          </nav>
          <button class="btn icon" title="编辑路径" aria-label="编辑路径" :disabled="busy" @click="editPath"><Pencil :size="15" /></button>
        </div>
        <label class="cd-search"><Search :size="15" /><input v-model="search" type="search" placeholder="筛选当前目录" aria-label="筛选当前目录" /></label>
      </div>
      <form v-if="uploadOpen" ref="uploadPanel" class="cd-upload" @submit.prevent="upload">
        <div class="cd-tools">
          <div class="actions">
            <input ref="fileInput" type="file" hidden :disabled="busy" @change="chooseFile" />
            <button class="btn small" type="button" :disabled="busy" @click="fileInput?.click()">{{ selected ? '重新选择' : '选择文件' }}</button>
            <span>{{ selected ? `${selected.name}（${formatBytes(selected.size)}）` : '单个文件不超过 2 MiB' }}</span>
          </div>
          <button class="btn icon" type="button" aria-label="取消上传" :disabled="busy" @click="resetUpload(); error = ''"><X :size="15" /></button>
        </div>
        <div class="actions">
          <input v-model="target" class="mono" required spellcheck="false" :disabled="busy" aria-label="上传目标路径" placeholder="选择文件后自动填入目标路径" />
          <button class="btn small" :class="existing ? 'danger' : 'primary'" :disabled="busy || !selected || selected.size > uploadLimit || !target">
            {{ uploading ? '上传中…' : existing ? '确认覆盖' : '确认上传' }}
          </button>
        </div>
        <span :class="existing ? 'cd-warning' : 'muted'">{{ existing ? '目标已存在，上传将覆盖同名文件。' : '可修改目标路径，上传会覆盖同名文件。' }}</span>
      </form>
      <p v-if="error" class="notice error cd-file-message" role="alert">{{ error }}</p>
      <p v-if="notice" class="notice cd-file-message cd-success" role="status"><Check :size="15" />{{ notice }}</p>
      <div v-if="filtered.length" class="table-scroll cd-file-list" :aria-busy="loading">
        <table aria-label="当前目录内容">
          <thead><tr><th>名称</th><th>权限</th><th>大小</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="entry in filtered" :key="entry.name">
              <td>
                <button v-if="entry.type === 'directory'" class="cd-file-name cd-folder" :disabled="busy" @click="load(child(entry.name))"><Folder :size="17" />{{ entry.name }}</button>
                <span v-else class="cd-file-name"><File v-if="entry.type === 'file'" :size="17" /><FileSymlink v-else :size="17" />{{ entry.name }}</span>
              </td>
              <td class="mono muted">{{ entry.permissions }}</td>
              <td class="mono">{{ entry.type === 'directory' ? '—' : formatBytes(entry.size) }}</td>
              <td>
                <div v-if="entry.type !== 'directory'" class="actions">
                  <button class="btn icon" :aria-label="`上传到 ${entry.name}`" title="上传到此路径" :disabled="busy || uploadOpen" @click="beginUpload(entry.name)"><Upload :size="14" /></button>
                  <button class="btn icon" :aria-label="`下载 ${entry.name}`" title="下载" :disabled="busy" @click="download(entry)">
                    <LoaderCircle v-if="downloading === entry.name" :size="15" class="cd-spin" /><Download v-else :size="15" />
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else-if="loaded || loading" class="cd-empty" role="status">
        <FolderOpen :size="26" />{{ loading ? '正在读取目录…' : entries.length ? '没有匹配的文件' : '目录为空' }}
      </div>
    </template>
  </section>
</template>
