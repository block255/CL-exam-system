/**
 * 心跳的「哪个阶段发、带什么」—— **一张表**，别再拿 `||` 串阶段。
 *
 * 2026-11-16 的病：交卷期间不发心跳。于是学生一进交卷（8 秒错峰等待 + 上传 + 重试），
 * 服务端 30 秒后就判他**离线**，监考页既看不到"他在交卷"，收卷完成也会误判。
 *
 * 病根不是"漏了 submitting"，是每加一个阶段就在 if 上补一个 `||`（`useSession.ts` 里
 * 原来写的是 `phase !== 'inExam' && phase !== 'waiting'`）。所以这里做成按阶段的表，
 * 配一条"不能漏一个阶段"的测试 —— 跟 `connectivity.ts` 一个套路。
 *
 * 规矩：`everyMs !== null` 的阶段，**进入时立刻打一拍**，之后每 `everyMs` 一次。
 * 只靠 10 秒节拍不行：8 秒窗口 + 0.3 秒上传，整个交卷过程可能短于一次心跳。
 */
import type { Phase } from './useSession'

/** 心跳间隔：契约约定 10 秒（`契约/通信协议.md`）*/
export const HEARTBEAT_MS = 10_000

export interface HeartbeatPlan {
  /** `null` = 这个阶段不发心跳 */
  everyMs: number | null
  /** 报给服务端：已经在答题页 */
  entered: boolean
  /** 报给服务端：锁了 UI、正在交卷（含错峰等待与失败重试）*/
  submitting: boolean
}

/**
 * 为什么某些阶段不发：
 * - `home` / `login`：还没有 token；
 * - `submitted` / `ended`：终局，页面不再上报位置（人随时会被下一班顶掉）。
 */
export const HEARTBEAT: Record<Phase, HeartbeatPlan> = {
  home: { everyMs: null, entered: false, submitting: false },
  login: { everyMs: null, entered: false, submitting: false },
  waiting: { everyMs: HEARTBEAT_MS, entered: false, submitting: false },
  inExam: { everyMs: HEARTBEAT_MS, entered: true, submitting: false },
  submitting: { everyMs: HEARTBEAT_MS, entered: true, submitting: true },
  submitted: { everyMs: null, entered: false, submitting: false },
  ended: { everyMs: null, entered: false, submitting: false },
}

export function heartbeatPlanOf(phase: Phase): HeartbeatPlan {
  return HEARTBEAT[phase]
}
