<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { Maximize2, Minimize2, Plug, SquareTerminal, Unplug } from '@lucide/vue'
import type { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { sessionToken } from './api'

const props = defineProps<{ id: string; machine?: boolean; root?: boolean; autoConnect?: boolean }>()
const title = computed(() => props.machine ? (props.root ? 'Root 终端' : '用户终端') : '交互终端')
const idleHint = computed(() => props.machine
  ? `连接后以${props.root ? ' Root ' : '普通用户'}身份打开虚拟机的登录 Shell`
  : '连接后在容器内打开 /bin/sh')
const surface = useTemplateRef<HTMLDivElement>('surface')
const status = { idle: '未连接', connecting: '正在连接', connected: '已连接', closed: '会话已结束', failed: '连接失败，请重试' }
const state = ref<keyof typeof status>('idle')
const active = computed(() => state.value === 'connecting' || state.value === 'connected')
const expanded = ref(false)
const dimensions = ref('')
const failureHint = ref('')
let generation = 0
let socket: WebSocket | undefined
let terminal: Terminal | undefined
let observer: ResizeObserver | undefined

function disconnect() {
  generation++
  observer?.disconnect()
  socket?.close()
  terminal?.dispose()
  socket = terminal = observer = undefined
  dimensions.value = ''
  failureHint.value = ''
  state.value = 'idle'
}

async function connect() {
  if (active.value) return
  disconnect()
  const session = generation
  state.value = 'connecting'
  try {
    const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')])
    if (generation !== session || !surface.value) return
    const screen = new Terminal({
      cursorBlink: true, fontSize: 13, lineHeight: 1.2, scrollback: 3000,
      fontFamily: getComputedStyle(surface.value).getPropertyValue('--mono').trim() || 'monospace',
      theme: { background: '#111827', foreground: '#e2e8f0', cursor: '#a5b4fc' },
    })
    terminal = screen
    const fit = new FitAddon()
    screen.loadAddon(fit)
    screen.open(surface.value)
    const id = encodeURIComponent(props.id)
    const target = props.machine ? `machine/${id}/${props.root === true ? 'root' : 'user'}` : id
    const endpoint = new URL(`/api/terminal/${target}`, location.href)
    endpoint.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    endpoint.searchParams.set('token', sessionToken())
    const channel = new WebSocket(endpoint)
    socket = channel

    // 面板隐藏时保留原有行列数，显示后按服务端接受的范围同步 PTY。
    function resize() {
      if (generation !== session || !surface.value?.clientWidth || !surface.value.clientHeight) return
      const size = fit.proposeDimensions()
      if (!size) return
      const cols = Math.min(300, Math.max(2, size.cols))
      const rows = Math.min(100, Math.max(2, size.rows))
      const label = `${cols} × ${rows}`
      if (label === dimensions.value) return
      screen.resize(cols, rows)
      if (channel.readyState === WebSocket.OPEN) {
        channel.send(JSON.stringify({ cols, rows }))
        dimensions.value = label
      }
    }
    observer = new ResizeObserver(resize)
    observer.observe(surface.value)
    function ready() {
      state.value = 'connected'
      if (surface.value?.clientWidth) screen.focus()
    }
    channel.onopen = () => {
      if (generation !== session) return
      resize()
      if (!props.machine) ready()
    }
    let hasOutput = false
    channel.onmessage = event => {
      if (generation !== session) return
      // 虚拟机的首帧在服务端完成状态检查和 PTY 创建后发出。
      if (props.machine && state.value === 'connecting') {
        if (event.data === 'ready') ready()
        else channel.close(4000)
        return
      }
      hasOutput = true
      screen.write(String(event.data))
    }
    channel.onerror = () => { if (generation === session) state.value = 'failed' }
    channel.onclose = event => {
      if (generation !== session) return
      screen.options.disableStdin = true
      screen.options.cursorBlink = false
      observer?.disconnect()
      socket = undefined
      const failed = state.value === 'failed' || !event.wasClean || ![1000, 1005].includes(event.code)
      state.value = failed ? 'failed' : 'closed'
      if (failed && !hasOutput) failureHint.value = event.reason || status.failed
    }
    screen.onData(input => {
      if (generation === session && state.value === 'connected' && channel.readyState === WebSocket.OPEN) {
        channel.send(JSON.stringify({ input }))
      }
    })
  } catch {
    if (generation !== session) return
    disconnect()
    state.value = 'failed'
    failureHint.value = status.failed
  }
}

onMounted(() => {
  if (props.autoConnect === true) void connect()
})
watch([() => props.id, () => props.machine, () => props.root], disconnect)
onBeforeUnmount(disconnect)
</script>

<template>
  <section class="panel cd-terminal">
    <div class="panel-head cd-head">
      <h3><SquareTerminal :size="17" />{{ title }}<span class="cd-session" :class="`cd-${state}`" role="status">{{ status[state] }}</span></h3>
      <div class="actions">
        <span v-if="dimensions" class="muted mono">{{ dimensions }}</span>
        <button v-if="active" class="btn icon" :aria-label="expanded ? '恢复高度' : '增大高度'" :title="expanded ? '恢复高度' : '增大高度'" @click="expanded = !expanded">
          <Minimize2 v-if="expanded" :size="16" /><Maximize2 v-else :size="16" />
        </button>
        <button v-if="active" class="btn small" @click="disconnect"><Unplug :size="15" />{{ state === 'connecting' ? '取消' : '断开' }}</button>
        <button v-else class="btn small primary" @click="connect"><Plug :size="15" />{{ state === 'idle' ? '连接终端' : '重新连接' }}</button>
      </div>
    </div>
    <div class="cd-screen" :class="{ 'cd-expanded': expanded && state !== 'idle' }">
      <div ref="surface" class="cd-surface"></div>
      <div v-if="state === 'idle' || state === 'connecting' || failureHint" class="cd-terminal-hint">
        <SquareTerminal :size="30" />
        <strong>{{ state === 'idle' ? idleHint : failureHint || status[state] }}</strong>
        <span v-if="machine">断开终端不会关闭虚拟机。</span>
        <span v-else>切换页签会保留会话，离开详情页时断开。</span>
      </div>
    </div>
  </section>
</template>
