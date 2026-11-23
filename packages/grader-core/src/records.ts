/**
 * 判题记录的导出闸门（纯函数）。
 *
 * 重判是**整份学生结果替换**，没有分数合并；这里只回答"现在能不能导出"。
 * 规格见 `复核与改分.md` §8 与 `界面规格.md` §4.6。
 */

/** 与 `grader-shell/src/ipc.ts` 的 `GradePhase` 对齐；本包不依赖 Electron。 */
export type ExportPhase = 'idle' | 'grading' | 'pausing' | 'paused' | 'done' | 'error'

export interface ExportGateInput {
  /** 批次包 + 答案都配上了吗 */
  paired: boolean
  phase: ExportPhase
  studentCount: number
  /** 记录里还没判的人数（没有进行中的一轮时用） */
  pendingCount: number
  /** 交卷损坏但还没人工处理的人数 */
  unresolvedErrorCount: number
  /** 当前这一轮还没批改的人数；没有进行中的一轮时为 0 */
  runRemaining: number
  /** 还有没落盘的改动 */
  dirty: boolean
}

/**
 * 导出前必须满足的条件；返回空数组 = 可以导出。
 *
 * 缺考不拦；交卷损坏在人工处理（`resolved`）之前拦。
 */
export function exportBlockers(input: ExportGateInput): string[] {
  const blockers: string[] = []
  if (!input.paired) blockers.push('还没有配对批次包与答案')
  if (input.phase === 'grading' || input.phase === 'pausing') blockers.push('判题还没结束，先暂停或等它跑完')
  if (input.phase === 'error') blockers.push('判题环境异常，先处理')
  if (input.studentCount === 0) blockers.push('这一批没有学生')
  if (input.runRemaining > 0) blockers.push(`本轮还有 ${input.runRemaining} 人没批改完`)
  else if (input.pendingCount > 0) blockers.push(`还有 ${input.pendingCount} 人没判完`)
  if (input.unresolvedErrorCount > 0) blockers.push(`还有 ${input.unresolvedErrorCount} 个交卷损坏未处理`)
  if (input.dirty) blockers.push('有改动还没保存')
  return blockers
}
