/**
 * 学生行的状态符号与文字（界面规格 §3.2）。
 *
 * `◐` 只给**本轮正在判**的那个人；判完（结果落盘）立刻回到按状态显示。
 * 注意它是**盖在状态之上的**：重判一个已判过的批次时，学生手里还留着旧结果（`status: graded`），
 * 若只在 `pending` 上出 `◐`，整场重判就永远看不到"正在判谁"。
 */
import type { StudentResult } from '@hust-exam/shared'

export function studentSymbol(status: StudentResult['status'], inFlight: boolean): string {
  if (inFlight) return '◐'
  if (status === 'graded') return '●'
  if (status === 'missing') return '○'
  if (status === 'error') return '!'
  return '…'
}

export function studentStatusText(status: StudentResult['status'], inFlight: boolean): string {
  if (inFlight) return '判题中'
  if (status === 'graded') return '已判'
  if (status === 'missing') return '缺考'
  if (status === 'error') return '交卷损坏'
  return '待判'
}
