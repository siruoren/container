<script setup lang="ts">
import { ref, type Component } from 'vue'
import { ChevronDown } from '@lucide/vue'

defineProps<{ icon: Component; title: string; hint?: string }>()
const expanded = ref(false)
</script>

<template>
  <details class="run-section" @toggle="expanded = ($event.currentTarget as HTMLDetailsElement).open">
    <summary role="button" :aria-label="title" :aria-expanded="expanded">
      <component :is="icon" :size="16" aria-hidden="true" />
      <span>{{ title }}</span>
      <span v-if="hint" class="run-summary">{{ hint }}</span>
      <ChevronDown :size="16" aria-hidden="true" />
    </summary>
    <div class="run-content"><slot /></div>
  </details>
</template>
