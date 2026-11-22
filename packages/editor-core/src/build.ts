/**
 * `PaperDraft` → `paper.json` + `answer.json`。
 *
 * 两个文件必须配对：`answer.paperSha256` 是 **paper 文本的哈希**。
 * 这里只产出字符串；写盘与哈希由调用方注入/执行（模型不依赖 Node）。
 */
import {
  SCHEMA,
  type AnswerCase,
  type AnswerDisplay,
  type AnswerFile,
  type AnswerKey,
  type BlankKey,
  type ChoiceKey,
  type CodeAnswer,
  type CodeKey,
  type Paper,
  type PresetCase,
  type Question,
  type Section,
  type SourceFile,
  type SubQuestion,
} from '@hust-exam/shared'
import { checkDraft, type Issue } from './check.ts'
import { DEFAULT_CASE_TIME_LIMIT_MS, DEFAULT_JUDGE_TIME_LIMIT_MS, DEFAULT_MEMORY_LIMIT_MB, defaultEntryFile } from './defaults.ts'
import { serialize } from './json.ts'
import { computeScores, type Scores } from './score.ts'
import type { DraftCase, DraftFile, DraftQuestion, DraftSub, PaperDraft } from './types.ts'

export interface BuildOptions {
  /** paper 文本 → sha256（注入：模型不依赖 Node 的 crypto） */
  sha256: (text: string) => string | Promise<string>
  now?: Date
  editorVersion?: string
}

export interface BuiltFiles {
  paper: Paper
  answer: AnswerFile
  paperText: string
  answerText: string
}

export class BuildError extends Error {
  readonly issues: Issue[]
  constructor(issues: Issue[]) {
    super(`导出前校验没通过：${issues.length} 项`)
    this.name = 'BuildError'
    this.issues = issues
  }
}

function toSourceFile(file: DraftFile): SourceFile {
  return file.role === 'readonly'
    ? { path: file.path, content: file.content, role: 'readonly' }
    : { path: file.path, content: file.content }
}

function visiblePresets(cases: DraftCase[]): PresetCase[] {
  return cases
    .filter((item) => item.visible)
    .map((item) => ({
      name: item.name,
      stdin: item.stdin,
      // no-crash 用例不采用任何期望输出（草稿里留着的旧文本也不带出去）
      expectedStdout: item.expect === 'no-crash' ? '' : (item.expectedStdout ?? ''),
      ...(item.expect === 'no-crash' ? { expect: 'no-crash' as const } : {}),
    }))
}

function displayOf(question: DraftQuestion, sub: DraftSub): AnswerDisplay | undefined {
  const display: AnswerDisplay = {}
  if (question.title !== undefined && question.title !== '') display.title = question.title
  if (sub.prompt !== undefined && sub.prompt !== '') display.prompt = sub.prompt
  return Object.keys(display).length > 0 ? display : undefined
}

function unionLanguages(draft: PaperDraft): string[] {
  const languages = new Set<string>([draft.meta.defaultLanguage])
  for (const section of draft.sections) {
    for (const question of section.questions) {
      for (const sub of question.subs) {
        if (sub.spec.kind === 'code') languages.add(sub.spec.language)
      }
    }
  }
  return [...languages]
}

/** 填空每空分（与答案同一份算出来的值；只给 paper 的显示用，判分仍在答案里）。 */
function blankScoresOf(sub: DraftSub, scores: Scores): number[] {
  const count = sub.spec.kind === 'blank' ? sub.spec.blanks : 0
  return Array.from({ length: count }, (_, index) => scores.blanks[`${sub.id}#b${index}`] ?? 0)
}

function toPaperSub(sub: DraftSub, scores: Scores): SubQuestion {
  const score = scores.subs[sub.id] ?? 0
  const base = { id: sub.id, score, ...(sub.prompt !== undefined ? { prompt: sub.prompt } : {}) }
  if (sub.spec.kind === 'choice') {
    // 评分规则只给界面显示（判分在 answer）；草稿里它挂在 key 上
    const scoring = sub.key?.kind === 'choice' ? sub.key.scoring : undefined
    return { ...base, answer: { ...sub.spec, ...(scoring !== undefined ? { scoring } : {}) } }
  }
  if (sub.spec.kind === 'blank') {
    const scoring = sub.key?.kind === 'blank' ? sub.key.scoring : undefined
    return {
      ...base,
      answer: {
        ...sub.spec,
        ...(scoring !== undefined ? { scoring } : {}),
        blankScores: blankScoresOf(sub, scores),
      },
    }
  }
  const presets = visiblePresets(sub.spec.cases)
  const answer: CodeAnswer = {
    kind: 'code',
    language: sub.spec.language,
    entryFile: sub.spec.entryFile,
    ...(sub.spec.compileArgs !== undefined ? { compileArgs: sub.spec.compileArgs } : {}),
    // 显式写：不让"契约缺省值"和"编辑器默认值"两处漂移
    timeLimitMs: sub.spec.timeLimitMs ?? DEFAULT_CASE_TIME_LIMIT_MS,
    files: sub.spec.files.map(toSourceFile),
    ...(presets.length > 0 ? { presets } : {}),
    ...(sub.spec.scoring !== undefined ? { scoring: sub.spec.scoring } : {}),
  }
  return { ...base, answer }
}

function drawerSubId(question: DraftQuestion): string {
  const used = new Set(question.subs.map((sub) => sub.id))
  let id = `${question.id}-d`
  let n = 2
  while (used.has(id)) {
    id = `${question.id}-d${n}`
    n += 1
  }
  return id
}

function drawerSub(draft: PaperDraft, question: DraftQuestion): SubQuestion {
  const language = draft.meta.defaultLanguage
  const entry = defaultEntryFile(language)
  const answer: CodeAnswer = {
    kind: 'code',
    language,
    entryFile: entry,
    files: [{ path: entry, content: '' }],
  }
  return { id: drawerSubId(question), score: 0, answer, submit: false }
}

function toPaperQuestion(draft: PaperDraft, question: DraftQuestion, scores: Scores): Question {
  const realCode = question.subs.some((sub) => sub.spec.kind === 'code')
  const subs = question.subs.map((sub) => toPaperSub(sub, scores))
  if (draft.policy.drawer && !realCode) subs.push(drawerSub(draft, question))
  return {
    id: question.id,
    ...(question.title !== undefined ? { title: question.title } : {}),
    score: scores.questions[question.id] ?? 0,
    editor: realCode ? 'on' : 'off',
    content: question.content,
    subs,
  }
}

function toAnswerSub(question: DraftQuestion, sub: DraftSub, scores: Scores): AnswerKey {
  const max = scores.subs[sub.id] ?? 0
  const display = displayOf(question, sub)
  const base = { questionId: question.id, max, ...(display !== undefined ? { display } : {}) }

  if (sub.spec.kind === 'choice') {
    const key = sub.key
    if (key === undefined || key.kind !== 'choice') throw new Error(`小问 ${sub.id} 缺少选择题答案`)
    const out: ChoiceKey = { kind: 'choice', ...base, correct: key.correct, ...(key.scoring !== undefined ? { scoring: key.scoring } : {}) }
    return out
  }
  if (sub.spec.kind === 'blank') {
    const key = sub.key
    if (key === undefined || key.kind !== 'blank') throw new Error(`小问 ${sub.id} 缺少填空题答案`)
    const out: BlankKey = {
      kind: 'blank',
      ...base,
      // 每空写**算出来的分**：答案必须自足，判题器不重新分配
      blanks: key.blanks.map((slot, index) => ({
        answer: slot.answer,
        score: scores.blanks[`${sub.id}#b${index}`] ?? 0,
      })),
      ...(key.normalize !== undefined ? { normalize: key.normalize } : {}),
      ...(key.scoring !== undefined ? { scoring: key.scoring } : {}),
    }
    return out
  }

  const readonlyFiles = sub.spec.files
    .filter((file) => file.role === 'readonly')
    .map((file) => ({ path: file.path, content: file.content }))
  const cases: AnswerCase[] = sub.spec.cases.map((item, index) => ({
    name: item.name,
    stdin: item.stdin,
    // no-crash：判分不看输出，产物里写空串，避免把草稿里的旧文本当成"兜底"带出去
    expectedStdout: item.expect === 'no-crash' ? '' : (item.expectedStdout ?? ''),
    score: scores.cases[`${sub.id}#${index}`] ?? 0,
    ...(item.visible ? { visible: true } : {}),
    ...(item.expect === 'no-crash' ? { expect: 'no-crash' as const } : {}),
  }))
  const out: CodeKey = {
    kind: 'code',
    ...base,
    language: sub.spec.language,
    entryFile: sub.spec.entryFile,
    timeLimitMs: sub.spec.judgeTimeLimitMs ?? DEFAULT_JUDGE_TIME_LIMIT_MS,
    memoryLimitMb: sub.spec.memoryLimitMb ?? DEFAULT_MEMORY_LIMIT_MB,
    ...(sub.spec.scoring !== undefined ? { scoring: sub.spec.scoring } : {}),
    ...(readonlyFiles.length > 0 ? { readonlyFiles } : {}),
    cases,
  }
  return out
}

export async function build(draft: PaperDraft, options: BuildOptions): Promise<BuiltFiles> {
  const issues = checkDraft(draft)
  if (issues.length > 0) throw new BuildError(issues)

  const scores = computeScores(draft)
  const languages = unionLanguages(draft)

  const sections: Section[] = draft.sections.map((section) => ({
    id: section.id,
    title: section.title,
    access: section.access,
    score: scores.sections[section.id] ?? section.score,
    questions: section.questions.map((question) => toPaperQuestion(draft, question, scores)),
  }))

  const paper: Paper = {
    schema: SCHEMA.paper,
    contract: 'paper',
    examId: draft.meta.examId,
    title: draft.meta.title,
    durationMin: draft.meta.durationMin,
    policy: { ...draft.policy, languages },
    sections,
  }
  const paperText = serialize(paper)
  const paperSha256 = await options.sha256(paperText)

  const subs: Record<string, AnswerKey> = {}
  for (const section of draft.sections) {
    for (const question of section.questions) {
      for (const sub of question.subs) {
        subs[sub.id] = toAnswerSub(question, sub, scores)
      }
    }
  }

  const answer: AnswerFile = {
    schema: SCHEMA.answer,
    contract: 'answer',
    examId: draft.meta.examId,
    paperSha256,
    meta: {
      createdAt: (options.now ?? new Date()).toISOString(),
      editorVersion: options.editorVersion ?? '0.1.0',
    },
    subs,
  }
  const answerText = serialize(answer)

  return { paper, answer, paperText, answerText }
}
