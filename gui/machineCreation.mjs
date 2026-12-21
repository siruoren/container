// SPDX-License-Identifier: Apache-2.0
import { executeOperation, runCLI } from './control.mjs'
import { validateMachine } from './machineRootfs.mjs'
import { resolveMirror } from './machineMirrors.ts'
import { mutateMachine } from './machines.mjs'

const stages = [
  ['check', '检查配置与内核'], ['image', '准备系统镜像'], ['index', '验证软件源'],
  ['sudo', '安装系统软件'], ['template', '保存系统模板'], ['create', '创建虚拟机磁盘'],
  ['boot', '启动虚拟机'], ['verify', '确认运行状态'],
]
const hints = {
  check: '请检查名称是否重复、资源是否超出本机限制，以及本机容器服务是否正常。',
  image: '请检查镜像是否可用、网络连接及 Mac 剩余空间。',
  index: '检查网络或返回修改软件源。镜像站临时不可用时，可以选择发行版官方源。',
  sudo: '请检查软件源是否可用及磁盘空间。失败的模板不会被缓存。',
  template: '请检查 Mac 剩余空间及本机容器服务的状态。',
  create: '请检查镜像、名称和可用磁盘空间，刷新虚拟机列表确认创建结果。',
  boot: '请查看虚拟机的启动日志，检查系统镜像、内核与用户初始化。可在详情中重新启动。',
  verify: '请打开虚拟机详情，刷新状态并查看启动日志。',
}

function failure(error) {
  // Node's default execFile message includes arguments, including whole shell scripts.
  const detail = String(error.stderr || error.cause?.stderr || '').replace(/^Warning! Running debug build.*$/gm, '').trim()
  const message = detail || (error.killed ? '等待运行时响应超时。' : error.message)
  if (!message || /^Command failed:|^spawn /.test(message)) return '本机命令执行失败，请检查容器运行时和安装路径。'
  return message.replace(/\x1b\[[\d;]*m/g, '').replace(/(https?:\/\/)[^/\s]+@/gi, '$1…@')
    .replace(/(https?:\/\/[^?\s]+)\?[^\s]+/gi, '$1').slice(-1700)
}

function suggestion(message, stage, created) {
  if (/XPC timeout/i.test(message)) return '本机容器服务响应超时。请先刷新虚拟机列表，确认状态后再操作。'
  if (/no space left|disk full|ENOSPC/i.test(message)) return '存储空间不足，请检查运行时数据目录所在磁盘的剩余空间。'
  if (created) return stage === 'boot' ? hints.boot : hints.verify
  if (/connection refused|could not resolve|name or service not known|failed to fetch|network is unreachable/i.test(message)) {
    return stage === 'index' || stage === 'sudo' ? hints.index : '无法连接镜像仓库，请核对镜像地址、网络和代理设置。'
  }
  if (/unauthorized|authentication required|denied: requested access/i.test(message)) return '镜像仓库拒绝访问，请检查镜像名称和本机的仓库登录状态。'
  if (/manifest unknown|manifest not found|no matching manifest/i.test(message)) return '镜像标签不存在或不支持当前架构，请检查系统镜像及版本。'
  return hints[stage]
}

export function creationService({ cli = runCLI, getKernel } = {}) {
  // A browser can leave the dialog or reconnect without restarting a build.
  const jobs = new Map()
  async function run(job, values) {
    let current = job.steps[0]
    const report = (id, detail) => {
      const next = job.steps.findIndex(step => step.id === id)
      if (next < job.steps.indexOf(current)) return
      const now = Date.now()
      if (current.id !== id) {
        Object.assign(current, { status: 'done', finishedAt: now })
        for (const skipped of job.steps.slice(job.steps.indexOf(current) + 1, next)) {
          skipped.status = 'skipped'
          skipped.detail = '复用已准备的本地模板'
        }
        current = job.steps[next]
        Object.assign(current, { status: 'running', startedAt: now })
      }
      current.detail = detail
      if (id === 'boot') job.created = true
    }
    try {
      const info = await mutateMachine(job.name, async () => {
        const rows = await cli(['machine', 'list', '--format', 'json'], true)
        if (rows.some(row => row.id.toLowerCase() === job.name.toLowerCase())) throw new Error('这个虚拟机名称已被使用。')
        return executeOperation('machineCreate', values, false, { cli, getKernel, report })
      })
      job.ip = info.ipAddress
      current.detail = job.ip ? `运行中 · ${job.ip}` : '运行中，暂未获取 IP 地址'
      job.status = 'succeeded'
      current.status = 'done'
    } catch (error) {
      job.error = failure(error)
      // A CLI timeout can happen after the disk was persisted. Never retry creation automatically.
      if (current.id === 'create') {
        const rows = await cli(['machine', 'list', '--format', 'json'], true).catch(() => [])
        job.created = rows.some(row => row.id === job.name)
      }
      job.hint = suggestion(job.error, current.id, job.created)
      current.status = 'failed'
      job.status = 'failed'
    } finally {
      current.finishedAt = job.finishedAt = Date.now()
    }
  }
  function prune() {
    const cutoff = Date.now() - 60 * 60_000
    for (const [key, job] of jobs) if (job.finishedAt && job.finishedAt < cutoff) jobs.delete(key)
  }
  function start({ id, values }) {
    if (typeof id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) throw new Error('创建任务编号无效')
    prune()
    if (jobs.has(id)) return jobs.get(id)
    const system = validateMachine(values)
    const mirror = system && resolveMirror(system.id, values.mirror === undefined ? 'default' : values.mirror)
    if (jobs.size >= 100) {
      const old = [...jobs.values()].find(item => item.finishedAt)
      if (!old) throw new Error('当前创建任务过多，请稍后再试。')
      jobs.delete(old.id)
    }
    const startedAt = Date.now()
    const steps = stages.filter(([key]) => system || ['check', 'create', 'boot', 'verify'].includes(key))
      .map(([id, label]) => ({ id, label, status: 'pending' }))
    Object.assign(steps[0], { startedAt, status: 'running', detail: '核对名称、主机资源和可用内核' })
    if (!system) steps[1].label = '准备自定义镜像并创建磁盘'
    const job = { id, name: values.id, system: system ? `${system.name} ${system.version}` : '自定义 Linux',
      mirror: mirror?.name, startedAt, status: 'running', steps }
    jobs.set(id, job)
    void run(job, values)
    return job
  }
  return { start, get(id) { prune(); return jobs.get(id) } }
}
