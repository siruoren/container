<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from 'vue'
import {
  ArrowUp, Check, ChevronRight, Download, File, FileSymlink, Folder, FolderOpen, FolderRoot,
  House, Pencil, RefreshCw, Upload, X,
} from '@lucide/vue'
import { request } from '../api'
import { formatBytes } from '../format'
import type { FileEntry } from '../types'

const props = defineProps<{ id: string; home?: string }>()
const limit = 2 * 1024 * 1024
const names = new Intl.Collator('zh-CN', { numeric: true })
const path = ref('')
const entries = ref<FileEntry[]>([])
const editing = ref(false)
const draft = ref('')
const pathInput = useTemplateRef<HTMLInputElement>('pathInput')
const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
const selected = shallowRef<File>()
const target = ref('')
const conflict = ref(false)
const error = ref('')
const notice = ref('')
const progress = ref('')
const readPercent = ref<number>()
const busy = computed(() => !!progress.value)
const crumbs = computed(() => {
  const parts = path.value.split('/').filter(Boolean)
  return parts.map((name, i) => ({ name, path: '/' + parts.slice(0, i + 1).join('/') }))
})
const parent = computed(() => path.value.slice(0, path.value.lastIndexOf('/')) || '/')
const child = (name: string) => `${path.value === '/' ? '' : path.value}/${name}`
const existing = computed(() => entries.value.find(entry => entry.name === target.value))
const invalid = computed(() => {
  if (!selected.value) return ''
  if (selected.value.size > limit) return '文件超过 2 MiB，请重新选择。'
  if (!target.value || ['.', '..'].includes(target.value) || target.value.includes('/')) return '请填写当前目录中的文件名，不能包含 /。'
  if (existing.value && existing.value.type !== 'file') return '不能覆盖目录、符号链接或挂载点，请更换文件名。'
  return ''
})
const overwrite = computed(() => !invalid.value && (!!existing.value || conflict.value))

let controller: AbortController
function post<T>(action: 'list' | 'upload' | 'download', data: object) {
  return request<T>(`/api/machines/files/${action}`, {
    method: 'POST', signal: controller.signal, body: JSON.stringify({ id: props.id, ...data }),
  })
}

function resetUpload() {
  selected.value = undefined
  conflict.value = false
  target.value = ''
  error.value = ''
}

function editPath() {
  draft.value = path.value || props.home || '/'
  editing.value = true
  nextTick(() => pathInput.value?.select())
}

async function load(directory?: string, keepNotice = false) {
  if (busy.value) return
  const { signal } = controller
  progress.value = '正在读取目录…'
  error.value = ''
  if (!keepNotice) notice.value = ''
  try {
    const result = await post<{ path: string; entries: FileEntry[] }>('list', { path: directory })
    if (signal.aborted) return
    if (path.value !== result.path) resetUpload()
    path.value = result.path
    entries.value = result.entries.sort((a, b) => Number(b.type === 'directory') - Number(a.type === 'directory') || names.compare(a.name, b.name))
    editing.value = false
  } catch (failure) {
    if (!signal.aborted) error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    if (!signal.aborted) progress.value = ''
  }
}

function chooseFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || busy.value) return
  resetUpload()
  notice.value = ''
  selected.value = file
  target.value = file.name
}

function encode(file: File, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onprogress = event => {
      if (!signal.aborted && event.total) readPercent.value = 100 * event.loaded / event.total
    }
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(new Error('无法读取所选文件。'))
    reader.readAsDataURL(file)
  })
}

async function upload(confirmed: boolean) {
  const file = selected.value
  if (!file || busy.value || editing.value || invalid.value || confirmed !== overwrite.value) return
  const { signal } = controller
  const destination = child(target.value)
  progress.value = '正在读取本地文件…'
  error.value = notice.value = ''
  try {
    const content = await encode(file, signal)
    if (signal.aborted) return
    readPercent.value = undefined
    progress.value = `正在上传 ${target.value}（${formatBytes(file.size)}）…`
    const result = await post<{ exists?: boolean; size?: number }>('upload', { path: destination, content, overwrite: confirmed })
    if (signal.aborted) return
    if (result.exists) {
      conflict.value = true
      return
    }
    notice.value = `已上传 ${target.value}（${formatBytes(result.size)}）`
    resetUpload()
    progress.value = ''
    await load(path.value, true)
  } catch (failure) {
    if (!signal.aborted) error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    if (!signal.aborted) {
      progress.value = ''
      readPercent.value = undefined
    }
  }
}

async function download(entry: FileEntry) {
  if (busy.value || entry.type !== 'file') return
  const { signal } = controller
  error.value = notice.value = ''
  if (entry.size > limit) {
    error.value = '文件超过 2 MiB，无法在浏览器内下载。'
    return
  }
  progress.value = `正在下载 ${entry.name}（${formatBytes(entry.size)}）…`
  try {
    const result = await post<{ content: string; size: number }>('download', { path: child(entry.name) })
    if (signal.aborted) return
    const bytes = Uint8Array.from(atob(result.content), char => char.charCodeAt(0))
    if (bytes.length !== result.size || bytes.length > limit) throw new Error('文件大小异常，请重新下载。')
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = entry.name
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    notice.value = `已交给浏览器保存 ${entry.name}`
  } catch (failure) {
    if (!signal.aborted) error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    if (!signal.aborted) progress.value = ''
  }
}

watch([() => props.id, () => props.home], (_, __, onCleanup) => {
  controller = new AbortController()
  onCleanup(() => controller.abort())
  resetUpload()
  path.value = progress.value = notice.value = ''
  entries.value = []
  readPercent.value = undefined
  editing.value = false
  load(props.home || undefined)
}, { immediate: true })
</script>

<template>
  <section class="panel cd-files">
    <div class="panel-head cd-head">
      <h3><FolderOpen :size="17" />虚拟机文件<span v-if="path" class="muted">{{ entries.length }} 项</span></h3>
      <div class="actions">
        <span class="muted">单个文件 ≤ 2 MiB</span>
        <button class="btn icon" aria-label="刷新目录" title="刷新目录" :disabled="busy" @click="load(path || props.home || undefined)">
          <RefreshCw :class="{ 'cd-spin': busy }" :size="15" />
        </button>
        <input ref="fileInput" type="file" hidden :disabled="busy || !path" @change="chooseFile" />
        <button class="btn small primary" :disabled="busy || !path || editing" @click="fileInput?.click()"><Upload :size="15" />{{ selected ? '重新选择' : '上传文件' }}</button>
      </div>
    </div>
    <div class="cd-tools cd-file-tools">
      <form v-if="editing" class="actions cd-path-form" @submit.prevent="load(draft)" @keydown.esc="editing = false">
        <input ref="pathInput" v-model="draft" class="mono" aria-label="目录路径" required spellcheck="false" :disabled="busy" />
        <button class="btn small" :disabled="busy">打开</button>
        <button class="btn icon" type="button" aria-label="取消编辑路径" :disabled="busy" @click="editing = false"><X :size="16" /></button>
      </form>
      <div v-else class="actions cd-path-form">
        <button class="btn icon" aria-label="主目录" title="主目录" :disabled="busy" @click="load(props.home || undefined)"><House :size="16" /></button>
        <button class="btn icon" aria-label="上一级" title="上一级" :disabled="busy || !path || path === '/'" @click="load(parent)"><ArrowUp :size="16" /></button>
        <nav class="cd-crumbs" aria-label="当前路径">
          <button :disabled="busy" :aria-current="path === '/' ? 'page' : undefined" @click="load('/')"><FolderRoot :size="16" />根目录</button>
          <template v-for="part in crumbs" :key="part.path">
            <ChevronRight :size="13" /><button :disabled="busy" :aria-current="part.path === path ? 'page' : undefined" @click="load(part.path)">{{ part.name }}</button>
          </template>
        </nav>
        <button class="btn icon" title="编辑路径" aria-label="编辑路径" :disabled="busy" @click="editPath"><Pencil :size="15" /></button>
      </div>
    </div>
    <div v-if="selected" class="cd-upload">
      <div class="cd-tools">
        <span>{{ selected.name }}（{{ formatBytes(selected.size) }}）</span>
        <button class="btn icon" aria-label="取消上传" :disabled="busy" @click="resetUpload"><X :size="15" /></button>
      </div>
      <div class="actions">
        <input v-model="target" class="mono" required spellcheck="false" :disabled="busy" aria-label="目标文件名" placeholder="当前目录中的文件名" @input="conflict = false; error = ''" />
        <button v-if="overwrite" class="btn small danger" :disabled="busy || editing" @click="upload(true)">确认覆盖</button>
        <button v-else class="btn small primary" :disabled="busy || editing || !!invalid" @click="upload(false)">确认上传</button>
      </div>
      <span v-if="invalid" class="destructive" role="alert">{{ invalid }}</span>
      <span v-else-if="overwrite" class="cd-warning" role="alert"><bdi>{{ child(target) }}</bdi> 已存在，覆盖后无法恢复原内容。可修改文件名另存。</span>
      <span v-else class="muted">上传到 <bdi>{{ child(target) }}</bdi></span>
    </div>
    <p v-if="progress" class="cd-file-message transfer" role="status">
      {{ progress }}<progress :value="readPercent" max="100" :aria-label="progress" />
    </p>
    <p v-if="error" class="notice error cd-file-message" role="alert">{{ error }}</p>
    <p v-if="notice" class="notice cd-file-message cd-success" role="status"><Check :size="15" />{{ notice }}</p>
    <div v-if="entries.length" class="table-scroll cd-file-list" :aria-busy="busy">
      <table aria-label="当前目录内容">
        <thead><tr><th>名称</th><th>权限</th><th>大小</th><th>操作</th></tr></thead>
        <tbody>
          <tr v-for="entry in entries" :key="entry.name">
            <td>
              <button v-if="entry.type === 'directory'" class="cd-file-name cd-folder" :disabled="busy" @click="load(child(entry.name))"><Folder :size="17" />{{ entry.name }}</button>
              <span v-else class="cd-file-name"><File v-if="entry.type === 'file'" :size="17" /><FileSymlink v-else :size="17" />{{ entry.name }}</span>
            </td>
            <td class="mono muted">{{ entry.permissions }}</td>
            <td class="mono">{{ entry.type === 'file' ? formatBytes(entry.size) : '—' }}</td>
            <td>
              <button v-if="entry.type === 'file'" class="btn icon" :aria-label="`下载 ${entry.name}`" title="下载" :disabled="busy" @click="download(entry)"><Download :size="15" /></button>
              <span v-else-if="entry.type === 'other'" class="muted" title="符号链接、挂载点和特殊文件仅显示名称与权限">不支持</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-else-if="path && !busy" class="cd-empty" role="status"><FolderOpen :size="26" />目录为空</div>
  </section>
</template>

<style scoped>
input[hidden] { display: none; }
.cd-crumbs button, .cd-upload bdi { white-space: pre-wrap; overflow-wrap: anywhere; }
.transfer { display: grid; gap: 6px; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.transfer progress { width: 100%; height: 5px; accent-color: var(--accent); }
</style>
