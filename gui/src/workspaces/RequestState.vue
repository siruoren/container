<script setup lang="ts">
import { Inbox, LoaderCircle, RotateCw } from '@lucide/vue'

defineProps<{
  request: { data?: unknown; pending: boolean; error: string; refresh: () => void }
  empty?: string
}>()
</script>

<template>
  <div v-if="request.error" class="panel-body">
    <div class="notice error rw-failure" role="alert">
      <span>{{ request.error }}</span>
      <button class="btn small" @click="request.refresh()"><RotateCw :size="14" />重试</button>
    </div>
  </div>
  <div v-else-if="request.pending && request.data === undefined" class="empty" role="status">
    <LoaderCircle class="rw-spinner" :size="20" /> 正在加载…
  </div>
  <div v-else-if="empty && Array.isArray(request.data) && !request.data.length" class="empty">
    <Inbox :size="24" />{{ empty }}
  </div>
  <slot v-else />
</template>

<style scoped>
.rw-failure { display: flex; gap: 12px; align-items: center; justify-content: space-between; margin: 0; overflow-wrap: anywhere; }
.rw-failure .btn { flex: none; }
.empty { display: flex; flex-direction: column; align-items: center; gap: 10px; }
@media (prefers-reduced-motion: no-preference) {
  .rw-spinner { animation: spin 1s linear infinite; }
}
@keyframes spin { to { transform: rotate(360deg); } }
</style>
