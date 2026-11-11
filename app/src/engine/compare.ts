/**
 * 预设用例的比对：只给学生提示，**不判分**（判分在服务端）。
 *
 * 两条规则（2026-11-11 按用户要求，参考头歌）：
 *  1. **最后一个实体字符之后的空格与换行不影响判定**（整段 rstrip）
 *  2. 差异**不用文字描述**，改成分段的色块：期望侧缺的标绿、实际侧多的标红
 *     （空格看不见，所以渲染时换成不断行空格，靠背景色变成色块）
 */

export type DiffKind = 'same' | 'extra' | 'missing'

export interface DiffSegment {
  text: string
  kind: DiffKind
}

export interface DiffResult {
  same: boolean
  /** 期望侧：`missing` 段要标绿（实际输出里没有） */
  expected: DiffSegment[]
  /** 实际侧：`extra` 段要标红（期望输出里没有） */
  actual: DiffSegment[]
}

/** 单侧最多渲染这么多字符，防止一屏塞进几万个 DOM 节点 */
const MAX_RENDER_CHARS = 4000

function push(target: DiffSegment[], text: string, kind: DiffKind): void {
  if (text === '') return
  const last = target[target.length - 1]
  if (last !== undefined && last.kind === kind) {
    last.text += text
    return
  }
  target.push({ text, kind })
}

function clipSegments(segments: DiffSegment[]): DiffSegment[] {
  let budget = MAX_RENDER_CHARS
  const out: DiffSegment[] = []
  for (const seg of segments) {
    if (budget <= 0) {
      push(out, '\n…（输出过长，已截断）', 'same')
      break
    }
    if (seg.text.length <= budget) {
      push(out, seg.text, seg.kind)
      budget -= seg.text.length
    } else {
      push(out, seg.text.slice(0, budget), seg.kind)
      push(out, '\n…（输出过长，已截断）', 'same')
      budget = 0
    }
  }
  return out
}

/**
 * 归一化（参考头歌的宽容度）：
 *  - 每行**行末**的空格/Tab 全部忽略
 *  - 末尾的空行忽略
 * 行首空格、行与行之间的内容差异**仍然算**。
 */
function normalize(text: string): string {
  const lines = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines.join('\n')
}

export function compareStdout(expectedRaw: string, actualRaw: string): DiffResult {
  const expected = normalize(expectedRaw)
  const actual = normalize(actualRaw)

  if (expected === actual) {
    return {
      same: true,
      expected: [{ text: expected, kind: 'same' }],
      actual: [{ text: actual, kind: 'same' }],
    }
  }

  const expLines = expected.split('\n')
  const actLines = actual.split('\n')
  const lineCount = Math.max(expLines.length, actLines.length)

  const expectedSegs: DiffSegment[] = []
  const actualSegs: DiffSegment[] = []

  for (let i = 0; i < lineCount; i++) {
    const e = expLines[i]
    const a = actLines[i]
    const eol = i < lineCount - 1 ? '\n' : ''

    if (e === undefined) {
      push(actualSegs, `${a ?? ''}${eol}`, 'extra')
      continue
    }
    if (a === undefined) {
      push(expectedSegs, `${e}${eol}`, 'missing')
      continue
    }

    // 行内：公共前缀 + 公共后缀，中间那段就是差异
    let prefix = 0
    while (prefix < e.length && prefix < a.length && e[prefix] === a[prefix]) prefix += 1

    let suffix = 0
    while (
      suffix < e.length - prefix &&
      suffix < a.length - prefix &&
      e[e.length - 1 - suffix] === a[a.length - 1 - suffix]
    ) {
      suffix += 1
    }

    const eMid = e.slice(prefix, e.length - suffix)
    const aMid = a.slice(prefix, a.length - suffix)

    push(expectedSegs, e.slice(0, prefix), 'same')
    push(expectedSegs, eMid, 'missing')
    push(expectedSegs, e.slice(e.length - suffix) + eol, 'same')

    push(actualSegs, a.slice(0, prefix), 'same')
    push(actualSegs, aMid, 'extra')
    push(actualSegs, a.slice(a.length - suffix) + eol, 'same')

    // 两边都空但确实有差异（例如整行只有空白）：用换行把位置标出来
    if (eMid === '' && aMid === '') {
      push(expectedSegs, eol, 'same')
    }
  }

  return {
    same: false,
    expected: clipSegments(expectedSegs.length > 0 ? expectedSegs : [{ text: '（无输出）', kind: 'same' }]),
    actual: clipSegments(actualSegs.length > 0 ? actualSegs : [{ text: '（无输出）', kind: 'same' }]),
  }
}
