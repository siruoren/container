<script setup lang="ts">
import { computed, ref } from 'vue'
import { Braces, Plus, Tags } from '@lucide/vue'
import SelectField from '../SelectField.vue'
import RunRow from './RunRow.vue'
import RunSection from './RunSection.vue'

const props = defineProps<{ environment?: boolean }>()
const title = computed(() => props.environment ? '环境变量' : '标签')
const rows = ref<{ id: number; key: string; value: string; inherit: boolean }[]>([])
const sources = [{ value: false, label: '手动填写' }, { value: true, label: '继承本机' }]
let nextId = 0
function add() {
  rows.value.push({ id: ++nextId, key: '', value: '', inherit: false })
}

// NAME= 是空字符串，只有明确选择继承时才发送不带等号的 NAME。
const values = computed(() => rows.value.map(row => row.inherit ? row.key : `${row.key}=${row.value}`))
defineExpose({ values })
</script>

<template>
  <RunSection :title="title" :icon="environment ? Braces : Tags" :hint="rows.length ? `${rows.length} 项` : ''">
    <RunRow v-for="(row, index) in rows" :key="row.id" class="pair-row" :class="{ environment }" :title="title" @remove="rows.splice(index, 1)">
      <label class="dialog-field pair-key">{{ environment ? '变量名' : '标签名' }}
        <input v-model.trim="row.key" :placeholder="environment ? 'APP_ENV' : 'team'"
          :data-error="!row.key ? `请填写${title}名称` : row.key.includes('=') ? `${title}名称不能包含等号` : undefined" />
      </label>
      <label v-if="environment" class="dialog-field pair-source">变量来源
        <SelectField v-model="row.inherit" aria-label="变量来源" :options="sources" />
      </label>
      <label v-if="!row.inherit" class="dialog-field pair-value">{{ environment ? '变量值' : '标签值' }}
        <input v-model="row.value" :placeholder="environment ? 'production' : 'dev'" />
      </label>
    </RunRow>
    <button type="button" class="run-add" @click="add"><Plus :size="15" aria-hidden="true" />添加{{ title }}</button>
  </RunSection>
</template>

<style scoped>
.pair-row { grid-template-columns: 1fr 1.5fr 32px; grid-template-areas: 'key value delete'; }
.pair-row.environment { grid-template-columns: 1fr 116px 1.3fr 32px; grid-template-areas: 'key source value delete'; }
.pair-key { grid-area: key; }
.pair-source { grid-area: source; }
.pair-value { grid-area: value; }
@media (max-width: 540px) {
  .pair-row.environment { grid-template-columns: 1fr 106px 32px; grid-template-areas: 'key source delete' 'value value value'; }
  .pair-row.environment:not(:has(.pair-value)) { row-gap: 0; }
}
</style>
