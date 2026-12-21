<script setup lang="ts">
import { onBeforeUnmount, ref, useId } from 'vue'
import { Ellipsis } from '@lucide/vue'

defineProps<{ label: string, text?: string }>()
const id = useId()
const menu = ref<HTMLElement>()
const trigger = ref<HTMLButtonElement>()

// 使用浏览器顶层渲染，表格横向滚动时仍可完整显示操作菜单。
function position() {
  const el = menu.value!
  if (!el.matches(':popover-open')) return
  const anchor = trigger.value!.getBoundingClientRect()
  const below = window.innerHeight - anchor.bottom
  const up = below < el.offsetHeight + 16 && anchor.top > below
  el.style.maxHeight = `${Math.max(80, (up ? anchor.top : below) - 16)}px`
  el.style.top = `${up ? Math.max(8, anchor.top - el.offsetHeight - 6) : anchor.bottom + 6}px`
  el.style.left = `${Math.max(8, Math.min(anchor.right - el.offsetWidth, window.innerWidth - el.offsetWidth - 8))}px`
}
function onToggle() {
  if (!menu.value?.matches(':popover-open')) return detach()
  position()
  menu.value.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
  window.addEventListener('resize', position)
  document.addEventListener('scroll', position, true)
}
onBeforeUnmount(detach)
function detach() {
  window.removeEventListener('resize', position)
  document.removeEventListener('scroll', position, true)
}
function close() {
  menu.value?.hidePopover()
}
</script>

<template>
  <button ref="trigger" :class="['btn', text ? '' : 'icon ghost']" :popovertarget="id" :aria-label="label" :title="label" @click.stop>
    <Ellipsis :size="18" />{{ text }}
  </button>
  <div :id="id" ref="menu" class="action-menu" popover="auto" @toggle="onToggle" @click.stop="close">
    <slot />
  </div>
</template>
