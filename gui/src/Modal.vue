<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { X } from '@lucide/vue'
import './dialogs.css'

const props = defineProps<{ title: string; busy?: boolean; wide?: boolean }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const titleId = useId()
const pressedOutside = ref(false)

function requestClose() {
  if (!props.busy) emit('close')
}

onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => dialog.value?.close())
</script>

<template>
  <dialog
    ref="dialog" class="gui-modal" :class="{ 'gui-modal-wide': wide }"
    :aria-labelledby="titleId" :aria-busy="busy"
    @cancel.prevent="requestClose"
    @pointerdown="pressedOutside = $event.target === dialog"
    @click.self="pressedOutside && requestClose()"
  >
    <header class="gui-modal-header">
      <h2 :id="titleId">{{ title }}</h2>
      <button type="button" class="btn icon" aria-label="关闭" :disabled="busy" @click="requestClose">
        <X :size="18" aria-hidden="true" />
      </button>
    </header>
    <div class="gui-modal-body"><slot /></div>
    <footer v-if="$slots.footer" class="gui-modal-footer"><slot name="footer" /></footer>
  </dialog>
</template>
