/** 学生行右键菜单的可用性（纯函数，方便 node --test）。 */
import type { StudentResult } from '@hust-exam/shared'
import type { GradePhase } from './bridge'

export interface MenuAction {
  enabled: boolean
  reason?: string
}

export interface StudentMenuAvailability {
  regrade: MenuAction
  manualTotal: MenuAction
}

/**
 * 单人重判只在**本轮已经跑完**时可用：暂停轮里开新轮会把 grading.json 的
 * targets/done 清掉，剩下「待重改」的学生会失去标记，导出闸门可能误放行。
 *
 * 缺考 / 交卷损坏重判结果不会变（批次包是固定的），所以只留手动改总分。
 */
export function studentMenuAvailability(phase: GradePhase, status: StudentResult['status']): StudentMenuAvailability {
  const unfinished = phase === 'grading' || phase === 'pausing' || phase === 'paused' || phase === 'error'
  if (unfinished) {
    const reason = '本轮还没跑完，先继续批改'
    return { regrade: { enabled: false, reason }, manualTotal: { enabled: false, reason } }
  }
  if (status === 'pending') {
    const reason = '还没判'
    return { regrade: { enabled: false, reason }, manualTotal: { enabled: false, reason } }
  }
  if (status === 'missing') {
    return {
      regrade: { enabled: false, reason: '缺考没有提交，重判结果一样' },
      manualTotal: { enabled: true },
    }
  }
  if (status === 'error') {
    return {
      regrade: { enabled: false, reason: '交卷损坏是文件问题，重判结果一样' },
      manualTotal: { enabled: true },
    }
  }
  return { regrade: { enabled: true }, manualTotal: { enabled: true } }
}
