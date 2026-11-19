/**
 * 作答存档：把内存里的工作区写到磁盘，供崩溃恢复用。
 *
 * **谁写盘**：渲染进程没有文件系统权限，所以经 WS 交给本机引擎写
 * （引擎本来就在同一台机器上，磁盘布局 `DATA_ROOT` 也在它手里）。
 *
 * **重要**：内存是真相，磁盘是快照。存档失败**不影响交卷**——
 * 交卷包从内存构建，存档只影响"本机崩溃后能不能恢复"。
 */
import {
  Rpc,
  type Paper,
  type SourceFile,
  type WorkspaceClearResult,
  type WorkspaceLoadResult,
  type ReceiptPruneResult,
  type SessionScanResult,
  type StaleSession,
  type SubmitReceipt,
  type WorkspaceSaveResult,
} from '@hust-exam/shared'
import { engine } from '../engine/client'

/** 写作答存档。失败会抛错，调用方据此把状态栏切成「未存档」。 */
export async function saveQuestion(
  examId: string,
  questionId: string,
  files: SourceFile[],
): Promise<string> {
  const res = await engine.call<WorkspaceSaveResult>(Rpc.workspaceSave, { examId, questionId, files })
  return res.savedAt
}

/** 读作答存档；没有存档时 `files` 为空数组 */
export async function loadQuestion(examId: string, questionId: string): Promise<WorkspaceLoadResult> {
  return engine.call<WorkspaceLoadResult>(Rpc.workspaceLoad, { examId, questionId })
}

/**
 * 离开这场考试时的收尾（引擎负责"停干净再删"）。
 *
 * `clear` = 连 `sessions\<examId>` 一起删（交卷成功 / 已交卷回首页）；
 * `keep`  = 只停学生程序、调试会话、语言服务，**存档留着**（未交卷回首页，靠它恢复）。
 */
export async function clearExam(examId: string, mode: 'clear' | 'keep' = 'clear'): Promise<WorkspaceClearResult> {
  return engine.call<WorkspaceClearResult>(Rpc.workspaceClear, { examId, mode })
}

/** 试卷缓存：进入考试页时落盘 */
export async function cachePaper(examId: string, paper: Paper): Promise<string> {
  const res = await engine.call<{ savedAt: string }>(Rpc.paperSave, { examId, paper })
  return res.savedAt
}

/**
 * 回执落盘。**不放在 sessions/ 里**——交卷成功后 sessions 整目录删掉，回执要永久保留。
 */
export async function saveReceipt(examId: string, receipt: SubmitReceipt): Promise<string> {
  const res = await engine.call<{ savedAt: string }>(Rpc.receiptSave, { examId, receipt })
  return res.savedAt
}

/** 扫残留：交卷前崩过留下的存档 */
export async function scanSessions(): Promise<StaleSession[]> {
  const res = await engine.call<SessionScanResult>(Rpc.sessionScan, {})
  return res.stale
}

/** 裁回执：只留最近 keep 场 */
export async function pruneReceipts(keep = 20): Promise<string[]> {
  const res = await engine.call<ReceiptPruneResult>(Rpc.receiptPrune, { keep })
  return res.removed
}

/**
 * 把某一题的作答摊成 `SourceFile[]`。
 *
 * 只读文件的内容**永远取自试卷**（`spec`），不取编辑器里的内容——
 * 否则学生改过的只读文件会被存进存档，恢复时就成了"题目给的"。
 */
export function snapshotOf(
  files: Record<string, string>,
  spec: readonly SourceFile[] | undefined,
): SourceFile[] {
  const roles = new Map<string, 'editable' | 'readonly'>()
  const readonlyContent = new Map<string, string>()
  for (const f of spec ?? []) {
    roles.set(f.path, f.role === 'readonly' ? 'readonly' : 'editable')
    if (f.role === 'readonly') readonlyContent.set(f.path, f.content)
  }

  const out: SourceFile[] = []
  for (const [path, content] of Object.entries(files)) {
    const role = roles.get(path) ?? 'editable'
    out.push({
      path,
      // 只读文件用试卷原版，忽略编辑器里可能被改过的内容
      content: role === 'readonly' ? (readonlyContent.get(path) ?? content) : content,
      role,
    })
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return out
}
