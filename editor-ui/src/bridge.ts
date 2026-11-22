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

export type ExportKind = 'paper' | 'answer' | 'both'

export interface ExportDraftRequest {
  kind: ExportKind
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
  | { status: 'blocked'; message: string }
  | {
      status: 'exported'
      dir: string
      files: { paper?: string; answer?: string }
      delivery: Delivery
      summary: ExportSummary
    }

export interface AppInfo {
  version: string
  dataRoot: string
}

export interface EditorBridge {
  appInfo(): Promise<AppInfo>
  openDraft(): Promise<OpenDraftResult>
  saveDraft(request: SaveDraftRequest): Promise<SaveDraftResult>
  saveDraftAs(request: SaveDraftRequest): Promise<SaveDraftResult>
  exportDraft(request: ExportDraftRequest): Promise<ExportResult>
  /** 页面有没有没存下来的改动；壳据此决定关窗时要不要拦 */
  setDirty(dirty: boolean): void
  /** 关窗时选了「保存并退出」：壳让页面先存一次 */
  onSaveAndClose(listener: () => void): () => void
  /** 存好了，可以关 */
  closeReady(): void
  /** 没存成（`null` = 老师自己取消了保存）*/
  closeFailed(message: string | null): void
}

declare global {
  interface Window {
    hustEditor?: EditorBridge
  }
}

/** 浏览器里是 `undefined`；壳里是桥对象 */
export const bridge: EditorBridge | undefined = typeof window === 'undefined' ? undefined : window.hustEditor

export const isDesktop = bridge !== undefined
