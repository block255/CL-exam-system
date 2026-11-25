/**
 * 管理端的预加载脚本：渲染进程唯一的对外通道。
 *
 * 安全基线跟客户端壳一样（`contextIsolation` + `sandbox`，**不暴露通配接口**）。
 *
 * **口令不进渲染进程**：所有 `/admin/*` 调用都由主进程代发（`admin()` / `poll()`），
 * 页面拿不到 `HUST_EXAM_ADMIN_TOKEN`，也就没有"页面被改一下就把口令带走"这条路。
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { UpdateCheckReply, UpdateDownloadReply, UpdateProgress } from '@hust-exam/shared'

/** 一次名单解析的结果（与 `packages/roster-import` 的 RosterImport 对齐，去掉不可序列化的部分）*/
export interface RosterView {
  file: string
  format: 'xlsx' | 'csv' | 'json'
  sheet: string | null
  sheetCount: number
  encoding: 'utf-8' | 'gb18030' | null
  headerRow: number
  headers: string[]
  roles: ('ignore' | 'studentId' | 'name' | 'password')[]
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

export interface Snapshot {
  version: string
  /** 这一场的目录；新场次时为 null（准备时才建目录） */
  sourceDir: string | null
  paper: PaperView | null
  roster: RosterView | null
  /** 批次包导出到哪（场次页必填）*/
  batchDir: string | null
  /** 数据根里 run.json 的内容（没有就是 null）*/
  run: {
    examId: string
    status: string
    startAt: string
    endAt: string
    paperFile: string
    rosterFile: string
    batchDir?: string
    publishedAt: string | null
    startedAt: string | null
    endedAt: string | null
  } | null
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
  /** 8080 / 8081 上的服务是什么状态（三态判定见 `管理端.md` §8.2）*/
  server: ServerView
}

/** 有服务但管理接口不通 = 口令不对；`remoteDataRoot` 与 `sourceDir` 不同 = 不是这个场次 */
export interface ServerView {
  up: boolean
  owned: boolean
  adminOk: boolean
  remoteDataRoot: string | null
}

export interface PollResult {
  /** `/admin/state` 的原样；服务没起/口令不对时为 null */
  state: unknown
  /** 监考页那一张表 */
  students: unknown[]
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

interface AdminBridge {
  readonly version: string
  /** 当前快照（选完试卷/名单就变） */
  snapshot(): Promise<Snapshot>
  /** 重读数据根：run.json / 账本 / 服务状态 */
  refresh(): Promise<Snapshot>

  pickPaper(): Promise<ActionResult<PaperView>>
  pickRoster(): Promise<ActionResult<RosterView>>
  /** 选批次包导出到哪个目录 */
  pickBatchDir(): Promise<ActionResult<Snapshot>>
  /** 历史场次（只读）：扫数据根，只有 run.json 的目录才算一场 */
  listSessions(): Promise<ActionResult<SessionSummary[]>>

  /** 准备开始考试（写文件 → 起服务 → 发布）*/
  prepare(startAt: string, endAt: string): Promise<ActionResult<Snapshot>>
  /** 撤销发布：吊销全部会话 + 停服务 */
  unpublish(): Promise<ActionResult<{ detail: string }>>
  /** 关面板前的收尾 */
  shutdown(): Promise<ActionResult<{ detail: string }>>
  /** 清空并重建数据根 */
  resetDataRoot(): Promise<ActionResult<{ removed: string[] }>>
  /** 收卷页：结束本场，回场次页准备下一场 */
  backToHome(): Promise<ActionResult<Snapshot>>

  /** 每秒拉一次：场次状态 + 名单状态 */
  poll(): Promise<PollResult>
  /** 监考页的动作（force-submit / notice / kick / batch / export / start）*/
  admin(path: string, body?: unknown): Promise<ActionResult<unknown>>
  /** 复制到剪贴板（学生连接地址用）*/
  copy(text: string): Promise<void>

  /**
   * 检查更新（`发布与更新.md` §3）：只在人点「检查更新」时联网。
   * 界面只拿结果（版本号、说明、进度、路径），拿不到 url / sha / 目录。
   */
  update: {
    check(): Promise<UpdateCheckReply>
    download(): Promise<UpdateDownloadReply>
    cancel(): Promise<void>
    openFolder(): Promise<void>
    /** 订阅下载进度；返回取消订阅函数 */
    onProgress(listener: (progress: UpdateProgress) => void): () => void
  }
}

contextBridge.exposeInMainWorld('hustAdmin', {
  version: process.env.HUST_EXAM_ADMIN_VERSION ?? '0.1.0',
  snapshot: () => ipcRenderer.invoke('admin:snapshot'),
  refresh: () => ipcRenderer.invoke('admin:refresh'),
  pickPaper: () => ipcRenderer.invoke('admin:pickPaper'),
  pickRoster: () => ipcRenderer.invoke('admin:pickRoster'),
  pickBatchDir: () => ipcRenderer.invoke('admin:pickBatchDir'),
  listSessions: () => ipcRenderer.invoke('admin:listSessions'),
  prepare: (startAt: string, endAt: string) => ipcRenderer.invoke('admin:prepare', startAt, endAt),
  unpublish: () => ipcRenderer.invoke('admin:unpublish'),
  shutdown: () => ipcRenderer.invoke('admin:shutdownServer'),
  resetDataRoot: () => ipcRenderer.invoke('admin:resetDataRoot'),
  backToHome: () => ipcRenderer.invoke('admin:backToHome'),
  poll: () => ipcRenderer.invoke('admin:poll'),
  admin: (path: string, body?: unknown) => ipcRenderer.invoke('admin:admin', path, body),
  copy: (text: string) => ipcRenderer.invoke('admin:copy', text),
  /**
   * 检查更新（`发布与更新.md` §3）：通道名照抄客户端那条桥（`desktop-kit` 的 `UPDATE_CHANNELS`），
   * 四个壳共用同一组；这里写字面量而不是 import 那个常量，是为了不让预加载脚本依赖主进程模块。
   */
  update: {
    check: (): Promise<UpdateCheckReply> => ipcRenderer.invoke('update:check') as Promise<UpdateCheckReply>,
    download: (): Promise<UpdateDownloadReply> => ipcRenderer.invoke('update:download') as Promise<UpdateDownloadReply>,
    cancel: (): Promise<void> => ipcRenderer.invoke('update:cancel') as Promise<void>,
    openFolder: (): Promise<void> => ipcRenderer.invoke('update:open-folder') as Promise<void>,
    onProgress: (listener: (progress: UpdateProgress) => void): (() => void) => {
      const wrapped = (_event: IpcRendererEvent, progress: UpdateProgress): void => listener(progress)
      ipcRenderer.on('update:progress', wrapped)
      return () => {
        ipcRenderer.removeListener('update:progress', wrapped)
      }
    },
  },
} satisfies AdminBridge)
