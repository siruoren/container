// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { availableParallelism, totalmem } from 'node:os'
import { runCLI } from './control.mjs'
import { inspectMachine, mutateMachine } from './machines.mjs'
import { machineKernelPath } from './usb.mjs'

const fields = new Set(['id', 'cpus', 'memoryMiB', 'homeMount', 'usb'])
const MiB = 2 ** 20

/** 只更新下次启动的配置。重启由用户另行确认。 */
export async function saveMachineSettings(body, deps = { inspectMachine, runCLI, machineKernelPath }) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !fields.has(key))) {
    throw new Error('虚拟机配置参数无效')
  }
  const { id, cpus, memoryMiB, homeMount, usb } = body
  if (!Number.isSafeInteger(cpus) || cpus < 1 || cpus > availableParallelism()) throw new Error('CPU 核数超出本机范围')
  if (!Number.isFinite(memoryMiB) || memoryMiB < 1024 || memoryMiB * MiB > totalmem()) throw new Error('内存需至少 1024 MiB，且不能超过本机内存')
  if (!['none', 'ro', 'rw'].includes(homeMount)) throw new Error('主目录访问权限无效')
  if (usb !== undefined && usb !== true) throw new Error('内核切换参数无效，仅支持切换到内置 USB / HID 驱动的内核。')

  return mutateMachine(id, async () => {
    const snapshot = await deps.inspectMachine(id)
    if (snapshot.id !== id || !['running', 'stopped'].includes(snapshot.status)) throw new Error('当前虚拟机状态不允许修改配置，请刷新后重试。')
    const changes = []
    if (cpus !== snapshot.cpus) changes.push(`cpus=${cpus}`)
    // CLI 创建的机器可能以 KiB 或字节配置内存。未编辑时保留原始精度。
    if (memoryMiB * MiB !== snapshot.memory) {
      if (!Number.isSafeInteger(memoryMiB)) throw new Error('请输入整数 MiB')
      changes.push(`memory=${memoryMiB}M`)
    }
    if (homeMount !== snapshot.homeMount) changes.push(`home-mount=${homeMount}`)
    if (usb === true) {
      if (snapshot.customKernel) throw new Error('虚拟机使用自定义内核，无法在此替换。')
      if (snapshot.usb) throw new Error('启动配置已使用内置 USB / HID 驱动的内核，请刷新后重试。')
      if (snapshot.platform?.architecture && snapshot.platform.architecture !== 'amd64') throw new Error('内置驱动的内核仅适用于 linux/amd64 虚拟机。')
      const kernel = await deps.machineKernelPath()
      if (!kernel) throw new Error('未找到内置 USB / HID 驱动的内核，请在 Intel Mac 上运行 npm --prefix gui run build:usb。')
      changes.push(`kernel=${kernel}`)
    }
    if (changes.length) await deps.runCLI(['machine', 'set', '--name', id, ...changes])
    return { ok: true }
  })
}
