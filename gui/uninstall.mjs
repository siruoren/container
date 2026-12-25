// 一键卸载：停止服务 → 移除自启动 → 管理员授权清理系统目录 → 清理用户数据
import { execFile } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { runCLI } from './control.mjs'
import { autostartStatus, setAutostart } from './autostart.mjs'

const execFileAsync = promisify(execFile)

const home = homedir()

export function uninstallInventory() {
  return {
    cli: existsSync('/usr/local/bin/container'),
    uninstaller: existsSync('/usr/local/bin/uninstall-container.sh'),
    console: existsSync(join(home, '.local/share/container-intel/console')),
    docker: existsSync(join(home, '.local/share/container-intel/docker')),
    appData: existsSync(join(home, 'Library/Application Support/com.apple.container')),
    config: existsSync(join(home, '.config/container')),
  }
}

function shellEscapeForOsascript(script) {
  return script.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

export async function uninstallEverything({ removeConfig = true, removeData = true } = {}) {
  const steps = []

  try {
    await runCLI(['system', 'stop'])
    steps.push('已停止 container 服务')
  } catch {
    steps.push('container 服务未在运行，跳过停止')
  }

  if (autostartStatus().enabled) {
    await setAutostart(false)
    steps.push('已移除开机自启动')
  }

  // 系统目录清理需要管理员权限：通过 osascript 弹出标准的密码授权窗口，
  // 授权后一次性执行清理脚本（优先使用安装器自带的卸载脚本）。
  const uninstaller = '/usr/local/bin/uninstall-container.sh'
  const extraPaths = [
    '/usr/local/libexec/container-plugins',
    '/usr/local/bin/container-console',
  ]
  let privileged
  if (existsSync(uninstaller)) {
    privileged = `${uninstaller} ${removeData ? '-d' : '-k'}; rm -rf ${extraPaths.join(' ')}`
  } else {
    const cliPaths = [
      '/usr/local/bin/container',
      '/usr/local/bin/container-apiserver',
      '/usr/local/bin/uninstall-container.sh',
      '/usr/local/bin/update-container.sh',
      '/usr/local/libexec/container',
    ]
    privileged = `rm -rf ${[...cliPaths, ...extraPaths].join(' ')}; pkgutil --forget com.apple.container-installer`
  }
  try {
    await execFileAsync('/usr/bin/osascript', [
      '-e',
      `do shell script "${shellEscapeForOsascript(privileged)}" with administrator privileges`,
    ])
    steps.push('已移除 /usr/local 中的程序文件与插件')
  } catch (error) {
    steps.push('管理员授权未完成，系统目录未清理')
    return { ok: false, steps }
  }

  // 用户目录清理（不需要管理员权限）
  const userPaths = [
    join(home, '.local/share/container-intel/console'),
    join(home, '.local/share/container-intel/docker'),
    join(home, '.local/share/container-intel/logs'),
    join(home, 'Library/Logs/com.apple.container'),
    join(home, 'Library/Logs/container-autostart.log'),
  ]
  if (removeData && !existsSync(uninstaller)) {
    userPaths.push(join(home, 'Library/Application Support/com.apple.container'))
  }
  for (const path of userPaths) {
    try {
      rmSync(path, { recursive: true, force: true })
    } catch {}
  }
  steps.push('已移除控制台与 Docker 工具链')

  if (removeConfig) {
    try {
      rmSync(join(home, '.config/container'), { recursive: true, force: true })
      steps.push('已移除配置文件')
    } catch {}
  }
  if (removeData) {
    try {
      rmSync(join(home, 'Library/Application Support/com.apple.container'), {
        recursive: true,
        force: true,
      })
      steps.push('已移除容器、镜像与内核缓存')
    } catch {}
  }
  try {
    rmSync(join(home, '.local/share/container-intel'), { recursive: true, force: true })
  } catch {}

  return { ok: true, steps }
}
