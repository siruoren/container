// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { runningMachine } from './machines.mjs'

const exec = promisify(execFile)
const fields = [
  'cpuUtilization', 'cpuUsageUsec', 'memoryUsageBytes', 'memoryLimitBytes', 'numProcesses',
  'networkRxBytes', 'networkTxBytes', 'blockReadBytes', 'blockWriteBytes',
]

// stats 自带两秒采样窗口。轮询不沿用长任务的 15 分钟超时，exec 还会拦截 SIGTERM。
async function sampleCLI(args, json = false) {
  const { stdout } = await exec(process.env.CONTAINER_CLI ?? 'container', args, {
    env: { ...process.env, NO_COLOR: '1' }, timeout: 8000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024,
  })
  return json ? JSON.parse(stdout) : stdout
}

async function counters(containerId, run) {
  const rows = await run(['stats', '--no-stream', '--format', 'json', containerId], true)
  const row = rows?.find(item => item?.id === containerId)
  if (!row) return
  const values = {}
  for (const key of fields) {
    const valid = key === 'cpuUtilization' ? Number.isFinite(row[key]) : Number.isSafeInteger(row[key])
    if (valid && row[key] >= 0) values[key] = row[key]
  }
  if (Object.keys(values).length) return { ...values, sampledAt: Date.now() }
}

async function rootFilesystem({ containerId, userSetup }, run) {
  const { uid, gid } = userSetup ?? {}
  if (![uid, gid].every(id => Number.isInteger(id) && id >= 0 && id <= 0xffffffff)) return
  // machine run 会自动开机。只在本次启动的底层容器内以机器用户身份读取根文件系统。
  const output = await run(['exec', '--uid', String(uid), '--gid', String(gid), containerId, 'df', '-Pk', '/'])
  for (const line of output.split('\n')) {
    // POSIX -P 固定列顺序，-k 使用 KiB。设备名可以包含空格，预留块不计入可用空间。
    const parts = line.trim().split(/\s+/)
    if (parts.length < 6 || parts.at(-1) !== '/' || !/^\d+%$/.test(parts.at(-2))) continue
    const sizes = parts.slice(-5, -2)
    if (!sizes.every(size => /^\d+$/.test(size))) continue
    const bytes = sizes.map(size => Number(size) * 1024)
    const [totalBytes, usedBytes, availableBytes] = bytes
    if (bytes.every(Number.isSafeInteger) && totalBytes > 0 && usedBytes + availableBytes <= totalBytes) {
      return { totalBytes, usedBytes, availableBytes }
    }
  }
}

/** 机器每次启动都会得到新的 containerId。diskSize 是宿主机分配给镜像文件的字节数。 */
export async function machineStats(id, run = sampleCLI) {
  const machine = await runningMachine(id, run)
  // machine inspect 中的 cpus、memory 是下次启动的设置。当前限制来自 stats 和详情页的运行实例。
  const { containerId, diskSize } = machine
  const [stats, filesystem] = await Promise.all([
    counters(containerId, run).catch(() => undefined),
    rootFilesystem(machine, run).catch(() => undefined),
  ])
  if (!stats && !filesystem) throw new Error('无法采集资源数据，请确认虚拟机仍在运行。')
  // df 可能晚于统计结果返回，曲线使用计数器实际采集完成的时间。
  return { id, containerId, diskSize, ...(stats ?? { sampledAt: Date.now() }), filesystem }
}
