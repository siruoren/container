<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { operations, type Operation, type OperationId } from '../operations'
import { performOperation } from './api'

const props = defineProps<{ group: string; customNetworks: boolean; only?: OperationId[] }>()
const emit = defineEmits<{ completed: [] }>()
const choices = computed(() => (Object.entries(operations) as [OperationId, Operation][])
  .filter(([id, operation]) => operation.group === props.group &&
    (!props.only || props.only.includes(id)) &&
    (!operation.macOS26 || props.customNetworks)))
const selected = ref<OperationId>()
const input = ref<Record<string, string>>({})
const operation = computed<Operation | undefined>(() => selected.value && operations[selected.value])
const confirmed = ref(false)
const pending = ref(false)
const output = ref('')
const error = ref('')

/** 在切换资源时选取该资源的第一个可用操作。 */
watch(choices, (available) => { selected.value = available[0]?.[0] }, { immediate: true })

/** 重置参数与操作结果，避免沿用上一个动作的输入。 */
watch(operation, (next) => {
  input.value = Object.fromEntries(next?.fields?.map((field) => [field.key, field.initial ?? '']) ?? [])
  confirmed.value = false
  output.value = ''
  error.value = ''
}, { immediate: true })

/** 运行选定动作并交由外层刷新资源列表。 */
async function submit() {
  if (!selected.value || pending.value) return
  pending.value = true
  error.value = ''
  output.value = ''
  try {
    const { result } = await performOperation(selected.value, input.value, confirmed.value)
    output.value = typeof result === 'string' ? result || '操作完成' : JSON.stringify(result, null, 2)
    emit('completed')
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    pending.value = false
    confirmed.value = false
  }
}
</script>

<template>
  <section v-if="choices.length" class="operation-cards" aria-label="资源操作">
    <form class="panel operation-card" @submit.prevent="submit">
      <h3>资源操作</h3>
      <label for="operation">选择操作</label>
      <select id="operation" v-model="selected" :disabled="pending">
        <option v-for="[id, action] in choices" :key="id" :value="id">{{ action.label }}</option>
      </select>
      <label v-for="field in operation?.fields" :key="field.key">
        {{ field.label }}
        <input v-model="input[field.key]" :required="!field.optional" :disabled="pending" autocomplete="off" />
      </label>
      <label v-if="operation?.confirm" class="confirm-action">
        <input v-model="confirmed" type="checkbox" required /> 确认执行此操作
      </label>
      <button class="primary-button" :disabled="pending">{{ pending ? '执行中…' : '执行' }}</button>
    </form>
    <section class="panel operation-output" aria-live="polite">
      <h3>执行结果</h3>
      <p v-if="error" class="notice error" role="alert">{{ error }}</p>
      <pre v-if="output">{{ output }}</pre>
    </section>
  </section>
</template>
