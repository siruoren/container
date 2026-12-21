// SPDX-License-Identifier: Apache-2.0
import { execFile } from 'node:child_process'
import { rootCertificates } from 'node:tls'
import { promisify } from 'node:util'
import { mirrorOptions, resolveMirror } from './machineMirrors.ts'
import { sourceScript } from './machineSources.mjs'
import { systemForImage } from './machineSystems.ts'

// The pinned minimal APT images do not ship a TLS trust store. Use only the public
// roots bundled with Node for the initial fetch, never a user's login keychain.
export const publicRoots = rootCertificates.join('\n') + '\n'
const exec = promisify(execFile)
const fields = new Set(['id', 'containerId', 'action', 'mirror', 'confirmed'])
const messages = {
  40: '虚拟机的发行版或版本与预设不符。',
  41: '无法读取或保存软件源配置，请检查来宾文件和权限。',
  42: '检测到软件源已被手动修改，已保留当前配置。',
  43: '软件源参数无效。',
  44: '无法验证原始软件源备份，已停止修改。',
  45: '下载或验证软件索引失败，请检查虚拟机网络或选择其他软件源。',
  46: '未能完成切换，请在虚拟机中检查软件源配置。',
  47: '无法安装 sudo，请检查软件源、可用空间和包管理器状态。',
  48: 'sudo 配置检查失败，请在 Root 终端中用 visudo -c 查看。',
}
export function packageError(error) {
  const reason = messages[error.code]
  return new Error(reason || (error.killed ? '操作超时，请刷新并检查虚拟机软件源。' : '虚拟机软件管理失败，请检查网络和系统状态。'))
}

export function mirrorArgs(mirror) {
  return mirror.id === 'default' ? ['default', ''] : [mirror.url, mirror.security]
}

export function sudoScript(system) {
  const install = system.packages === 'apk' ? 'apk add --no-cache sudo' :
    'DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 -y --no-install-recommends install sudo ca-certificates'
  return `${install} </dev/null >/dev/null 2>&1 || exit 47
    test -x /usr/bin/sudo && test -u /usr/bin/sudo && /usr/sbin/visudo -c >/dev/null 2>&1 || exit 48`
}

async function guest(args, input) {
  const child = exec(process.env.CONTAINER_CLI || 'container', args, {
    timeout: 10 * 60_000, maxBuffer: 256 * 1024, env: { ...process.env, NO_COLOR: '1' },
  })
  child.child.stdin.on('error', () => {})
  child.child.stdin.end(input)
  try {
    return (await child).stdout.trim()
  } catch (error) {
    throw packageError(error)
  }
}

function asUser(info) {
  const { uid, gid } = info.userSetup ?? {}
  if (![uid, gid].every(value => Number.isSafeInteger(value) && value > 0 && value < 0xffffffff)) throw new Error('普通用户身份无效')
  return ['exec', '--uid', String(uid), '--gid', String(gid), info.containerId]
}

export async function machinePackages(info, run = guest) {
  const system = systemForImage(info.image?.reference)
  if (!system || !info.containerId || info.status !== 'running') return
  const options = mirrorOptions(system.id)
  const script = `if test -x /usr/bin/sudo; then echo installed; else echo missing; fi\n${sourceScript(system.id, 'inspect')}`
  const output = await run([...asUser(info), '/bin/sh', '-ec', script, 'sources', ...options.map(m => m.url)])
  const [status, data] = output.split('\n')
  const { url, hasBackup } = JSON.parse(data)
  const mirror = options.find(option => option.url === url)?.id ?? 'custom'
  return { system: system.id, mirror, sudo: status === 'installed', canRestore: mirror !== 'custom' && hasBackup === true }
}

export async function updateMachinePackages(body, run = guest, inspect) {
  if (!body || body.confirmed !== true || !['mirror', 'sudo'].includes(body.action) || Object.keys(body).some(key => !fields.has(key)) ||
      typeof body.containerId !== 'string' || !body.containerId || (body.action === 'sudo' ? body.mirror !== undefined : typeof body.mirror !== 'string')) {
    throw new Error('请核对虚拟机和软件操作并确认。')
  }
  const { mutateMachine, runningMachine } = await import('./machines.mjs')
  return mutateMachine(body.id, async () => {
    const info = await (inspect ?? runningMachine)(body.id)
    if (info.id !== body.id || info.status !== 'running' || info.containerId !== body.containerId) throw new Error('虚拟机运行实例已变化，请刷新后确认。')
    const system = systemForImage(info.image?.reference)
    if (!system) throw new Error('此系统暂不支持软件管理。')
    const target = body.action === 'mirror' ? resolveMirror(system.id, body.mirror) : undefined
    const current = await machinePackages(info, run)
    if (target) {
      if (current.mirror === 'custom') throw new Error(messages[42])
      if (current.mirror === target.id) return { ok: true }
      if (target.id === 'default' && !current.canRestore) throw new Error(messages[44])
      const tls = system.packages === 'apt' && target.url.startsWith('https:')
      await run(['exec', ...(tls ? ['-i'] : []), '--uid', '0', info.containerId, '/bin/sh', '-ec',
        sourceScript(system.id, 'apply'), 'sources', ...mirrorArgs(target)], tls ? publicRoots : undefined)
      if ((await machinePackages(info, run))?.mirror !== target.id) throw new Error('无法确认切换后的软件源，请刷新设置。')
    } else {
      if (!current.sudo) {
        await run(['exec', '--uid', '0', info.containerId, '/bin/sh', '-ec',
          `(${sourceScript(system.id, 'refresh')}\n)\n${sudoScript(system)}`, 'install-sudo'])
      }
      // Only verify the grant provisioned by MachineUserSetup, never rewrite a guest's sudoers policy.
      const uid = await run([...asUser(info), '/usr/bin/sudo', '-n', '/usr/bin/id', '-u']).catch(() => '')
      if (uid !== '0') throw new Error('sudo 已安装，但默认用户的免密权限验证失败。请在 Root 终端检查 sudoers 配置。')
    }
    return { ok: true }
  })
}
