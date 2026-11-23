/**
 * 中栏波浪线的取数口径（界面规格 §3.4）。
 *
 * 只给「当前打开的文件 + 行号 > 0」的诊断画线。链接器/驱动类诊断没有位置
 * （`file` 为空、`line` 为 0，或干脆没有 `文件:行:` 前缀），它们只进右栏列表——
 * 不猜行号，也不要"归一到第 1 行"，那条线代表的是"这一行有问题"，不是"链接失败"。
 */
import type { BuildDiagnostic } from '@hust-exam/shared'

export function markersFor(diagnostics: BuildDiagnostic[], activeFile: string | null): BuildDiagnostic[] {
  if (activeFile === null || activeFile === '') return []
  return diagnostics.filter((item) => item.file === activeFile && item.line > 0)
}
