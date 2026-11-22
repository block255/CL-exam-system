/**
 * 父级改分时的"按比例重算"。
 *
 * 平时父级改分只让**自动**子级跟着走（剩余均分，见 `score.ts`）；
 * 但子级**全部手写**时没有自动项可吸收，硬改会把老师手写的值全冲掉——
 * 所以界面上先问一句，确认后走这里：按各子级**当前的分**为比例，
 * 把新的父级分重新摊下去（整数、最大余数法），并把结果写成手写值。
 *
 * 比例用的是"改分前的显示分"，与舍入无关——那是老师看到的样子。
 */
import { computeScores, leavesOf } from './score.ts'
import type { DraftQuestion, DraftSub, PaperDraft } from './types.ts'

export type ScoreParent =
  | { kind: 'section'; id: string }
  | { kind: 'question'; id: string }

function applySection(draft: PaperDraft, sectionId: string, fn: (section: PaperDraft['sections'][number]) => PaperDraft['sections'][number]): PaperDraft {
  return { ...draft, sections: draft.sections.map((section) => (section.id === sectionId ? fn(section) : section)) }
}

function findQuestion(draft: PaperDraft, questionId: string): DraftQuestion | undefined {
  for (const section of draft.sections) {
    const hit = section.questions.find((question) => question.id === questionId)
    if (hit !== undefined) return hit
  }
  return undefined
}

/** 这道题是不是**所有判分叶子**都已经手写了分（= 改题目分时必须问一句）。 */
export function allLeavesManual(draft: PaperDraft, questionId: string): boolean {
  const question = findQuestion(draft, questionId)
  if (question === undefined) return false
  const leaves = leavesOf(question)
  return leaves.length > 0 && leaves.every((leaf) => leaf.manual !== undefined)
}

/** 这个阶段是不是**所有题目**都已经手写了分。 */
export function allQuestionsManual(draft: PaperDraft, sectionId: string): boolean {
  const section = draft.sections.find((item) => item.id === sectionId)
  if (section === undefined || section.questions.length === 0) return false
  return section.questions.every((question) => question.manualScore !== undefined)
}

export function childrenAllManual(draft: PaperDraft, parent: ScoreParent): boolean {
  return parent.kind === 'section' ? allQuestionsManual(draft, parent.id) : allLeavesManual(draft, parent.id)
}

/**
 * 把 `total` 按 `weights` 的比例分成整数，和恰好等于 `total`。
 *
 * 权重全 0（例如全是 0 分）时退化成均分；余数按小数部分从大到小补。
 */
export function allocate(total: number, weights: readonly number[]): number[] {
  const n = weights.length
  if (n === 0) return []
  const safeTotal = Math.max(0, Math.round(total))
  const sum = weights.reduce((acc, weight) => acc + Math.max(0, weight), 0)
  if (sum <= 0) {
    const base = Math.floor(safeTotal / n)
    const rest = safeTotal - base * n
    return weights.map((_, index) => base + (index < rest ? 1 : 0))
  }
  const ideal = weights.map((weight) => (safeTotal * Math.max(0, weight)) / sum)
  const out = ideal.map((value) => Math.floor(value))
  let rest = safeTotal - out.reduce((acc, value) => acc + value, 0)
  const order = ideal
    .map((value, index) => ({ index, frac: value - Math.floor(value) }))
    .sort((a, b) => b.frac - a.frac || a.index - b.index)
  for (const item of order) {
    if (rest <= 0) break
    out[item.index] = (out[item.index] ?? 0) + 1
    rest -= 1
  }
  // 浮点误差兜底：多出来的从前往后补
  let cursor = 0
  while (rest > 0) {
    out[cursor % n] = (out[cursor % n] ?? 0) + 1
    rest -= 1
    cursor += 1
  }
  return out
}

function withBlankSlots(sub: DraftSub, values: (index: number) => number): DraftSub {
  if (sub.spec.kind !== 'blank') return sub
  const old = sub.key?.kind === 'blank' ? sub.key : undefined
  const blanks = Array.from({ length: sub.spec.blanks }, (_, index) => ({
    answer: old?.blanks[index]?.answer ?? '',
    score: values(index),
  }))
  return {
    ...sub,
    key: {
      kind: 'blank',
      blanks,
      ...(old?.normalize !== undefined ? { normalize: old.normalize } : {}),
      ...(old?.scoring !== undefined ? { scoring: old.scoring } : {}),
    },
  }
}

function rescaleQuestion(question: DraftQuestion, total: number, current: ReadonlyMap<string, number>): DraftQuestion {
  const leaves = leavesOf(question)
  const values = allocate(
    total,
    leaves.map((leaf) => current.get(leaf.key) ?? 0),
  )
  const byKey = new Map(leaves.map((leaf, index) => [leaf.key, values[index] ?? 0]))

  const subs = question.subs.map((sub) => {
    if (sub.spec.kind === 'code') {
      const cases = sub.spec.cases.map((item, index) => ({
        ...item,
        manualScore: byKey.get(`${sub.id}#${index}`) ?? 0,
      }))
      return { ...sub, spec: { ...sub.spec, cases } }
    }
    if (sub.spec.kind === 'blank') {
      return withBlankSlots(sub, (index) => byKey.get(`${sub.id}#b${index}`) ?? 0)
    }
    return { ...sub, manualScore: byKey.get(sub.id) ?? 0 }
  })

  return { ...question, manualScore: total, subs }
}

/**
 * 按子级**当前的分**的比例，把 `total` 重新摊给它们，并把结果写成手写值。
 *
 * 父级自己的分也一起改成 `total`（子级全手写时父级本来就跟子级之和，两边一致）。
 */
export function rescaleChildren(draft: PaperDraft, parent: ScoreParent, total: number): PaperDraft {
  const safeTotal = Math.max(0, Math.round(total))
  const scores = computeScores(draft)

  if (parent.kind === 'section') {
    const section = draft.sections.find((item) => item.id === parent.id)
    if (section === undefined) return draft
    const values = allocate(
      safeTotal,
      section.questions.map((question) => scores.questions[question.id] ?? 0),
    )
    return applySection(draft, parent.id, (item) => ({
      ...item,
      score: safeTotal,
      questions: item.questions.map((question, index) => ({ ...question, manualScore: values[index] ?? 0 })),
    }))
  }

  const question = findQuestion(draft, parent.id)
  if (question === undefined) return draft
  const current = new Map<string, number>()
  for (const leaf of leavesOf(question)) {
    current.set(
      leaf.key,
      leaf.sub.spec.kind === 'code'
        ? (scores.cases[leaf.key] ?? 0)
        : leaf.sub.spec.kind === 'blank'
          ? (scores.blanks[leaf.key] ?? 0)
          : (scores.subs[leaf.sub.id] ?? 0),
    )
  }
  const next = rescaleQuestion(question, safeTotal, current)
  return {
    ...draft,
    sections: draft.sections.map((section) => ({
      ...section,
      questions: section.questions.map((item) => (item.id === question.id ? next : item)),
    })),
  }
}
