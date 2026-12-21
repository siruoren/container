<script setup lang="ts">
import { Archive, Copy, FileDown, FileJson, LoaderCircle, Play, Radio, Square, Trash2, Wrench } from '@lucide/vue'
import { computed, ref } from 'vue'
import type { OperationId } from '../operations'
import { containerAction } from './api'
import ActionMenu from './ActionMenu.vue'
import { isRunning } from './inventory'
import type { ContainerRecord } from './types'

const props = defineProps<{ item: ContainerRecord, detail?: boolean }>()
const emit = defineEmits<{
  operation: [id: OperationId, values: Record<string, string>]
  remove: [id: string]
  completed: [message: string]
  failed: [message: string]
}>()
const busy = ref(false)
const active = computed(() => isRunning(props.item))
const label = computed(() => active.value ? '停止' : '启动')
async function toggle() {
  const id = props.item.id
  const action = active.value ? 'stop' : 'start'
  busy.value = true
  try {
    await containerAction(id, action)
    emit('completed', `${id} 已${action === 'stop' ? '停止' : '启动'}`)
  } catch (reason) {
    emit('failed', reason instanceof Error ? reason.message : String(reason))
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="actions row-controls">
    <button class="btn" :class="detail ? (active ? '' : 'primary') : 'icon ghost'" :disabled="busy" :title="label" :aria-label="`${label} ${item.id}`" @click="toggle">
      <LoaderCircle v-if="busy" class="spin" /><Square v-else-if="active" /><Play v-else />
      <template v-if="detail">{{ label }}</template>
    </button>
    <ActionMenu :label="`${item.id} 的更多操作`" :text="detail ? '更多操作' : undefined">
      <button @click="emit('operation', 'inspect', { id: item.id })"><FileJson />查看配置</button>
      <button @click="emit('operation', 'commit', { id: item.id, image: `${item.id}:snapshot` })"><Archive />保存为镜像</button>
      <button @click="emit('operation', 'copy', { source: `${item.id}:/` })"><Copy />复制文件</button>
      <button @click="emit('operation', 'export', { id: item.id, path: `/tmp/${item.id}.tar` })"><FileDown />导出文件系统</button>
      <button :disabled="!active" @click="emit('operation', 'signal', { id: item.id })"><Radio />发送信号</button>
      <button :disabled="!active" @click="emit('operation', 'clean', { id: item.id })"><Wrench />回收空闲空间</button>
      <hr />
      <button class="destructive" :disabled="busy" @click="emit('remove', item.id)"><Trash2 />删除容器</button>
    </ActionMenu>
  </div>
</template>
