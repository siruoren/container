<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import {
  Check, ChevronDown, CircleAlert, Cpu, Download, FolderLock,
  MemoryStick, Minus, Plus, RotateCw, ShieldCheck,
} from '@lucide/vue'
import { mirrorOptions } from '../machineMirrors'
import { machineNamePattern, machineSystems, templateImage } from '../machineSystems'
import MachineProgress from './machines/MachineProgress.vue'
import MachineSourcePicker from './machines/MachineSourcePicker.vue'
import { fetchMachines } from './api'
import { imageName } from './inventory'
import Modal from './Modal.vue'
import ImagePicker from './run/ImagePicker.vue'
import type { ImageRecord, MachineCreation, SystemOverview } from './types'
import { useResource } from './workspaces/useResource'

type SystemId = typeof machineSystems[number]['id'] | 'custom'
const props = defineProps<{
  host?: SystemOverview['host']
  images: ImageRecord[]
  job?: MachineCreation
  initialValues?: Record<string, string>
}>()
const emit = defineEmits<{
  close: []
  create: [values: Record<string, string>]
  edit: []
  open: [terminal: boolean]
}>()
const formId = useId()
const platform = computed(() => `linux/${props.host?.architecture ?? 'amd64'}`)
const machines = useResource(fetchMachines)
watch(() => !!props.job, showingProgress => {
  if (!showingProgress) void machines.refresh()
}, { immediate: true })
const initial = props.initialValues
const preset = machineSystems.find(os => os.id === initial?.system)
const selected = ref<SystemId>(platform.value !== 'linux/amd64' || initial?.system === 'custom' ? 'custom' : preset?.id ?? 'alpine')
const custom = ref(initial?.image ?? '')
const localImages = computed(() => props.images.filter(i => !i.platforms?.length || i.platforms.includes(platform.value)).map(imageName).filter(Boolean))
const mirror = ref(initial?.mirror ?? 'default')
// Each card previews the template that would be used after selecting that distribution.
const systems = computed(() => machineSystems.map(os => {
  const mirrors = mirrorOptions(os.id, props.host?.region)
  const mirrorId = mirrors.some(option => option.id === mirror.value) ? mirror.value : 'default'
  return { ...os, mirrors, mirrorId, local: localImages.value.includes(templateImage(os, mirrorId)) }
}))
const system = computed(() => systems.value.find(item => item.id === selected.value))
const used = computed(() => new Set(machines.data?.map(item => item.id.toLowerCase())))
const suggested = computed(() => {
  const base = `${system.value?.id ?? 'linux'}-dev`
  let next = base
  for (let n = 2; used.value.has(next); n++) next = `${base}-${n}`
  return next
})
// Changing the OS updates an untouched suggestion, but never overwrites the user's own name.
const edited = ref(initial?.id ?? props.job?.name)
const name = computed({ get: () => edited.value ?? suggested.value, set: value => { edited.value = value } })
const nameIssue = computed(() => {
  if (!machineNamePattern.test(name.value.trim())) return '请使用 2–57 个字母、数字或短横线，首尾不能是短横线。'
  if (used.value.has(name.value.trim().toLowerCase())) return '这个名称已被使用。'
  return ''
})
const maxCpus = computed(() => props.host?.cpus ?? 16)
const maxMemory = computed(() => Math.max(1, Math.floor((props.host?.memory ?? 16 * 2 ** 30) / 2 ** 30)))
const presets = [
  { title: '轻量', cpus: 1, memory: 1 },
  { title: '日常开发', cpus: 2, memory: 4 },
  { title: '编译构建', cpus: 4, memory: 8 },
]
const cpus = ref(initial?.cpus ? Number(initial.cpus) : Math.min(2, maxCpus.value))
const memory = ref(initial?.memory ? Number.parseInt(initial.memory, 10) : Math.min(4, maxMemory.value))
const access = [
  { key: 'none', label: '不共享', hint: '虚拟机使用自己的主目录。' },
  { key: 'ro', label: '只读', hint: '虚拟机可读取 Mac 主目录内的所有文件，包括隐藏文件。' },
  { key: 'rw', label: '读写', hint: '虚拟机可修改或删除 Mac 主目录内的文件。' },
] as const
const home = ref<typeof access[number]['key']>(access.find(mode => mode.key === initial?.homeMount)?.key ?? 'none')
const issue = computed(() => {
  if (nameIssue.value) return nameIssue.value
  if (!system.value && !/^[a-zA-Z0-9][a-zA-Z0-9_./:@-]{0,511}$/.test(custom.value.trim())) return '请输入有效的 OCI 系统镜像。'
  if (!Number.isInteger(cpus.value) || cpus.value < 1 || cpus.value > maxCpus.value) return `处理器可分配 1–${maxCpus.value} 核。`
  if (!Number.isInteger(memory.value) || memory.value < 1 || memory.value > maxMemory.value) return `内存可分配 1–${maxMemory.value} GiB。`
  return ''
})
const lastPreset = ref<SystemId>(preset?.id ?? 'alpine')
function choose(id: SystemId) {
  if (id === 'custom' && system.value) lastPreset.value = system.value.id
  selected.value = id
  if (system.value) mirror.value = system.value.mirrorId
}
const canCreate = computed(() => !props.job && !issue.value && !machines.pending && !machines.error)
function create() {
  if (!canCreate.value) return
  const id = name.value.trim()
  edited.value = id
  const values: Record<string, string> = { id, system: selected.value, cpus: String(cpus.value), memory: `${memory.value}G`, homeMount: home.value }
  if (system.value) values.mirror = system.value.mirrorId
  else values.image = custom.value.trim()
  emit('create', values)
}
</script>

<template>
  <MachineProgress v-if="job" :job="job" @close="emit('close')" @edit="emit('edit')" @open="emit('open', $event)" />
  <Modal v-else title="新建 Linux 虚拟机" wide @close="emit('close')">
    <form :id="formId" class="vm-form" autocomplete="off" novalidate @submit.prevent="create">
      <fieldset class="dialog-fields">
        <section>
          <div class="vm-legend"><h3>选择系统</h3><span class="vm-arch"><Cpu :size="14" />{{ platform }}</span></div>
          <div class="vm-systems" role="group" aria-label="Linux 系统根文件系统">
            <button v-for="os in systems" :key="os.id" class="vm-os" type="button" :aria-pressed="selected === os.id" :disabled="platform !== 'linux/amd64'" @click="choose(os.id)">
              <span class="vm-icon" :class="os.id" aria-hidden="true">
                <svg v-if="os.id === 'ubuntu'" viewBox="0 0 28 28" width="26" height="26">
                  <g v-for="angle in [0,120,240]" :key="angle" :transform="`rotate(${angle} 14 14)`">
                    <path d="M7 17.7a8 8 0 0 0 13.9 0" fill="none" stroke="currentColor" stroke-width="3.2" />
                    <circle cx="14" cy="24.5" r="3" fill="currentColor" stroke="#d74a1c" stroke-width="1.2" />
                  </g>
                </svg>
                <svg v-else-if="os.id === 'debian'" viewBox="0 0 26 28" width="24" height="26"><path d="M13 27C5 23 1 17 2 10 3 3 11-1 18 2c6 2 8 9 4 14-3 4-9 6-13 2-4-4-1-11 4-11 5 0 7 6 3 8-2 1-4 0-4-2 2 3 6 0 4-3-2-3-7-1-7 3 0 6 9 7 12 0 2-6-3-11-10-9C1 7 3 20 13 27Z" fill="currentColor" /></svg>
                <svg v-else viewBox="0 0 28 24" width="24" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M2 20 11 4l5 9 3-5 7 12H2Zm6 0 5-9M16 13l4 7" /></svg>
              </span>
              <span class="vm-os-name"><b>{{ os.name }}</b><span>{{ os.version }} · {{ os.packages }}</span></span>
              <span class="vm-mark"><Check v-if="selected === os.id" :size="13" /></span>
              <small v-if="platform !== 'linux/amd64'">仅支持 amd64</small>
              <small v-else-if="os.local" class="local"><Check :size="13" />本地可用</small>
              <small v-else><Download :size="13" />首次下载</small>
            </button>
          </div>
          <div class="vm-source">
            <span v-if="system">预设系统内置免密 sudo，登录用户可直接以 root 身份执行命令。{{ system.local ? '将复用本地模板。' : '首次准备需联网下载。' }}</span>
            <span v-else>需要 /sbin/init 和 /bin/sh</span>
            <button v-if="platform === 'linux/amd64'" class="link" type="button" :aria-expanded="!system" @click="choose(system ? 'custom' : lastPreset)">{{ system ? '使用自定义 rootfs' : '返回预设系统' }}<ChevronDown :size="14" /></button>
          </div>
          <div v-if="!system" class="dialog-field vm-custom">
            <ImagePicker v-model="custom" :images="localImages" rootfs />
            <small>自定义镜像会保留原有软件源和 sudo 配置。虚拟机可使用主机的 SSH 代理，请只使用可信的 Linux rootfs。</small>
          </div>
        </section>
        <div class="vm-identity">
          <div>
            <label class="dialog-field">虚拟机名称
              <input v-model="name" maxlength="57" :aria-invalid="!!nameIssue" placeholder="例如 dev-linux" spellcheck="false" />
            </label>
            <p v-if="nameIssue" class="vm-danger">{{ nameIssue }}</p>
          </div>
          <MachineSourcePicker v-if="system" v-model="mirror" :options="system.mirrors" />
        </div>
        <section class="vm-resources">
          <div class="vm-legend"><h3>硬件配置</h3>
            <div class="vm-segments" role="group" aria-label="资源预设">
              <button v-for="p in presets" :key="p.title" type="button" :disabled="p.cpus > maxCpus || p.memory > maxMemory"
                :aria-pressed="cpus === p.cpus && memory === p.memory" @click="cpus = p.cpus; memory = p.memory">{{ p.title }}</button>
            </div>
          </div>
          <div class="vm-tuners">
            <div class="vm-tuner">
              <label :for="`${formId}-cpu`"><Cpu :size="16" />处理器</label>
              <div class="vm-counter">
                <button type="button" aria-label="减少处理器核数" :disabled="cpus <= 1" @click="cpus--"><Minus :size="15" /></button>
                <input :id="`${formId}-cpu`" v-model.number="cpus" type="number" min="1" :max="maxCpus" inputmode="numeric" /><span>核</span>
                <button type="button" aria-label="增加处理器核数" :disabled="cpus >= maxCpus" @click="cpus++"><Plus :size="15" /></button>
              </div>
            </div>
            <div class="vm-tuner">
              <label :for="`${formId}-ram`"><MemoryStick :size="16" />内存</label>
              <div class="vm-counter">
                <button type="button" aria-label="减少内存" :disabled="memory <= 1" @click="memory--"><Minus :size="15" /></button>
                <input :id="`${formId}-ram`" v-model.number="memory" type="number" min="1" :max="maxMemory" inputmode="numeric" /><span>GiB</span>
                <button type="button" aria-label="增加内存" :disabled="memory >= maxMemory" @click="memory++"><Plus :size="15" /></button>
              </div>
            </div>
          </div>
        </section>
        <section>
          <div class="vm-legend"><h3><FolderLock :size="16" />共享 Mac 主目录</h3>
            <div class="vm-segments" role="group" aria-label="主目录权限">
              <button v-for="mode in access" :key="mode.key" type="button" :aria-pressed="home === mode.key" @click="home = mode.key">{{ mode.label }}</button>
            </div>
          </div>
          <p class="vm-access" :class="{ 'vm-danger': home === 'rw' }"><ShieldCheck v-if="home === 'none'" :size="14" /><CircleAlert v-else :size="14" />{{ access.find(a => a.key === home)?.hint }}</p>
        </section>
      </fieldset>
    </form>
    <template #footer>
      <div v-if="machines.error" class="vm-feedback vm-danger" role="alert">{{ machines.error }} <button class="link" @click="machines.refresh()"><RotateCw />重试</button></div>
      <p v-else-if="issue && !nameIssue && (system || custom)" class="vm-feedback vm-danger" role="alert">{{ issue }}</p>
      <button class="btn" @click="emit('close')">取消</button>
      <button class="btn primary" :form="formId" type="submit" :disabled="!canCreate"><Plus />创建并启动</button>
    </template>
  </Modal>
</template>

<style scoped>
.vm-form .dialog-fields { gap: 19px; grid-template-columns: minmax(0, 1fr); }
.vm-legend, .vm-source, .vm-tuner { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.vm-legend h3, .vm-access, .vm-arch, .vm-tuner label, .vm-os small { display: flex; align-items: center; gap: 6px; }
.vm-legend h3, .vm-tuner label { font-size: 13px; font-weight: 560; }
.vm-source, .vm-access, .vm-arch, .vm-source .link { font-size: 12px; }
.vm-source, .vm-arch, .vm-access, .vm-os-name span, .vm-tuner svg { color: var(--muted); }
.vm-source, .vm-access { margin-top: 9px; }
.vm-systems { display: grid; gap: 10px; grid-template-columns: repeat(3, minmax(0, 1fr)); margin-top: 10px; }
.vm-os { display: grid; grid-template-columns: auto minmax(0,1fr) auto; align-items: center; gap: 10px; padding: 14px; text-align: left; border: 1px solid var(--line); border-radius: 12px; }
.vm-os:not(:disabled):hover { border-color: var(--accent); }
.vm-os[aria-pressed=true] { border-color: var(--accent); box-shadow: inset 0 0 0 .5px var(--accent); background: color-mix(in srgb, var(--accent-soft) 60%, var(--panel)); }
.vm-icon { width: 36px; height: 36px; border-radius: 11px; color: #fff; display: grid; place-items: center; }
.alpine { background: #146293; }.ubuntu { background: #d74a1c; }.debian { background: #b82458; }
.vm-os-name b { font-size: 14px; font-weight: 620; }
.vm-os-name span { display: block; font-size: 12px; font-weight: 450; }
.vm-os small { grid-column: 1/-1; font-weight: 450; }
.vm-os small.local { color: var(--success); }
.vm-mark { display: grid; place-items: center; align-self: start; border-radius: 50%; border: 1px solid var(--line); height: 17px; width: 17px; }
.vm-os[aria-pressed=true] .vm-mark { background: var(--solid); color: white; border-color: var(--solid); }
.vm-custom { margin-top: 12px; }
.vm-identity { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap: 14px; }
.vm-form input:focus { outline: 0; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.vm-form input[aria-invalid=true] { border-color: var(--danger); }
.vm-form small { font-weight: 420; }
.vm-resources { padding-block: 16px 18px; border-block: 1px solid var(--line); }
.vm-segments { display: flex; gap: 2px; background: var(--soft); padding: 3px; border-radius: 8px; }
.vm-segments button { font-size: 12px; color: var(--muted); padding: 5px 12px; border-radius: 6px; font-weight: 520; }
.vm-segments button[aria-pressed=true] { color: var(--accent); background: var(--panel); box-shadow: 0 1px 4px #181c381c; }
.vm-segments button:hover:not(:disabled) { color: var(--accent); }
.vm-tuners { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 26px; margin-top: 14px; }
.vm-counter { display: flex; align-items: center; border: 1px solid var(--line); border-radius: 8px; font-size: 13px; }
.vm-counter button { display: grid; place-items: center; width: 35px; height: 34px; border-radius: 7px; }
.vm-counter button:hover:not(:disabled) { background: var(--soft); }
.vm-counter input[type=number] { width: 44px; text-align: right; font-weight: 600; padding: 4px; border: 0; appearance: textfield; }
.vm-counter input::-webkit-inner-spin-button, .vm-counter input::-webkit-outer-spin-button { appearance: none; margin: 0; }
.vm-counter span { min-width: 37px; color: var(--muted); text-align: left; }
.vm-feedback { flex: 1 1 180px; font-size: 12px; overflow: auto; max-height: 18dvh; white-space: pre-wrap; }
.vm-danger { color: var(--danger); font-size: 12px; }
@media (max-width: 675px) {
  .vm-systems { grid-template-columns: 1fr; gap: 7px; }
  .vm-os { padding: 10px; grid-template-columns: auto 1fr auto auto; }
  .vm-os small { grid-area: 1/3; }
  .vm-mark { align-self: center; }
  .vm-tuners { grid-template-columns: 1fr; gap: 10px; }
  .vm-form .dialog-fields { gap: 15px; }
  .vm-segments { flex: 1 1 auto; }
  .vm-segments button { flex: 1; padding-inline: 7px; }
  .vm-feedback { flex-basis: 100%; }
}
</style>
