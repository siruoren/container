import { chmodSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 为打包产物中缺失执行位的 node-pty spawn-helper 恢复权限。
 * 某些 npm 安装方式不会保留 prebuilds 中辅助程序的执行位，导致首次打开终端时
 * posix_spawnp 失败。这里只处理 macOS 当前架构对应的文件，不存在时直接跳过。
 */
function ensureSpawnHelperExecutable() {
  if (process.platform !== 'darwin') return
  const root = dirname(dirname(fileURLToPath(import.meta.url)))
  const helper = join(root, 'node_modules', 'node-pty', 'prebuilds', `darwin-${process.arch}`, 'spawn-helper')
  if (!existsSync(helper)) return
  chmodSync(helper, 0o755)
}

ensureSpawnHelperExecutable()
