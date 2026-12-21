<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Box, CornerDownLeft, HardDrive, Layers, Search } from '@lucide/vue'
import Modal from './Modal.vue'
import { pages, type View } from './navigation'

const props = defineProps<{ containers: string[], images: string[], volumes: string[] }>()
const emit = defineEmits<{ close: [], jump: [view: View, name?: string] }>()
const query = ref('')
const selected = ref(0)
const list = ref<HTMLElement>()
const results = computed(() => {
  const term = query.value.trim().toLowerCase()
  const links = pages.filter(p => `${p.name} ${p.id} ${p.group}`.toLowerCase().includes(term))
    .map(p => ({ ...p, target: undefined }))
  const resources = (['containers', 'images', 'volumes'] as const).flatMap(id =>
    props[id].filter(name => name && name.toLowerCase().includes(term)).slice(0, 10).map(name => ({
      name, target: name, id, icon: { containers: Box, images: Layers, volumes: HardDrive }[id],
      group: { containers: '容器', images: '镜像', volumes: '存储卷' }[id],
    })))
  return [...links, ...resources]
})
watch(query, () => { selected.value = 0; list.value?.scrollTo(0, 0) })
function move(step: number) {
  const count = results.value.length
  if (!count) return
  selected.value = (selected.value + step + count) % count
  list.value?.children[selected.value]?.scrollIntoView({ block: 'nearest' })
}
function pick(index: number) {
  const result = results.value[index]
  if (result) emit('jump', result.id, result.target)
}
</script>

<template>
  <Modal title="快速跳转" @close="emit('close')">
    <label class="search-field"><Search :size="16" />
      <input v-model="query" autofocus type="search" placeholder="查找页面、容器、镜像或存储卷" aria-label="搜索页面与资源"
        @keydown.down.prevent="move(1)" @keydown.up.prevent="move(-1)" @keydown.enter.prevent="!$event.isComposing && pick(selected)" />
    </label>
    <div ref="list" class="jump-list">
      <button v-for="(row, index) in results" :key="`${row.id}-${row.name}`" :class="{ chosen: selected === index }" @click="pick(index)" @focus="selected = index">
        <component :is="row.icon" :size="16" /><span>{{ row.name }}</span><small>{{ row.group }}</small><CornerDownLeft :size="14" />
      </button>
      <p v-if="!results.length" class="empty">没有匹配的页面或资源</p>
    </div>
  </Modal>
</template>
