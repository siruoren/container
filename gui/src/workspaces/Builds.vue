<script setup lang="ts">
import { computed } from 'vue'
import { Blocks, Hammer, Play, Square, Trash2 } from '@lucide/vue'
import { fetchBuilders } from '../api'
import { formatBytes } from '../format'
import RequestState from './RequestState.vue'
import StatusBadge from './StatusBadge.vue'
import { useResource, type WorkspaceEvents } from './useResource'

const props = defineProps<{ refreshKey: number }>()
const emit = defineEmits<WorkspaceEvents>()
const builders = useResource(fetchBuilders, () => props.refreshKey)
// builder status 只查询名为 buildkit 的构建器，未创建时返回空数组。
const builder = computed(() => builders.data?.[0])
</script>

<template>
  <article class="panel">
    <div class="panel-body build-start">
      <div>
        <h3>从本地目录构建</h3>
        <span class="rw-sub">选择构建上下文并指定镜像标签。默认使用目录中的 Dockerfile。</span>
      </div>
      <button class="btn primary" @click="emit('operation', 'build')"><Hammer :size="16" />构建镜像</button>
    </div>
  </article>
  <article class="panel" :aria-busy="builders.pending">
    <header class="panel-head">
      <div class="rw-heading">
        <Blocks :size="18" /><h3>BuildKit 构建器</h3>
        <StatusBadge v-if="builder" :state="builder.state" />
      </div>
      <div v-if="builders.data" class="actions">
        <button v-if="builder?.state === 'running'" class="btn small" :disabled="builders.pending" @click="emit('operation', 'builderStop')">
          <Square :size="14" />停止
        </button>
        <button v-else class="btn small" :disabled="builders.pending || builder?.state === 'stopping'" @click="emit('operation', 'builderStart')">
          <Play :size="14" />启动构建器
        </button>
        <button v-if="builder" class="btn small destructive" :disabled="builders.pending || builder.state !== 'stopped'" title="停止后可删除构建器" @click="emit('operation', 'builderDelete')">
          <Trash2 :size="14" />删除
        </button>
      </div>
    </header>
    <RequestState :request="builders" empty="尚未创建构建器，首次构建时会自动启动。">
      <dl v-if="builder" class="panel-body rw-properties">
        <div><dt>名称</dt><dd>{{ builder.id }}</dd></div>
        <div><dt>CPU</dt><dd>{{ builder.cpus ?? '—' }}</dd></div>
        <div><dt>内存</dt><dd>{{ formatBytes(builder.memory) }}</dd></div>
        <div><dt>IP 地址</dt><dd class="mono">{{ builder.ip ?? '—' }}</dd></div>
        <div class="image"><dt>构建器镜像</dt><dd class="mono">{{ builder.image ?? '—' }}</dd></div>
      </dl>
    </RequestState>
  </article>
</template>

<style scoped>
.build-start { display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; }
.build-start .btn { flex: none; }
.image { grid-column: 1 / -1; }
</style>
