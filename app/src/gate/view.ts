/**
 * 门控视图：左栏点一道题之后，界面该显示"题目"还是"gate 页"。
 *
 * 抽成纯函数是因为它有一个反直觉的坑（2026-11-19 实机踩到）：
 * **点回原来那道题时题号没变**，所以不能靠"题号变了"去清 gate 页——
 * 任何一次成功的导航都必须显式把 gate 页收掉，否则学生从 gate 页点前面的题就回不去了。
 */
import type { Paper } from '@hust-exam/shared'
import { pendingGate, type GateStop } from './route.ts'

export interface GateView {
  /** 正在展示的 gate 页；null = 正常看题目 */
  gate: GateStop | null
  /** 当前题（被挡住时**不变**） */
  questionId: string
}

/**
 * 点某道题之后的新视图。
 *
 * - 被挡住：`gate` 换成那个 gate，`questionId` 保持不动（题面不该跳）
 * - 没挡住：`gate` 清空，`questionId` 换成目标题
 */
export function navigate(
  current: GateView,
  paper: Paper,
  target: string,
  passed: readonly string[],
  gateOn: boolean,
): GateView {
  const stop = gateOn ? pendingGate(paper, target, passed) : null
  if (stop !== null) return { gate: stop, questionId: current.questionId }
  return { gate: null, questionId: target }
}
