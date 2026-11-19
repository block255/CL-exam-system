/**
 * 把语言服务的诊断写成 Monaco 的 markers。
 *
 * markers **按 owner 分槽**：`exam-build` 是 gcc 的（判决），`lsp` 是这个（草稿）。
 * 两套并存、各自整份替换——绝不能互相 clear，否则学生一运行测试，
 * 边敲边看的波浪线就全没了。
 */
import type { LspDiagnosticItem } from '@hust-exam/shared'
import { monaco } from '../editor/monaco'
import { uriOfPath } from './registry'

const OWNER = 'lsp'

function severityOf(severity: LspDiagnosticItem['severity']): monaco.MarkerSeverity {
  switch (severity) {
    case 'error':
      return monaco.MarkerSeverity.Error
    case 'warning':
      return monaco.MarkerSeverity.Warning
    case 'info':
      return monaco.MarkerSeverity.Info
    default:
      return monaco.MarkerSeverity.Hint
  }
}

/** 整份替换某个文件的 `lsp` 组 markers（空数组 = 清空） */
export function applyLspDiagnostics(path: string, diagnostics: LspDiagnosticItem[]): void {
  const uri = uriOfPath(path)
  if (uri === null) return
  const model = monaco.editor.getModel(monaco.Uri.parse(uri))
  if (model === null) return
  monaco.editor.setModelMarkers(
    model,
    OWNER,
    diagnostics.map((item) => ({
      severity: severityOf(item.severity),
      message: item.message,
      startLineNumber: item.range.start.line,
      startColumn: item.range.start.column,
      endLineNumber: item.range.end.line,
      endColumn: item.range.end.column,
    })),
  )
}

/** 收掉某个文件（或全部）的语言智能 markers */
export function clearLspDiagnostics(path?: string): void {
  if (path !== undefined) {
    applyLspDiagnostics(path, [])
    return
  }
  for (const model of monaco.editor.getModels()) {
    if (model.uri.scheme !== 'inmemory') continue
    monaco.editor.setModelMarkers(model, OWNER, [])
  }
}
