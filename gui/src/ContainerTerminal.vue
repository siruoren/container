<script setup lang="ts">
import { onBeforeUnmount, ref, useTemplateRef } from 'vue'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { sessionToken } from './api'

const props = defineProps<{ id: string }>()
const surface = useTemplateRef<HTMLDivElement>('surface')
const state = ref('')
const connected = ref(false)
let socket: WebSocket | undefined
let terminal: Terminal | undefined
let observer: ResizeObserver | undefined

/** 关闭会话并释放窗口监听与终端资源。 */
function disconnect() {
  observer?.disconnect()
  socket?.close()
  socket = undefined
  terminal?.dispose()
  terminal = undefined
  connected.value = false
  state.value = ''
}

/** 在当前容器内打开交互式 shell，并同步终端尺寸。 */
function connect() {
  if (!surface.value || socket) return
  const screen = new Terminal({ cursorBlink: true, fontSize: 13, scrollback: 2000, theme: { background: '#172023' } })
  const fit = new FitAddon()
  screen.loadAddon(fit)
  screen.open(surface.value)
  terminal = screen
  const endpoint = new URL(`/api/terminal/${encodeURIComponent(props.id)}`, location.href)
  endpoint.protocol = 'ws:'
  endpoint.searchParams.set('token', sessionToken())
  const channel = new WebSocket(endpoint)
  socket = channel
  connected.value = true
  state.value = '正在连接'

  /** 窗口或面板变化时通知来宾的 PTY。 */
  function resize() {
    fit.fit()
    if (channel.readyState === WebSocket.OPEN) channel.send(JSON.stringify({ cols: screen.cols, rows: screen.rows }))
  }

  observer = new ResizeObserver(resize)
  observer.observe(surface.value)
  channel.addEventListener('open', () => { state.value = '已连接'; resize(); screen.focus() })
  channel.addEventListener('message', (event) => { if (terminal === screen) screen.write(String(event.data)) })
  channel.addEventListener('close', () => { if (socket === channel) state.value = '会话已结束' })
  channel.addEventListener('error', () => { if (socket === channel) state.value = '连接失败' })
  screen.onData((input) => { if (channel.readyState === WebSocket.OPEN) channel.send(JSON.stringify({ input })) })
}

onBeforeUnmount(disconnect)
</script>

<template>
  <section class="console-single interactive-terminal">
    <div class="button-row">
      <button v-if="!connected" class="small-button" @click="connect">打开交互终端</button>
      <button v-else class="small-button" @click="disconnect">关闭会话</button>
      <span role="status">{{ state }}</span>
    </div>
    <div v-show="connected" ref="surface" class="terminal-surface"></div>
  </section>
</template>
