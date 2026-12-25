<script setup lang="ts">
import { onMounted, ref } from 'vue'
import {
  Boxes, CircleAlert, CircleCheck, CircleDashed, Cpu, Globe, Layers, Package,
  Plug, PanelsTopLeft,
} from '@lucide/vue'
import { fetchSoftware, type SoftwareItem } from './api'

defineEmits<{ (event: 'navigate', view: string): void }>()

const items = ref<SoftwareItem[]>([])
const loaded = ref(false)

const icons: Record<string, typeof Package> = {
  container: Package,
  kernel: Cpu,
  docker: PanelsTopLeft,
  compose: Layers,
  buildx: Layers,
  plugins: Plug,
  mirror: Globe,
  'cluster-shim': Boxes,
}

const statusText: Record<SoftwareItem['status'], string> = {
  ok: '已安装',
  missing: '未安装',
  unknown: '未配置',
}

onMounted(async () => {
  try {
    items.value = await fetchSoftware()
  } catch {
    items.value = []
  } finally {
    loaded.value = true
  }
})
</script>

<template>
  <section class="panel software" aria-label="软件">
    <p v-if="loaded && !items.length" class="software-empty">暂未检测到软件组件，请先运行离线包安装脚本。</p>
    <div v-else class="software-grid">
      <article
        v-for="item in items"
        :key="item.id"
        class="software-card"
        :class="[item.status, { clickable: item.view }]"
        :tabindex="item.view ? 0 : undefined"
        :role="item.view ? 'button' : undefined"
        @click="item.view && $emit('navigate', item.view)"
        @keydown.enter="item.view && $emit('navigate', item.view)"
      >
        <header class="software-head">
          <span class="software-icon" aria-hidden="true">
            <component :is="icons[item.id] ?? Package" :size="22" />
          </span>
          <h3>{{ item.name }}</h3>
          <span class="software-status" :class="item.status">
            <CircleCheck v-if="item.status === 'ok'" :size="14" />
            <CircleAlert v-else-if="item.status === 'missing'" :size="14" />
            <CircleDashed v-else :size="14" />
            {{ statusText[item.status] }}
          </span>
        </header>
        <p class="software-detail">{{ item.detail }}</p>
        <footer v-if="item.view" class="software-open">打开相关页面 →</footer>
      </article>
    </div>
  </section>
</template>

<style scoped>
.software {
  padding: 18px;
}

.software-empty {
  margin: 0;
  color: var(--muted, #6b7280);
}

.software-grid {
  display: grid;
  gap: 14px;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
}

.software-card {
  border: 1px solid var(--border, #e5e7eb);
  border-radius: 12px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.software-card.clickable {
  cursor: pointer;
  transition: border-color 0.15s ease, transform 0.15s ease;
}

.software-card.clickable:hover,
.software-card.clickable:focus-visible {
  border-color: var(--accent, #2563eb);
  transform: translateY(-1px);
}

.software-head {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.software-head h3 {
  margin: 0;
  font-size: 14px;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.software-icon {
  display: inline-flex;
  color: var(--accent, #2563eb);
}

.software-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  white-space: nowrap;
}

.software-status.ok {
  color: #16a34a;
}

.software-status.missing {
  color: #dc2626;
}

.software-status.unknown {
  color: #d97706;
}

.software-detail {
  margin: 0;
  font-size: 12px;
  color: var(--muted, #6b7280);
  word-break: break-all;
}

.software-open {
  font-size: 12px;
  color: var(--accent, #2563eb);
}
</style>
