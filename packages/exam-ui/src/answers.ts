/**
 * 作答视图与「已答」判定 —— 纯逻辑，不碰 JSX。
 *
 * 单独成文件有两个原因：
 *  1. 导航的「已答 N/M」与每个小问头上的「已答」标记**必须用同一份判断**，
 *     分两处写迟早会出现"导航说没答完、小问说已答"
 *  2. 纯函数能直接单测（Node 跑不了 .tsx，能跑 .ts）
 */
import type { SubQuestion } from '@hust-exam/shared'

/** 渲染一屏题面所需的答案视图（**不是**提交格式里的 AnswerValue）。 */
export interface AnswerView {
  /** 选择题：subId → 选中的选项下标 */
  choices?: Record<string, number[]>
  /** 填空题：subId → 每空的值 */
  blanks?: Record<string, string[]>
  /** 代码题：subId → 学生是否改过代码（初始代码不算已答） */
  codeTouched?: Record<string, boolean>
}

/** 某小问是否已作答。 */
export function isAnswered(sub: SubQuestion, answers?: AnswerView): boolean {
  switch (sub.answer.kind) {
    case 'choice':
      return (answers?.choices?.[sub.id]?.length ?? 0) > 0
    case 'blank': {
      const values = answers?.blanks?.[sub.id] ?? []
      // 每个空都填了才算已答；只填一个空不算
      return values.filter((v) => v.trim().length > 0).length >= sub.answer.blanks
    }
    case 'code':
      return answers?.codeTouched?.[sub.id] === true
    default:
      return false
  }
}

/**
 * 某题是否全部作答项都已答。
 *
 * **草稿抽屉（`submit: false`）不是作答项**：卷子开 `policy.drawer` 时，非编程题会被导出一条
 * 抽屉小问；它永远没被学生碰过，算进去的话选择题/填空题填了也永远不亮"已答"（2026-11-22 修的）。
 */
export function isQuestionAnswered(subs: SubQuestion[], answers?: AnswerView): boolean {
  const real = subs.filter((sub) => sub.submit !== false)
  return real.length > 0 && real.every((sub) => isAnswered(sub, answers))
}
