/**
 * 草稿的增删改与 id 规则。
 *
 * id 只在生成时定，重排不改——它会进 `submission.answers` 的键、进 `results.json`、
 * 进老师的成绩表；重排一次全变就对不上了。
 */
import { withPolicyField, type ExamPolicy, type PolicyField } from '@hust-exam/shared'
import { defaultEntryFile } from './defaults.ts'
import type { DraftCase, DraftQuestion, DraftSection, DraftSub, PaperDraft } from './types.ts'

export type SubKind = 'choice' | 'blank' | 'code'

export function cloneDraft(draft: PaperDraft): PaperDraft {
  return JSON.parse(JSON.stringify(draft)) as PaperDraft
}

function lettersOf(n: number): string {
  let out = ''
  let value = n
  while (value > 0) {
    const rest = (value - 1) % 26
    out = String.fromCharCode(97 + rest) + out
    value = Math.floor((value - 1) / 26)
  }
  return out
}

function letterIndex(text: string): number {
  let n = 0
  for (const ch of text) {
    const code = ch.charCodeAt(0)
    if (code < 97 || code > 122) return 0
    n = n * 26 + (code - 96)
  }
  return n
}

export function nextSectionId(draft: PaperDraft): string {
  let max = 0
  for (const section of draft.sections) {
    const hit = /^part-([a-z]+)$/.exec(section.id)
    if (hit !== null && hit[1] !== undefined) max = Math.max(max, letterIndex(hit[1]))
  }
  return `part-${lettersOf(max + 1)}`
}

export function nextQuestionId(draft: PaperDraft): string {
  let max = 0
  for (const section of draft.sections) {
    for (const question of section.questions) {
      const hit = /^q(\d+)$/.exec(question.id)
      if (hit !== null && hit[1] !== undefined) max = Math.max(max, Number(hit[1]))
    }
  }
  return `q${max + 1}`
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function nextSubNumber(question: DraftQuestion): number {
  let max = 0
  const re = new RegExp(`^${escapeRegExp(question.id)}-(\\d+)$`)
  for (const sub of question.subs) {
    const hit = re.exec(sub.id)
    if (hit !== null && hit[1] !== undefined) max = Math.max(max, Number(hit[1]))
  }
  return max + 1
}

export function nextCaseName(cases: DraftCase[]): string {
  const used = new Set(cases.map((item) => item.name))
  let n = 1
  while (used.has(`用例 ${n}`)) n += 1
  return `用例 ${n}`
}

// ── 通用更新 ────────────────────────────────────────────

export function updateSection(
  draft: PaperDraft,
  id: string,
  fn: (section: DraftSection) => DraftSection,
): PaperDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) => (section.id === id ? fn(section) : section)),
  }
}

export function updateQuestion(
  draft: PaperDraft,
  id: string,
  fn: (question: DraftQuestion) => DraftQuestion,
): PaperDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) => ({
      ...section,
      questions: section.questions.map((question) => (question.id === id ? fn(question) : question)),
    })),
  }
}

export function updateSub(draft: PaperDraft, id: string, fn: (sub: DraftSub) => DraftSub): PaperDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) => ({
      ...section,
      questions: section.questions.map((question) => ({
        ...question,
        subs: question.subs.map((sub) => (sub.id === id ? fn(sub) : sub)),
      })),
    })),
  }
}

// ── 区段 ────────────────────────────────────────────────

export function addSection(draft: PaperDraft, title = '新阶段'): PaperDraft {
  const id = nextSectionId(draft)
  return {
    ...draft,
    sections: [...draft.sections, { id, title, access: 'open', score: 0, questions: [] }],
  }
}

export function removeSection(draft: PaperDraft, id: string): PaperDraft {
  return { ...draft, sections: draft.sections.filter((section) => section.id !== id) }
}

export function moveSection(draft: PaperDraft, id: string, delta: -1 | 1): PaperDraft {
  const index = draft.sections.findIndex((section) => section.id === id)
  const target = index + delta
  if (index < 0 || target < 0 || target >= draft.sections.length) return draft
  const sections = [...draft.sections]
  const current = sections[index]
  const other = sections[target]
  if (current === undefined || other === undefined) return draft
  sections[index] = other
  sections[target] = current
  return { ...draft, sections }
}

// ── 题目 ────────────────────────────────────────────────

export function addQuestion(draft: PaperDraft, sectionId: string): PaperDraft {
  const id = nextQuestionId(draft)
  let added = false
  const sections = draft.sections.map((section) => {
    if (section.id !== sectionId) return section
    added = true
    return { ...section, questions: [...section.questions, { id, content: [], subs: [] }] }
  })
  return added ? { ...draft, sections } : draft
}

export function removeQuestion(draft: PaperDraft, questionId: string): PaperDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) => ({
      ...section,
      questions: section.questions.filter((question) => question.id !== questionId),
    })),
  }
}

export function moveQuestion(draft: PaperDraft, questionId: string, delta: -1 | 1): PaperDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) => {
      const index = section.questions.findIndex((question) => question.id === questionId)
      if (index < 0) return section
      const target = index + delta
      if (target < 0 || target >= section.questions.length) return section
      const questions = [...section.questions]
      const current = questions[index]
      const other = questions[target]
      if (current === undefined || other === undefined) return section
      questions[index] = other
      questions[target] = current
      return { ...section, questions }
    }),
  }
}

// ── 小问 ────────────────────────────────────────────────

function makeSub(draft: PaperDraft, id: string, kind: SubKind): DraftSub {
  if (kind === 'choice') {
    return {
      id,
      spec: { kind: 'choice', multiple: false, options: ['', ''] },
      key: { kind: 'choice', correct: [] },
    }
  }
  if (kind === 'blank') {
    return {
      id,
      spec: { kind: 'blank', blanks: 1 },
      key: { kind: 'blank', blanks: [{ accept: [] }] },
    }
  }
  const language = draft.meta.defaultLanguage
  const entry = defaultEntryFile(language)
  return {
    id,
    spec: {
      kind: 'code',
      language,
      entryFile: entry,
      files: [{ path: entry, content: '', role: 'editable' }],
      cases: [{ name: '用例 1', stdin: '', visible: false }],
    },
  }
}

export function addSub(draft: PaperDraft, questionId: string, kind: SubKind): PaperDraft {
  return updateQuestion(draft, questionId, (question) => {
    const id = `${question.id}-${nextSubNumber(question)}`
    return { ...question, subs: [...question.subs, makeSub(draft, id, kind)] }
  })
}

export function removeSub(draft: PaperDraft, subId: string): PaperDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) => ({
      ...section,
      questions: section.questions.map((question) => ({
        ...question,
        subs: question.subs.filter((sub) => sub.id !== subId),
      })),
    })),
  }
}

// ── 用例 ────────────────────────────────────────────────

/** 参考解跑出来的一条结果：`stdout` 已经归一化过。 */
export interface CaseOutput {
  /** 用例在 `spec.cases` 里的下标 */
  index: number
  stdout: string
}

/** 按 id 找小问（不分题型）；找不到返回 undefined。 */
export function findSub(draft: PaperDraft, subId: string): { questionId: string; sub: DraftSub } | undefined {
  for (const section of draft.sections) {
    for (const question of section.questions) {
      for (const sub of question.subs) {
        if (sub.id === subId) return { questionId: question.id, sub }
      }
    }
  }
  return undefined
}

/**
 * 把参考解的结果回填进 `expectedStdout`。
 *
 * - 越界 / 非整数下标直接忽略（生成期间用例被删过也不会写错行）；
 * - `stdout === ''` 是合法结果（题目要求什么都不输出），照写；
 * - 一条都没对上时返回**原对象**，避免白置一次脏。
 */
export function applyCaseOutputs(
  draft: PaperDraft,
  subId: string,
  outputs: readonly CaseOutput[],
): PaperDraft {
  const byIndex = new Map<number, string>()
  for (const item of outputs) {
    if (!Number.isInteger(item.index)) continue
    byIndex.set(item.index, item.stdout)
  }
  if (byIndex.size === 0) return draft

  let changed = false
  const next = updateSub(draft, subId, (sub) => {
    if (sub.spec.kind !== 'code') return sub
    const cases = sub.spec.cases.map((item, index) => {
      const stdout = byIndex.get(index)
      if (stdout === undefined) return item
      changed = true
      return { ...item, expectedStdout: stdout }
    })
    return changed ? { ...sub, spec: { ...sub.spec, cases } } : sub
  })
  return changed ? next : draft
}

export function addCase(draft: PaperDraft, subId: string): PaperDraft {
  return updateSub(draft, subId, (sub) => {
    if (sub.spec.kind !== 'code') return sub
    return {
      ...sub,
      spec: {
        ...sub.spec,
        cases: [
          ...sub.spec.cases,
          { name: nextCaseName(sub.spec.cases), stdin: '', visible: false },
        ],
      },
    }
  })
}

export function removeCase(draft: PaperDraft, subId: string, index: number): PaperDraft {
  return updateSub(draft, subId, (sub) => {
    if (sub.spec.kind !== 'code') return sub
    return {
      ...sub,
      spec: { ...sub.spec, cases: sub.spec.cases.filter((_, i) => i !== index) },
    }
  })
}

// ── 分数（undefined = 恢复自动）─────────────────────────

export function setSectionScore(draft: PaperDraft, sectionId: string, score: number): PaperDraft {
  return updateSection(draft, sectionId, (section) => ({ ...section, score }))
}

export function setQuestionScore(draft: PaperDraft, questionId: string, score?: number): PaperDraft {
  return updateQuestion(draft, questionId, (question) => {
    const next: DraftQuestion = { ...question }
    if (score === undefined) delete next.manualScore
    else next.manualScore = score
    return next
  })
}

export function setSubScore(draft: PaperDraft, subId: string, score?: number): PaperDraft {
  return updateSub(draft, subId, (sub) => {
    const next: DraftSub = { ...sub }
    if (score === undefined) delete next.manualScore
    else next.manualScore = score
    return next
  })
}

export function setCaseScore(draft: PaperDraft, subId: string, index: number, score?: number): PaperDraft {
  return updateSub(draft, subId, (sub) => {
    if (sub.spec.kind !== 'code') return sub
    const cases = sub.spec.cases.map((item, i) => {
      if (i !== index) return item
      const next: DraftCase = { ...item }
      if (score === undefined) delete next.manualScore
      else next.manualScore = score
      return next
    })
    return { ...sub, spec: { ...sub.spec, cases } }
  })
}

// ── 设定变量 ────────────────────────────────────────────

export function setDefaultLanguage(draft: PaperDraft, language: string): PaperDraft {
  return {
    ...draft,
    meta: { ...draft.meta, defaultLanguage: language },
    policy: { ...draft.policy, languages: [language] },
  }
}

export function setPolicyField<K extends PolicyField>(
  draft: PaperDraft,
  field: K,
  value: ExamPolicy[K],
): PaperDraft {
  return { ...draft, policy: withPolicyField(draft.policy, field, value) }
}
