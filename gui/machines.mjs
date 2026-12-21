// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { runCLI } from './control.mjs'
import { machineNamePattern } from './machineSystems.ts'
import { machinePackages } from './machinePackages.mjs'
import { isUsbKernel } from './usb.mjs'

const mutations = new Set()
export function machineId(id) {
  if (typeof id !== 'string' || !machineNamePattern.test(id)) throw new Error('虚拟机名称无效')
  return id
}

// machine inspect returns an array. Never resolve an empty name to the default VM.
async function snapshot(id, run) {
  const list = await run(['machine', 'inspect', machineId(id)], true)
  if (!Array.isArray(list) || list.length !== 1 || list[0]?.id !== id) throw new Error('未找到指定虚拟机')
  const info = list[0]
  if (info.containerId != null && (typeof info.containerId !== 'string' || !info.containerId.startsWith(`${id}-`) || !/^[a-f0-9]{6}$/.test(info.containerId.slice(id.length + 1)))) {
    throw new Error('无法确认虚拟机的运行实例')
  }
  return info
}

export async function runningMachine(id, run = runCLI) {
  const info = await snapshot(id, run)
  if (info.status !== 'running' || !info.containerId) throw new Error('虚拟机未运行，请先启动。')
  return info
}

export async function inspectMachine(id, run = runCLI) {
  const info = await snapshot(id, run)
  // The shipped machine inspect command omits the optional kernel override.
  // Read only that setting from the local machine bundle. Never edit it directly.
  const app = process.env.CONTAINER_APP_ROOT || (await run(['system', 'status', '--format', 'json'], true)).paths?.appRoot
  if (!app) throw new Error('找不到运行时数据目录')
  const file = join(app, 'plugin-state', 'machine-apiserver', 'machines', id, 'boot-config.json')
  let kernelPath
  try {
    kernelPath = JSON.parse(await readFile(file, 'utf8')).kernelPath
  } catch {
    throw new Error('无法读取虚拟机启动配置，请核对控制台和运行时使用的数据目录。')
  }
  const usb = isUsbKernel(kernelPath)
  return { ...info, usb, customKernel: !!kernelPath && !usb }
}

export async function machineDetails(id) {
  const info = await inspectMachine(id)
  const details = {
    id, state: info.status, containerId: info.containerId, image: info.image?.reference,
    platform: [info.platform?.os, info.platform?.architecture].filter(Boolean).join('/'),
    username: info.userSetup?.username, home: info.userSetup?.home, created: info.createdDate,
    started: info.startedDate, ip: info.ipAddress, cpus: info.cpus, memory: info.memory,
    homeMount: info.homeMount, diskSize: info.diskSize, usb: info.usb, customKernel: info.customKernel,
  }
  if (info.status !== 'running' || !info.containerId) return details
  const [[instance], packages, usb] = await Promise.all([
    runCLI(['inspect', info.containerId], true),
    machinePackages(info).catch(() => undefined),
    runCLI(['exec', '--uid', String(info.userSetup.uid), info.containerId, '/bin/sh', '-c',
      'test -e /sys/devices/platform/vhci_hcd.0/attach && test -d /sys/bus/usb/drivers/usbhid']).then(() => true, () => false),
  ])
  if (instance?.id !== info.containerId) throw new Error('虚拟机已重新启动，请刷新。')
  details.packages = packages
  const config = instance.configuration
  const home = config.mounts?.find(m => m.destination === homedir())
  details.active = {
    cpus: config.resources.cpus, memory: config.resources.memoryInBytes,
    homeMount: home ? (home.options?.includes('ro') ? 'ro' : 'rw') : 'none', usb,
  }
  return details
}

export async function mutateMachine(id, fn) {
  machineId(id)
  if (mutations.has(id)) throw new Error('该虚拟机有操作正在进行，请稍后重试。')
  mutations.add(id)
  try { return await fn() } finally { mutations.delete(id) }
}

export async function machineAction({ id, action, confirmed, containerId }, run = runCLI) {
  if (!['start', 'stop', 'restart', 'delete', 'default'].includes(action)) throw new Error('未知虚拟机操作')
  if (confirmed !== true) throw new Error('请先确认虚拟机操作')
  return mutateMachine(id, async () => {
    const info = await snapshot(id, run)
    if (action === 'default') {
      await run(['machine', 'set-default', id])
      return { ok: true }
    }
    if (action === 'delete') {
      if (info.status !== 'stopped') throw new Error('请先停止虚拟机，再删除。')
      await run(['machine', 'delete', id])
      return { ok: true }
    }
    if (action === 'stop' || action === 'restart') {
      if (info.status !== 'running' || !info.containerId || info.containerId !== containerId) throw new Error('虚拟机运行实例已变化，请刷新后确认。')
      await run(['machine', 'stop', id])
    } else if (info.status !== 'stopped') throw new Error('仅已停止的虚拟机可以启动。')
    if (action !== 'stop') {
      // machine run boots the existing persistent VM. Run a bounded no-op, never a login shell.
      await run(['machine', 'run', '--name', id, '--', '/bin/true'])
      await runningMachine(id, run)
    }
    return { ok: true }
  })
}

export async function machineLogs(id, boot) {
  const logs = await runCLI(['machine', 'logs', ...(boot ? ['--boot'] : []), '-n', '200', machineId(id)])
  return { logs }
}
