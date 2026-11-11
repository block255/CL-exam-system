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
  /** 语言可用性明细：不可用时给出原因，界面上直接显示 */
  languageStatus?: { id: string; name: string; available: boolean; reason?: string }[]
}

/** RPC 方法名。前端与引擎共用，避免两边各写一份字符串。 */
export const Rpc = {
  ping: 'engine.ping',
  health: 'engine.health',
  /** 编译并运行一次：立即返回 runId，过程用 Notify.runEvent 推送 */
  runStart: 'run.start',
  /** 向运行中的进程写 stdin */
  runStdin: 'run.stdin',
  /** 关闭 stdin（学生程序读到 EOF） */
  runEof: 'run.eof',
  /** 终止运行 */
  runKill: 'run.kill',
} as const

export type RpcMethodName = (typeof Rpc)[keyof typeof Rpc]

/** 引擎 → 前端的通知方法（没有 id，不进 Rpc 表）。 */
export const Notify = {
  runEvent: 'run.event',
} as const

// ── 运行测试 ────────────────────────────────────────────

/** 编译诊断：由引擎解析 gcc/clang 的 stderr 得到。 */
export interface BuildDiagnostic {
  /** 工作区相对路径 */
  file: string
  /** 1 起；无法定位时为 0 */
  line: number
  column: number
  severity: 'error' | 'warning' | 'note'
  message: string
}

/** 运行测试请求：引擎负责写工作区、编译、运行、回收。 */
export interface RunStartParams {
  examId: string
  questionId: string
  /** 语言包 id：c / cpp / python */
  language: string
  /** 入口文件（工作区相对路径）；缺省由引擎按扩展名匹配 */
  entryFile?: string
  /** 该题当前的全部文件 */
  files: SourceFile[]
  /** 试卷级额外编译参数，追加在语言包参数之后 */
  compileArgs?: string[]
  /** 运行超时（毫秒）：**0 = 不限时**（自定义运行）；不给则用默认值/语言包 */
  timeoutMs?: number
  /** 内存上限（MB），超了直接终止；不给则用默认 512 MB */
  memoryLimitMb?: number
  /** 建好后立即写入并关闭 stdin（预设用例用）；不给则保持打开，学生边跑边输 */
  stdin?: string
  /** 复用该题上一次成功的编译产物，不重新编译（同一批用例的第 2 个开始用） */
  reuseBuild?: boolean
}

export interface RunStartResult {
  runId: string
}

/** 一次运行为什么结束的 */
export type StopReason = 'exit' | 'timeout' | 'killed' | 'truncated' | 'mem'

/**
 * 一次运行的事件序列：
 *  - 正常：`build-started` → `build-finished` → `stdout`/`stderr`… → `exited`
 *  - 编译失败：`build-started` → `build-finished(ok:false)` → `exited(exitCode:null)`
 *  - 起不来（语言不可用 / 文件非法 / spawn 失败）：只有 `failed`，终态
 */
export type RunEvent =
  | { type: 'build-started' }
  | {
      type: 'build-finished'
      ok: boolean
      durationMs: number
      diagnostics: BuildDiagnostic[]
      /** 给终端显示（已把绝对路径缩成 ./build/... 与 ./main.c） */
      compileLine?: string
      /** 运行时那一行，如 `./build/main.exe` */
      execLine?: string
    }
  | { type: 'stdout'; data: string }
  | { type: 'stderr'; data: string }
  | { type: 'exited'; exitCode: number | null; stopReason: StopReason; durationMs: number }
  | { type: 'failed'; message: string }

// ── 退出原因的人话版 ────────────────────────────────────

export interface ExitInfo {
  kind: 'ok' | 'nonzero' | 'crash' | 'timeout' | 'killed' | 'truncated' | 'memory'
  /** 直接给界面显示的中文短说明 */
  label: string
}

/** Windows 的 NTSTATUS（4 字节，无符号解读）→ 中文 */
const NTSTATUS_LABELS: Record<number, string> = {
  0xc0000005: '访问越界',
  0xc00000fd: '栈溢出',
  0xc0000094: '整数除零',
  0xc0000409: '栈缓冲区溢出',
  0xc000001d: '非法指令',
  0xc000013a: '被强制终止',
}

/**
 * 把 exitCode + stopReason 翻译成人话。
 *
 * 崩溃不是一个模糊概念：Windows 上崩溃会以 NTSTATUS 作为退出码返回，
 * 例如 -1073741819 = 0xC0000005。学生看到"崩溃：访问越界"比看到一串负数有用得多。
 */
export function describeExit(exitCode: number | null, stopReason: StopReason): ExitInfo {
  if (stopReason === 'timeout') return { kind: 'timeout', label: '运行超时' }
  if (stopReason === 'killed') return { kind: 'killed', label: '已停止' }
  if (stopReason === 'truncated') return { kind: 'truncated', label: '输出超限，已终止' }
  if (stopReason === 'mem') return { kind: 'memory', label: '内存超限，已终止' }
  if (exitCode === null) return { kind: 'crash', label: '异常结束（没有退出码）' }
  if (exitCode === 0) return { kind: 'ok', label: '正常结束' }

  const unsigned = exitCode >>> 0
  const hex = `0x${unsigned.toString(16).toUpperCase()}`
  const crash = NTSTATUS_LABELS[unsigned]
  if (crash !== undefined) return { kind: 'crash', label: `崩溃：${crash}（${hex}）` }
  if (unsigned >= 0xc0000000) return { kind: 'crash', label: `崩溃（${hex}）` }
  return { kind: 'nonzero', label: `退出码 ${exitCode}` }
}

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
  /** 编译诊断可见度：all = 原文 + markers + 「编译问题」列表；none = 只告编译成败 */
  diagnostics: 'all' | 'none'
  /** 预设比对详细度：detail = 差异定位 + 可展开原文；verdict = 只告通过与否 */
  diff: 'detail' | 'verdict'
  /** 允许使用的语言 id */
  languages: string[]
}

/** 内置默认策略（合并顺序的最底层，见 客户端功能结构 §6）。 */
export const DEFAULT_POLICY: ExamPolicy = {
  compile: true,
  run: true,
  test: true,
  hint: true,
  completion: false,
  paste: true,
  debug: false,
  drawer: false,
  diagnostics: 'all',
  diff: 'detail',
  languages: ['c', 'cpp'],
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
  /**
   * 文件角色（缺省 editable）：
   *  - `editable`：学生可改，提交时带当前内容
   *  - `readonly`：题目提供、**学生不能改**；物理上仍在同一目录（`#include "x.h"` 才找得到），
   *    界面上单独列一组，提交时**也一起打包**（判题环境需要它才能编译）
   */
  role?: 'editable' | 'readonly'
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
  /**
   * 「运行测试（预设）」的时限（毫秒）。老师按题目难度设，1–60 秒。
   * 缺省用引擎默认（10 秒）。**只用于预设比对**；自定义运行不限时。
   */
  timeLimitMs?: number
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
