/** 将字节数格式化为便于阅读的容量字符串。 */
export function formatBytes(value?: number): string {
  if (value === undefined || value === null || Number.isNaN(value)) return '—'
  if (value === 0) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  const exponent = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1)
  const scaled = value / 1024 ** exponent
  return `${scaled >= 100 || exponent === 0 ? scaled.toFixed(0) : scaled.toFixed(1)} ${units[exponent]}`
}

/** 把可选时间戳格式化为本地日期时间，空值返回短横线。 */
export function formatDate(value?: string): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

/** 将 0 到 1 的比例限制在有效范围并转换为百分比文本。 */
export function formatRatio(value?: number): string {
  if (value === undefined || value === null || Number.isNaN(value)) return '—'
  return `${(value * 100).toFixed(1)}%`
}

/** 以 1024 进制的 MiB 计算比例，除数为 0 时返回 0。 */
export function byteRatio(value?: number, limit?: number): number {
  if (!value || !limit) return 0
  return Math.min(1, value / limit)
}
