/**
 * @hust-exam/shared —— 前端与引擎之间**唯一的契约层**。
 *
 * 规矩：
 *  - 只放类型、常量、纯函数；不 import 任何运行时依赖（前端/引擎/桌面三边都要能加载）。
 *  - 方法名/字段名改动 = 破坏兼容，必须同时 bump 对应版本号。
 *
 * 数据契约的权威描述在 notes/design/数据契约.md；本文件是它的可执行版本。
 * 两者必须一致：改这里就要改文档，反之亦然。
 */

// ══════════════════════════════════════════════════════════
// 一、引擎协议（前端 ↔ 本机引擎）
// ══════════════════════════════════════════════════════════

/** 引擎协议版本：不兼容改动时 +1，握手时比对。 */
export const PROTOCOL_VERSION = 1

/** 引擎宿主形态：同一份引擎代码，三种入口。 */
export type EngineMode = 'electron' | 'agent' | 'server'

/** 引擎握手 / 健康信息。前端连上后第一件事就是拿它。 */
export interface EngineInfo {
  name: string
  version: string
  protocol: typeof PROTOCOL_VERSION
  mode: EngineMode
  /** 实际监听端口（默认 5731） */
  port: number
  /** 已探测到工具链的语言 id，如 ['c', 'cpp'] */
  languages: string[]
}

/** RPC 方法名。前端与引擎共用，避免两边各写一份字符串。 */
export const Rpc = {
  ping: 'engine.ping',
  health: 'engine.health',
} as const

export type RpcMethodName = (typeof Rpc)[keyof typeof Rpc]

// ══════════════════════════════════════════════════════════
// 二、数据契约（客户端 ↔ 考试服务端）
// ══════════════════════════════════════════════════════════

/** 试卷/提交的数据契约版本。 */
export const CONTRACT_SCHEMA = 1

/**
 * 考试策略：控制「学生能不能做某件事」。
 * 合并顺序：内置默认 < 考试级 < 题目级 < 本地练习覆盖。
 */
export interface ExamPolicy {
  /** 允许编译 */
  compile: boolean
  /** 允许运行测试 */
  run: boolean
  /** 允许跑可见样例 */
  test: boolean
  /** 语言智能总开关（补全/悬停/跳转） */
  hint: boolean
  /** 仅补全（hint 的细粒度子集） */
  completion: boolean
  /** 允许粘贴 */
  paste: boolean
  /** 允许调试（一期不做） */
  debug: boolean
  /** 允许随时打开的全局代码抽屉（半开卷） */
  drawer: boolean
  /** 允许使用的语言 id */
  languages: string[]
}

/** 附件引用：试卷里附带的源码/图片/数据文件。 */
export interface AssetRef {
  id: string
  name: string
  sha256: string
  size: number
  /** 相对路径（在线模式为下载路径，离线模式为包内路径） */
  path: string
}

/** 题面内容块。 */
export type ContentBlock =
  | { kind: 'text'; md: string }
  | { kind: 'code'; language: string; source: string; readonly?: boolean }
  | { kind: 'image'; assetId: string; alt?: string }

/** 作答方式：选项。 */
export interface ChoiceAnswer {
  kind: 'choice'
  multiple: boolean
  options: string[]
}

/** 作答方式：填空（可多空）。 */
export interface BlankAnswer {
  kind: 'blank'
  blanks: number
  maxLength?: number
}

/** 编程题里题目自带的初始文件。 */
export interface SourceFile {
  path: string
  content: string
}

/** 预设测试点（学生端只用于「运行测试（预设）」的差异提示，不判分）。 */
export interface PresetCase {
  name: string
  stdin: string
  expectedStdout: string
}

/** 作答方式：代码。 */
export interface CodeAnswer {
  kind: 'code'
  language: string
  /** 入口文件（多文件时用） */
  entryFile?: string
  compileArgs?: string[]
  /** 题目自带的初始文件集合（改错题就是"带 bug 的 files"） */
  files: SourceFile[]
  presets?: PresetCase[]
}

export type AnswerSpec = ChoiceAnswer | BlankAnswer | CodeAnswer

/** 小问：最小作答与计分单位。 */
export interface SubQuestion {
  id: string
  prompt?: string
  score: number
  answer: AnswerSpec
}

/** 题目：题面块 + 若干小问。 */
export interface Question {
  id: string
  title?: string
  score?: number
  /** 这道题是否开放编辑器（服务端逐题指定） */
  editor: 'on' | 'off'
  content: ContentBlock[]
  subs: SubQuestion[]
}

/** 区段进入条件（语义待定，见功能结构 §5）。 */
export interface GateRule {
  after: string
  when: 'confirm' | 'all-answered' | 'time'
}

/** 区段：题目分组 + 访问控制。 */
export interface Section {
  id: string
  title: string
  /** open = 自由访问；gate = 满足 gateRule 后才解锁 */
  access: 'open' | 'gate'
  gateRule?: GateRule
  questions: Question[]
}

/** 试卷：服务端下发的完整考试数据。 */
export interface Paper {
  schema: typeof CONTRACT_SCHEMA
  examId: string
  title: string
  /** 定时开考（可选） */
  startAt?: string
  durationMin: number
  policy?: ExamPolicy
  assets?: AssetRef[]
  sections: Section[]
}

// ── 提交 ────────────────────────────────────────────────

/** 客户端信息，随提交上报。 */
export interface ClientInfo {
  version: string
  platform: string
  engine?: string
}

/** 提交里代码文件的引用（内容在压缩包里，这里只放哈希）。 */
export interface SubmittedFile {
  path: string
  sha256: string
  size: number
}

/** 三种作答的提交值。 */
export type AnswerValue =
  | { kind: 'choice'; value: string[] }
  | { kind: 'blank'; value: string[] }
  | { kind: 'code'; language: string; entryFile?: string; files: SubmittedFile[] }

/** 审计事件：运行测试、被策略拦截的操作等。 */
export interface AuditEvent {
  /** ISO 8601 */
  t: string
  type: 'run' | 'policy-blocked' | 'save' | 'focus-lost'
  questionId?: string
  /** run 的模式 */
  mode?: 'preset' | 'custom'
  /** policy-blocked 时被拦的动作 */
  action?: string
}

/** 交卷包（submission.json）。 */
export interface SubmissionPackage {
  schema: typeof CONTRACT_SCHEMA
  examId: string
  studentId: string
  /** 幂等键：重传时服务端据此去重 */
  submissionId: string
  startedAt: string
  submittedAt: string
  reason: 'manual' | 'timeup'
  client: ClientInfo
  /** 交卷时刻生效的策略快照 */
  policySnapshot?: ExamPolicy
  /** 键 = 小问 id */
  answers: Record<string, AnswerValue>
  events?: AuditEvent[]
}

/** 交卷回执。 */
export interface SubmitReceipt {
  submissionId: string
  submittedAt: string
  /** 服务端接收时刻（权威时间） */
  serverAt?: string
}

/** 登录后的学生信息。 */
export interface Student {
  studentId: string
  name: string
}
