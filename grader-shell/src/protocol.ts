/** 主进程 ↔ 判题 / 重跑 worker 的消息形状（ADR-052 的子进程模式）。 */
import type { StudentResult } from '@hust-exam/shared'
import type { SandboxSpec } from '@hust-exam/runner-core'
import type { RerunJob, RerunResult } from './rerun-types.ts'

export interface GradeJob {
  batchPath: string
  answerPath: string
  /** 每题工作区放这儿（`<dataRoot>/<batchId>/tmp/`） */
  workRoot: string
  toolsRoot: string
  languagesDir: string
  runtimeDir: string
  installRoot: string
  /** 并发 worker；主进程按核数算好传进来 */
  concurrency: number
  sandbox?: SandboxSpec
  /** 只判这些人（续判 / 指定重判）；不给就整批 */
  studentIds?: string[]
  /** 本轮开始时已经判完的格数（续批基线；进度条从它接着走） */
  baselineUnits: number
  /** 本轮全部目标学生的格数（小问 + 全部判分用例） */
  totalUnits: number
}

export type ParentCommand = { type: 'start'; job: GradeJob } | { type: 'cancel' }

export type WorkerMessage =
  | {
      type: 'progress'
      studentId: string
      subId: string
      gradedCount: number
      totalCount: number
      /** 本轮已完成的格数（含续批基线） */
      doneUnits: number
      /** 本轮总格数 */
      totalUnits: number
      /** 当前学生已完成的小问数 */
      studentDoneSubs: number
      /** 当前学生的小问总数 */
      studentTotalSubs: number
    }
  | { type: 'student'; result: StudentResult }
  | { type: 'log'; message: string }
  | { type: 'fatal'; message: string }
  | { type: 'cancelled' }
  | { type: 'done' }

/** 重跑 worker：一次只干一个活，干完就退出。 */
export type RerunParentCommand = { type: 'start'; job: RerunJob }

export type RerunWorkerMessage = { type: 'done'; result: RerunResult } | { type: 'fatal'; message: string }
