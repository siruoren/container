<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RefreshCw, Search } from '@lucide/vue'
import { request } from '../api'
import { useResource } from '../workspaces/useResource'
import RequestState from '../workspaces/RequestState.vue'

const props = defineProps<{ id: string; refreshKey: number }>()
const boot = ref(false)
const filter = ref('')
const logs = useResource(async () => {
  const data = await request<{ logs: string }>(`/api/machines/${encodeURIComponent(props.id)}/logs?boot=${boot.value ? 1 : 0}`)
  return data.logs
})
watch([() => props.id, () => props.refreshKey, boot], () => {
  logs.clear()
  void logs.refresh()
}, { immediate: true })
const lines = computed(() => logs.data?.split('\n').filter(line => line.toLowerCase().includes(filter.value.toLowerCase())).join('\n'))
</script>

<template>
  <section class="panel">
    <div class="panel-head">
      <div class="segmented" role="group" aria-label="日志来源">
        <button :aria-pressed="!boot" @click="boot = false">系统输出</button>
        <button :aria-pressed="boot" @click="boot = true">启动日志</button>
      </div>
      <div class="actions">
        <label class="search-field"><Search :size="15" /><input v-model="filter" type="search" aria-label="筛选日志" placeholder="筛选最近 200 行" /></label>
        <button class="btn icon" aria-label="刷新日志" :disabled="logs.pending" @click="logs.refresh()"><RefreshCw /></button>
      </div>
    </div>
    <RequestState :request="logs">
      <pre v-if="lines" tabindex="0">{{ lines }}</pre>
      <div v-else class="empty">{{ filter ? '没有匹配的日志' : '暂无输出' }}</div>
    </RequestState>
  </section>
</template>

<style scoped>
pre { max-height: 55dvh; padding: 18px 22px; background: #111827; color: #e2e8f0; border-radius: 0 0 14px 14px; line-height: 1.75; white-space: pre-wrap; overflow: auto; overflow-wrap: anywhere; }
.search-field { flex: 1; }
</style>
