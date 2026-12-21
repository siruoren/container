import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { operations } from './operations.ts'
import { resolveMachine } from './machineRootfs.mjs'

const exec = promisify(execFile)
const containerCLI = process.env.CONTAINER_CLI ?? 'container'
const macOSVersion = process.platform === 'darwin' ? Number((await exec('/usr/bin/sw_vers', ['-productVersion'])).stdout.split('.')[0]) : 0

/** 返回当前宿主机的 macOS 主版本号，非 macOS 返回 0。 */
export function macOSMajorVersion() {
  return macOSVersion
}

/** 执行一个无交互的本机程序并按目标格式读取输出，允许调用方传入环境变量。 */
async function run(executable, args, json, env = process.env, onLine) {
  const result = exec(executable, args, {
    env: { ...env, NO_COLOR: '1' },
    timeout: 15 * 60_000,
    maxBuffer: 16 * 1024 * 1024,
  })
  if (onLine) {
    let rest = ''
    result.child.stdout.setEncoding('utf8').on('data', chunk => {
      const lines = (rest + chunk).split(/\r?\n/)
      rest = lines.pop().slice(-256)
      for (const line of lines) onLine(line)
    })
  }
  const { stdout } = await result
  return json ? JSON.parse(stdout) : stdout.trim()
}

/** 调用指定的 Apple container 安装，沿用当前进程的隔离根目录环境。 */
export function runCLI(args, json = false, onLine) {
  return run(containerCLI, args, json, process.env, onLine)
}

/** SystemStatus.swift 在服务未注册或未运行时输出有效 JSON 并以 1 退出。 */
export function offlineStatus(error) {
  if (error.code !== 1 || !error.stdout) throw error
  let status
  try {
    status = JSON.parse(error.stdout)?.status
  } catch {
    throw error
  }
  if (status !== 'unregistered' && status !== 'not running') throw error
  return { status }
}

/** 校验可作为命令参数传递的字段。 */
function checkedValue(field, value) {
  if (typeof value !== 'string' || value.length > 4096 || /^[\s-]/.test(value) || /[\u0000-\u001f]/.test(value)) {
    throw new Error(`${field.label}无效`)
  }
  if (field.key === 'path' && !isAbsolute(value)) throw new Error('请输入本机绝对路径')
  if (field.key === 'cluster' && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(value)) throw new Error('集群名称无效')
  return value
}

/** 生成限定在已知子命令内的参数，不接收浏览器传来的 CLI 标志。 */
function operationArgs(operation, values, extraOptions = []) {
  const args = [...operation.command, ...extraOptions]
  for (const field of operation.fields ?? []) {
    const value = values[field.key]
    if (field.optional && (value === '' || value === undefined)) continue
    const checked = checkedValue(field, value)
    if (!checked) throw new Error(`请输入${field.label}`)
    if (operation.kubernetes && field.key === 'cluster') continue
    if (field.option) args.push(`${field.option}=${checked}`)
    else args.push(checked)
  }
  return args
}

/** 从生成的 kubeconfig 读取上下文名，供 kubectl 显式选择集群而不是回落到 localhost。 */
async function readContextName(config, fallback) {
  const text = await readFile(config, 'utf8')
  const current = text.match(/^current-context:\s*(\S+)\s*$/m)
  if (current?.[1]) return current[1]
  const contextBlock = text.match(/^contexts:\s*\n-\s*name:\s*(\S+)\s*$/m)
  const name = contextBlock?.[1] ?? fallback
  // write-config 在没有既有 current-context 时不会写入该字段，临时配置里补上以便 kubectl 正常选择上下文。
  if (contextBlock) await writeFile(config, text.replace(/^contexts:/m, `current-context: ${name}\ncontexts:`), 'utf8')
  return name
}

/** 从指定本地集群生成临时 kubeconfig，再查询对应的 Kubernetes 对象。 */
async function runKubernetes(cluster, args, json) {
  const directory = await mkdtemp(join(tmpdir(), 'container-gui-kube-'))
  try {
    const config = join(directory, 'config')
    await runCLI(['cluster', 'write-config', `--name=${cluster}`, `--kubeconfig=${config}`])
    const context = await readContextName(config, cluster)
    return await run(process.env.CONTAINER_GUI_KUBECTL ?? 'kubectl', ['--kubeconfig', config, '--context', context, '--request-timeout=30s', ...args], json)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/** 按动作目录执行资源操作，落实主机版本与确认条件。 */
export async function executeOperation(id, values, confirmed, { cli = runCLI, getKernel, report } = {}) {
  if (typeof id !== 'string' || !Object.hasOwn(operations, id)) throw new Error('操作不存在')
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('操作参数无效')
  const operation = operations[id]
  if (operation.macOS26 && macOSVersion < 26) throw new Error('自定义网络需要 macOS 26 或更高版本')
  if (operation.confirm && confirmed !== true) throw new Error('请确认操作')
  if (id === 'hypervisor') return run('/usr/sbin/sysctl', ['kern.hv_support', 'hw.machine', 'hw.logicalcpu', 'hw.memsize'], false)
  if (id === 'machineCreate') {
    const machine = await resolveMachine(cli, values, getKernel, report)
    const options = machine.kernel ? ['--kernel', machine.kernel] : []
    if (!report) return cli(operationArgs(operation, machine, options))
    report('create', '正在分配磁盘并写入启动配置')
    await cli(operationArgs(operation, machine, [...options, '--no-boot']))
    report('boot', '启动 Linux，初始化用户和登录环境')
    await cli(['machine', 'run', '--name', machine.id, '--', '/bin/true'])
    report('verify', '正在核对运行状态和网络地址')
    const { runningMachine } = await import('./machines.mjs')
    return runningMachine(machine.id, cli)
  }
  const args = operationArgs(operation, values)
  if (operation.kubernetes) return runKubernetes(values.cluster, args, operation.json)
  return cli(args, operation.json)
}
