/**
 * 编辑器的纯模型类型。
 *
 * `PaperDraft` 是"编辑中的一份卷"：题面（spec）、答案（key）、用例、参考解、
 * 手动分都挂在一起；导出时才拆成 paper + answer（见 `build.ts`）。
 *
 * 这里**不依赖** Electron / React / Node 内置。
 */
import type {
  BlankAnswer,
  BlankKeySlot,
  BlankNormalize,
  ChoiceAnswer,
  ContentBlock,
  ExamPolicy,
  ScoringMode,
} from '@hust-exam/shared'

/** 草稿里的选择题答案（还不是 answer.json 的 `ChoiceKey`：没有 questionId / max）。 */
export interface DraftChoiceKey {
  kind: 'choice'
  correct: number[]
  scoring?: ScoringMode
}

/** 草稿里的填空题答案。 */
export interface DraftBlankKey {
  kind: 'blank'
  blanks: BlankKeySlot[]
  normalize?: BlankNormalize[]
  scoring?: ScoringMode
}

export type DraftKey = DraftChoiceKey | DraftBlankKey

export type DraftFileRole = 'editable' | 'readonly'

export interface DraftFile {
  /** 单段文件名 */
  path: string
  content: string
  role: DraftFileRole
}

/** 参考解：一组文件 + 自己的入口；只存草稿，不导出。 */
export interface DraftReference {
  files: DraftFile[]
  entryFile: string
}

/** 统一用例表的一行。`expectedStdout === undefined` = 还没填。 */
export interface DraftCase {
  name: string
  stdin: string
  expectedStdout?: string
  /** true = 也进 `paper.presets`，学生考试时能看到/能跑 */
  visible: boolean
  /** 不设 = 自动分 */
  manualScore?: number
}

export interface DraftCodeSpec {
  kind: 'code'
  language: string
  /** **主文件**；编辑器总是显式写 */
  entryFile: string
  files: DraftFile[]
  cases: DraftCase[]
  reference?: DraftReference
  compileArgs?: string[]
  /** 展示用例的运行时限（paper 里的 `timeLimitMs`，不是判题时限） */
  timeLimitMs?: number
  /** 判题时限（answer 里的 `timeLimitMs`；缺省 1000） */
  judgeTimeLimitMs?: number
  memoryLimitMb?: number
  scoring?: ScoringMode
}

export type DraftSpec = ChoiceAnswer | BlankAnswer | DraftCodeSpec

export interface DraftSub {
  id: string
  prompt?: string
  /** 只有选择题/填空题用；不设 = 自动分 */
  manualScore?: number
  spec: DraftSpec
  /** 选择题/填空题的答案侧；编程题没有（它在 spec.cases 里） */
  key?: DraftKey
}

export interface DraftQuestion {
  id: string
  title?: string
  /** 不设 = 按阶段剩余自动分配 */
  manualScore?: number
  content: ContentBlock[]
  subs: DraftSub[]
}

export interface DraftSection {
  id: string
  title: string
  access: 'open' | 'gate'
  /** 阶段分：手动；初始 40 / 60；新建段默认 0 */
  score: number
  questions: DraftQuestion[]
}

/** 上次导出的交付快照：用来拦"两份不配对"（见 `产物与校验.md` §4）。 */
export interface Delivery {
  /** `paper.json` 文件字节的哈希 */
  paperSha256: string
  answerSha256: string
  /** 导出目录（应用级设置里记住上次，下次默认填它） */
  dir: string
  /** ISO 8601 带时区 */
  at: string
}

export interface PaperDraft {
  version: 1
  meta: {
    /** 新建时自动生成，之后不改；界面不显示 */
    examId: string
    title: string
    /** 1~600 */
    durationMin: number
    /** 新建题的默认语言（只影响之后新建的题） */
    defaultLanguage: string
  }
  /** 完整 11 项：初始化时由默认值填满，导出原样写进 paper */
  policy: ExamPolicy
  sections: DraftSection[]
  /** 上次导出的交付快照；没导过就没有 */
  delivery?: Delivery
  /** 上次保存的时刻（写盘时由 `serializeDraft` 盖戳，只用于显示） */
  savedAt?: string
}

export function isCodeSpec(spec: DraftSpec): spec is DraftCodeSpec {
  return spec.kind === 'code'
}

export function isChoiceSpec(spec: DraftSpec): spec is ChoiceAnswer {
  return spec.kind === 'choice'
}

export function isBlankSpec(spec: DraftSpec): spec is BlankAnswer {
  return spec.kind === 'blank'
}
