/**
 * 新建试卷的默认值。
 *
 * 这些是**产品默认**，不是 `shared` 里的 `DEFAULT_POLICY`：
 * 后者只兜底"没写 policy 的手写卷"，这里决定新卷写进 paper 的值。
 */
import { DEFAULT_POLICY, type ExamPolicy } from '@hust-exam/shared'
import type { DraftSection, PaperDraft } from './types.ts'

export const KNOWN_LANGUAGES = ['c', 'cpp', 'python'] as const

export const DEFAULT_DURATION_MIN = 120

/** 初始两段的分数 */
export const DEFAULT_SECTION_SCORES = [40, 60] as const

/**
 * 编程题的三个参数默认值（新建时**直接写进草稿**，不是"留空就靠缺省"）。
 *
 * 展示用例时限与判题时限都取 10 秒：递归 / 长迭代 / 多层循环的题，
 * 1 秒在机房机器上会误杀（2026-11-22 定的）。
 */
export const DEFAULT_CASE_TIME_LIMIT_MS = 10_000
export const DEFAULT_JUDGE_TIME_LIMIT_MS = 10_000
export const DEFAULT_MEMORY_LIMIT_MB = 512

/** 新卷的策略：编译/运行/样例/调试开，语言智能与补全关，诊断开、对比开（与契约 §5 的缺省一致） */
export const EDITOR_DEFAULT_POLICY: ExamPolicy = {
  ...DEFAULT_POLICY,
  compile: true,
  run: true,
  test: true,
  debug: true,
  hint: false,
  completion: false,
  drawer: false,
  gate: true,
  diagnostics: 'all',
  diff: 'detail',
  languages: ['c'],
}

export function defaultEntryFile(language: string): string {
  if (language === 'cpp') return 'main.cpp'
  if (language === 'python') return 'main.py'
  return 'main.c'
}

/** 本地时间：`exam-YYYYMMDD-HHmmss` */
export function newExamId(now: Date = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return [
    'exam-',
    String(now.getFullYear()),
    p(now.getMonth() + 1),
    p(now.getDate()),
    '-',
    p(now.getHours()),
    p(now.getMinutes()),
    p(now.getSeconds()),
  ].join('')
}

export interface NewDraftInput {
  now?: Date
  /** 上次用的语言（编辑器记忆）；没有就 c */
  language?: string
  title?: string
  durationMin?: number
}

export function newDraft(input: NewDraftInput = {}): PaperDraft {
  const language = input.language !== undefined && input.language !== '' ? input.language : 'c'
  const sections: DraftSection[] = [
    { id: 'part-a', title: '一、选择与填空', access: 'open', score: DEFAULT_SECTION_SCORES[0], questions: [] },
    { id: 'part-b', title: '二、编程题', access: 'gate', score: DEFAULT_SECTION_SCORES[1], questions: [] },
  ]
  return {
    version: 2,
    meta: {
      examId: newExamId(input.now),
      title: input.title ?? '',
      durationMin: input.durationMin ?? DEFAULT_DURATION_MIN,
      defaultLanguage: language,
    },
    policy: { ...EDITOR_DEFAULT_POLICY, languages: [language] },
    sections,
  }
}
