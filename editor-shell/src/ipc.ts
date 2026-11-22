/**
 * 壳 ↔ 页面的 IPC 通道与返回形状。
 *
 * 页面侧的对口文件是 `editor-ui/src/bridge.ts`：**两边各写一份**，照客户端的做法
 * （`desktop/src/preload.ts` 顶部那条注释）——这点重复换来"预加载不依赖主进程代码"，
 * 也让桥的形状一眼看得全。改一边记得改另一边。
 */
import type { Issue, PaperDraft } from '@hust-exam/editor-core'

export const CHANNELS = {
  appInfo: 'editor:app-info',
  openDraft: 'editor:open-draft',
  saveDraft: 'editor:save-draft',
  saveDraftAs: 'editor:save-draft-as',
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
