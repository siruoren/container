/** 把命令行字符串拆分为参数数组，支持单引号、双引号和反斜杠转义。 */
export function splitArguments(input: string): string[] {
  const result: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let started = false
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]
    if (quote === "'") {
      if (char === "'") quote = null
      else current += char
      continue
    }
    if (quote === '"') {
      if (char === '"') quote = null
      else if (char === '\\' && index + 1 < input.length) { index += 1; current += input[index] }
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      started = true
      continue
    }
    if (char === '\\' && index + 1 < input.length) {
      index += 1
      current += input[index]
      started = true
      continue
    }
    if (/\s/.test(char)) {
      if (started) {
        result.push(current)
        current = ''
        started = false
      }
      continue
    }
    current += char
    started = true
  }
  if (quote) throw new Error('命令引号未闭合')
  if (started) result.push(current)
  return result
}
