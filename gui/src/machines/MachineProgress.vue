<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ArrowLeft, Check, CircleAlert, Copy, Minus, Monitor, SquareTerminal, X } from '@lucide/vue'
import Modal from '../Modal.vue'
import type { MachineCreation } from '../types'

const props = defineProps<{ job: MachineCreation }>()
const emit = defineEmits<{ close: []; edit: []; open: [terminal: boolean] }>()
const running = computed(() => props.job.status === 'running')
const failed = computed(() => props.job.status === 'failed')
const current = computed(() => props.job.steps.find(step => step.status === (failed.value ? 'failed' : 'running')))
const system = computed(() => [props.job.system, props.job.mirror].filter(Boolean).join(' · '))
const skippedReasons = computed(() => new Set(props.job.steps.flatMap(step =>
  step.status === 'skipped' && step.detail ? [step.detail] : [],
)))
// A failed status request can leave the last known step marked as running.
const unconfirmed = computed(() => failed.value && props.job.steps.some(step => step.status === 'running'))
const headline = computed(() => {
  if (unconfirmed.value) return '未能确认创建结果'
  if (failed.value) return current.value ? `「${current.value.label}」失败` : '虚拟机创建失败'
  if (!running.value) return '虚拟机已创建并启动'
  if (props.job.connectionError) return current.value ? `上次进度 · ${current.value.label}` : '等待恢复连接'
  return current.value?.label ?? (props.job.steps.length ? '正在等待进度更新' : '正在提交创建请求')
})
const hint = computed(() => props.job.hint || (props.job.created
  ? '请在虚拟机详情中检查启动日志。'
  : '请核对创建配置和运行时状态，然后重试。'))
const states = computed(() => ({
  done: '已完成', skipped: '已跳过', failed: '失败',
  running: unconfirmed.value ? '状态未知' : '进行中',
  pending: unconfirmed.value ? '状态未知' : failed.value ? '未执行' : '待执行',
}))

const now = ref(Date.now())
watch(running, (active, _, onCleanup) => {
  now.value = Date.now()
  if (!active) return
  const timer = window.setInterval(() => { now.value = Date.now() }, 1000)
  onCleanup(() => window.clearInterval(timer))
}, { immediate: true })

function elapsed(start: number, end?: number) {
  const seconds = Math.max(0, Math.floor(((end ?? now.value) - start) / 1000))
  if (seconds === 0 && end != null) return '不足 1 秒'
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60]
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600))
  return parts.map(part => String(part).padStart(2, '0')).join(':')
}

const copied = ref(false)
const manual = ref('')
const copyField = ref<HTMLTextAreaElement>()
async function copyDetails() {
  const job = props.job
  const details = [
    `${job.name} · ${system.value}`, `任务 ID ${job.id}`, `总耗时 ${elapsed(job.startedAt, job.finishedAt)}`,
    ...job.steps.map(step => `[${states.value[step.status]}] ${step.label} ${step.detail ?? ''}`.trim()),
    headline.value, job.created && '虚拟机已创建', job.error, hint.value,
  ].filter(Boolean).join('\n')
  try {
    await navigator.clipboard.writeText(details)
    copied.value = true
    manual.value = ''
  } catch {
    manual.value = details
    await nextTick()
    copyField.value?.select()
  }
}
</script>

<template>
  <Modal :title="`创建虚拟机 · ${job.name}`" wide @close="emit('close')">
    <div class="progress" :class="job.status">
      <section class="summary">
        <span class="symbol" aria-hidden="true">
          <Monitor v-if="running" /><X v-else-if="failed" /><Check v-else />
        </span>
        <div class="summary-text" role="status">
          <small>{{ system }}</small>
          <h3>{{ headline }}</h3>
          <p v-if="running && !job.connectionError && current?.detail">{{ current.detail }}</p>
          <p v-if="failed && job.created">虚拟机已创建，无需重复创建。</p>
          <p v-if="job.status === 'succeeded'">IP 地址 <code>{{ job.ip || '暂未获取' }}</code></p>
        </div>
        <div class="timer"><small>总耗时</small><strong>{{ elapsed(job.startedAt, job.finishedAt) }}</strong></div>
      </section>

      <p v-if="running && job.connectionError" class="connection" role="status">
        <CircleAlert :size="16" />进度更新中断，请勿重复提交。{{ job.connectionError }}
      </p>
      <section v-if="failed" class="failure">
        <div class="section-title">
          <h3>错误详情</h3>
          <button class="link" @click="copyDetails"><Check v-if="copied" /><Copy v-else />{{ copied ? '已复制' : '复制详情' }}</button>
        </div>
        <pre tabindex="0" role="alert">{{ job.error || '未收到具体错误信息。' }}</pre>
        <p class="hint"><strong>建议</strong><span>{{ hint }}</span></p>
        <label v-if="manual" class="dialog-field">无法访问剪贴板，请手动复制详情
          <textarea ref="copyField" readonly rows="4" :value="manual" />
        </label>
      </section>

      <section v-if="job.steps.length">
        <div class="section-title">
          <h3>执行步骤</h3>
          <small v-if="current">第 {{ job.steps.indexOf(current) + 1 }} 步，共 {{ job.steps.length }} 步</small>
        </div>
        <ol aria-label="创建步骤">
          <li v-for="step in job.steps" :key="step.id" :class="unconfirmed && step.status === 'running' ? 'pending' : step.status"
            :aria-current="step === current ? 'step' : undefined">
            <span class="node" aria-hidden="true">
              <Check v-if="step.status === 'done'" />
              <Minus v-else-if="step.status === 'skipped'" />
              <X v-else-if="step.status === 'failed'" />
            </span>
            <span>{{ step.label }}</span>
            <small v-if="step.startedAt != null && (step.finishedAt != null || (running && step.status === 'running'))" class="duration">
              {{ elapsed(step.startedAt, step.finishedAt) }}
            </small>
            <small class="state">{{ states[step.status] }}</small>
          </li>
        </ol>
        <p v-for="reason in skippedReasons" :key="reason"><small>跳过原因 · {{ reason }}</small></p>
      </section>
    </div>
    <template #footer>
      <template v-if="running">
        <small class="background-hint">可从虚拟机列表继续查看进度。</small>
        <button class="btn" @click="emit('close')">后台运行</button>
      </template>
      <template v-else-if="failed">
        <button class="btn" @click="emit('close')">关闭</button>
        <button v-if="job.created" class="btn primary" @click="emit('open', false)"><Monitor />查看虚拟机</button>
        <button v-else class="btn primary" @click="emit('edit')"><ArrowLeft />返回修改</button>
      </template>
      <template v-else>
        <button class="btn" @click="emit('close')">完成</button>
        <button class="btn primary" @click="emit('open', true)"><SquareTerminal />打开终端</button>
      </template>
    </template>
  </Modal>
</template>

<style scoped>
.progress { --tone: var(--accent); display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; }
.progress.succeeded { --tone: var(--success); }
.progress.failed { --tone: var(--danger); }
.summary {
  display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 16px;
  padding: 18px; border-radius: 13px; border: 1px solid color-mix(in srgb, var(--tone) 16%, var(--line));
  background: linear-gradient(110deg, color-mix(in srgb, var(--tone) 10%, var(--panel)), color-mix(in srgb, var(--tone) 3%, var(--panel)));
}
.symbol {
  position: relative; display: grid; place-items: center; width: 46px; height: 46px;
  color: var(--tone); background: var(--panel); border-radius: 50%;
}
.symbol svg { stroke-width: 2.2; }
.running .symbol::before {
  content: ''; position: absolute; inset: -2px; border-radius: inherit;
  border: 2px solid color-mix(in srgb, var(--tone) 16%, transparent); border-top-color: var(--tone);
}
@media (prefers-reduced-motion: no-preference) {
  .running .symbol::before { animation: rotate 1.2s linear infinite; }
}
@keyframes rotate { to { transform: rotate(360deg); } }
.summary h3 { font-size: 18px; margin-block: 2px; color: var(--tone); }
.summary p, .failure p, .connection { font-size: 13px; white-space: pre-wrap; }
.summary code { font-size: 13px; user-select: all; }
.timer { display: grid; justify-items: end; gap: 3px; }
.timer strong { font: 550 20px var(--mono); }
.connection, .hint { display: flex; align-items: flex-start; gap: 8px; }
.connection { color: var(--warning); }
.connection svg { margin-top: 2px; }
.hint strong { color: var(--muted); flex: none; }
.failure { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
.failure pre { max-height: 18dvh; overflow: auto; padding: 10px 12px; border-radius: 8px; background: var(--soft); white-space: pre-wrap; }
.section-title { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.section-title h3 { font-size: 14px; }
ol { list-style: none; margin: 10px 0 0; padding: 0; }
li {
  display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto; align-items: center;
  gap: 10px; font-size: 13px; padding: 9px 10px; border-radius: 8px; position: relative;
}
li:not(:last-child)::after { content: ''; position: absolute; left: 19px; top: 50%; height: 100%; border-left: 1px solid var(--line); }
.node {
  display: grid; place-items: center; z-index: 1; border-radius: 50%; width: 19px; height: 19px;
  border: 1px solid var(--line); background: var(--panel);
}
.node svg { width: 13px; height: 13px; stroke-width: 2.5; }
.state { grid-column: 4; min-width: 3em; text-align: right; }
.duration { font-family: var(--mono); }
.pending, .skipped { color: var(--muted); }
.done .state { color: var(--success); }
.done .node { background: var(--success); border-color: transparent; color: var(--panel); }
li.running, li.failed { color: var(--tone); background: color-mix(in srgb, var(--tone) 7%, var(--panel)); font-weight: 570; }
li:is(.running, .failed) .state { color: inherit; }
li:is(.running, .failed) .node { border: 1.5px solid currentColor; }
li.running .node::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
.background-hint { flex: 1 1 150px; }
@media (max-width: 540px) {
  .summary { grid-template-columns: auto minmax(0, 1fr); padding: 14px; gap: 12px; }
  .symbol { width: 34px; height: 34px; }
  .symbol svg { width: 19px; }
  .summary h3 { font-size: 16px; }
  .timer { grid-column: 1 / -1; display: flex; align-items: center; justify-content: space-between; padding-top: 9px; border-top: 1px solid var(--line); }
  .timer strong { font-size: 15px; }
  li { padding-inline: 6px; gap: 7px; }
  li:not(:last-child)::after { left: 15px; }
}
</style>
