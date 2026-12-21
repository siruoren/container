import { isUtf8 } from 'node:buffer'
import { execFile } from 'node:child_process'
import { mutateMachine, runningMachine } from './machines.mjs'

const fileLimit = 2 * 1024 * 1024
const failures = {
  40: '无法验证虚拟机普通用户身份。',
  41: '目录不存在或当前用户无权访问。',
  42: '只支持虚拟机根文件系统内的目录和普通文件，不能访问符号链接或挂载点。',
  43: '目录超过 4096 项，请直接输入子目录路径。',
  44: '读取目录失败，请刷新后重试。',
  45: '文件不存在或当前用户无权读取。',
  46: '单个文件不能超过 2 MiB。',
  47: '无法写入目标，请检查目录权限和剩余空间。',
  48: '文件传输不完整，请重试。',
}

// container exec passes argv directly, unlike machine run (which joins arguments in a shell).
// Start in / and walk the guest directories one component at a time. Never enter a shared Mac home.
const script = String.raw`
export LC_ALL=C
[ "$(id -u)" = "$2" ] && [ "$(id -g)" = "$3" ] || exit 40
action=$1 overwrite=$4 size=$5 limit=$6 file=./$7
shift 7
device=$(stat -c %d .) || exit 42
for dir do
  [ ! -L "./$dir" ] || exit 42
  cd -P "./$dir" 2>/dev/null || exit 41
  [ "$(stat -c %d .)" = "$device" ] || exit 42
done

# Batch stat calls. Keep names separate from line-oriented metadata, including embedded newlines.
list() {
  if [ "$#" -eq 1 ] && [ ! -L "$1" ] && [ ! -e "$1" ]; then return 0; fi
  count=$((count + $#))
  [ "$count" -le 4096 ] || exit 43
  stat -c '%d %A %s' "$@" || exit 44
  printf '\000'
  printf '%s\000' "$@"
}
if [ "$action" = list ]; then
  [ -r . ] && [ -x . ] || exit 41
  count=0
  printf '%s\000' "$device"
  list ./.[!.]*
  list ./..?*
  list ./*
  exit 0
fi

[ ! -L "$file" ] || exit 42
if [ -e "$file" ]; then
  [ -f "$file" ] && [ "$(stat -c %d "$file")" = "$device" ] || exit 42
  if [ "$action" = download ]; then
    bytes=$(stat -c %s "$file") || exit 45
    [ "$bytes" -le "$limit" ] || exit 46
    printf '%s\000' "$bytes"
    head -c "$((limit + 1))" "$file" || exit 45
    exit 0
  fi
  [ "$overwrite" = yes ] || exit 49
  [ -w "$file" ] || exit 47
elif [ "$action" = download ]; then
  exit 45
fi

# Stage in the chosen guest directory. A hard link publishes new files without clobbering a concurrent upload.
umask 077
tmp=$(mktemp ./.machine-upload.XXXXXXXXXX) || exit 47
trap 'rm -f "$tmp"' EXIT
cat > "$tmp" || exit 47
[ "$(stat -c %s "$tmp")" = "$size" ] || exit 48
if [ "$overwrite" = yes ]; then
  mv -fT "$tmp" "$file" || exit 47
elif ! ln -T "$tmp" "$file" 2>/dev/null; then
  [ ! -L "$file" ] && [ -f "$file" ] && exit 49
  exit 47
fi
`

function guestPath(value, directory) {
  if (typeof value !== 'string' || !value.startsWith('/') || !value.isWellFormed() || value.includes('\0') ||
      Buffer.byteLength(value) > 4095 || (!directory && value.endsWith('/'))) {
    throw new Error('请输入有效的虚拟机绝对路径。')
  }
  const parts = value.split('/').filter(Boolean)
  if (parts.some(part => part === '.' || part === '..' || Buffer.byteLength(part) > 255)) {
    throw new Error('路径不能包含 .、.. 或超过 255 字节的文件名。')
  }
  return parts
}

function uploadBytes(content) {
  if (typeof content !== 'string') throw new Error('缺少上传内容。')
  if (content.length > Math.ceil(fileLimit / 3) * 4) throw new Error(failures[46])
  const bytes = Buffer.from(content, 'base64')
  if (bytes.length > fileLimit) throw new Error(failures[46])
  if (bytes.toString('base64') !== content) throw new Error('文件内容不是有效的 Base64 编码。')
  return bytes
}

function directoryEntries(output) {
  if (!isUtf8(output)) throw new Error('目录中存在无法用 UTF-8 表示的文件名。')
  const fields = output.toString('utf8').split('\0')
  const device = fields[0]
  if (!/^\d+$/.test(device) || fields.pop() !== '') throw new Error(failures[44])
  const entries = []
  for (let i = 1; i < fields.length;) {
    const metadata = fields[i++].trimEnd().split('\n')
    for (const line of metadata) {
      const [dev, permissions, size] = line.split(' ')
      const name = fields[i++]?.slice(2) // drop the leading ./ from each glob match
      if (!name || name.includes('/') || !permissions || !/^\d+$/.test(size)) throw new Error(failures[44])
      const type = dev !== device ? 'other' : permissions[0] === 'd' ? 'directory' : permissions[0] === '-' ? 'file' : 'other'
      entries.push({ name, permissions, size: Number(size), type })
    }
  }
  return entries
}

function runGuest(args, bytes) {
  return new Promise((resolve, reject) => {
    let inputFailed = false
    const child = execFile(process.env.CONTAINER_CLI ?? 'container', args, {
      encoding: 'buffer', timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: fileLimit * 2,
      env: { ...process.env, NO_COLOR: '1' },
    }, (error, stdout) => {
      if (error?.code === 49 && bytes) return resolve(null)
      if (inputFailed) return reject(new Error(failures[48]))
      if (!error) return resolve(stdout)
      // execFile's default message would include the entire command and the guest path.
      reject(new Error(failures[error.code] ?? (error.killed ? '虚拟机文件操作超时。' : '文件操作失败，请确认虚拟机仍在运行。')))
    })
    // A conflict can close stdin early. Always wait for execFile before releasing the machine lock.
    child.stdin.on('error', error => {
      if (error.code !== 'EPIPE') inputFailed = true
    })
    child.stdin.end(bytes)
  })
}

export async function machineFileRequest(action, body) {
  if (!['list', 'upload', 'download'].includes(action)) throw new Error('未知文件操作。')
  if (typeof body?.id !== 'string' || !body.id) throw new Error('请指定虚拟机。')
  // Hold the lifecycle lock from inspection through the guest CLI's exit, including the final rename.
  if (action === 'upload') return mutateMachine(body.id, () => transfer(action, body, uploadBytes(body.content)))
  return transfer(action, body)
}

async function transfer(action, body, bytes) {
  const { id, status, userSetup, containerId } = await runningMachine(body.id)
  if (id !== body.id || status !== 'running') throw new Error('请确认虚拟机仍在运行。')
  const { uid, gid, home } = userSetup ?? {}
  if (![uid, gid].every(n => Number.isInteger(n) && n > 0 && n < 0xffffffff) ||
      typeof containerId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9-]*$/.test(containerId)) {
    throw new Error(failures[40])
  }
  const list = action === 'list'
  const parts = guestPath(list && body.path === undefined ? home : body.path, list)
  const path = '/' + parts.join('/')
  const name = list ? '' : parts.pop()
  const output = await runGuest([
    'exec', ...(bytes ? ['-i'] : []), '--uid', String(uid), '--gid', String(gid), '--workdir', '/',
    containerId, '/bin/sh', '-c', script, 'machine-files', action, String(uid), String(gid),
    body.overwrite === true ? 'yes' : 'no', String(bytes?.length ?? 0), String(fileLimit), name, ...parts,
  ], bytes)
  if (list) return { path, entries: directoryEntries(output) }
  if (bytes) return output === null ? { path, exists: true } : { path, size: bytes.length }
  const separator = output.indexOf(0)
  const data = output.subarray(separator + 1)
  if (data.length > fileLimit) throw new Error(failures[46])
  if (separator < 1 || output.toString('utf8', 0, separator) !== String(data.length)) throw new Error(failures[48])
  return { path, size: data.length, content: data.toString('base64') }
}
