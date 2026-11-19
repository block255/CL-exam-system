/**
 * 门控进度的读写（落在引擎那边：`sessions/<examId>/progress.json`）。
 *
 * **失败一律吞掉**：进度写不进去也不该挡住答题，下一次变更再写一遍。
 * 读失败就当"什么都没锁过"——最坏是学生重新过一遍门控，而不是答不了题。
 */
import { EMPTY_GATE_PROGRESS, Rpc, type GateProgress, type ProgressLoadResult } from '@hust-exam/shared'
import { engine } from '../engine/client'

export async function loadGateProgress(examId: string): Promise<GateProgress> {
  try {
    const result = await engine.call<ProgressLoadResult>(Rpc.progressLoad, { examId })
    const progress = result.progress
    if (progress === null) return { ...EMPTY_GATE_PROGRESS }
    return {
      locked: Array.isArray(progress.locked) ? [...progress.locked] : [],
      passedGates: Array.isArray(progress.passedGates) ? [...progress.passedGates] : [],
    }
  } catch {
    return { ...EMPTY_GATE_PROGRESS }
  }
}

export async function saveGateProgress(examId: string, progress: GateProgress): Promise<void> {
  try {
    await engine.call(Rpc.progressSave, { examId, progress })
  } catch {
    // 落盘失败不挡答题；下一次变更会再写
  }
}
