<script setup lang="ts">
import { computed, useId } from 'vue'
import SelectField from '../SelectField.vue'
import type { mirrorOptions } from '../../machineMirrors'

const props = defineProps<{
  options: ReturnType<typeof mirrorOptions>
  disableDefault?: boolean
}>()
const mirror = defineModel<string>({ required: true })
const fieldId = useId()
const choices = computed(() => props.options.map(option => ({
  value: option.id,
  label: option.name + (option.recommended ? '（本地推荐）' : ''),
  disabled: props.disableDefault && option.id === 'default',
})))
const selected = computed(() => props.options.find(option => option.id === mirror.value))
const recommended = computed(() => props.options.filter(option => option.recommended))
</script>

<template>
  <div class="source-picker">
    <div class="source-field">
      <div class="source-label">
        <label :for="fieldId">软件源</label>
        <small v-if="recommended.length && !selected?.recommended">
          本地推荐 · {{ recommended[0].name }}<template v-if="recommended.length > 1"> 等 {{ recommended.length }} 个</template>
        </small>
      </div>
      <SelectField :id="fieldId" v-model="mirror" aria-label="软件源" :options="choices" :aria-describedby="`${fieldId}-url`" />
      <small :id="`${fieldId}-url`" class="mono">{{ selected?.url }}</small>
    </div>
    <slot />
  </div>
</template>

<style scoped>
.source-picker, .source-label { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.source-picker { min-width: 0; align-self: start; overflow-wrap: anywhere; }
.source-field { flex: 1 1 245px; min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; }
.source-label { justify-content: space-between; row-gap: 2px; }
.source-label label { font-size: 13px; font-weight: 550; }
</style>
