/**
 * 导出后自检：写完读回来的两个文件必须互相配得上（`产物与校验.md` §7）。
 *
 * 检查的是**文本重新解析后**的样子，所以能抓住"序列化不稳定"和"写盘时被改动"
 * 两类问题。`sha256` 由调用方注入（模型不依赖 Node）。
 */
import type {
  AnswerFile,
  AnswerKey,
  BlankAnswer,
  BlankKey,
  CaseExpect,
  CodeAnswer,
  CodeKey,
  Paper,
  PresetCase,
  SourceFile,
  SubQuestion,
} from '@hust-exam/shared'
import type { Issue } from './check.ts'

export interface VerifyInput {
  paperText: string
  answerText: string
}

export interface VerifyOptions {
  sha256: (text: string) => string | Promise<string>
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseFile<T>(text: string, label: string, issues: Issue[]): T | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    issues.push({ path: label, message: `不是合法 JSON：${error instanceof Error ? error.message : String(error)}` })
    return undefined
  }
  if (!isObject(value)) {
    issues.push({ path: label, message: '顶层必须是对象' })
    return undefined
  }
  return value as T
}

function readonlyOf(files: SourceFile[]): Array<{ path: string; content: string }> {
  return files
    .filter((file) => file.role === 'readonly')
    .map((file) => ({ path: file.path, content: file.content }))
}

function presetOf(cases: Array<{ name: string; stdin: string; expectedStdout: string; expect?: CaseExpect }>): PresetCase[] {
  return cases.map((item) => ({
    name: item.name,
    stdin: item.stdin,
    expectedStdout: item.expectedStdout,
    ...(item.expect === 'no-crash' ? { expect: 'no-crash' as const } : {}),
  }))
}

function verifyCodeSub(id: string, key: CodeKey, paper: CodeAnswer, issues: Issue[]): void {
  if (key.language !== paper.language) {
    issues.push({ path: `answer.subs.${id}.language`, message: `语言 ${key.language} 与试卷 ${paper.language} 不一致` })
  }
  if (paper.entryFile !== undefined && key.entryFile !== paper.entryFile) {
    issues.push({ path: `answer.subs.${id}.entryFile`, message: `入口 ${key.entryFile} 与试卷 ${paper.entryFile} 不一致` })
  }

  const sum = key.cases.reduce((total, item) => total + (Number.isInteger(item.score) ? item.score : 0), 0)
  if (sum !== key.max) {
    issues.push({ path: `answer.subs.${id}.cases`, message: `用例分之一和 ${sum} 不等于满分 ${key.max}` })
  }

  // 试卷里的展示用例，必须正好是答案里 visible 的那组（名字/输入/期望输出一致）
  const visible = presetOf(key.cases.filter((item) => item.visible === true))
  const presets = paper.presets ?? []
  if (presets.length !== visible.length) {
    issues.push({ path: `paper.subs.${id}.presets`, message: `展示用例 ${presets.length} 条，答案里 visible 的 ${visible.length} 条` })
  } else {
    presets.forEach((item, index) => {
      const other = visible[index]
      if (
        other === undefined ||
        item.name !== other.name ||
        item.stdin !== other.stdin ||
        item.expectedStdout !== other.expectedStdout ||
        (item.expect ?? 'stdout') !== (other.expect ?? 'stdout')
      ) {
        issues.push({ path: `paper.subs.${id}.presets[${index}]`, message: '展示用例与答案里 visible 的用例不一致' })
      }
    })
  }

  if (JSON.stringify(readonlyOf(paper.files)) !== JSON.stringify(key.readonlyFiles ?? [])) {
    issues.push({ path: `answer.subs.${id}.readonlyFiles`, message: '只读文件原文与试卷里 role=readonly 的文件不一致' })
  }
}

/**
 * 填空：试卷里的每空分（只显示用）必须与答案里的 `blanks[].score` 同值——
 * 两边应该是同一份分数树写出来的。
 */
function verifyBlankSub(id: string, key: BlankKey, paper: BlankAnswer, issues: Issue[]): void {
  const expected = paper.blankScores
  if (expected === undefined) return
  const actual = key.blanks.map((slot) => slot.score ?? 0)
  if (expected.length !== actual.length || expected.some((score, index) => score !== actual[index])) {
    issues.push({ path: `paper.subs.${id}.blankScores`, message: '每空分与答案里的 blanks[].score 不一致' })
  }
}

function verifySub(id: string, sub: SubQuestion, key: AnswerKey, issues: Issue[]): void {
  if (key.kind !== sub.answer.kind) {
    issues.push({ path: `answer.subs.${id}.kind`, message: `答案类型 ${key.kind} 与试卷 ${sub.answer.kind} 不一致` })
    return
  }
  const score = typeof sub.score === 'number' ? sub.score : 0
  if (key.max !== score) {
    issues.push({ path: `answer.subs.${id}.max`, message: `满分 ${key.max} 与试卷 ${score} 不一致` })
  }
  // 评分规则在试卷里只给显示；缺省值按题型补（选择题 strict、填空/编程 partial）
  const defaults = sub.answer.kind === 'choice' ? 'strict' : 'partial'
  if ((sub.answer.scoring ?? defaults) !== (key.scoring ?? defaults)) {
    issues.push({ path: `paper.subs.${id}.scoring`, message: '评分规则与答案不一致' })
  }
  if (key.kind === 'code' && sub.answer.kind === 'code') verifyCodeSub(id, key, sub.answer, issues)
  if (key.kind === 'blank' && sub.answer.kind === 'blank') verifyBlankSub(id, key, sub.answer, issues)
}

/**
 * 把读回来的两份文本重新解析、逐条交叉核对。返回空数组 = 通过。
 */
export async function verifyDelivery(input: VerifyInput, options: VerifyOptions): Promise<Issue[]> {
  const issues: Issue[] = []
  const paper = parseFile<Paper>(input.paperText, 'paper', issues)
  const answer = parseFile<AnswerFile>(input.answerText, 'answer', issues)
  if (paper === undefined || answer === undefined) return issues

  if (paper.contract !== 'paper') issues.push({ path: 'paper.contract', message: `不是试卷（contract: ${String(paper.contract)}）` })
  if (answer.contract !== 'answer') issues.push({ path: 'answer.contract', message: `不是答案（contract: ${String(answer.contract)}）` })

  const expected = await options.sha256(input.paperText)
  if (answer.paperSha256 !== expected) {
    issues.push({ path: 'answer.paperSha256', message: '重算的 paper 哈希与答案里记的不一致' })
  }
  if (paper.examId !== answer.examId) {
    issues.push({ path: 'answer.examId', message: `examId 不一致：${paper.examId} / ${answer.examId}` })
  }

  if (!Array.isArray(paper.sections)) {
    issues.push({ path: 'paper.sections', message: '试卷没有区段数组' })
    return issues
  }

  /** 要判分的小问（抽屉 `submit: false` 不在内） */
  const judged = new Map<string, SubQuestion>()
  for (const section of paper.sections) {
    for (const question of section.questions ?? []) {
      for (const sub of question.subs ?? []) {
        if (sub.submit === false) continue
        judged.set(sub.id, sub)
      }
    }
  }

  const answerSubs = answer.subs ?? {}
  for (const id of judged.keys()) {
    if (answerSubs[id] === undefined) issues.push({ path: `answer.subs.${id}`, message: '答案里缺这个要判分的小问' })
  }
  for (const id of Object.keys(answerSubs)) {
    if (!judged.has(id)) issues.push({ path: `answer.subs.${id}`, message: '答案里多了一个不判分的小问（抽屉不该进答案）' })
  }

  for (const [id, sub] of judged) {
    const key = answerSubs[id]
    if (key !== undefined) verifySub(id, sub, key, issues)
  }

  return issues
}
