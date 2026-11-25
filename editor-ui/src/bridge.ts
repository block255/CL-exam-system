/**
 * 页面侧看到的壳：`window.hustEditor`。
 *
 * **浏览器里没有这个对象**（Vite dev server 直接打开时），所以：
 * - 每个方法用之前先看 `isDesktop`；
 * - 页面照样能新建/编辑/载入示例，只是不能打开与保存。
 *
 * 形状与 `editor-shell/src/ipc.ts` **一一对应**，两边各写一份——照客户端
 * （`app/src/shell.ts` 的 ShellBridge 与 `desktop/src/preload.ts`）的做法，
 * 这点重复换来"预加载脚本不依赖主进程代码"。改一边记得改另一边。
 */
import type {
  BuildDiagnostic,
  StopReason,
  UpdateCheckReply,
  UpdateDownloadReply,
  UpdateProgress,
} from '@hust-exam/shared'
import type { Delivery, Issue, PaperDraft } from '@hust-exam/editor-core'

export type OpenDraftResult =
  | { status: 'canceled' }
  | { status: 'loaded'; path: string; draft: PaperDraft }
  | { status: 'invalid'; path: string; issues: Issue[] }

export type SaveDraftResult =
  | { status: 'canceled' }
  | { status: 'saved'; path: string; savedAt: string }
  | { status: 'failed'; message: string }

export interface SaveDraftRequest {
  draft: PaperDraft
  /** 已知路径；`null` = 还没存过，要弹保存对话框 */
  path: string | null
}

export interface ExportDraftRequest {
  draft: PaperDraft
}

export interface ExportSummary {
  examId: string
  questionCount: number
  caseCount: number
  total: number
  paperBytes: number
  answerBytes: number
}

export type ExportResult =
  | { status: 'canceled' }
  | { status: 'failed'; message: string; issues: Issue[] }
  | {
      status: 'exported'
      dir: string
      files: { paper: string; answer: string }
      delivery: Delivery
      summary: ExportSummary
    }

export interface AppInfo {
  version: string
  dataRoot: string
}

// ── 参考解生成期望输出（形状与 editor-shell/src/ipc.ts 一一对应）──

export interface CaseResult {
  index: number
  ok: boolean
  /** 归一化后的 stdout */
  stdout: string
  exitCode: number | null
  stopReason: StopReason
  durationMs: number
  message?: string
}

export interface ReferenceRequest {
  draft: PaperDraft
  subId: string
  /** 不传 = 生成全部用例；传了 = 只生成这几条（下标） */
  indexes?: number[]
}

export type ReferenceResult =
  | { status: 'generated'; results: CaseResult[] }
  | { status: 'canceled' }
  | { status: 'failed'; message: string; diagnostics: BuildDiagnostic[] }

export type ReferenceProgress =
  | { phase: 'compiling' }
  | { phase: 'compiled'; ok: boolean; durationMs: number; diagnostics: BuildDiagnostic[]; reason?: string }
  | { phase: 'case'; index: number; ok: boolean; done: number; total: number; message?: string }

export interface TextMenuRequest {
  /** 选区非空、且这处允许挖空时才为 true */
  canDig: boolean
}

/** `'dig'` = 选了「挖空」；`null` = 选了编辑动作或关掉菜单 */
export type TextMenuChoice = 'dig' | null

/**
 * 检查更新的桥（主进程干活，这里只转达）——形状与客户端 `app/src/shell.ts` 的同名接口一致，
 * 对得上 `@hust-exam/exam-ui` 里 `UpdateDialog` 要的那份 `UpdateBridge`。
 */
export interface UpdateBridge {
  check(): Promise<UpdateCheckReply>
  download(): Promise<UpdateDownloadReply>
  cancel(): Promise<void>
  openFolder(): Promise<void>
  onProgress(listener: (progress: UpdateProgress) => void): () => void
}

export interface EditorBridge {
  appInfo(): Promise<AppInfo>
  openDraft(): Promise<OpenDraftResult>
  saveDraft(request: SaveDraftRequest): Promise<SaveDraftResult>
  saveDraftAs(request: SaveDraftRequest): Promise<SaveDraftResult>
  exportDraft(request: ExportDraftRequest): Promise<ExportResult>
  /** 用参考解生成期望输出；进度走 `onReferenceProgress`，取消用 `cancelReference` */
  generateReference(request: ReferenceRequest): Promise<ReferenceResult>
  cancelReference(): Promise<void>
  onReferenceProgress(listener: (progress: ReferenceProgress) => void): () => void
  /** 文本框右键菜单（主进程弹原生 Menu）；选了「挖空」就回 'dig' */
  showTextMenu(request: TextMenuRequest): Promise<TextMenuChoice>
  /** 页面有没有没存下来的改动；壳据此决定关窗时要不要拦 */
  setDirty(dirty: boolean): void
  /** 关窗时选了「保存并退出」：壳让页面先存一次 */
  onSaveAndClose(listener: () => void): () => void
  /** 存好了，可以关 */
  closeReady(): void
  /** 没存成（`null` = 老师自己取消了保存）*/
  closeFailed(message: string | null): void
  /**
   * 检查更新（`发布与更新.md` §3）。可缺省：浏览器预览里没有壳，
   * 老壳（没有这段桥）也不该让页面白屏。
   */
  update?: UpdateBridge
}

declare global {
  interface Window {
    hustEditor?: EditorBridge
  }
}

/** 浏览器里是 `undefined`；壳里是桥对象 */
export const bridge: EditorBridge | undefined = typeof window === 'undefined' ? undefined : window.hustEditor

export const isDesktop = bridge !== undefined
