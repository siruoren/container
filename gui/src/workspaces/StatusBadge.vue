<script setup lang="ts">
const labels: Record<string, string> = {
  running: '运行中', stopped: '已停止', stopping: '正在停止', degraded: '部分异常', unknown: '未知',
}
defineProps<{ state?: string }>()
</script>

<template>
  <span class="badge" :class="{ good: state === 'running', warn: state === 'degraded' || state === 'stopping' }">
    {{ state ? labels[state] ?? state : '未知' }}
  </span>
</template>

<style scoped>
.warn { color: var(--warning); }
</style>
