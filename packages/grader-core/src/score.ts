/**
 * 判题器的计分（纯函数，不碰文件 / 进程 / Electron）。
 *
 * 口径见 `notes/design/判题器/判题流程.md` §5：
 *  - 分数**不要求整数**；写进结果时保留两位小数（四舍五入）。
 *  - 小问分先保留两位，总分由这些两位小数相加；有手动总分时取 max。
 */
import {
  blankMatches,
  type BlankKey,
  type CaseVerdict,
  type ChoiceKey,
  type CodeKey,
  type ScoringMode,
  type Verdict,
} from '@hust-exam/shared'

/** 四舍五入到两位小数。分数一律非负。 */
export function round2(value: number): number {
  if (!Number.isFinite(value)) throw new Error(`分数不是有限数：${String(value)}`)
  return Math.round((value + Number.EPSILON) * 100) / 100
}

function setOf(values: readonly number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b)
}

function sameSet(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

export interface ChoiceScore {
  score: number
  verdict: Verdict
}

/**
 * 选择题。
 *
 * - `strict`（缺省）：选中集合完全等于正确集合才给 `max`，否则 0。
 * - `partial`：错选一律 0；漏选按 `选中数 / 正确数` 给比例分。
 * - 一个都没选 = `unanswered`。
 */
export function scoreChoice(key: ChoiceKey, chosen: readonly number[], max = key.max): ChoiceScore {
  const selected = setOf(chosen)
  const correct = setOf(key.correct)
  if (correct.length === 0) return { score: 0, verdict: 'error' }
  if (selected.length === 0) return { score: 0, verdict: 'unanswered' }

  const scoring: ScoringMode = key.scoring ?? 'strict'

  if (scoring === 'strict') {
    return sameSet(selected, correct)
      ? { score: round2(max), verdict: 'correct' }
      : { score: 0, verdict: 'wrong' }
  }

  if (selected.some((index) => !correct.includes(index))) {
    return { score: 0, verdict: 'wrong' }
  }
  if (selected.length === correct.length) {
    return { score: round2(max), verdict: 'correct' }
  }
  const score = round2((max * selected.length) / correct.length)
  return { score, verdict: score > 0 ? 'partial' : 'wrong' }
}

/**
 * 填空每空的分：
 *  - `blanks[].score` 有值就用它；
 *  - 缺省的分按剩余均分（先到先得，余下的 0.01 分给前几空），保证 `Σ score === max`。
 */
export function allocateBlankScores(key: BlankKey): number[] {
  const scores: Array<number | undefined> = key.blanks.map((blank) => blank.score)
  const definedSum = scores.reduce<number>((sum, value) => sum + (value ?? 0), 0)
  const unset = scores
    .map((value, index) => (value === undefined ? index : -1))
    .filter((index) => index >= 0)

  if (unset.length === 0) return scores.map((value) => round2(value ?? 0))

  const remaining = round2(key.max - definedSum)
  if (remaining < 0) throw new Error(`填空分值的和超过 max：${key.max}`)

  const base = Math.floor((remaining / unset.length) * 100 + 1e-6) / 100
  const cents = Math.round((remaining - base * unset.length) * 100)
  for (let order = 0; order < unset.length; order += 1) {
    const index = unset[order]
    if (index === undefined) continue
    scores[index] = round2(base + (order < cents ? 0.01 : 0))
  }
  return scores.map((value) => round2(value ?? 0))
}

export interface BlankSlotScore {
  value: string
  answer: string
  ok: boolean
  score: number
  max: number
}

export interface BlankScore {
  score: number
  verdict: Verdict
  slots: BlankSlotScore[]
}

/**
 * 填空题：每空是独立叶子。
 *
 * - `partial`（缺省）：对几空给几空的累加；
 * - `strict`：全对才给 `max`；
 * - 一个空都没填 = `unanswered`。
 */
export function scoreBlank(key: BlankKey, values: readonly string[]): BlankScore {
  const allocated = allocateBlankScores(key)
  const normalizedValues = key.blanks.map((_, index) => values[index] ?? '')
  const slots: BlankSlotScore[] = key.blanks.map((blank, index) => {
    const value = normalizedValues[index] ?? ''
    const ok = blankMatches(value, blank.answer, key.normalize)
    return {
      value,
      answer: blank.answer,
      ok,
      score: ok ? round2(allocated[index] ?? 0) : 0,
      max: round2(allocated[index] ?? 0),
    }
  })

  const answered = normalizedValues.some((value) => value.trim() !== '')
  const allOk = slots.length > 0 && slots.every((slot) => slot.ok)
  const scoring: ScoringMode = key.scoring ?? 'partial'

  if (scoring === 'strict') {
    if (allOk) return { score: round2(key.max), verdict: 'correct', slots }
    return { score: 0, verdict: answered ? 'wrong' : 'unanswered', slots }
  }

  const score = round2(slots.reduce((sum, slot) => sum + slot.score, 0))
  if (allOk) return { score: round2(key.max), verdict: 'correct', slots }
  if (!answered) return { score: 0, verdict: 'unanswered', slots }
  return { score, verdict: score > 0 ? 'partial' : 'wrong', slots }
}

/** 判题器跑完一条用例后要交代的东西。 */
export interface CodeCaseResult {
  name: string
  verdict: CaseVerdict
  /** 该用例的分（配置值） */
  score: number
  /** 该用例的满分（配置值） */
  max: number
}

export interface CodeScore {
  score: number
  verdict: Verdict
}

/**
 * 编程题：
 *  - 编译失败 = 0 分 + `compile-error`；
 *  - `partial`（缺省）= Σ(通过用例的分)；
 *  - `strict` = 全部通过才给 `max`。
 */
export function scoreCode(key: CodeKey, cases: readonly CodeCaseResult[], compileOk: boolean): CodeScore {
  if (!compileOk) return { score: 0, verdict: 'compile-error' }
  if (cases.length === 0) return { score: 0, verdict: 'error' }

  const allPass = cases.every((item) => item.verdict === 'pass')
  const scoring: ScoringMode = key.scoring ?? 'partial'

  if (scoring === 'strict') {
    return allPass
      ? { score: round2(key.max), verdict: 'correct' }
      : { score: 0, verdict: 'wrong' }
  }

  const score = round2(cases.reduce((sum, item) => sum + (item.verdict === 'pass' ? item.score : 0), 0))
  if (allPass) return { score: round2(key.max), verdict: 'correct' }
  return { score, verdict: score > 0 ? 'partial' : 'wrong' }
}

/** Σ 小问机器分（两位小数）。 */
export function computeAutoTotal(subs: readonly { autoScore: number }[]): number {
  return round2(subs.reduce((sum, sub) => sum + sub.autoScore, 0))
}

/**
 * 学生最终总分：
 *  - 没有手动总分：Σ 小问最终分；
 *  - 有手动总分：`max(手动总分, Σ 小问最终分)`。
 */
export function computeTotal(subs: readonly { score: number }[], manualTotal?: number): number {
  const sum = round2(subs.reduce((total, sub) => total + sub.score, 0))
  if (manualTotal === undefined) return sum
  return round2(Math.max(manualTotal, sum))
}
