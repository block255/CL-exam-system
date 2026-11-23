/**
 * 复核界面的**语义**：这个选项 / 这一空算对还是错、编译诊断一行怎么写。
 *
 * 只回答"该染什么色"，不碰颜色值、不依赖 React——同一个结果在客户端、判题器、
 * 导出表里必须是同一套判定，界面自己再算一遍迟早算歪。
 * 规格见 `notes/design/判题器/界面规格.md` §3.3 / §3.4。
 */
import type { BuildDiagnostic, SubResult } from '@hust-exam/shared'

/** 一个选项 / 一空的色调。`none` = 不着色（没被选 / 没填 / 判不了）。 */
export type Mark = 'right' | 'wrong' | 'none'

/**
 * 中栏选择题的着色：**只染学生选中的那些**。
 * 选对绿、选错红；没选的（含"应选未选"）不着色——漏选在右栏的 `正确 [..]` 里看。
 */
export function choiceMark(result: SubResult | undefined, index: number): Mark {
  if (result === undefined || result.kind !== 'choice' || result.detail === undefined) return 'none'
  const detail = result.detail
  if (!('chosen' in detail)) return 'none'
  if (!detail.chosen.includes(index)) return 'none'
  return detail.correct.includes(index) ? 'right' : 'wrong'
}

/**
 * 中栏填空题的着色：填对绿、填错红；**没填**（空串）不着色，界面显示灰「（未填）」。
 */
export function blankMark(result: SubResult | undefined, index: number): Mark {
  if (result === undefined || result.kind !== 'blank' || result.detail === undefined) return 'none'
  const detail = result.detail
  if (!('blanks' in detail)) return 'none'
  const slot = detail.blanks[index]
  if (slot === undefined) return 'none'
  if (slot.value.trim() === '') return 'none'
  return slot.ok ? 'right' : 'wrong'
}

/** 右栏"学生选"那一行的色调：整题看 `verdict`，`partial`（多选漏选）用黄。 */
export type ChoiceTone = 'right' | 'partial' | 'wrong' | 'none'

export function choiceTone(result: SubResult | undefined): ChoiceTone {
  if (result === undefined) return 'none'
  if (result.verdict === 'correct') return 'right'
  if (result.verdict === 'partial') return 'partial'
  if (result.verdict === 'wrong' || result.verdict === 'compile-error' || result.verdict === 'error') return 'wrong'
  return 'none'
}

/** 编译诊断的一行：位置 + 严重度 + 消息。 */
export interface DiagnosticRow {
  /** `main.c:12:5`；定位不到时只有文件名 */
  where: string
  /** 错误 / 警告 / 提示 */
  label: string
  severity: 'error' | 'warning' | 'note'
}

const DIAGNOSTIC_LABEL: Record<BuildDiagnostic['severity'], string> = {
  error: '错误',
  warning: '警告',
  note: '提示',
}

export function diagnosticRow(item: BuildDiagnostic): DiagnosticRow {
  const where = item.line > 0 ? `${item.file}:${item.line}:${item.column}` : item.file || '（没有位置）'
  return { where, label: DIAGNOSTIC_LABEL[item.severity], severity: item.severity }
}
