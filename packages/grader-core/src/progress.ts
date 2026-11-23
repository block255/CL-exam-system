/**
 * 判题进度：一个学生要判多少"格"。
 *
 * 口径（2026-11-23 定）：**小问 1 格 + 编程小问的每条用例 1 格**。
 * 用例是答案里的**全部**用例（含隐藏的），不是学生能看到的展示样例；
 * 选择/填空小问没有用例，各算 1 格。
 *
 * 抽屉小问（`submit: false`）不进答案，所以不计。
 * 同一份卷上每个有提交的学生格数相同；缺考 / 交卷校验不过的学生 0 格。
 */
import type { AnswerFile, Paper } from '@hust-exam/shared'

export interface ProgressUnits {
  /** 判分小问数（选择 / 填空 / 编程各按一个小问算） */
  subs: number
  /** 进度格数：小问 1 格 + 编程小问每条用例 1 格 */
  units: number
}

/** 一个学生的进度总量；判题器按它算总格数（每个有提交的学生都相同）。 */
export function countProgressUnits(paper: Paper, answer: AnswerFile): ProgressUnits {
  let subs = 0
  let units = 0
  for (const section of paper.sections) {
    for (const question of section.questions) {
      for (const sub of question.subs) {
        const key = answer.subs[sub.id]
        if (key === undefined) continue
        subs += 1
        units += 1 + (key.kind === 'code' ? key.cases.length : 0)
      }
    }
  }
  return { subs, units }
}
