/**
 * 底栏进度文字（界面规格 §3.5）。
 *
 * 批改刚起步时，worker 要先初始化沙箱、读包、探语言包，几秒内没有第一条进度；
 * 那几秒底栏仍然是 `学生 0/N`，看着像没动。所以这一段明确写「正在准备批改」。
 */
export interface GradingProgressLike {
  studentId: string
  subId: string
  studentDoneSubs: number
  studentTotalSubs: number
}

export function gradingFooterText(input: {
  gradedCount: number
  totalCount: number
  progress: GradingProgressLike | null
}): string {
  const head = `学生 ${input.gradedCount}/${input.totalCount}`
  const progress = input.progress
  // `studentTotalSubs === 0`：进度事件到了但还没读到这个小问 —— 仍算"准备中"，别显示 0/0。
  if (progress === null || progress.studentTotalSubs === 0) return `${head} · 正在准备批改…`
  return `${head} · 当前 ${progress.studentId} ${progress.subId} · ${progress.studentDoneSubs}/${progress.studentTotalSubs}`
}
