<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useId } from 'vue'
import { Box, Check, ChevronDown, Search, X } from '@lucide/vue'

const props = defineProps<{ images: string[]; autofocus?: boolean; rootfs?: boolean }>()
const image = defineModel<string>({ required: true })
const input = ref<HTMLInputElement>()
const id = useId()
const open = ref(!props.rootfs && !image.value)
const active = ref(-1)
const picker = ref<HTMLElement>()

// Keep the inline list in place until pointer activation is complete. A blur
// on mousedown would otherwise move the next button out from under the click.
let pointing = false
function dismiss() {
  open.value = false
  active.value = -1
}
function focusLeft(event: FocusEvent) {
  if (!pointing && !picker.value?.contains(event.relatedTarget as Node | null)) dismiss()
}
function pointerStart() { pointing = true }
function pointerEnd(event: Event) {
  pointing = false
  if (!picker.value?.contains(event.target as Node)) dismiss()
}
const listeners = new AbortController()
onMounted(() => {
  const options = { capture: true, signal: listeners.signal }
  document.addEventListener('pointerdown', pointerStart, options)
  document.addEventListener('click', pointerEnd, options)
  document.addEventListener('pointercancel', pointerEnd, options)
  document.addEventListener('pointerup', () => { pointing = false }, options)
})
onUnmounted(() => listeners.abort())

// 标签的冒号在最后一个斜杠之后，仓库地址本身也可能带端口。
function parseImage(reference: string) {
  const slash = reference.lastIndexOf('/')
  const delimiter = reference.includes('@') ? reference.indexOf('@') : reference.lastIndexOf(':')
  const end = delimiter > slash ? delimiter : reference.length
  return {
    reference, prefix: reference.slice(0, slash + 1), name: reference.slice(slash + 1, end),
    tag: reference.slice(end + 1),
  }
}

const imageError = computed(() => {
  if (props.rootfs) return // 自定义系统镜像由虚拟机表单单独校验。
  const reference = image.value.trim()
  if (!reference) return '请选择或输入镜像'
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,127}$/.test(reference)) return '镜像引用包含不支持的字符或超过 128 个字符'
})
const local = computed(() => new Set(props.images.filter(Boolean)))
const selected = computed(() => local.value.has(image.value.trim()))
const options = computed(() => {
  const query = selected.value ? '' : image.value.trim().toLowerCase()
  return [...local.value].filter(item => item.toLowerCase().includes(query)).map(parseImage)
})
const expanded = computed(() => open.value && options.value.length > 0)

function show() {
  open.value = true
  active.value = -1
  if (selected.value) scrollToItem(options.value.findIndex(item => item.reference === image.value.trim()))
}

function browse() {
  input.value?.focus()
  if (expanded.value) open.value = false
  else {
    if (!options.value.length) image.value = ''
    show()
  }
}

function scrollToItem(index: number) {
  nextTick(() => document.getElementById(`${id}-${index}`)?.scrollIntoView({ block: 'nearest' }))
}

function select(reference: string) {
  image.value = reference
  input.value?.focus()
  open.value = false
  active.value = -1
}

function navigate(event: KeyboardEvent) {
  if (event.isComposing) return
  if (event.key === 'Escape' && expanded.value) {
    event.preventDefault()
    event.stopPropagation()
    dismiss()
  } else if (event.key === 'Enter' && expanded.value && options.value[active.value]) {
    event.preventDefault()
    select(options.value[active.value].reference)
  } else if (['ArrowDown', 'ArrowUp'].includes(event.key) && options.value.length) {
    event.preventDefault()
    if (!open.value) show()
    const count = options.value.length
    const start = event.key === 'ArrowDown' ? 0 : count - 1
    const delta = event.key === 'ArrowDown' ? 1 : -1
    active.value = active.value < 0 ? start : (active.value + delta + count) % count
    scrollToItem(active.value)
  }
}
</script>

<template>
  <div ref="picker" class="dialog-field run-images" @focusout="focusLeft">
    <div class="image-label">
      <label :for="id">{{ rootfs ? 'OCI 系统镜像' : '镜像' }}</label>
      <small v-if="selected" class="run-local"><Check :size="14" aria-hidden="true" />已选本地镜像</small>
      <small v-else-if="image.trim()">可直接使用输入的镜像引用</small>
      <small v-else>本地镜像 {{ local.size }}</small>
    </div>
    <div class="image-search">
      <component :is="selected ? Box : Search" :size="17" aria-hidden="true" />
      <input
        :id="id" ref="input" v-model="image" role="combobox" aria-autocomplete="list"
        :aria-expanded="expanded" :aria-controls="`${id}-options`" :autofocus="autofocus"
        :aria-activedescendant="expanded && options[active] ? `${id}-${active}` : undefined"
        required spellcheck="false" :placeholder="rootfs ? '选择本地系统镜像或输入完整地址' : '选择本地镜像或输入镜像引用'"
        :data-error="imageError"
        @input="show" @click="show" @keydown="navigate"
      />
      <button v-if="local.size" type="button" :aria-expanded="expanded" :aria-label="options.length ? '浏览本地镜像' : '清除镜像'" @click="browse">
        <component :is="options.length ? ChevronDown : X" :size="16" aria-hidden="true" />
      </button>
    </div>
    <div v-show="expanded" :id="`${id}-options`" role="listbox" aria-label="本地镜像" class="image-options">
      <button v-for="(item, index) in options" :id="`${id}-${index}`" :key="item.reference"
        type="button" role="option" tabindex="-1" :aria-label="item.reference" :title="item.reference"
        :aria-selected="item.reference === image.trim()" :class="{ active: index === active }"
        @mousedown.prevent @click="select(item.reference)">
        <Box :size="16" aria-hidden="true" />
        <span class="repository"><span>{{ item.prefix }}</span><strong>{{ item.name }}</strong></span>
        <span v-if="item.tag" class="image-tag">{{ item.tag }}</span>
        <Check v-if="item.reference === image.trim()" class="image-selected" :size="16" aria-hidden="true" />
      </button>
    </div>
    <p v-if="!rootfs && !options.length" class="dialog-hint">{{ local.size ? '本地未找到匹配项' : '暂无本地镜像' }}，运行时会尝试拉取镜像。</p>
  </div>
</template>

<style scoped>
.run-images { grid-template-columns: minmax(0, 1fr); }
.image-label { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 4px 8px; }
.run-images small { font-weight: 450; }
.run-local { display: inline-flex; align-items: center; gap: 4px; color: var(--success); }
.image-search { position: relative; display: flex; align-items: center; color: var(--muted); }
.image-search > svg { position: absolute; left: 12px; pointer-events: none; }
.image-search input[role='combobox'] { height: 41px; padding-inline: 38px 40px; color: var(--ink); }
.image-search input[role=combobox]:focus { outline: 0; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.image-search:focus-within > svg { color: var(--accent); }
.image-search button { position: absolute; right: 4px; padding: 8px; border-radius: 6px; }
.image-search button:hover { background: var(--soft); color: var(--ink); }
.image-search button[aria-expanded='true'] svg { transform: rotate(180deg); }
.image-options { max-height: 112px; overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; scroll-snap-type: y proximity; }
.image-options button {
  display: flex; align-items: center; gap: 9px; width: 100%; height: 36px; padding: 0 12px;
  text-align: left; border-radius: 7px; font-weight: 550; scroll-snap-align: start;
}
.image-options button + button { margin-top: 2px; }
.image-options button > svg:first-child, .repository span { color: var(--muted); font-weight: 400; }
.image-options button[aria-selected='true'] { color: var(--accent); background: var(--accent-soft); }
.image-options button:hover, .image-options button.active { background: var(--soft); }
.image-options button.active { box-shadow: inset 0 0 0 1px var(--accent); }
.repository { display: flex; min-width: 0; }
.repository > *, .image-tag { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.repository strong { flex: none; max-width: 100%; font-weight: 600; }
.image-tag { max-width: 39%; flex: 0 0 auto; padding: 2px 7px; font-size: 11px; border-radius: 5px; background: var(--accent-soft); color: var(--accent); }
.image-selected { margin-left: auto; }
</style>
