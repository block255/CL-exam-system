/**
 * 预设用例的比对：只给学生提示，**不判分**（判分在服务端）。
 *
 * 严格程度：逐字节比对，但先统一行尾。Windows 文本模式会把 `\n` 写成 `\r\n`，
 * 不归一化的话所有用例都会"失败"。
 */

export interface DiffResult {
  same: boolean
  /** 差异提示（说清楚差在哪一行、差什么） */
  hint?: string
}

/** 显示时截断过长的一行 */
function clip(text: string, max = 40): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

export function compareStdout(expected: string, actual: string): DiffResult {
  const exp = expected.replace(/\r\n/g, '\n')
  const act = actual.replace(/\r\n/g, '\n')

  if (exp === act) return { same: true }

  // 只差末尾空行：单独说清楚，否则会命中"第 N 行起缺少内容"这种绕的描述
  const expBody = exp.replace(/\n+$/, '')
  const actBody = act.replace(/\n+$/, '')
  if (expBody === actBody) {
    const expTail = exp.length - expBody.length
    const actTail = act.length - actBody.length
    return {
      same: false,
      hint: `输出末尾${actTail > expTail ? '多了' : '少了'} ${Math.abs(actTail - expTail)} 个空行`,
    }
  }

  const expLines = exp.split('\n')
  const actLines = act.split('\n')
  const count = Math.max(expLines.length, actLines.length)

  for (let i = 0; i < count; i++) {
    const e = expLines[i]
    const a = actLines[i]
    if (e === a) continue

    if (e === undefined) return { same: false, hint: `第 ${i + 1} 行起多出了内容` }
    if (a === undefined) return { same: false, hint: `第 ${i + 1} 行起缺少内容` }

    // 只差行尾空格：最常见，给出确切个数
    if (e.trimEnd() === a.trimEnd()) {
      const diff = a.length - e.length
      return {
        same: false,
        hint: `第 ${i + 1} 行末尾${diff > 0 ? '多了' : '少了'} ${Math.abs(diff)} 个空格`,
      }
    }

    return { same: false, hint: `第 ${i + 1} 行：期望「${clip(e)}」，实际「${clip(a)}」` }
  }

  return { same: false, hint: '输出不一致' }
}
