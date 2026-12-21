<script setup lang="ts">
import { onMounted, useTemplateRef } from 'vue'
import { Trash2 } from '@lucide/vue'

defineProps<{ title: string }>()
const emit = defineEmits<{ remove: [] }>()
const row = useTemplateRef<HTMLDivElement>('row')

// 行由「添加」操作创建，焦点随新行移动，键盘用户可直接开始填写。
onMounted(() => {
  row.value?.querySelector<HTMLElement>('input, [role=combobox]')?.focus({ preventScroll: true })
  row.value?.scrollIntoView({ block: 'nearest' })
})
</script>

<template>
  <div ref="row" class="run-row" role="group" :aria-label="title">
    <slot />
    <button type="button" class="run-delete" :aria-label="`删除${title}`" @click="emit('remove')">
      <Trash2 :size="15" aria-hidden="true" />
    </button>
  </div>
</template>
