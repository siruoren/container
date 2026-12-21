<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import {
  ArrowLeft, ArrowUpFromLine, Box, Braces, BrushCleaning, Download, FileDown, FolderInput,
  Globe, HardDrive, Layers, Play, Plus, Search, SquareTerminal, Tag, Trash2,
} from '@lucide/vue'
import type { OperationId } from '../operations'
import ActionMenu from './ActionMenu.vue'
import ContainerActions from './ContainerActions.vue'
import { formatBytes, formatDate } from './format'
import { imageName, isRunning, stateLabel, volumeName } from './inventory'
import type { InventoryView, DetailTab } from './navigation'
import type { ContainerRecord, ImageRecord, VolumeRecord } from './types'

const ContainerDetail = defineAsyncComponent(() => import('./ContainerDetail.vue'))
const props = defineProps<{
  view: InventoryView
  containers: ContainerRecord[]
  images: ImageRecord[]
  volumes: VolumeRecord[]
  selected?: ContainerRecord
  tab?: DetailTab
  search: string
}>()
const emit = defineEmits<{
  operation: [id: OperationId, values?: Record<string, string>]
  remove: [id: string]
  run: [image?: string, example?: boolean]
  pull: []
  completed: [message: string]
  failed: [message: string]
  inspect: [id?: string, tab?: DetailTab]
}>()
const actions = {
  operation: (id: OperationId, values: Record<string, string>) => emit('operation', id, values),
  remove: (id: string) => emit('remove', id),
  completed: (message: string) => emit('completed', message),
  failed: (message: string) => emit('failed', message),
}
const text = { containers: '容器', images: '镜像', volumes: '存储卷' }
const name = computed(() => text[props.view])
const query = ref(props.search)
const filters = ['全部', '运行中', '未运行']
const filter = ref(0)
const matches = (...fields: (string | undefined)[]) => fields.some(field => field?.toLowerCase().includes(query.value.trim().toLowerCase()))
const listed = computed(() => props.containers.filter(c =>
  (!filter.value || isRunning(c) === (filter.value === 1)) && matches(c.id, c.image, c.ip, ...c.ports?.map(p => String(p.hostPort)) ?? [])
))
const images = computed(() => props.images.map(item => ({ ...item, ref: imageName(item) })).filter(i => matches(i.ref, i.digest)))
const volumes = computed(() => props.volumes.map(item => ({ ...item, ref: volumeName(item) })).filter(v => matches(v.ref, v.driver)))
const count = computed(() => ({ containers: listed.value.length, images: images.value.length, volumes: volumes.value.length })[props.view])
const hasFilter = computed(() => query.value || filter.value)
const mainAction = computed(() => ({ containers: '新建容器', images: '拉取镜像', volumes: '创建卷' })[props.view])
function create() {
  if (props.view === 'containers') emit('run')
  if (props.view === 'images') emit('pull')
  if (props.view === 'volumes') emit('operation', 'volumeCreate')
}
</script>

<template>
  <template v-if="selected">
    <header class="page-title">
      <div class="detail-heading actions">
        <button class="btn icon" aria-label="返回容器列表" title="返回容器列表" @click="emit('inspect')"><ArrowLeft /></button>
        <h1>{{ selected.id }}</h1>
        <span class="badge" :class="{ good: isRunning(selected) }">{{ stateLabel(selected) }}</span>
      </div>
      <ContainerActions :item="selected" detail v-on="actions" />
    </header>
    <ContainerDetail :key="selected.id" :container="selected" :initial-tab="tab" />
  </template>
  <template v-else>
    <header class="page-title">
      <h1>{{ name }} <span class="count">{{ props[view].length }}</span></h1>
      <div class="actions">
        <ActionMenu :label="`${name}管理操作`" text="更多操作">
          <template v-if="view === 'images'">
            <button @click="emit('operation', 'imageLoad')"><FolderInput />导入 OCI 归档</button>
            <button @click="emit('operation', 'imagePrune')"><BrushCleaning />清理闲置镜像</button>
          </template>
          <template v-else-if="view === 'containers'">
            <button @click="emit('run', undefined, true)"><Globe />部署 HTTP 示例</button>
            <button @click="emit('operation', 'prune')"><BrushCleaning />清理已停止的容器</button>
          </template>
          <button v-else @click="emit('operation', 'volumePrune')"><BrushCleaning />清理闲置卷</button>
        </ActionMenu>
        <button class="btn primary" @click="create"><Download v-if="view === 'images'" /><Plus v-else />{{ mainAction }}</button>
      </div>
    </header>
    <section class="panel inventory">
      <div class="panel-head inventory-tools">
        <label class="search-field"><Search :size="16" /><input v-model="query" type="search" :placeholder="view === 'containers' ? '搜索容器、镜像、IP 或端口' : `搜索${name}`" :aria-label="`搜索${name}`" /></label>
        <div v-if="view === 'containers'" class="segmented" aria-label="容器状态筛选">
          <button v-for="(option, index) in filters" :key="option" :aria-pressed="filter === index" @click="filter = index">{{ option }}</button>
        </div>
        <span v-else class="muted">共 {{ count }} 项</span>
      </div>
      <div v-if="!count" class="empty">
        <component :is="view === 'containers' ? Box : view === 'images' ? Layers : HardDrive" :size="30" />
        <h3>{{ hasFilter ? `没有匹配的${name}` : `暂无${name}` }}</h3>
        <button v-if="hasFilter" class="btn small" @click="query = ''; filter = 0">清除筛选</button>
        <button v-else class="btn small" @click="create">{{ mainAction }}</button>
      </div>
      <div v-else class="table-scroll">
        <table v-if="view === 'containers'">
          <thead><tr><th>名称 / 镜像</th><th>状态</th><th class="secondary-col">端口映射</th><th class="extra-col">架构</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="item in listed" :key="item.id">
              <td><button class="resource-link" @click="emit('inspect', item.id)"><Box /><span><b>{{ item.id }}</b><small>{{ item.image }}</small></span></button></td>
              <td><span class="badge" :class="{ good: isRunning(item) }">{{ stateLabel(item) }}</span></td>
              <td class="secondary-col mono">
                <div v-for="port in item.ports" :key="`${port.hostAddress}:${port.hostPort}/${port.proto}`">
                  <a v-if="isRunning(item) && port.hostPort && port.proto !== 'udp' && ['0.0.0.0', '127.0.0.1', undefined].includes(port.hostAddress)" :href="`http://127.0.0.1:${port.hostPort}/`" target="_blank" rel="noopener noreferrer">{{ port.hostPort }} → {{ port.containerPort }}</a>
                  <span v-else>{{ port.hostPort }} → {{ port.containerPort }}</span>
                </div>
                <span v-if="!item.ports?.length" class="muted">—</span>
              </td>
              <td class="extra-col mono">{{ item.architecture ?? item.arch ?? '—' }}</td>
              <td><div class="actions row-controls">
                <button v-if="isRunning(item)" class="btn ghost icon secondary-col" title="打开终端" :aria-label="`打开 ${item.id} 的终端`" @click="emit('inspect', item.id, 'terminal')"><SquareTerminal /></button>
                <ContainerActions :item="item" v-on="actions" />
              </div></td>
            </tr>
          </tbody>
        </table>
        <table v-else-if="view === 'images'">
          <thead><tr><th>镜像 / 摘要</th><th class="secondary-col">平台</th><th>大小</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="item in images" :key="item.ref || item.digest">
              <td><button class="resource-link" :disabled="!item.ref" @click="emit('operation', 'imageInspect', { image: item.ref })"><Layers /><span><b>{{ item.ref || '未命名' }}</b><small :title="item.digest">{{ item.digest?.slice(0, 19) }}</small></span></button></td>
              <td class="mono secondary-col">{{ item.platforms?.join(', ') || '—' }}</td>
              <td class="mono">{{ formatBytes(item.size) }}</td>
              <td><div v-if="item.ref" class="actions row-controls">
                <button class="btn ghost icon" title="从镜像运行" :aria-label="`运行 ${item.ref}`" @click="emit('run', item.ref)"><Play /></button>
                <ActionMenu :label="`${item.ref} 的更多操作`">
                  <button @click="emit('operation', 'imageInspect', { image: item.ref })"><Braces />检查镜像</button>
                  <button @click="emit('operation', 'imageTag', { image: item.ref })"><Tag />添加标签</button>
                  <button @click="emit('operation', 'imagePush', { image: item.ref })"><ArrowUpFromLine />推送镜像</button>
                  <button @click="emit('operation', 'imageSave', { image: item.ref })"><FileDown />保存 OCI 归档</button>
                  <hr /><button class="destructive" @click="emit('remove', item.ref)"><Trash2 />删除镜像</button>
                </ActionMenu>
              </div></td>
            </tr>
          </tbody>
        </table>
        <table v-else>
          <thead><tr><th>卷名称</th><th class="secondary-col">驱动</th><th>大小</th><th class="extra-col">创建时间</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="item in volumes" :key="item.ref">
              <td><button class="resource-link" :disabled="!item.ref" @click="emit('operation', 'volumeInspect', { id: item.ref })"><HardDrive /><b>{{ item.ref || '未命名' }}</b></button></td>
              <td class="mono secondary-col">{{ item.driver ?? '—' }}</td><td class="mono">{{ formatBytes(item.size) }}</td><td class="extra-col">{{ formatDate(item.created) }}</td>
              <td><button class="btn icon ghost destructive" :disabled="!item.ref" :aria-label="`删除卷 ${item.ref}`" title="删除卷" @click="emit('remove', item.ref)"><Trash2 /></button></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </template>
</template>
