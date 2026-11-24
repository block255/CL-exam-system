/**
 * 管理端壳注入的桥。
 *
 * **浏览器里没有这个对象**（`vite dev` 时打开页面会拿不到），所以每个入口都要判一下，
 * 判不到就显示一句"请从管理端窗口打开"——不要白屏。
 *
 * 类型与 `admin-shell/src/preload.ts` 的 `AdminBridge` **必须对得上**；
 * 两边各写一份是很小的重复，换的是"页面不依赖主进程代码"（客户端壳也是这么做的）。
 */

export type RosterRole = 'ignore' | 'studentId' | 'name' | 'password'

export interface RosterView {
  file: string
  format: 'xlsx' | 'csv' | 'json'
  sheet: string | null
  sheetCount: number
  encoding: 'utf-8' | 'gb18030' | null
  headerRow: number
  headers: string[]
  roles: RosterRole[]
  rows: string[][]
  firstRowNumber: number
  students: { studentId: string; name: string; password: string }[]
  errors: string[]
  warnings: string[]
}

export interface PaperView {
  path: string
  fileName: string
  examId: string
  title: string
  /** 卷里的默认时长（分钟），准备时给时长输入框当默认值 */
  durationMin: number
  questionCount: number
  sectionCount: number
  maxTotal: number
  sha256: string
}

export interface RunView {
  examId: string
  status: string
  startAt: string
  endAt: string
  paperFile: string
  rosterFile: string
  /** 批次包导出到哪（老场次可能没有）*/
  batchDir?: string
  publishedAt: string | null
  startedAt: string | null
  endedAt: string | null
}

/** 8080 / 8081 上的服务是什么状态（三态判定见 `管理端.md` §8.2）*/
export interface ServerView {
  up: boolean
  /** 是不是本面板拉起来的 */
  owned: boolean
  /** 有服务但管理接口不通 = 口令对不上（多半是开发控制台起的）*/
  adminOk: boolean
  /** 那个服务用的数据根；与 `Snapshot.sourceDir` 不同 = 不是这个场次 */
  remoteDataRoot: string | null
}

export interface Snapshot {
  version: string
  /** 这一场的目录；新场次时为 null（准备时才建目录） */
  sourceDir: string | null
  /** 新场次会建在这个根下面（老师不用管，关于里能看到）*/
  dataRootBase: string
  paper: PaperView | null
  roster: RosterView | null
  /** 批次包导出到哪（场次页必填，准备时写进 run.json）*/
  batchDir: string | null
  run: RunView | null
  ledger: { receipts: number; empty: boolean } | null
  /** 学生该填的地址：本机 IPv4 全列（多网卡时让老师自己认）*/
  network: {
    port: number
    cards: {
      iface: string
      address: string
      netmask: string
      cidr: string
      virtual: boolean
      recommended: boolean
    }[]
  }
  server: ServerView
}

/** 历史场次列表的一行（只读文件，不碰服务）*/
export interface SessionSummary {
  dir: string
  name: string
  examId: string
  title: string
  status: string
  startAt: string
  endAt: string
  receipts: number
  batch: { path: string; at: string; bytes: number } | null
  updatedAt: string
}

/** `cancelled` = 老师按了取消/关掉选择框：**不是错误**，页面什么都不该做 */
export type ActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; cancelled?: boolean }

export interface Bridge {
  readonly version: string
  snapshot(): Promise<Snapshot>
  refresh(): Promise<Snapshot>
  pickPaper(): Promise<ActionResult<PaperView>>
  pickRoster(): Promise<ActionResult<RosterView>>
  /** 选批次包导出到哪个目录 */
  pickBatchDir(): Promise<ActionResult<Snapshot>>
  /** 历史场次（只读）*/
  listSessions(): Promise<ActionResult<SessionSummary[]>>
  prepare(startAt: string, endAt: string): Promise<ActionResult<Snapshot>>
  unpublish(): Promise<ActionResult<{ detail: string }>>
  shutdown(): Promise<ActionResult<{ detail: string }>>
  resetDataRoot(): Promise<ActionResult<{ removed: string[] }>>
  /** 收卷页：结束本场，回场次页准备下一场 */
  backToHome(): Promise<ActionResult<Snapshot>>
  poll(): Promise<{ state: unknown; students: unknown[]; server: ServerView }>
  admin(path: string, body?: unknown): Promise<{ ok: boolean; status: number; data: unknown; error?: string }>
  /** 复制到剪贴板（学生连接地址用）*/
  copy(text: string): Promise<void>
}

declare global {
  interface Window {
    hustAdmin?: Bridge
  }
}

export const bridge: Bridge | undefined = typeof window === 'undefined' ? undefined : window.hustAdmin
export const isShell = bridge !== undefined
