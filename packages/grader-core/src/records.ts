/**
 * 判题记录的合并与导出闸门（纯函数）。
 *
 * 合并在重判时用：机器分全部重算，但**老师改过的小问分保留**、留痕保留、
 * 手动总分清除（规格 `判题流程.md` §8 / `复核与改分.md` §4）。
 *
 * 导出闸门把"什么时候能导出"收成一份条件清单：界面用它显示「还差 N 项」，
 * 主进程用它再挡一次（规格 `复核与改分.md` §8）。
 */
import type { StudentResult, SubResult } from '@hust-exam/shared'
import { computeTotal, round2 } from './score.ts'

/**
 * 把一个学生重判后的新结果与旧结果合并。
 *
 * - 小问：`autoScore` / `verdict` / `detail` 用新值；**老师改过分的 `score` 保留**
 *   （按新满分夹一下），没有改过的直接用新的；
 * - 学生：`manualTotal` 清除，`total` 按合并后的子级求和重算；
 * - `edits` 时间线整条保留（审计要能看出"这分人改过"）。
 */
export function mergeRegraded(oldResult: StudentResult | undefined, fresh: StudentResult): StudentResult {
  if (oldResult === undefined) return fresh

  const editedTargets = new Set((oldResult.edits ?? []).map((edit) => edit.target))
  const oldSubs = new Map(oldResult.subs.map((sub) => [sub.subId, sub]))

  const subs: SubResult[] = fresh.subs.map((sub) => {
    const old = oldSubs.get(sub.subId)
    if (old === undefined) return sub
    const manual = editedTargets.has(sub.subId) || old.score !== old.autoScore
    if (!manual) return sub
    const kept = round2(Math.min(Math.max(old.score, 0), sub.max))
    return { ...sub, score: kept }
  })

  const merged: StudentResult = { ...fresh, subs, total: computeTotal(subs) }
  if (oldResult.edits !== undefined && oldResult.edits.length > 0) {
    merged.edits = oldResult.edits.map((edit) => ({ ...edit }))
  }
  delete merged.manualTotal
  return merged
}

export type ExportPhase = 'idle' | 'grading' | 'stopping' | 'done' | 'cancelled' | 'error'

export interface ExportGateInput {
  /** 批次包 + 答案都配上了吗 */
  paired: boolean
  phase: ExportPhase
  studentCount: number
  gradedCount: number
  pendingCount: number
  /** 还有没落盘的改动 */
  dirty: boolean
}

/**
 * 导出前必须满足的条件；返回空数组 = 可以导出。
 *
 * `error` / `missing` **不拦**：它们各自带状态进成绩表，是老师要看到的结果。
 */
export function exportBlockers(input: ExportGateInput): string[] {
  const blockers: string[] = []
  if (!input.paired) blockers.push('还没有配对批次包与答案')
  if (input.phase === 'grading' || input.phase === 'stopping') blockers.push('判题还没结束，先停止或等它跑完')
  if (input.studentCount === 0) blockers.push('这一批没有学生')
  if (input.pendingCount > 0) blockers.push(`还有 ${input.pendingCount} 人没判完`)
  if (input.dirty) blockers.push('有改动还没保存')
  return blockers
}
