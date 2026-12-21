// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { execFile } from 'node:child_process'
import { chmod, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { runCLI } from './control.mjs'

const prefix = 'containerization.'
// Keep container defaults under .test. MachineConfiguration.dnsHostname uses a
// separate fixed suffix, so .machine needs only a resolver, never a default.
function validDomain(name) {
  return typeof name === 'string' && name.length <= 255 - prefix.length &&
    (name === 'test' || name.endsWith('.test')) &&
    name.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
}

async function info(path) {
  try { return await lstat(path) } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

// HostDNSResolver.createDomain without --localhost. Never run a user-writable
// installation as root. The fixed privileged operation rechecks the file after
// authorization and only removes a byte-for-byte match for an ordinary domain.
const authorize = `on run argv
  set operation to quoted form of (item 1 of argv)
  set domainName to quoted form of (item 2 of argv)
  set promptText to item 3 of argv
  do shell script ("/bin/sh -ec " & operation & " dns " & domainName) with prompt promptText with administrator privileges
end run`
const resolver = 'domain %s\\nnameserver 127.0.0.1\\nport 2053\\n'
const resolverScript = `
  umask 022
  dir=/private/etc/resolver
  file="$dir/${prefix}$1"
  standard() { /usr/bin/printf '${resolver}' "$1"; }
  safe() {
    [ ! -L "$1" ] && [ "$(/usr/bin/stat -f %u "$1")" = 0 ] &&
    [ $((0$(/usr/bin/stat -f %Lp "$1") & 022)) -eq 0 ]
  }
`
const edits = {
  create: `
    /bin/mkdir -p "$dir"
    safe "$dir"
    [ ! -e "$dir/$1" ] && [ ! -L "$dir/$1" ] || exit 1
    [ ! -e "$file" ] && [ ! -L "$file" ] || exit 1
    set -C
    standard "$1" > "$file"
  `,
  delete: `
    safe "$dir"
    safe "$file"
    [ -f "$file" ]
    [ "$(/usr/bin/stat -f %l "$file")" = 1 ]
    standard "$1" | /usr/bin/cmp -s - "$file"
    /bin/rm "$file"
  `,
}

async function updateResolver(execute, action, domain) {
  const script = resolverScript + edits[action] + '\n/usr/bin/killall -HUP mDNSResponder'
  const prompt = `在这台 Mac 上${action === 'create' ? '添加' : '删除'}本地 DNS 域名 ${domain}。`
  try {
    await execute('/usr/bin/osascript', ['-e', authorize, script, domain, prompt], { timeout: 90_000 })
  } catch (error) {
    if (error.stderr?.includes('(-128)')) throw new Error('已取消管理员授权。')
    throw new Error('无法完成本地 DNS 更改，请检查管理员授权并刷新核对域名。')
  }
}

// SystemProperty only supports `list` in this runtime. SystemStart copies the
// user file into a read-only snapshot on startup. Edit just the source key in
// ordinary line-oriented TOML, preserving other sections and comments. Refuse
// ambiguous layouts instead of reserializing or overwriting custom settings.
function userConfig(text) {
  const unsupported = () => { throw new Error('config.toml 包含自定义配置，请手动检查 [dns]。') }
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(newline)
  let section = '', header = -1, key = -1, domain = null
  for (const [i, line] of lines.entries()) {
    if (/[\r\n\0﻿]/.test(line)) unsupported()
    if (/^\s*(?:#|$)/.test(line)) continue
    if (line.includes('"""') || line.includes("'''")) unsupported()
    if (/^\s*\[/.test(line)) {
      const match = /^\s*\[\s*([\w.-]+)\s*\]\s*(?:#.*)?$/.exec(line)
      if (!match) unsupported()
      section = match[1]
      if (section === 'dns') {
        if (header !== -1) unsupported()
        header = i
      }
    } else if (section === 'dns') {
      const match = /^\s*domain\s*=\s*(["'])([a-z0-9.-]+)\1\s*(?:#.*)?$/.exec(line)
      if (!match || key !== -1 || !validDomain(match[2])) unsupported()
      key = i
      domain = match[2]
    } else if (!section && /^\s*(?:["']|dns\s*[.=])/.test(line)) unsupported()
  }
  return {
    domain,
    update(next) {
      const assignment = `domain = "${next}"`
      if (key !== -1) {
        if (next) lines[key] = lines[key].replace(domain, next)
        else {
          const comment = /#.*$/.exec(lines[key])?.[0]
          if (comment) lines[key] = comment
          else lines.splice(key, 1)
        }
      } else if (header !== -1) lines.splice(header + 1, 0, assignment)
      else return text + (text && !text.endsWith('\n') ? newline : '') + `[dns]${newline}${assignment}${newline}`
      return lines.join(newline)
    },
  }
}

async function configSource(path) {
  if (!isAbsolute(path) || (await info(dirname(path)))?.isSymbolicLink()) throw new Error('不支持此配置目录。')
  const file = await info(path)
  if (!file) return { text: '', mode: 0o600 }
  if (!file.isFile() || file.nlink !== 1 || file.uid !== process.getuid() || !(file.mode & 0o200) || file.size > 1024 * 1024) {
    throw new Error('用户配置文件不可安全编辑。')
  }
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(path))
  return { text, mode: file.mode & 0o777, ino: file.ino }
}

async function saveConfig(path, original, text) {
  const directory = dirname(path)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temp = await mkdtemp(join(directory, '.dns-'))
  try {
    const staged = join(temp, 'config.toml')
    await writeFile(staged, text, { flag: 'wx', mode: 0o600 })
    await chmod(staged, original.mode)
    const current = await configSource(path)
    if (current.ino !== original.ino || current.mode !== original.mode || current.text !== original.text) {
      throw new Error('用户配置已更改，请刷新后重试。')
    }
    await rename(staged, path)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

export function createDNSService({
  cli = runCLI, execute = promisify(execFile), platform = process.platform,
  configPath = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'container', 'config.toml'),
  resolverDir = '/private/etc/resolver', resolverOwner = 0,
} = {}) {
  let busy = false

  async function inspect() {
    const names = await cli(['system', 'dns', 'list', '--format', 'json'], true)
    if (!Array.isArray(names) || names.some(name => typeof name !== 'string')) throw new Error('无法读取本地 DNS 域名。')
    const domains = [...new Set(names)].map(name => ({ name, managed: false }))
    const settings = { domains, defaultDomain: null, activeDomain: null }
    if (platform !== 'darwin') return { settings: { ...settings, readOnly: '本地 DNS 设置仅适用于 macOS。' } }
    try {
      const properties = await cli(['system', 'property', 'list', '--format', 'json'], true)
      if (!properties?.dns || (properties.dns.domain != null && typeof properties.dns.domain !== 'string')) throw new Error()
      // DNSName normalizes case and an optional final dot when matching names.
      settings.activeDomain = properties.dns.domain?.toLowerCase().replace(/\.$/, '') ?? null
    } catch {
      settings.readOnly = '无法读取服务当前使用的默认域，请检查容器服务并刷新。'
      return { settings }
    }
    try {
      const dir = await info(resolverDir)
      if (dir && (!dir.isDirectory() || dir.uid !== resolverOwner || (dir.mode & 0o022))) throw new Error()
      for (const row of domains) {
        if ((row.name !== 'machine' && !validDomain(row.name)) || names.indexOf(row.name) !== names.lastIndexOf(row.name)) continue
        const path = join(resolverDir, prefix + row.name)
        const file = await info(path)
        if (!file?.isFile() || file.uid !== resolverOwner || file.nlink !== 1 || file.size > 512 || (file.mode & 0o022)) continue
        row.managed = (await readFile(path, 'utf8')) === resolver.replace('%s', row.name).replaceAll('\\n', '\n')
      }
      const source = await configSource(configPath)
      const config = userConfig(source.text)
      settings.defaultDomain = config.domain
      return { settings, config, source }
    } catch {
      settings.readOnly = '无法安全编辑本地 DNS，请检查解析文件和用户 config.toml 的 [dns] 配置。'
      return { settings }
    }
  }

  async function dnsAction(body) {
    if (body?.confirmed !== true) throw new Error('请先确认 DNS 操作。')
    const { action, domain } = body
    const keys = action === 'setDefault' ? ['action', 'domain', 'confirmed', 'previous'] : ['action', 'domain', 'confirmed']
    if (!['create', 'delete', 'setDefault', 'clearDefault'].includes(action) || Object.keys(body).some(key => !keys.includes(key))) throw new Error('DNS 操作无效。')
    const machines = domain === 'machine' && (action === 'create' || action === 'delete')
    if ((!machines && !validDomain(domain)) || (action === 'setDefault' && body.previous !== null && !validDomain(body.previous))) {
      throw new Error('请输入 test 或其子域名，例如 dev.test。')
    }
    if (busy) throw new Error('另一项 DNS 操作正在进行，请稍后重试。')
    busy = true
    try {
      const { settings, config, source } = await inspect()
      if (settings.readOnly) throw new Error(settings.readOnly)
      const row = settings.domains.find(item => item.name === domain)
      if (action === 'create') {
        if (row || await info(join(resolverDir, prefix + domain)) || await info(join(resolverDir, domain))) throw new Error('本地域名或解析文件已存在。')
        await updateResolver(execute, action, domain)
      } else if (action === 'clearDefault') {
        if (config.domain !== domain) throw new Error('默认域已更改，请刷新后重试。')
        await saveConfig(configPath, source, config.update(null))
      } else {
        if (!row?.managed) throw new Error('只能管理已添加的常规本地 DNS 域名。')
        if (action === 'delete') {
          if (config.domain === domain || settings.activeDomain === domain) throw new Error('请先更换或清除默认域，再重启容器服务。')
          await updateResolver(execute, action, domain)
        } else {
          if (body.previous !== config.domain || config.domain === domain) throw new Error('默认域已更改，请刷新后重试。')
          await saveConfig(configPath, source, config.update(domain))
        }
      }
      return { ok: true }
    } finally { busy = false }
  }

  return { dnsSettings: async () => (await inspect()).settings, dnsAction }
}

export const { dnsSettings, dnsAction } = createDNSService()
