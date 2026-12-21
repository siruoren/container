<script setup lang="ts">
import { onUnmounted, ref } from 'vue'
import { Check, Copy } from '@lucide/vue'

defineProps<{ label: string; text: string }>()
const feedback = ref('')
let timer: number

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    feedback.value = '已复制'
  } catch {
    feedback.value = '请手动复制'
  }
  window.clearTimeout(timer)
  timer = window.setTimeout(() => { feedback.value = '' }, 2500)
}
onUnmounted(() => window.clearTimeout(timer))
</script>

<template>
  <div class="copy-line">
    <span class="muted">{{ label }}</span>
    <code>{{ text || '—' }}</code>
    <button v-if="text" class="btn ghost icon" :aria-label="`复制${label}`" :title="`复制${label}`" @click="copy(text)">
      <Check v-if="feedback === '已复制'" /><Copy v-else />
    </button>
    <small v-if="feedback" role="status">{{ feedback }}</small>
  </div>
</template>

<style scoped>
.copy-line { display: flex; align-items: center; flex-wrap: wrap; min-width: 0; gap: 4px 8px; font-size: 12px; }
code { min-width: 0; overflow-wrap: anywhere; user-select: all; }
@container main (max-width: 650px) {
  .copy-line { display: grid; grid-template-columns: minmax(0, 1fr) auto; }
  .copy-line > span { grid-column: 1 / -1; }
}
</style>
