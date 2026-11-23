/**
 * 底栏「学生 x/y」的口径（界面规格 §3.5）。
 *
 * `x` 是**已落盘的结果数**（`grading.json` 的 `done`），`y` 是本轮目标数。
 * worker 也在自己的进度消息里报一个"本轮已判人数"，但那是**本轮增量**；
 * 两者相加会把同一批人算两遍（实测出现过 `学生 6/4`）。这里只取 `done` 这一份事实。
 */
export interface GradingCounts {
  gradedCount: number
  totalCount: number
  runRemaining: number
}

export function gradingCounts(input: {
  /** 本轮 `grading.json` 的 `done` 人数；没有进行中的一轮时传 null */
  runDone: number | null
  /** 本轮目标人数；没有进行中的一轮时传 null */
  runTargets: number | null
  /** worker 进度消息里的本轮已判人数（只作没有 run 时的兜底） */
  messageGraded: number
  messageTotal: number
}): GradingCounts {
  const gradedCount = input.runDone ?? input.messageGraded
  const totalCount = input.runTargets ?? input.messageTotal
  return { gradedCount, totalCount, runRemaining: Math.max(0, totalCount - gradedCount) }
}
