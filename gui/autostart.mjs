// 开机自启动：通过用户级 LaunchAgent 在登录时执行 container system start
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const AUTOSTART_LABEL = 'com.container-intel.autostart'

const plistPath = () => join(homedir(), 'Library', 'LaunchAgents', `${AUTOSTART_LABEL}.plist`)

const plistBody = () => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${AUTOSTART_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>-c</string>
    <string>/usr/local/bin/container system start --timeout 120 &gt;&gt; "$HOME/Library/Logs/container-autostart.log" 2&gt;&amp;1</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
`

const launchctl = args => new Promise(resolve => {
  execFile('/bin/launchctl', args, { timeout: 8000 }, () => resolve())
})

export function autostartStatus() {
  const path = plistPath()
  const installed = existsSync(path)
  const cliReady = existsSync('/usr/local/bin/container')
  return {
    enabled: installed,
    label: AUTOSTART_LABEL,
    path,
    detail: installed
      ? '登录时自动启动 container 服务'
      : cliReady
        ? '未开启，登录后需手动启动服务'
        : '未安装 /usr/local/bin/container，无法开启',
    canEnable: cliReady,
  }
}

export async function setAutostart(enabled) {
  const path = plistPath()
  if (enabled) {
    mkdirSync(join(homedir(), 'Library', 'LaunchAgents'), { recursive: true })
    // launchctl load 会因 RunAtLoad 立即执行一次，相当于同时启动服务
    writeFileSync(path, plistBody())
    await launchctl(['load', path])
  } else if (existsSync(path)) {
    await launchctl(['unload', path])
    rmSync(path)
  }
  return autostartStatus()
}
