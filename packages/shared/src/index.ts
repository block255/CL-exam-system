/**
 * @hust-exam/shared —— 四个程序之间**唯一的契约层**。
 *
 * 规矩：
 *  - 只放类型、常量、纯函数；不 import 任何运行时依赖（前端/引擎/编辑器/服务端都要能加载）。
 *  - 字段名/语义改动 = 破坏兼容，必须同时 bump 对应版本号并改 notes/design/契约/。
 *
 * 权威描述在 notes/design/契约/，本文件是它的可执行版本。两者必须一致。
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
  /** 读作答存档；没有存档时 files 为空数组 */
  workspaceLoad: 'workspace.load',
  /** 写作答存档：整目录快照，多出来的旧文件会被删掉 */
  workspaceSave: 'workspace.save',
  /** 交卷成功后清场：删掉整个 sessions/<examId> */
  workspaceClear: 'workspace.clear',
  /** 试卷缓存（崩溃恢复用） */
  paperSave: 'paper.save',
  /** 交卷回执落盘（**清场也不删**） */
  receiptSave: 'receipt.save',
  /** 扫残留：启动时看有没有未交卷的存档 */
  sessionScan: 'session.scan',
  /** 裁回执：只留最近 N 场 */
  receiptPrune: 'receipt.prune',
  /** 开始调试：引擎编译（带 -g）→ 起适配器 → 停在 configurationDone */
  debugStart: 'debug.start',
  /** 结束调试会话（停 inferior、杀适配器） */
  debugStop: 'debug.stop',
  /** 整体替换某个文件的断点（DAP 的 setBreakpoints 就是全量替换） */
  debugBreakpoints: 'debug.breakpoints',
  debugContinue: 'debug.continue',
  debugNext: 'debug.next',
  debugStepIn: 'debug.stepIn',
  debugStepOut: 'debug.stepOut',
  debugPause: 'debug.pause',
  debugStackTrace: 'debug.stackTrace',
  debugScopes: 'debug.scopes',
  debugVariables: 'debug.variables',

  // ── 语言智能（LSP）───────────────────────────────────
  /** 起该题的语言服务：铺镜像 + initialize + didOpen 当前文件 */
  lspStart: 'lsp.start',
  /** 收掉语言服务（shutdown + kill） */
  lspStop: 'lsp.stop',
  /** 换一个正在编辑的文件：didClose 上一个、didOpen 这个 */
  lspFocus: 'lsp.focus',
  /** 缓冲区变更（内容走协议，不落盘） */
  lspChange: 'lsp.change',
  lspCompletion: 'lsp.completion',
  lspHover: 'lsp.hover',
  lspDefinition: 'lsp.definition',

  // ── 门控进度 ─────────────────────────────────────────
  /** 门控进度落盘（locked / 通过的 gate）；崩溃恢复靠它 */
  progressSave: 'progress.save',
  progressLoad: 'progress.load',
} as const

export type RpcMethodName = (typeof Rpc)[keyof typeof Rpc]

/** 引擎 → 前端的通知方法（没有 id，不进 Rpc 表）。 */
export const Notify = {
  runEvent: 'run.event',
  /** 调试事件：stopped / continued / output / exited / terminated / failed */
  debugEvent: 'debug.event',
  /** 语言服务的诊断：整份替换某个文件的波浪线（空数组 = 清空） */
  lspDiagnostics: 'lsp.diagnostics',
  /** 语言服务自身状态：ready / stopped / failed。失败是正常事，见规格 §8 */
  lspState: 'lsp.state',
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
  /** 入口文件（文件名）；缺省由引擎按扩展名匹配 */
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
  /** 只编译不运行（`policy.run: false` 时用）；编译通过就当作正常结束 */
  compileOnly?: boolean
}

export interface RunStartResult {
  runId: string
}

// ── 调试 ────────────────────────────────────────────────
//
// 界面不认识 DAP：引擎把 DAP 的请求/响应翻译成下面这几个动词。
// 换适配器（gdb ↔ debugpy）只动引擎，前端一行不用改。

/** 断点：`path` 是**工作区相对文件名**，行号 1 起 */
export interface DebugBreakpoint {
  path: string
  line: number
}

export interface DebugStartParams {
  examId: string
  questionId: string
  /** 语言包 id：c / cpp / python */
  language: string
  entryFile?: string
  /** 该题当前的全部文件（引擎先落盘再编译，和运行测试同一条前置） */
  files: SourceFile[]
  compileArgs?: string[]
  /**
   * 调试输入（多行，**启动前一次给全**）。
   * 不给 = 空输入：C 侧 `run < NUL`，Python 侧立刻关 stdin。
   * 调试开始后改不了 —— 详情见 `notes/design/客户端/调试.md` §6。
   */
  stdin?: string
  breakpoints: DebugBreakpoint[]
}

/**
 * 启动结果：编译失败也算"正常返回"，这样界面能拿到编译问题列表；
 * 真正的异常（适配器起不来、DAP 握手失败）走 message。
 */
export type DebugStartResult =
  | { started: true; sessionId: string }
  | { started: false; message: string; diagnostics: BuildDiagnostic[] }

/** `debug.event` 的载荷：带 sessionId，前端据此过滤（引擎可能同时有多个会话） */
export interface DebugEventPush {
  sessionId: string
  event: DebugEvent
}

/** 栈帧：`source` 是工作区相对路径；只保留学生代码（工作区里）的帧 */
export interface DebugFrame {
  id: number
  name: string
  source?: string
  line: number
  column?: number
}

export interface DebugScope {
  name: string
  variablesReference: number
  expensive: boolean
}

export interface DebugVariable {
  name: string
  value: string
  /** 展开子项用；0 表示没有子项 */
  variablesReference: number
}

/** 调试事件：adapter 的 DAP 事件在这里被翻译成前端要的形状。 */
export type DebugEvent =
  | { type: 'starting' }
  | { type: 'stopped'; reason: string; threadId: number; path?: string; line?: number }
  | { type: 'continued'; threadId: number }
  /** 被调试程序的输出（C 是 gdb 的 output 事件，Python 是 debugpy 的 output） */
  | { type: 'output'; category: 'stdout' | 'stderr' | 'console'; text: string }
  | { type: 'exited'; exitCode: number | null }
  | { type: 'terminated'; reason?: string }
  | { type: 'failed'; message: string }

// ── 作答存档（前端 ↔ 本机引擎）─────────────────────────
//
// 为什么要引擎来写盘：渲染进程（浏览器 / Electron renderer）没有文件系统权限。
// 引擎本来就在同一台机器上，而且磁盘布局（DATA_ROOT）已经在它手里。

export interface WorkspaceLoadParams {
  examId: string
  questionId: string
}

export interface WorkspaceLoadResult {
  /** 没有存档时为空数组 */
  files: SourceFile[]
  /** 存档时刻；没有存档时缺省 */
  savedAt?: string
}

export interface WorkspaceSaveParams {
  examId: string
  questionId: string
  /**
   * 这一题的**全部**文件（含只读）。
   * 只读文件的内容由调用方从试卷取，不要用编辑器里的内容。
   */
  files: SourceFile[]
}

export interface WorkspaceSaveResult {
  savedAt: string
}

export interface WorkspaceClearParams {
  examId: string
  /**
   * `keep` = 只停进程、**保留存档**（回首页要靠它恢复作答）；默认 `clear`。
   *
   * 两种模式都要先把学生程序 / 调试会话 / 语言服务停到真的退出，
   * 否则 `build\main.exe` 与镜像目录被占着，删不掉（EBUSY）。
   */
  mode?: 'clear' | 'keep'
}

export interface WorkspaceClearResult {
  /** 被删掉的顶层条目，便于日志 */
  removed: string[]
  /** 清场前停掉的学生程序个数（`keep` 模式也算） */
  killed?: number
}

export interface PaperSaveParams {
  examId: string
  paper: Paper
}

export interface PaperSaveResult {
  savedAt: string
}

export interface ReceiptSaveParams {
  examId: string
  receipt: SubmitReceipt
}

export interface ReceiptSaveResult {
  savedAt: string
}

/** 一处残留：交卷前崩掉留下的存档 */
export interface StaleSession {
  examId: string
  /** 存档里最新的文件时间；没有存档时缺省 */
  savedAt?: string
  /** 有存档的题目 id */
  questions: string[]
  /** 文件个数（存档 + 编译产物） */
  fileCount: number
  /** 占多少字节（含编译产物） */
  bytes: number
  /** 有没有 build/ 编译产物（启动时优先清掉） */
  hasBuild: boolean
}

export interface SessionScanResult {
  stale: StaleSession[]
}

export interface ReceiptPruneParams {
  /** 保留最近多少场；缺省 20 */
  keep?: number
}

export interface ReceiptPruneResult {
  removed: string[]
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

/** Windows 的 NTSTATUS（4 字节，无符号解读）→ 中文。 */
const NTSTATUS_LABELS: Record<number, string> = {
  0xc0000005: '访问越界',
  0xc0000006: '内存页读取失败',
  0xc0000017: '内存不足',
  0xc000001d: '非法指令',
  0xc000008c: '数组越界',
  0xc000008d: '浮点操作数异常',
  0xc000008e: '浮点除零',
  0xc000008f: '浮点结果不精确',
  0xc0000090: '浮点非法操作',
  0xc0000091: '浮点溢出',
  0xc0000092: '浮点栈检查失败',
  0xc0000093: '浮点下溢',
  0xc0000094: '整数除零',
  0xc00000fd: '栈溢出',
  0xc0000135: '缺少 DLL',
  0xc0000139: '缺少入口点',
  0xc000013a: '被 Ctrl+C 终止',
  0xc0000142: 'DLL 初始化失败',
  0xc0000374: '堆损坏',
  0xc0000409: '栈缓冲区溢出',
  0xc0000420: '断言失败',
  0xc0000602: 'fail-fast（强制终止）',
  0x80000003: '断点（无调试器）',
  0xe06d7363: '未处理的 C++ 异常',
}

/**
 * 把 exitCode + stopReason 翻译成人话。
 *
 * 崩溃不是一个模糊概念：Windows 上未处理的异常会以 **NTSTATUS 码**作为退出码返回，
 * 例如 -1073741819 = 0xC0000005。学生看到"崩溃：访问越界"比看到一串负数有用得多。
 *
 * ⚠ 不能"最高位为 1 就一律算崩溃"：`return -1` 是 `0xFFFFFFFF`，那只是普通返回值。
 * 系统异常码集中在 `0xC0000000–0xC0000FFF`，外加断点与 C++ 异常两个已知值；
 * 其余一律按"退出码 X"处理（abort / 断言通常是 3，和 return 3 分不清，不算崩溃）。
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
  if (unsigned >= 0xc0000000 && unsigned <= 0xc0000fff) {
    return { kind: 'crash', label: `崩溃（${hex}）` }
  }
  return { kind: 'nonzero', label: `退出码 ${exitCode}` }
}

// ══════════════════════════════════════════════════════════
// 二、契约通用
// ══════════════════════════════════════════════════════════

/**
 * 每份契约**各自的**结构版本。
 *
 * 分开放：五份文件改动的节奏不一样（比如试卷去掉时间轴那次只动 paper），
 * 共用一个号等于谁也升不了——升一次就把另外四份的历史文件一起判成旧版。
 */
export const SCHEMA = {
  paper: 2,
  answer: 1,
  submission: 1,
  batch: 1,
  results: 1,
} as const

/** 类型标签：读错文件时立刻报错，而不是渲染出一堆 undefined。 */
export type ContractKind = 'paper' | 'answer' | 'submission' | 'results' | 'batch' | 'draft'

/**
 * 文件名规则：`path` 只能是**单段文件名**，禁止目录分隔符。
 * 一道题的所有文件在同一个文件夹里，`#include "x.h"` 才找得到。
 */
export function isSingleSegmentPath(path: string): boolean {
  if (path === '' || path === '.' || path === '..') return false
  if (path.includes('/') || path.includes('\\')) return false
  if (/[<>:"|?*\u0000-\u001f]/.test(path)) return false
  return true
}

// ══════════════════════════════════════════════════════════
// 三、试卷 paper.json —— 发给学生的那一份
// ══════════════════════════════════════════════════════════

/**
 * 考试策略：控制「学生能不能做某件事」。
 * 合并顺序：内置默认 < 试卷级 < 题目级 < 本地调试覆盖（仅 debug 版）。
 */
export interface ExamPolicy {
  /** 允许编译；关掉则「运行测试」整组禁用 */
  compile: boolean
  /** 允许运行 */
  run: boolean
  /** 允许跑可见样例 */
  test: boolean
  /** 语言智能总开关（补全/悬停/跳转） */
  hint: boolean
  /** 仅补全（hint 的细粒度子集） */
  completion: boolean
  /** 允许调试（断点/单步/变量）；能力计划内，开关先留 */
  debug: boolean
  /** 允许随时打开的全局代码抽屉（半开卷）——一期未实现 */
  drawer: boolean
  /** 区段门控总闸：关掉则所有 `gate` 段按 `open` 处理（不拦、不锁） */
  gate: boolean
  /** 编译诊断可见度：all = 原文 + markers + 列表；none = 只告成败 */
  diagnostics: 'all' | 'none'
  /** 比对详细度：detail = 色块定位差异；verdict = 只告通过与否 */
  diff: 'detail' | 'verdict'
  /** 允许使用的语言 id */
  languages: string[]
}

/** 内置默认策略（合并顺序的最底层）。 */
export const DEFAULT_POLICY: ExamPolicy = {
  compile: true,
  run: true,
  test: true,
  hint: false,
  completion: false,
  debug: false,
  drawer: false,
  gate: true,
  diagnostics: 'all',
  diff: 'detail',
  languages: ['c', 'cpp'],
}

// ── 开关依赖与收敛 ──────────────────────────────────────
//
// 有的开关离开别人就没有意义（不能编译就谈不上运行）。依赖写成 `A → B`。
// **两个场景方向不同**（ADR-038）：
//  · 编辑时（debug 面板 / 试卷编辑器勾选）**双向联动**：开 A 连带开 B、关 B 连带关 A
//  · 求值时**只往"关"收敛**：B 关 ⇒ A 不生效，**绝不自动打开 B**
//    否则手写卷里残留的默认值会把老师明确关掉的开关又打开

export type PolicyField = keyof ExamPolicy

/** 全部字段（顺序与界面一致）；面板与"来源层"遍历用它 */
export const POLICY_FIELDS = Object.keys(DEFAULT_POLICY) as PolicyField[]

/** 单跳依赖：`[A, B]` 表示 A 依赖 B；链式向上找（见 `withPolicyField`） */
export const POLICY_DEPENDS: ReadonlyArray<readonly [PolicyField, PolicyField]> = [
  ['run', 'compile'],
  ['test', 'run'],
  ['debug', 'compile'],
  ['drawer', 'compile'],
  ['diagnostics', 'compile'],
  ['diff', 'test'],
  ['completion', 'hint'],
]

function dependsOn(field: PolicyField): PolicyField | undefined {
  return POLICY_DEPENDS.find((pair) => pair[0] === field)?.[1]
}

/** 这一项算不算"开着"（枚举按更细的那一档算开） */
export function policyFieldOn(policy: ExamPolicy, field: PolicyField): boolean {
  const value: unknown = policy[field]
  if (typeof value === 'boolean') return value
  if (field === 'diagnostics') return value === 'all'
  if (field === 'diff') return value === 'detail'
  // languages：非空就算有
  return Array.isArray(value) && value.length > 0
}

/** 求值用：只往"关"收敛，幂等 */
export function normalizePolicy(policy: ExamPolicy): ExamPolicy {
  const out: ExamPolicy = { ...policy }
  if (!out.compile) {
    out.run = false
    out.debug = false
    out.drawer = false
    out.diagnostics = 'none'
  }
  if (!out.run) out.test = false
  if (!out.test) out.diff = 'verdict'
  if (!out.hint) out.completion = false
  return out
}

/** 编辑用：先把依赖链打开，再按"关"收敛（两个方向都要） */
export function withPolicyField<K extends PolicyField>(
  policy: ExamPolicy,
  field: K,
  value: ExamPolicy[K],
): ExamPolicy {
  const out = { ...policy, [field]: value } as ExamPolicy

  if (policyFieldOn(out, field)) {
    // 打开一项 ⇒ 把它依赖的整条链一起打开
    let dep = dependsOn(field)
    let guard = 0
    while (dep !== undefined && guard++ < POLICY_DEPENDS.length + 1) {
      if (dep === 'diagnostics') out.diagnostics = 'all'
      else if (dep === 'diff') out.diff = 'detail'
      else (out as unknown as Record<string, boolean>)[dep] = true
      dep = dependsOn(dep)
    }
  }

  return normalizePolicy(out)
}

/** 11 个策略变量的**人话名**：调试面板与编辑器的策略行都读这一份，别各写一套 */
export const POLICY_LABELS: Record<PolicyField, string> = {
  compile: '允许编译',
  run: '允许运行',
  test: '允许跑可见样例',
  hint: '语言智能（补全 / 悬停 / 跳转）',
  completion: '补全',
  debug: '允许调试',
  drawer: '草稿抽屉',
  gate: '阶段门控',
  diagnostics: '编译细节',
  diff: '比对细节',
  languages: '可用语言',
}

/**
 * 这一项**为什么不生效**：沿依赖链往上找，返回最近的那个关着的上游；都开着返回 `null`。
 *
 * 界面上只说"灰了"等于没写 —— 读不出原因的人会去改错那一项
 * （判据见 `notes/design/客户端/功能与策略.md` §11）。
 */
export function whyOff(policy: ExamPolicy, field: PolicyField): PolicyField | null {
  let dep = dependsOn(field)
  let guard = 0
  while (dep !== undefined && guard++ <= POLICY_DEPENDS.length) {
    if (!policyFieldOn(policy, dep)) return dep
    dep = dependsOn(dep)
  }
  return null
}

/** 附件引用：试卷里附带的图片 / 数据文件。（一期未实现，字段先留） */
export interface AssetRef {
  id: string
  name: string
  sha256: string
  size: number
  /** 相对路径 */
  path: string
}

/** 题面内容块。 */
export type ContentBlock =
  | { kind: 'text'; md: string }
  | { kind: 'code'; language: string; source: string; readonly?: boolean }
  | { kind: 'image'; assetId: string; alt?: string }

/** 作答方式：选择（题面侧，答案不在试卷里）。 */
export interface ChoiceAnswer {
  kind: 'choice'
  multiple: boolean
  options: string[]
  /**
   * 判分规则（**只给界面显示**，判分仍以 `answer.json` 为准）。缺省 `strict`。
   * 学生的"已答/交卷"不依赖它。
   */
  scoring?: ScoringMode
}

/** 作答方式：填空（题面侧，**外排**，答案不在试卷里）。 */
export interface BlankAnswer {
  kind: 'blank'
  blanks: number
  maxLength?: number
  /** 判分规则（只给界面显示；缺省 `partial` = 按空累加） */
  scoring?: ScoringMode
  /**
   * **每空分值（只给界面显示）**：长度 = `blanks`，Σ = 小问分。
   * 判分仍以 `answer.json` 的 `blanks[].score` 为准；旧卷没有这个字段时，
   * 界面只在题头显示小问总分，不猜每空分。
   */
  blankScores?: number[]
}

/** 编程题里的一个文件。 */
export interface SourceFile {
  /** **单段文件名**，见 isSingleSegmentPath */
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

/**
 * 用例的判定方式（2026-11-22 定）：
 *  - `stdout`（缺省）：比对程序输出与 `expectedStdout`；
 *  - `no-crash`：**只要求程序不崩溃**——不比对输出，退出码是什么都不管
 *    （`0`、`1`、`-1` 都可以；超时 / 内存超限 / 被停 / 输出超限 / 崩溃码算失败）。
 *    用于除零、越界之类的"兜底"用例。
 */
export type CaseExpect = 'stdout' | 'no-crash'

/** 可见样例：学生能跑、能看期望输出；判分在 `answer.json` 的 `cases` 里（同一条）。 */
export interface PresetCase {
  name: string
  stdin: string
  expectedStdout: string
  /** 缺省 `stdout`；`no-crash` 时 `expectedStdout` 只是占位，学生看到的是「只要求不崩溃」 */
  expect?: CaseExpect
}

/** 作答方式：代码（题面侧，**不含隐藏用例**）。 */
export interface CodeAnswer {
  kind: 'code'
  language: string
  /** 入口文件名（多文件时用） */
  entryFile?: string
  compileArgs?: string[]
  /**
   * **可见样例的运行时限**（毫秒），1–60 秒，缺省 10 秒。
   * 这是给学生自测的宽限，**不是判题时限**（判题时限在答案文件里，缺省 10 秒）。
   */
  timeLimitMs?: number
  /** 题目自带的初始文件集合（改错题就是"带 bug 的 files"） */
  files: SourceFile[]
  /** 可见样例 */
  presets?: PresetCase[]
  /** 判分规则（只给界面显示；缺省 `partial` = 按用例分值） */
  scoring?: ScoringMode
}

/** 题面侧的作答定义（不含任何答案）。 */
export type AnswerSpec = ChoiceAnswer | BlankAnswer | CodeAnswer

/** 小问：最小作答与计分单位。 */
export interface SubQuestion {
  id: string
  prompt?: string
  score: number
  answer: AnswerSpec
  /**
   * 缺省 `true`。**`false` = 这是草稿抽屉**（非编程题上的半开卷）：
   * 不判分、不进交卷包；只在 `policy.drawer` 开着时渲染，关掉时整条忽略。
   * 它仍然是一条 `code` 小问，所以编辑器 / 运行 / 调试 / 语言服务 / 存档全部复用现成路径。
   */
  submit?: boolean
}

/** 题目：题面块 + 若干小问。**一道题最多一个 code 小问。** */
export interface Question {
  id: string
  title?: string
  score?: number
  /** 这道题是否显示编辑区；有 code 小问时必须 on */
  editor: 'on' | 'off'
  content: ContentBlock[]
  subs: SubQuestion[]
  /** 题目级策略覆盖（未实现，字段先留） */
  policy?: Partial<ExamPolicy>
}

/**
 * 区段访问控制：
 *  - `open`：整卷自由跳转，随时改
 *  - `gate`：进入需确认（2 秒可取消缓冲），进入后**前面的区段锁定只读**，不可逆
 */
export type SectionAccess = 'open' | 'gate'

/** 区段：题目分组 + 访问控制。 */
export interface Section {
  id: string
  title: string
  access: SectionAccess
  /** 阶段分 = 本段题目分之和（编辑器导出时写；手写卷可省） */
  score?: number
  questions: Question[]
}

/**
 * 试卷：**出卷时定的东西**——题面、策略、默认时长。
 *
 * **时间轴不在这里**（ADR-030）：开考/结束时刻、场次状态都归 `run.json`。
 * 服务端下发 `/api/paper` 时会把场次的 `startAt`/`endAt` 组装进来，
 * 但那是**发出去的样子**，不是文件里存的。
 */
export interface Paper {
  schema: typeof SCHEMA.paper
  contract: 'paper'
  examId: string
  title: string
  /** 默认时长（分钟）。管理端「准备开始考试」用它预填，老师可改；真时间在 run.json */
  durationMin: number
  /** 考试级策略；缺省用内置默认 */
  policy?: Partial<ExamPolicy>
  /** 附件清单（一期未实现，恒为空） */
  assets?: AssetRef[]
  sections: Section[]
}

// ══════════════════════════════════════════════════════════
// 四、答案 answer.json —— 只给判题器
// ══════════════════════════════════════════════════════════

/**
 * 评分规则：全对才给分 / 按比例给分。
 *  - 选择题：`partial` = 漏选按比例、**错选一律 0**；
 *  - 填空题：`partial` = 各空得分累加（每空自己的分）；
 *  - 编程题：`partial` = 按通过的用例分累加。
 */
export type ScoringMode = 'strict' | 'partial'

/** 填空比对前的归一化。 */
export type BlankNormalize = 'trim' | 'ignoreCase' | 'fullWidth'

/** 判题器复核界面显示用；不参与判分。 */
export interface AnswerDisplay {
  title?: string
  prompt?: string
}

/** 每个判分小问的公共字段。 */
export interface AnswerKeyBase {
  /** 所属题目；`results.json` 要它 */
  questionId: string
  /** 该小问满分（>= 0） */
  max: number
  /** 复核界面显示用（题目标题 + 小问提示） */
  display?: AnswerDisplay
}

export interface ChoiceKey extends AnswerKeyBase {
  kind: 'choice'
  /** 正确选项的下标（0 起，与 paper 里 options 顺序对应） */
  correct: number[]
  scoring?: ScoringMode
}

export interface BlankKeySlot {
  /** 该空的标准答案（**只一个**；空字符串 = 没填，判题器视为出题错误） */
  answer: string
  /** 该空分值；缺省 = 由小问 `max` 在未设分的空之间均分 */
  score?: number
}

export interface BlankKey extends AnswerKeyBase {
  kind: 'blank'
  /** 长度必须等于 paper 里的 blanks；`Σ score === max`（缺省 score 的空按剩余均分） */
  blanks: BlankKeySlot[]
  normalize?: BlankNormalize[]
  scoring?: ScoringMode
}

/** 判题用的用例：**全部用例**（含展示的），判题都跑。 */
export interface AnswerCase {
  /** 显示名，小问内唯一 */
  name: string
  stdin: string
  expectedStdout: string
  /** 该用例分值；`Σ score === max` */
  score: number
  /** `true` = 也进了 `paper.presets`；只给复核显示，不影响判分 */
  visible?: boolean
  /** 缺省 `stdout`；`no-crash` 时不比对输出（`expectedStdout` 写 `""` 占位） */
  expect?: CaseExpect
}

export interface CodeKey extends AnswerKeyBase {
  kind: 'code'
  language: string
  /** **主文件**；判题只认它，不再按扩展名猜 */
  entryFile: string
  /** **判题时限**（毫秒），1–60000，缺省 10000。与 paper 里的展示用例时限是两回事 */
  timeLimitMs?: number
  memoryLimitMb?: number
  scoring?: ScoringMode
  /** 只读文件原文；判题前用它覆盖学生交的副本 */
  readonlyFiles?: SourceFile[]
  /** 全部用例（含展示的）；至少一条 */
  cases: AnswerCase[]
}

/** 某个小问"怎么判"。 */
export type AnswerKey = ChoiceKey | BlankKey | CodeKey

/** 答案文件：只给判题器。学生程序在任何时刻都不应能读到它。 */
export interface AnswerFile {
  schema: typeof SCHEMA.answer
  contract: 'answer'
  examId: string
  /** 对应试卷的 sha256，防止拿错答案判错卷 */
  paperSha256: string
  meta?: { createdAt?: string; editorVersion?: string; by?: string }
  /** 键 = 小问 id */
  subs: Record<string, AnswerKey>
}

// ══════════════════════════════════════════════════════════
// 五、提交 submission.json 与批次包
// ══════════════════════════════════════════════════════════

export interface ClientInfo {
  version: string
  platform: string
  engine?: string
  /** 这个客户端包是什么时候构建的（ISO）。排查"绿色目录里的包是不是旧的"用 */
  buildAt?: string
}

/** 提交里代码文件的引用（内容在 zip 里，这里只放哈希与角色）。 */
export interface SubmittedFile {
  path: string
  sha256: string
  size: number
  role?: 'editable' | 'readonly'
}

/** 三种作答的提交值。 */
export type AnswerValue =
  | { kind: 'choice'; value: number[] }
  | { kind: 'blank'; value: string[] }
  | { kind: 'code'; language: string; entryFile?: string; files: SubmittedFile[] }

/**
 * 客户端版本：`release` = 发给学生的正常版；`debug` = 带调试面板的内部版，不进考场。
 *
 * 它是**编译期常量**（`__EDITION__`），不是运行时开关：分发版里 debug 代码被整块剔除
 * （ADR-040 / ADR-041）。
 */
export type Edition = 'release' | 'debug'

export type AuditEventType =
  | 'run'
  | 'policy-blocked'
  /** 策略降级（如关掉编译诊断）。性质是降级，不是拦截 */
  | 'policy-suppress'
  | 'save'
  | 'focus-lost'
  /** 区段锁定 */
  | 'gate-locked'
  /** debug 版改了策略覆盖（每次改都记一条） */
  | 'policy-override'
  /** debug 版退出了全屏锁定 */
  | 'kiosk-unlocked'

/** 审计事件：运行测试、被拦下的操作、切屏、区段锁定等。 */
export interface AuditEvent {
  /** ISO 8601 */
  t: string
  type: AuditEventType
  /** 相关题目；gate-locked 时是区段 id */
  questionId?: string
  /** run 的模式 */
  mode?: 'preset' | 'custom'
  /** policy-blocked / policy-suppress 时针对的动作 */
  action?: string
}

/** 交卷包（`submission.json`，在提交 zip 里面）。 */
export interface SubmissionPackage {
  schema: typeof SCHEMA.submission
  contract: 'submission'
  examId: string
  /** 学生作答时所用试卷的哈希 */
  paperSha256: string
  studentId: string
  name: string
  /** 幂等键：客户端生成 UUID，重传时服务端据此去重 */
  submissionId: string
  /** 进入考试页的时刻 */
  startedAt: string
  /** 客户端交卷时刻；**只作参考**，权威时间由服务端盖 */
  submittedAt: string
  reason: 'manual' | 'timeup'
  /** 哪个版本交的。老客户端没有这个字段 → 一律按 `release` 看 */
  edition?: Edition
  /**
   * 这一场真的用过 debug 能力。**没有这个字段 = 当时没有任何覆盖**，
   * 所以 `policySnapshot` 就是那台机器的真实策略（ADR-041）
   */
  debugOverride?: { policy: boolean; unlocked: boolean }
  client: ClientInfo
  /** 交卷时刻生效的完整策略，事后复盘用 */
  policySnapshot?: ExamPolicy
  /** 键 = 小问 id */
  answers: Record<string, AnswerValue>
  events?: AuditEvent[]
}

/** 交卷回执。 */
export interface SubmitReceipt {
  receiptId: string
  submissionId: string
  /** 服务端接收时刻，**权威时间** */
  receivedAt: string
  /** 服务端时钟已过 endAt + 抖动余量 */
  late: boolean
}

/** 批次包的 meta。 */
export interface BatchMeta {
  schema: typeof SCHEMA.batch
  contract: 'batch'
  batchId: string
  examId: string
  examTitle?: string
  paperSha256: string
  receivedFrom: string
  receivedTo: string
  studentCount: number
  serverVersion: string
  createdAt: string
}

/** 名单项。批次包里含**没交卷**的人，判题器据此标缺考。 */
export interface RosterEntry {
  studentId: string
  name: string
}

/** 批次包内的校验和清单：包内相对路径 → sha256。 */
export type BatchChecksums = Record<string, string>

// ══════════════════════════════════════════════════════════
// 六、判题记录 —— 判题器的中间数据（不是交付物）
// ══════════════════════════════════════════════════════════

/** 一个学生的判题状态。`pending` = 还没判；`error` = 交卷文件损坏，必须人工处理。 */
export type StudentStatus = 'graded' | 'missing' | 'error' | 'pending'

/** 一个小问的判定结果。 */
export type Verdict = 'correct' | 'partial' | 'wrong' | 'unanswered' | 'compile-error' | 'error'

/** 一条用例的判定结果。 */
export type CaseVerdict = 'pass' | 'fail' | 'timeout' | 'crash' | 'mem' | 'killed' | 'error'

export interface ChoiceDetail {
  chosen: number[]
  correct: number[]
}

export interface BlankSlotResult {
  /** 学生原样提交的（未归一化） */
  value: string
  /** 标准答案（复核时给学生看的那一个） */
  answer: string
  ok: boolean
  /** 这一空得到的分 */
  score: number
  /** 这一空的满分 */
  max: number
}

export interface BlankDetail {
  blanks: BlankSlotResult[]
}

export interface CaseResult {
  name: string
  verdict: CaseVerdict
  score: number
  max: number
  durationMs: number
  /** 输出预览（前后各 200 字符）；要看全文让判题器重跑这一条 */
  expectedPreview?: string
  actualPreview?: string
  stopReason?: StopReason
  exitCode?: number | null
  /** 崩溃时的人话说明，复用 describeExit */
  label?: string
}

export interface CodeDetail {
  language: string
  compile: {
    ok: boolean
    durationMs: number
    diagnosticCount: number
    /** 最多 20 条 */
    diagnostics?: BuildDiagnostic[]
  }
  cases: CaseResult[]
}

export type SubDetail = ChoiceDetail | BlankDetail | CodeDetail

export interface SubResult {
  subId: string
  questionId: string
  kind: 'choice' | 'blank' | 'code'
  max: number
  /** 机器算的分，**永不改动** */
  autoScore: number
  /** 最终分：手动改过就是手动分，否则等于 autoScore */
  score: number
  /** 老师手动改过这个分（即使数值恰好等于 autoScore） */
  manual?: boolean
  verdict: Verdict
  detail?: SubDetail
}

export interface StudentResult {
  studentId: string
  name: string
  status: StudentStatus
  /** 机器分：Σ subs[].autoScore（两位小数） */
  autoTotal: number
  /** 老师手动填的总分；没有这个字段就是按子级求和 */
  manualTotal?: number
  /** 最终分：有 manualTotal 时取 max(manualTotal, Σ subs[].score) */
  total: number
  gradedAt?: string
  subs: SubResult[]
  /** status === 'error' 时的原因（交卷文件损坏） */
  error?: string
  /** 交卷损坏已人工处理（只有 status === 'error' 有意义） */
  resolved?: boolean
}

/** 判题结果：一次判题的完整快照。 */
export interface ResultsFile {
  schema: typeof SCHEMA.results
  contract: 'results'
  examId: string
  examTitle?: string
  batchId: string
  paperSha256: string
  /** 用的哪份答案；据此可知有没有重判过 */
  answerSha256: string
  gradedAt: string
  graderVersion: string
  machine?: string
  maxTotal: number
  studentCount: number
  gradedCount: number
  missingCount: number
  errorCount: number
  /** 还没判的人数（停止 / 刚打开） */
  pendingCount: number
  students: StudentResult[]
}

// ══════════════════════════════════════════════════════════
// 七、通信协议（客户端 ↔ 收卷服务）
// ══════════════════════════════════════════════════════════

/** 成功响应。**每个响应都带 serverTime**，这是校时机制的基础。 */
export interface ApiOk<T> {
  ok: true
  serverTime: string
  data: T
}

/** 失败响应。 */
export interface ApiError {
  ok: false
  serverTime: string
  error: {
    code: string
    message: string
    /** `already-submitted` 时带上已有回执 */
    receipt?: SubmitReceipt
  }
}

export type ApiResponse<T> = ApiOk<T> | ApiError

/**
 * 场次状态（见 `服务端/管理端.md` §2）。
 *
 * `running` 指**考试进行中**，与服务进程在不在跑无关（服务进程由管理端管）。
 */
export type RunStatus = 'idle' | 'ready' | 'running' | 'ended'

/**
 * 会话被吊销的原因（见 `契约/通信协议.md` §10.1）。
 *
 * **必须有**：一律说"已在另一处登录"，会让被老师收卷的学生以为账号被盗。
 */
export type RevokedReason = 'kicked' | 'replaced' | 'stopped'

/** 一场考试的基本信息。时间轴归场次（`run.json`），不归试卷（ADR-030）。 */
export interface ExamInfo {
  examId: string
  title: string
  startAt: string
  endAt: string
  /**
   * 本次试卷文件的 sha256。
   *
   * 客户端**算不出来**（哈希针对文件字节，客户端拿到的是解析后的 JSON），
   * 所以由服务端在元信息里给出，交卷时原样带回，判题器据此核对"答的和我判的是同一份卷"。
   */
  paperSha256: string
  questionCount: number
  sectionCount: number
  /** 给首页显示"本场允许编译运行"这类提示，完整策略在 paper 里 */
  policySummary: Pick<ExamPolicy, 'compile' | 'run' | 'test' | 'hint' | 'debug'>
  /** 时间到自动交卷的错峰窗口（秒） */
  autosubmitJitterSec: number
}

/** `GET /api/meta` 的 data：登录前只给元信息，**不含题目**。 */
export interface ExamMeta {
  serverName: string
  protocol: number
  /**
   * 场次状态。
   *
   * 可选是为了兼容**还没实现状态机**的服务端：缺省时客户端按 `ready` 处理，
   * 行为与老版本一致（有 `exam` 就进登录页）。服务端落地后可删这条回落。
   */
  status?: RunStatus
  /** **`idle` 时不存在**——没有场次就没有卷信息。其余状态必在。 */
  exam?: ExamInfo
}

export interface Student {
  studentId: string
  name: string
}

/** `POST /api/login` 的 data。 */
export interface LoginResult {
  token: string
  student: Student
  /** true 时客户端直接进交卷成功页，不再开卷 */
  alreadySubmitted: boolean
  receipt?: SubmitReceipt
}

/** 服务端下发的心跳指令。 */
export type HeartbeatCommand =
  | { type: 'start' }
  | { type: 'force-submit'; reason: 'timeup' }
  /** 公告：**每条心跳都带当前状态**，`text` 为空串表示"现在没有公告"（撤下）。 */
  | { type: 'notice'; text: string }

/**
 * 心跳请求体。
 *
 * 只带**客户端才知道的两件事**（在哪台机器、进没进答题页），不是权威状态——
 * 客户端报的时间与考试状态服务端一律不信（见 `契约/通信协议.md` §7）。
 */
export interface HeartbeatPush {
  /** 已经进了答题页（区别于"登录了还停在待考页"） */
  entered?: boolean
  /** 主机名，管理端监考页显示 */
  machineName?: string
  /**
   * 已经锁 UI、正在交卷（含错峰等待、上传中、失败重试）。
   *
   * 监考页据此显示「交卷中」。**必须靠心跳带**：客户端进入交卷界面时立刻补打一拍，
   * 否则 8 秒的错峰窗口加上传可能整个短于一次 10 秒心跳，服务端根本看不到。
   */
  submitting?: boolean
}

/** `POST /api/heartbeat` 的 data。 */
export interface HeartbeatResult {
  /** 场次状态。老师「强制开始考试」只改 `startAt`，靠这条通路传下来 */
  status?: RunStatus
  /** 当前开考时刻。客户端要**写回本地 meta**，`isStarted(startAt)` 自然就翻页了 */
  startAt?: string
  phase: 'before-start' | 'in-exam' | 'ended'
  endAt: string
  /** 服务端是否已收到该生提交（用于"交了但没收到 ACK"的补救） */
  received: boolean
  commands: HeartbeatCommand[]
  autosubmitJitterSec: number
}

/** 错误码（HTTP 状态码另见 契约/通信协议.md §10）。 */
export type ApiErrorCode =
  | 'bad-request'
  | 'unauth'
  /** 该学号的会话被吊销：老师踢人，或在别处登录被顶掉 → 回登录页 */
  | 'token-revoked'
  /** 场次还没发布（`idle`），不该登录 */
  | 'not-ready'
  | 'too-early'
  | 'exam-ended'
  /** 场次状态不允许这个动作（例如已经开始考试还想换卷） */
  | 'wrong-status'
  | 'forbidden'
  | 'no-such-exam'
  | 'already-submitted'
  | 'too-large'
  | 'too-many'
  | 'internal'

// ══════════════════════════════════════════════════════════
// 七·二、管理接口（`/admin/*`，只绑 `127.0.0.1:8081`）
//
// 学生用的 8080 上**没有**这些路径。页面每秒拉一次 state 与 students，
// 不推送（见 `服务端/架构.md` §8.2）。
// ══════════════════════════════════════════════════════════

/** `run.json`：场次定义与状态。**权威**——一个数据根 = 一场考试（ADR-033）*/
export interface RunConfig {
  examId: string
  /**
   * 场次标题。
   *
   * **权威在试卷**（`paper.title`）：这是「准备开始考试」那一刻抄过来的**副本**，
   * 为什么要抄：老师之后重新导出同一份卷、改了标题，本次场次不该跟着变
   * （已经在考的场次"标题突然换了"比"标题旧一点"糟得多）。
   * 老 `run.json` 没有这个字段 → 回落读 `paper.title`。
   */
  title?: string
  status: RunStatus
  startAt: string
  endAt: string
  /** 相对数据根 */
  paperFile: string
  rosterFile: string
  /**
   * 批次包**导出到哪**（老师在场次页选的目录，绝对路径）。
   *
   * 包本身不在数据根里——数据根只留 `batches\batch-<batchId>.json` 一条记录，
   * 因为包要拷走交给判题器（`数据落盘.md` §5）。老 `run.json` 没有这个字段。
   */
  batchDir?: string
  publishedAt: string | null
  startedAt: string | null
  endedAt: string | null
}

/**
 * 监考页的"状态"列。
 *
 * 推导规则（`服务端/管理端.md` §5）：有回执 → 已交卷；有 `enteredAt` → 考试中；
 * 有 token → 未开考（登录了但停在待考页）；都没有 → 未登录。
 */
export type StudentPhase = 'absent' | 'not-started' | 'in-exam' | 'submitting' | 'submitted'

/** 监考页一行。状态由服务端算好，页面不再自己拼 */
export interface AdminStudentRow {
  studentId: string
  name: string
  phase: StudentPhase
  loginAt: string | null
  machineName: string | null
  /** 最后一次心跳的时刻。**页面用「本机时钟 - 它」算"几秒前"**，服务端不推 */
  lastSeenAt: string | null
  /** 第一次进答题页的时刻 */
  enteredAt: string | null
  submittedAt: string | null
  late: boolean | null
  /** 心跳在 30 秒内 */
  online: boolean
}

export interface AdminCounts {
  roster: number
  online: number
  submitted: number
  notSubmitted: number
  late: number
}

/** `GET /admin/state` 的 data */
export interface AdminState {
  run: RunConfig
  counts: AdminCounts
  /** 最近一次打出来的批次包（`batches\` 里最新那条记录）；没打过是 null */
  batch: AdminBatchInfo | null
  /** 收卷完成了没（判据见 `管理端.md` §6.7）*/
  collection: CollectionStatus
  server: {
    port: number
    adminPort: number
    host: string
    dataRoot: string
    version: string
    /** 服务进程起来（发布）的时刻 */
    publishedAt: string | null
  }
}

/** 数据根里那一条批次**信息**（包本身导出到 `batchDir`）*/
export interface AdminBatchInfo {
  batchId: string
  /** 打出来的时刻 */
  at: string
  /** 包在哪（绝对路径）*/
  path: string
  bytes: number
  submitted: number
  roster: number
  sha256: string
}

/**
 * 收卷完成判定（`服务端/管理端.md` §6.7）。
 *
 * **只看时间**：`ended` 且距真正结束（`min(endAt, endedAt)`）满 60 秒。
 * 既不看"未交人数"（缺考的人永远不会交），也不看"还有没有人在考试中"
 * （那会让一台卡住的机器永远挡住老师回到首页）。谁还没交由页面列出来、点名确认。
 */
export interface CollectionStatus {
  done: boolean
  /** 离"收卷完成"还差几秒；`null` = 考试还没结束 */
  readyInSec: number | null
}

/** `POST /admin/batch` 的 data */
export interface AdminBatchResult {
  /** 包在哪（导出到的目录）*/
  path: string
  bytes: number
  /** 打进去的提交份数 */
  submitted: number
  /** 名单人数（含缺考）*/
  roster: number
  batchId?: string
  at?: string
}

/** `POST /admin/export` 的 data */
export interface AdminExportResult {
  path: string
  rows: number
}

// ══════════════════════════════════════════════════════════
// 八、归一化与比对 —— 客户端与判题器**必须用同一份**
// ══════════════════════════════════════════════════════════

/**
 * 输出归一化（参考头歌的宽容度）：
 *  - CRLF → LF
 *  - **每行行末**的空格/Tab 全部忽略
 *  - 末尾的空行忽略
 *
 * 行首空格、行与行之间的内容差异**仍然算**。
 */
export function normalizeStdout(text: string): string {
  const lines = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines.join('\n')
}

/** 判题用的比对：两边都归一化后比较。客户端预览也走这一份。 */
export function stdoutMatches(expected: string, actual: string): boolean {
  return normalizeStdout(expected) === normalizeStdout(actual)
}

// ── 输出差异分段（客户端与判题器共用）──────────────────────

/**
 * 用例的差异提示：**不用文字描述**，改成分段的色块——
 * 期望侧缺的标绿（`missing`）、实际侧多的标红（`extra`）。
 * 空格看不见，所以渲染时换成不断行空格，靠背景色变成色块。
 *
 * 客户端「运行测试」与判题器「复核」用的是这一份；归一化走上面的 `normalizeStdout`，
 * 三处（判题 / 客户端预览 / 复核）口径永远一致。
 */
export type DiffKind = 'same' | 'extra' | 'missing'

export interface DiffSegment {
  text: string
  kind: DiffKind
}

export interface DiffResult {
  same: boolean
  /** 期望侧：`missing` 段要标绿（实际输出里没有） */
  expected: DiffSegment[]
  /** 实际侧：`extra` 段要标红（期望输出里没有） */
  actual: DiffSegment[]
}

/** 单侧最多渲染这么多字符，防止一屏塞进几万个 DOM 节点 */
const DIFF_MAX_RENDER_CHARS = 4000

function pushDiffSegment(target: DiffSegment[], text: string, kind: DiffKind): void {
  if (text === '') return
  const last = target[target.length - 1]
  if (last !== undefined && last.kind === kind) {
    last.text += text
    return
  }
  target.push({ text, kind })
}

function clipDiffSegments(segments: DiffSegment[]): DiffSegment[] {
  let budget = DIFF_MAX_RENDER_CHARS
  const out: DiffSegment[] = []
  for (const seg of segments) {
    if (budget <= 0) {
      pushDiffSegment(out, '\n…（输出过长，已截断）', 'same')
      break
    }
    if (seg.text.length <= budget) {
      pushDiffSegment(out, seg.text, seg.kind)
      budget -= seg.text.length
    } else {
      pushDiffSegment(out, seg.text.slice(0, budget), seg.kind)
      pushDiffSegment(out, '\n…（输出过长，已截断）', 'same')
      budget = 0
    }
  }
  return out
}

/** 逐行做公共前后缀比对；只给复核/预览提示，**不判分**（判分走 `stdoutMatches`）。 */
export function compareStdout(expectedRaw: string, actualRaw: string): DiffResult {
  const expected = normalizeStdout(expectedRaw)
  const actual = normalizeStdout(actualRaw)

  if (expected === actual) {
    return {
      same: true,
      expected: [{ text: expected, kind: 'same' }],
      actual: [{ text: actual, kind: 'same' }],
    }
  }

  const expLines = expected.split('\n')
  const actLines = actual.split('\n')
  const lineCount = Math.max(expLines.length, actLines.length)

  const expectedSegs: DiffSegment[] = []
  const actualSegs: DiffSegment[] = []

  for (let i = 0; i < lineCount; i++) {
    const e = expLines[i]
    const a = actLines[i]
    const eol = i < lineCount - 1 ? '\n' : ''

    if (e === undefined) {
      pushDiffSegment(actualSegs, `${a ?? ''}${eol}`, 'extra')
      continue
    }
    if (a === undefined) {
      pushDiffSegment(expectedSegs, `${e}${eol}`, 'missing')
      continue
    }

    // 行内：公共前缀 + 公共后缀，中间那段就是差异
    let prefix = 0
    while (prefix < e.length && prefix < a.length && e[prefix] === a[prefix]) prefix += 1

    let suffix = 0
    while (
      suffix < e.length - prefix &&
      suffix < a.length - prefix &&
      e[e.length - 1 - suffix] === a[a.length - 1 - suffix]
    ) {
      suffix += 1
    }

    const eMid = e.slice(prefix, e.length - suffix)
    const aMid = a.slice(prefix, a.length - suffix)

    pushDiffSegment(expectedSegs, e.slice(0, prefix), 'same')
    pushDiffSegment(expectedSegs, eMid, 'missing')
    pushDiffSegment(expectedSegs, e.slice(e.length - suffix) + eol, 'same')

    pushDiffSegment(actualSegs, a.slice(0, prefix), 'same')
    pushDiffSegment(actualSegs, aMid, 'extra')
    pushDiffSegment(actualSegs, a.slice(a.length - suffix) + eol, 'same')

    // 两边都空但确实有差异（例如整行只有空白）：用换行把位置标出来
    if (eMid === '' && aMid === '') {
      pushDiffSegment(expectedSegs, eol, 'same')
    }
  }

  return {
    same: false,
    expected: clipDiffSegments(expectedSegs.length > 0 ? expectedSegs : [{ text: '（无输出）', kind: 'same' }]),
    actual: clipDiffSegments(actualSegs.length > 0 ? actualSegs : [{ text: '（无输出）', kind: 'same' }]),
  }
}


/** 填空单值归一化。 */
export function normalizeBlank(value: string, rules: readonly BlankNormalize[] = ['trim']): string {
  let out = value
  if (rules.includes('fullWidth')) {
    out = out
      .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
      .replace(/\u3000/g, ' ')
  }
  if (rules.includes('trim')) out = out.trim()
  if (rules.includes('ignoreCase')) out = out.toLowerCase()
  return out
}

/** 填空单空判定：归一化后与标准答案相等即对。空字符串 = 没填，判错。 */
export function blankMatches(
  value: string,
  answer: string,
  rules?: readonly BlankNormalize[],
): boolean {
  if (answer === '') return false
  return normalizeBlank(value, rules) === normalizeBlank(answer, rules)
}

/** 把试卷级 / 题目级 / 本地覆盖逐字段合并成完整策略。 */
export function mergePolicy(...layers: (Partial<ExamPolicy> | undefined)[]): ExamPolicy {
  const out: ExamPolicy = { ...DEFAULT_POLICY }
  for (const layer of layers) {
    if (!layer) continue
    Object.assign(out, layer)
  }
  return out
}

// ══════════════════════════════════════════════════════════
// 九、语言智能（LSP）—— 客户端引擎 ⇄ 前端
// ══════════════════════════════════════════════════════════
//
// 行列**一律 1 起**（与 DebugBreakpoint 同一约定）；0 起只活在引擎内部。
// 路径**一律工作区相对路径**：前端永远不知道磁盘绝对路径。
// 完整形态见 notes/design/客户端/语言智能.md。

/** 1 起：行号、列号 */
export interface LspPosition {
  line: number
  column: number
}

export interface LspRange {
  /** 起点（含） */
  start: LspPosition
  /** 终点（不含） */
  end: LspPosition
}

export interface LspStartParams {
  examId: string
  questionId: string
  /** 语言包 id：c / cpp / python */
  language: string
  /** 该题当前的全部文件：整份落进镜像，好让 `#include "util.h"` 解析得到 */
  files: SourceFile[]
  /** 先打开哪个文件（编辑器正在显示的那个） */
  activePath: string
}

export interface LspStartResult {
  /** 起不来时为空串，原因在 unavailableReason 里 */
  sessionId: string
  unavailableReason?: string
}

export interface LspSessionParams {
  sessionId: string
}

export interface LspFocusParams {
  sessionId: string
  path: string
  /** 切文件时把最新内容带过去（切走的那个文件因此不用再落盘） */
  content: string
}

export interface LspChangeParams {
  sessionId: string
  path: string
  content: string
}

export interface LspTextParams {
  sessionId: string
  path: string
  position: LspPosition
}

/** 补全候选：只保留界面上真用得上的四样 */
export interface LspCompletionItem {
  label: string
  /** 返回类型 + 参数，显示在候选右侧 */
  detail?: string
  /** function / variable / keyword …（只用于图标，认不出的一律 text） */
  kind?: string
  /** 实际插入的文本；缺省用 label */
  insertText?: string
}

export interface LspHoverResult {
  /** 已经拼成纯文本（markdown 由引擎摊平，界面不做渲染） */
  contents: string
  range?: LspRange
}

/** 跳转到定义：`path` 为空表示目标在本题之外（标准库头等），此时只给 externalPath */
export interface LspDefinitionResult {
  path?: string
  position?: LspPosition
  /** 本题之外的出处，形如 `stdio.h:123`；界面只显示，不打开 */
  externalPath?: string
}

export interface LspDiagnosticItem {
  severity: 'error' | 'warning' | 'info' | 'hint'
  message: string
  range: LspRange
}

/** 服务推上来的诊断：整份替换该文件的 `lsp` 组 markers */
export interface LspDiagnosticsPush {
  sessionId: string
  path: string
  diagnostics: LspDiagnosticItem[]
}

export interface LspStatePush {
  sessionId: string
  state: 'ready' | 'stopped' | 'failed'
  reason?: string
}

// ── 门控进度 ────────────────────────────────────────────
//
// 只增不减：锁过哪几段、通过了哪几个门控段。
// **必须落盘**——只放内存的话按一下 F5 就解锁了，"不可逆"就成了假的。

export interface GateProgress {
  /** 已锁定的区段 id */
  locked: string[]
  /** 已通过的 gate 段 id */
  passedGates: string[]
}

export const EMPTY_GATE_PROGRESS: GateProgress = { locked: [], passedGates: [] }

export interface ProgressSaveParams {
  examId: string
  progress: GateProgress
}

export interface ProgressLoadParams {
  examId: string
}

export interface ProgressLoadResult {
  /** 没有存档时是 null（不是空进度，两者含义不同） */
  progress: GateProgress | null
}

// ── 局域发现（客户端 ↔ 考试服务，UDP 8082）─────────────
//
// 见 `notes/design/契约/通信协议.md` §11。
// **只是一个地址发现通道**：报文里没有任何凭据，拿到地址之后仍走 `/api/*` 的完整校验。
// 解析函数一律"坏了就返回 null"，让调用方静默忽略——发现失败不该弹窗。

export const DISCOVERY_PORT = 8082
export const DISCOVERY_PROTOCOL = 1
/** 应答上限（字节）：超过直接丢，防止有人拿它当传文件的通道 */
export const DISCOVERY_MAX_BYTES = 2048
/** 收集窗口：太短会漏掉慢的应答，太长会让开机多等 */
export const DISCOVERY_WINDOW_MS = 1500

export interface DiscoveryRequest {
  type: 'discover'
  protocol: number
}

export interface DiscoveryReply {
  type: 'exam'
  protocol: number
  /** 试卷标题：学生列表里的主行 */
  title: string
  status: RunStatus
  examId: string
  /** 服务器主机名：只在两台标题相同时用来区分 */
  serverName: string
  /** HTTP 端口（客户端拿它和应答来源 IP 拼 URL） */
  port: number
  version: string
}

/** 客户端收到的一台可连的考试服务（URL 已按应答来源 IP 拼好） */
export interface DiscoveredServer {
  title: string
  status: RunStatus
  examId: string
  serverName: string
  url: string
  port: number
  version: string
}

/**
 * 去重：**多宿主服务器会从每张网卡各回一次**（客户端在两张网卡上各广播了一次）。
 *
 * 同一场次 + 同一主机名 + 同一端口 = 同一台，保留先到的那条地址——
 * 它能回到客户端，就说明这条路是通的。
 */
export function dedupeDiscovered(servers: readonly DiscoveredServer[]): DiscoveredServer[] {
  const seen = new Set<string>()
  const out: DiscoveredServer[] = []
  for (const server of servers) {
    const key = `${server.examId}|${server.serverName}|${server.port}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(server)
  }
  return out
}

export function discoveryRequestJson(): string {
  const body: DiscoveryRequest = { type: 'discover', protocol: DISCOVERY_PROTOCOL }
  return JSON.stringify(body)
}

/** 服务端用：校验是不是一条合法的询问 */
export function parseDiscoveryRequest(raw: string): boolean {
  if (raw.length > DISCOVERY_MAX_BYTES) return false
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return false
  }
  if (typeof value !== 'object' || value === null) return false
  const body = value as Record<string, unknown>
  return body.type === 'discover' && body.protocol === DISCOVERY_PROTOCOL
}

/** 客户端用：解析一条应答；任何不合规都返回 null（调用方忽略） */
export function parseDiscoveryReply(raw: string): DiscoveryReply | null {
  if (raw.length > DISCOVERY_MAX_BYTES) return null
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const body = value as Record<string, unknown>
  if (body.type !== 'exam') return null
  if (body.protocol !== DISCOVERY_PROTOCOL) return null
  if (typeof body.title !== 'string') return null
  const title = body.title.trim()
  if (title === '' || title.length > 200) return null
  const status = body.status
  if (status !== 'idle' && status !== 'ready' && status !== 'running' && status !== 'ended') return null
  if (typeof body.examId !== 'string' || body.examId.trim() === '') return null
  const serverName = typeof body.serverName === 'string' ? body.serverName.trim().slice(0, 64) : ''
  const port = body.port
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return null
  const version = typeof body.version === 'string' ? body.version.slice(0, 32) : ''
  return { type: 'exam', protocol: DISCOVERY_PROTOCOL, title, status, examId: body.examId.trim(), serverName, port, version }
}

/** 服务端用：造一条应答（端口与状态由调用方给，避免报文和实际监听分叉） */
export function buildDiscoveryReply(input: {
  title: string
  status: RunStatus
  examId: string
  serverName: string
  port: number
  version: string
}): string {
  const body: DiscoveryReply = {
    type: 'exam',
    protocol: DISCOVERY_PROTOCOL,
    title: input.title,
    status: input.status,
    examId: input.examId,
    serverName: input.serverName,
    port: input.port,
    version: input.version,
  }
  return JSON.stringify(body)
}

// ── 客户端装机配置（client.json）────────────────────────
//
// 与管理端写的 `server.json` **不是同一个文件**：那份是服务端进程配置（端口/数据根），
// 这份只回答"学生机该连哪台"。见 `notes/design/交付形态.md` §4。

export interface ClientServerConfig {
  /** 已规范化：去掉尾部斜杠，必须是 http(s) */
  url: string
  /** 给人看的名字，界面不显示；排障时看 */
  name: string
}

/**
 * 规范化服务端地址：只认 `http://` / `https://`，去掉尾部斜杠。
 *
 * **不写 localhost**：它可能解析成 IPv6 的 `::1`，而服务端只听 IPv4。
 */
export function normalizeServerUrl(raw: string): string | null {
  const text = raw.trim()
  // 手写解析：shared 要同时给浏览器与 Node 用，不能依赖 `URL` 的宿主全局
  const match = /^(https?):\/\/([^/?#\s]+)(\/[^?#\s]*)?$/i.exec(text)
  if (match === null) return null
  const scheme = match[1]!.toLowerCase()
  const authority = match[2]!
  const portMatch = /^([A-Za-z0-9._-]+):(\d{1,5})$/.exec(authority)
  if (portMatch !== null) {
    const port = Number(portMatch[2]!)
    if (!(port >= 1 && port <= 65535)) return null
  } else if (!/^[A-Za-z0-9._-]+$/.test(authority)) {
    return null
  }
  const path = (match[3] ?? '').replace(/\/+$/, '')
  return `${scheme}://${authority}${path}`
}

/**
 * IPv4 定向广播地址：`(ip & mask) | ~mask`。
 *
 * 客户端要**对每张网卡各喊一次**：只发 `255.255.255.255` 时，包只走默认路由那张网卡，
 * 装了 VPN / 虚拟网卡的机器会正好喊错地方（`客户端/架构.md` §局域网发现）。
 * 解析不了返回 null，调用方跳过这块网卡。
 */
export function ipv4Broadcast(address: string, netmask: string): string | null {
  const ip = ipv4ToInt(address)
  const mask = ipv4ToInt(netmask)
  if (ip === null || mask === null) return null
  const broadcast = ((ip & mask) | (~mask >>> 0)) >>> 0
  return intToIpv4(broadcast)
}

function ipv4ToInt(text: string): number | null {
  const parts = text.split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const n = Number(part)
    if (n > 255) return null
    value = (value << 8) | n
  }
  return value >>> 0
}

function intToIpv4(value: number): string {
  return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join('.')
}

/** 读 `client.json`：`{ "server": { "url": "...", "name": "..." } }`；坏了返回 null */
export function parseClientConfig(text: string): ClientServerConfig | null {
  let value: unknown
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const server = (value as Record<string, unknown>).server
  if (typeof server !== 'object' || server === null) return null
  const body = server as Record<string, unknown>
  if (typeof body.url !== 'string') return null
  const url = normalizeServerUrl(body.url)
  if (url === null) return null
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 64) : ''
  return { url, name }
}
// ══════════════════════════════════════════════════════════
// 更新检查（四个程序各自查自己的清单）
//
// 只在人点「检查更新」时联网（`发布与更新.md` §3）。主进程负责请求与下载，
// 渲染进程只拿"给人看的结果"：版本号、说明、进度、路径。
// ══════════════════════════════════════════════════════════

export type UpdateProduct = 'client' | 'admin' | 'editor' | 'grader'

export type UpdateCheckError = 'timeout' | 'network' | 'bad-json' | 'bad-manifest' | 'wrong-product'

export type UpdateCheckReply =
  | { kind: 'latest'; current: string }
  | { kind: 'available'; current: string; version: string; file: string; notes?: string }
  | { kind: 'error'; reason: UpdateCheckError }

export interface UpdateProgress {
  done: number
  total: number
}

export type UpdateDownloadReply =
  | { ok: true; path: string }
  | { ok: false; reason: 'cancelled' | 'network' | 'sha-mismatch' | 'write' }