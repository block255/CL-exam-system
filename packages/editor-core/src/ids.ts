/**
 * 草稿的增删改与 id 规则。
 *
 * id 只在生成时定，重排不改——它会进 `submission.answers` 的键、进 `results.json`、
 * 进老师的成绩表；重排一次全变就对不上了。
 */
import { withPolicyField, type ExamPolicy, type BlankKeySlot, type PolicyField } from '@hust-exam/shared'
import {
  DEFAULT_CASE_TIME_LIMIT_MS,
  DEFAULT_JUDGE_TIME_LIMIT_MS,
  DEFAULT_MEMORY_LIMIT_MB,
  defaultEntryFile,
} from './defaults.ts'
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
    // 题干永远是第一块：新题先给一个空文本框，老师不会遇到"没有题干的题"
    return {
      ...section,
      questions: [...section.questions, { id, content: [{ kind: 'text' as const, md: '' }], subs: [] }],
    }
  })
  return added ? { ...draft, sections } : draft
}

/**
 * 新建一道**有主体类型**的题：直接带该类型的最小内容。
 *
 * 类型不存字段，由内容推导，所以"新建时就确定类型"= 立刻生成对应的作答项：
 *  - `choice`：选择题，2 个空选项；
 *  - `blank`：填空题，1 个空；
 *  - `code`：编程题，一个空白 `main.<ext>` + 一条空用例。
 */
export function addQuestionOfType(draft: PaperDraft, sectionId: string, kind: SubKind): PaperDraft {
  const added = addQuestion(draft, sectionId)
  const section = added.sections.find((item) => item.id === sectionId)
  const question = section?.questions.at(-1)
  if (question === undefined) return added
  return addSub(added, question.id, kind)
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
      key: { kind: 'blank', blanks: [{ answer: '' }] },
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
      // 三个参数直接落库：输入框里看到的就是真值（清空 = 没填，导出会拦）
      timeLimitMs: DEFAULT_CASE_TIME_LIMIT_MS,
      judgeTimeLimitMs: DEFAULT_JUDGE_TIME_LIMIT_MS,
      memoryLimitMb: DEFAULT_MEMORY_LIMIT_MB,
    },
  }
}

export function addSub(draft: PaperDraft, questionId: string, kind: SubKind): PaperDraft {
  return updateQuestion(draft, questionId, (question) => {
    const id = `${question.id}-${nextSubNumber(question)}`
    const sub = makeSub(draft, id, kind)
    if (kind === 'code') return { ...question, subs: [...question.subs, sub] }
    // 前菜永远排在编程小问之前：数组顺序 = 界面顺序，"下移不会越过编程题"由它保证
    const at = question.subs.findIndex((item) => item.spec.kind === 'code')
    if (at < 0) return { ...question, subs: [...question.subs, sub] }
    const subs = [...question.subs]
    subs.splice(at, 0, sub)
    return { ...question, subs }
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

/**
 * 小问上移/下移。**编程小问不参与排序**：它是题的主体，永远排在所有前菜之后，
 * 所以"下移不能移到编程题下面"这件事在模型里就没有位置。
 */
export function moveSub(draft: PaperDraft, subId: string, delta: -1 | 1): PaperDraft {
  for (const section of draft.sections) {
    for (const question of section.questions) {
      if (!question.subs.some((sub) => sub.id === subId)) continue
      const prompts = question.subs.filter((sub) => sub.spec.kind !== 'code')
      const code = question.subs.find((sub) => sub.spec.kind === 'code')
      const at = prompts.findIndex((sub) => sub.id === subId)
      const target = at + delta
      if (at < 0 || target < 0 || target >= prompts.length) return draft
      const next = [...prompts]
      const current = next[at]
      const other = next[target]
      if (current === undefined || other === undefined) return draft
      next[at] = other
      next[target] = current
      return updateQuestion(draft, question.id, (item) => ({
        ...item,
        subs: code === undefined ? next : [...next, code],
      }))
    }
  }
  return draft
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
      // no-crash 用例没有"期望输出"可写：参考解的输出不采用，只校验它没崩
      if (item.expect === 'no-crash') return item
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

/** 把填空题的答案槽对齐到题面的空数（多退少补，已有的答案与分不动）。 */
function blankSlotsOf(sub: DraftSub): BlankKeySlot[] {
  if (sub.spec.kind !== 'blank') return []
  const old = sub.key?.kind === 'blank' ? sub.key.blanks : []
  return Array.from({ length: sub.spec.blanks }, (_, index) => {
    const slot = old[index]
    return {
      answer: slot?.answer ?? '',
      ...(slot?.score !== undefined ? { score: slot.score } : {}),
    }
  })
}

function withBlankSlots(sub: DraftSub, blanks: BlankKeySlot[]): DraftSub {
  if (sub.spec.kind !== 'blank') return sub
  const old = sub.key?.kind === 'blank' ? sub.key : undefined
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

/** 改空数；已有的空（答案与分）按顺序保留。 */
export function setBlankCount(draft: PaperDraft, subId: string, count: number): PaperDraft {
  return updateSub(draft, subId, (sub) => {
    if (sub.spec.kind !== 'blank') return sub
    const n = Math.max(1, Math.min(20, Math.round(count)))
    const spec = { ...sub.spec, blanks: n }
    return withBlankSlots({ ...sub, spec }, blankSlotsOf({ ...sub, spec }))
  })
}

/** 改某一空的答案。 */
export function setBlankAnswer(draft: PaperDraft, subId: string, index: number, answer: string): PaperDraft {
  return updateSub(draft, subId, (sub) => {
    if (sub.spec.kind !== 'blank') return sub
    const blanks = blankSlotsOf(sub)
    const slot = blanks[index]
    if (slot === undefined) return sub
    blanks[index] = { ...slot, answer }
    return withBlankSlots(sub, blanks)
  })
}

/** 改某一空的分；`undefined` = 恢复自动。 */
export function setBlankScore(draft: PaperDraft, subId: string, index: number, score?: number): PaperDraft {
  return updateSub(draft, subId, (sub) => {
    if (sub.spec.kind !== 'blank') return sub
    const blanks = blankSlotsOf(sub)
    const slot = blanks[index]
    if (slot === undefined) return sub
    blanks[index] = score === undefined ? { answer: slot.answer } : { answer: slot.answer, score }
    return withBlankSlots(sub, blanks)
  })
}

/** 删掉第 index 个空；后面的空按顺序顺延（答案与分跟着走）。 */
export function removeBlank(draft: PaperDraft, subId: string, index: number): PaperDraft {
  return updateSub(draft, subId, (sub) => {
    if (sub.spec.kind !== 'blank') return sub
    if (sub.spec.blanks <= 1) return sub
    const blanks = blankSlotsOf(sub).filter((_, i) => i !== index)
    const spec = { ...sub.spec, blanks: blanks.length }
    return withBlankSlots({ ...sub, spec }, blanks)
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
