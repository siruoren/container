<script setup lang="ts" generic="T extends string | number | boolean">
import { computed, nextTick, ref, shallowRef, useId, watch } from 'vue'
import { Check, ChevronDown } from '@lucide/vue'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  options: readonly { value: T; label: string; disabled?: boolean }[]
  placeholder?: string
  disabled?: boolean
}>()
const model = defineModel<T>({ required: true })
const id = useId()
const trigger = ref<HTMLButtonElement>()
const list = ref<HTMLElement>()
const host = shallowRef<HTMLElement>()
const selected = computed(() => props.options.findIndex(option => option.value === model.value))
const label = computed(() => props.options[selected.value]?.label ?? props.placeholder ?? '请选择')
const enabled = computed(() => props.options.flatMap((option, index) => option.disabled ? [] : [index]))
const active = ref(-1)
let prefix = ''
let lastKey = 0

function close() {
  host.value = undefined
  active.value = -1
  prefix = ''
}

function highlight(index: number) {
  active.value = index
  nextTick(() => list.value?.children[index]?.scrollIntoView({ block: 'nearest' }))
}

function open(fromEnd = false) {
  const button = trigger.value
  if (!button || button.matches(':disabled')) return
  // Safari 点击按钮时不会自动聚焦。弹层须留在模态框内，避免被 dialog 设为 inert。
  button.focus({ preventScroll: true })
  host.value = button.closest('dialog') ?? document.body
  highlight(enabled.value.includes(selected.value) ? selected.value : enabled.value.at(fromEnd ? -1 : 0)!)
}

function choose(index: number) {
  const button = trigger.value
  const option = props.options[index]
  if (!button || button.matches(':disabled') || !option || option.disabled) return
  close()
  button.focus({ preventScroll: true })
  if (model.value === option.value) return
  model.value = option.value
  // 保留表单级 change 监听（例如修改选项后清除校验错误）。
  button.dispatchEvent(new Event('change', { bubbles: true }))
}

function navigate(event: KeyboardEvent) {
  if (event.isComposing || event.ctrlKey || event.metaKey) return
  const { key } = event
  const indices = enabled.value
  if (key === 'Escape' && host.value) {
    event.stopPropagation()
    close()
  } else if (key === 'Enter' || key === ' ') {
    if (host.value) choose(active.value)
    else open()
  } else if (key === 'ArrowDown' || key === 'ArrowUp') {
    if (!host.value) open(key === 'ArrowUp')
    else {
      const next = indices.indexOf(active.value) + (key === 'ArrowDown' ? 1 : -1)
      highlight(indices[Math.max(0, Math.min(indices.length - 1, next))])
    }
  } else if (key === 'Home' || key === 'End') {
    if (!host.value) open()
    highlight(indices.at(key === 'Home' ? 0 : -1)!)
  } else if (key.length === 1 && !event.altKey) {
    if (!host.value) open()
    const letter = key.toLocaleLowerCase()
    prefix = event.timeStamp - lastKey < 600 && prefix !== letter ? prefix + letter : letter
    lastKey = event.timeStamp
    const start = indices.indexOf(active.value) + (prefix.length === 1 ? 1 : 0)
    const match = [...indices.slice(start), ...indices.slice(0, start)]
      .find(index => {
        const { label, value } = props.options[index]
        return label.toLocaleLowerCase().startsWith(prefix) || (typeof value === 'string' && value.toLocaleLowerCase().startsWith(prefix))
      })
    if (match !== undefined) highlight(match)
  } else return // Tab 按默认顺序移动焦点，blur 收起选项。
  event.preventDefault()
}

function position() {
  const popup = list.value
  if (!popup || !trigger.value) return
  const rect = trigger.value.getBoundingClientRect()
  const view = window.visualViewport
  const left = (view?.offsetLeft ?? 0) + 8
  const top = (view?.offsetTop ?? 0) + 8
  const width = (view?.width ?? document.documentElement.clientWidth) - 16
  const bottom = top + (view?.height ?? window.innerHeight) - 16
  if (rect.bottom < top || rect.top > bottom || rect.right < left || rect.left > left + width) return close()
  const below = bottom - rect.bottom - 5
  const above = rect.top - top - 5
  popup.style.minWidth = `${Math.min(width, Math.max(128, rect.width))}px`
  popup.style.maxWidth = `${Math.min(width, Math.max(380, rect.width))}px`
  // 先按换行后的内容选方向，再限制为该侧可用高度。短列表能放下时优先向下展开。
  const up = below < Math.min(300, popup.scrollHeight + 2) && above > below
  popup.style.maxHeight = `${Math.max(0, Math.min(300, up ? above : below))}px`
  const size = popup.getBoundingClientRect()
  popup.style.left = `${Math.max(left, Math.min(rect.left, left + width - size.width))}px`
  popup.style.top = `${up ? rect.top - size.height - 5 : rect.bottom + 5}px`
}

watch([enabled, () => props.disabled], ([indices, disabled]) => {
  if (!host.value) return
  if (disabled || !indices.length) close()
  else if (!indices.includes(active.value)) highlight(indices[0])
})

watch(list, (popup, _, cleanup) => {
  if (!popup) return
  position()
  const listeners = new AbortController()
  const { signal } = listeners
  document.addEventListener('pointerdown', event => {
    if (!popup.contains(event.target as Node) && !trigger.value?.contains(event.target as Node)) close()
  }, { capture: true, signal })
  document.addEventListener('scroll', event => {
    if (event.target !== popup) position()
  }, { capture: true, signal })
  window.addEventListener('resize', position, { signal })
  window.visualViewport?.addEventListener('resize', position, { signal })
  window.visualViewport?.addEventListener('scroll', position, { signal })
  const observer = new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) close() })
  observer.observe(trigger.value!)
  const resize = new ResizeObserver(() => {
    position()
    popup.children[active.value]?.scrollIntoView({ block: 'nearest' })
  })
  resize.observe(trigger.value!)
  resize.observe(popup)
  cleanup(() => { listeners.abort(); observer.disconnect(); resize.disconnect() })
}, { flush: 'post' })
</script>

<template>
  <button ref="trigger" v-bind="$attrs" type="button" role="combobox" class="select-field"
    :title="label" :data-value="model" :disabled="disabled || !enabled.length"
    aria-haspopup="listbox" :aria-expanded="!!host" :aria-controls="host ? id : undefined"
    :aria-activedescendant="host ? `${id}-${active}` : undefined"
    @click="host ? close() : open()" @blur="close" @keydown="navigate">
    <span :class="{ muted: selected < 0 }">{{ label }}</span>
    <ChevronDown :size="15" aria-hidden="true" />
  </button>
  <Teleport v-if="host" :to="host">
    <div :id="id" ref="list" class="select-list" role="listbox" :aria-label="$attrs['aria-label'] as string" @mousedown.prevent>
      <div v-for="(option, index) in options" :id="`${id}-${index}`" :key="index" role="option"
        :data-value="option.value" :aria-selected="index === selected" :aria-disabled="option.disabled"
        :class="{ active: index === active }" @click="choose(index)">
        <span>{{ option.label }}</span>
        <Check v-if="index === selected" :size="16" aria-hidden="true" />
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.select-field {
  appearance: none; display: flex; align-items: center; justify-content: space-between; gap: 6px;
  width: 100%; min-width: 0; height: 38px; padding: 0 9px 0 11px;
  border: 1px solid var(--line); border-radius: 8px; background: var(--panel);
  font-size: 13px; font-weight: 400; color: var(--ink); text-align: left;
  transition: border-color .15s, box-shadow .15s, background .15s;
}
.select-field span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.select-field svg { color: var(--muted); transition: transform .15s; }
.select-field:hover:enabled { border-color: color-mix(in srgb, var(--muted) 42%, var(--line)); }
.select-field:is(:focus-visible, [aria-expanded=true]):enabled {
  outline: 0; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft);
}
.select-field[aria-expanded=true] svg { color: var(--accent); transform: rotate(180deg); }
.select-list {
  position: fixed; z-index: 30; width: max-content; overflow: auto; overscroll-behavior: contain;
  padding: 5px; scroll-padding: 5px; scrollbar-width: thin; background: var(--panel); color: var(--ink);
  border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--lift); font-size: 13px;
}
.select-list [role=option] {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  min-height: 36px; padding: 7px 10px; border-radius: 7px; cursor: pointer; overflow-wrap: anywhere;
}
.select-list [aria-disabled=true] { color: var(--muted); opacity: .65; cursor: not-allowed; }
.select-list [role=option]:hover:not([aria-disabled=true]), .select-list .active { background: var(--soft); }
.select-list [role=option][aria-selected=true] { background: var(--accent-soft); color: var(--accent); font-weight: 550; }
.select-list .active[aria-selected=false] { box-shadow: inset 0 0 0 1px var(--accent); }
@media (pointer: coarse) {
  .select-list [role=option] { min-height: 44px; }
}
@media (forced-colors: active) {
  .select-field:focus-visible:enabled, .select-list .active { outline: 2px solid Highlight; outline-offset: -2px; }
}
</style>
