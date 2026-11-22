/**
 * 壳 ↔ 页面的 IPC 通道与返回形状。
 *
 * 页面侧的对口文件是 `editor-ui/src/bridge.ts`：**两边各写一份**，照客户端的做法
 * （`desktop/src/preload.ts` 顶部那条注释）——这点重复换来"预加载不依赖主进程代码"，
 * 也让桥的形状一眼看得全。改一边记得改另一边。
 */
import type { BuildDiagnostic } from '@hust-exam/shared'
import type { Delivery, Issue, PaperDraft } from '@hust-exam/editor-core'
import type { CaseResult } from './reference-protocol.ts'

export const CHANNELS = {
  appInfo: 'editor:app-info',
  openDraft: 'editor:open-draft',
  saveDraft: 'editor:save-draft',
  saveDraftAs: 'editor:save-draft-as',
  exportDraft: 'editor:export',
  generateReference: 'editor:generate-reference',
  cancelReference: 'editor:cancel-reference',
  referenceProgress: 'editor:reference-progress',
  dirty: 'editor:dirty',
  requestSaveAndClose: 'editor:request-save-and-close',
  closeReady: 'editor:close-ready',
  closeFailed: 'editor:close-failed',
} as const

export interface AppInfo {
  version: string
  /** `<软件目录>\data`（不可写时回落 %LOCALAPPDATA%） */
  dataRoot: string
}

// ── 参考解生成期望输出（规格见 试卷编辑器/架构.md §6）──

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
  /** 校验不过（`issues` 一次列全）或写盘/自检失败（`issues` 可能为空） */
  | { status: 'failed'; message: string; issues: Issue[] }
  /** 交付快照不配对：只给「两份一起重导」 */
  | { status: 'blocked'; message: string }
  | {
      status: 'exported'
      dir: string
      files: { paper?: string; answer?: string }
      /** 记回草稿的交付快照 */
      delivery: Delivery
      summary: ExportSummary
    }
