<script setup lang="ts">
import { Button } from '@heroui/react/button'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'

const props = defineProps<{ label: string; disabled?: boolean }>()
const emit = defineEmits<{ press: [] }>()
const mountPoint = useTemplateRef<HTMLSpanElement>('mountPoint')
let root: Root | undefined

/** 将 HeroUI 按钮挂载到独立的 React 根节点，动作由 Vue 处理。 */
function renderButton() {
  root?.render(createElement(Button, {
    variant: 'primary', isDisabled: props.disabled, onPress: () => emit('press'), children: props.label,
  }))
}

/** 创建 React 根节点并同步按钮状态。 */
onMounted(() => {
  if (!mountPoint.value) return
  root = createRoot(mountPoint.value)
  renderButton()
})
watch(() => [props.label, props.disabled], renderButton)
onBeforeUnmount(() => root?.unmount())
</script>

<template><span ref="mountPoint" class="hero-action"></span></template>
