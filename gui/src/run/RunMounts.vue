<script setup lang="ts">
import { computed, ref } from 'vue'
import { HardDrive, Plus } from '@lucide/vue'
import SelectField from '../SelectField.vue'
import RunRow from './RunRow.vue'
import RunSection from './RunSection.vue'

interface Mount {
  id: number
  type: 'volume' | 'named' | 'bind' | 'tmpfs' | 'anonymous'
  volume: string
  named: string
  bind: string
  target: string
  mode: 'rw' | 'ro' | 'custom'
  options: string
  tmpfsOptions: string
}

const props = defineProps<{ volumes: string[] }>()
const types = computed(() => [
  { value: 'volume', label: '已有卷', disabled: !props.volumes.length },
  { value: 'named', label: '输入卷名' },
  { value: 'bind', label: '本机路径' },
  { value: 'tmpfs', label: '临时内存 (tmpfs)' },
  { value: 'anonymous', label: '匿名卷' },
] as const)
const modes = [
  { value: 'rw', label: '读写' }, { value: 'ro', label: '只读' }, { value: 'custom', label: '自定义' },
] as const
const volumeOptions = computed(() => props.volumes.map(value => ({ value, label: value })))
const rows = ref<Mount[]>([])
let nextId = 0
function add() {
  rows.value.push({
    id: ++nextId, type: props.volumes.length ? 'volume' : 'bind', volume: '', named: '', bind: '',
    target: '', mode: 'rw', options: '', tmpfsOptions: '',
  })
}

function sourceError(path: string) {
  if (!path || path.includes(':') || (!path.includes('/') && path !== '.' && path !== '..')) return '请填写本机路径，如 /Users/me/data'
}

function targetError(path: string, index: number) {
  if (!path.startsWith('/') || path.includes(':')) return '容器路径需为绝对路径，且不能包含冒号'
  if (rows.value.slice(0, index).some(row => row.target === path)) return '容器路径已被其他挂载使用'
}

function serialize(row: Mount) {
  if (row.type === 'anonymous') return row.target
  if (row.type === 'tmpfs') return row.target + (row.tmpfsOptions ? `:${row.tmpfsOptions}` : '')
  const options = row.mode === 'custom' ? row.options : row.mode === 'ro' ? 'ro' : ''
  return `${row[row.type]}:${row.target}${options ? `:${options}` : ''}`
}
const volumes = computed(() => rows.value.filter(row => row.type !== 'tmpfs').map(serialize))
const tmpfs = computed(() => rows.value.filter(row => row.type === 'tmpfs').map(serialize))
defineExpose({ volumes, tmpfs })
</script>

<template>
  <RunSection title="存储挂载" :icon="HardDrive" :hint="rows.length ? `${rows.length} 项` : '存储卷、本机路径或临时内存'">
    <RunRow v-for="(row, index) in rows" :key="row.id" title="挂载" class="mount-row" :class="row.type" @remove="rows.splice(index, 1)">
      <label class="dialog-field mount-type">挂载类型
        <SelectField v-model="row.type" aria-label="挂载类型" :options="types" />
      </label>
      <label v-if="row.type === 'volume'" class="dialog-field mount-source">存储卷
        <SelectField v-model="row.volume" aria-label="存储卷" placeholder="选择存储卷" :options="volumeOptions"
          aria-required="true" :data-error="props.volumes.includes(row.volume) ? undefined : '请选择存储卷'" />
      </label>
      <label v-else-if="row.type === 'named'" class="dialog-field mount-source">卷名
        <input v-model.trim="row.named" placeholder="app-data"
          :data-error="/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(row.named) ? undefined : '卷名需以字母或数字开头，可包含点、短横线和下划线'" />
      </label>
      <label v-else-if="row.type === 'bind'" class="dialog-field mount-source">本机路径
        <input v-model.trim="row.bind" placeholder="/Users/me/data" :data-error="sourceError(row.bind)" />
      </label>
      <label class="dialog-field mount-target">容器路径
        <input v-model.trim="row.target" :placeholder="row.type === 'tmpfs' ? '/tmp' : '/data'" :data-error="targetError(row.target, index)" />
      </label>
      <label v-if="row.type === 'tmpfs'" class="dialog-field mount-options">临时挂载选项
        <input v-model.trim="row.tmpfsOptions" placeholder="如 size=64m，可留空" />
      </label>
      <template v-else-if="row.type !== 'anonymous'">
        <label class="dialog-field mount-mode">访问权限
          <SelectField v-model="row.mode" aria-label="访问权限" :options="modes" />
        </label>
        <label v-if="row.mode === 'custom'" class="dialog-field mount-options">挂载选项
          <input v-model.trim="row.options" placeholder="用逗号分隔" :data-error="!row.options || row.options.includes(':') ? '请填写不含冒号的挂载选项' : undefined" />
        </label>
      </template>
    </RunRow>
    <button type="button" class="run-add" @click="add"><Plus :size="15" aria-hidden="true" />添加挂载</button>
  </RunSection>
</template>

<style scoped>
.mount-row {
  grid-template-columns: 112px 1fr 1fr 98px 32px;
  grid-template-areas: 'type source target mode delete';
}
.mount-row:has(.mount-mode):has(.mount-options) { grid-template-areas: 'type source target mode delete' 'options options options options options'; }
.mount-row.tmpfs { grid-template-columns: 1fr 1fr 1.4fr 32px; grid-template-areas: 'type target options delete'; }
.mount-row.anonymous { grid-template-columns: 112px 1fr 32px; grid-template-areas: 'type target delete'; }
.mount-type { grid-area: type; }
.mount-source { grid-area: source; }
.mount-target { grid-area: target; }
.mount-mode { grid-area: mode; }
.mount-options { grid-area: options; }
@media (max-width: 620px) {
  .mount-row, .mount-row.tmpfs, .mount-row.anonymous { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 32px; }
  .mount-row { grid-template-areas: 'type mode delete' 'source target target'; }
  .mount-row:has(.mount-mode):has(.mount-options) { grid-template-areas: 'type mode delete' 'source target target' 'options options options'; }
  .mount-row.tmpfs { grid-template-areas: 'type target delete' 'options options options'; }
  .mount-row.anonymous { grid-template-areas: 'type target delete'; }
}
</style>
