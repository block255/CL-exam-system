/**
 * 分数树。
 *
 * ```
 * 卷总分 = Σ 阶段分
 * 阶段（手动）
 *  └─ 题目（手动，或按阶段剩余在未设题目间均分）
 *      └─ 判分叶子（同级）：
 *           选择题小问 ／ 填空题的每一个空 ／ 编程题的每一条用例
 *         （手动，或按题目剩余在未设叶子间均分）
 * ```
 *
 * 规则：手动项踢出平均，余数只在未设项之间分（整数，余数补前几项）；
 * 子级全手动时父级跟随子级之和；0 分合法。
 *
 * 填空小问和编程小问**不是**分配单位：它们的分 = 各自叶子之和，
 * 界面上只显示、不能手写。
 */
import type { DraftQuestion, DraftSub, PaperDraft } from './types.ts'

export interface ScoreAdjustment {
  kind: 'section' | 'question'
  id: string
  from: number
  to: number
}

export interface ScoreIssue {
  /** 形如 `sections[1].questions[2]` */
  path: string
  message: string
}

export interface Scores {
  /** 区段 id → 阶段分 */
  sections: Record<string, number>
  /** 题目 id → 题目分 */
  questions: Record<string, number>
  /** 小问 id → 小问分（选择题是叶子分；填空/编程是用例、空之和） */
  subs: Record<string, number>
  /** `${subId}#${序号}` → 用例分 */
  cases: Record<string, number>
  /** `${subId}#b${空序号}` → 该空的分 */
  blanks: Record<string, number>
  /** 卷总分 */
  total: number
  adjustments: ScoreAdjustment[]
  issues: ScoreIssue[]
}

export interface Leaf {
  /**
   * 选择题 = 小问 id；编程题 = `${subId}#${序号}`；填空题 = `${subId}#b${空序号}`
   */
  key: string
  sub: DraftSub
  index?: number
  manual?: number
}

export function leavesOf(question: DraftQuestion): Leaf[] {
  const out: Leaf[] = []
  for (const sub of question.subs) {
    if (sub.spec.kind === 'code') {
      sub.spec.cases.forEach((item, index) => {
        out.push({ key: `${sub.id}#${index}`, sub, index, manual: item.manualScore })
      })
      continue
    }
    if (sub.spec.kind === 'blank') {
      const slots = sub.key?.kind === 'blank' ? sub.key.blanks : []
      for (let index = 0; index < sub.spec.blanks; index += 1) {
        out.push({ key: `${sub.id}#b${index}`, sub, index, manual: slots[index]?.score })
      }
      continue
    }
    out.push({ key: sub.id, sub, manual: sub.manualScore })
  }
  return out
}

function setLeaf(out: Scores, leaf: Leaf, value: number): void {
  const kind = leaf.sub.spec.kind
  if (kind === 'code') out.cases[leaf.key] = value
  else if (kind === 'blank') out.blanks[leaf.key] = value
  else out.subs[leaf.sub.id] = value
}

interface QuestionInfo {
  question: DraftQuestion
  index: number
  leaves: Leaf[]
  autoLeaves: Leaf[]
  manualSum: number
  /** 已定分（手动题分、或全部叶子都已手动 → 取叶子之和） */
  fixed: boolean
  score: number
}

export function computeScores(draft: PaperDraft): Scores {
  const out: Scores = {
    sections: {},
    questions: {},
    subs: {},
    cases: {},
    blanks: {},
    total: 0,
    adjustments: [],
    issues: [],
  }

  draft.sections.forEach((section, si) => {
    const infos: QuestionInfo[] = section.questions.map((question, index) => {
      const leaves = leavesOf(question)
      const autoLeaves = leaves.filter((leaf) => leaf.manual === undefined)
      const manualSum = leaves.reduce((sum, leaf) => sum + (leaf.manual ?? 0), 0)

      if (leaves.length === 0) {
        return { question, index, leaves, autoLeaves, manualSum, fixed: true, score: question.manualScore ?? 0 }
      }
      if (autoLeaves.length === 0) {
        if (question.manualScore !== undefined && question.manualScore !== manualSum) {
          out.adjustments.push({
            kind: 'question',
            id: question.id,
            from: question.manualScore,
            to: manualSum,
          })
        }
        return { question, index, leaves, autoLeaves, manualSum, fixed: true, score: manualSum }
      }
      if (question.manualScore !== undefined) {
        return { question, index, leaves, autoLeaves, manualSum, fixed: true, score: question.manualScore }
      }
      return { question, index, leaves, autoLeaves, manualSum, fixed: false, score: 0 }
    })

    const autoQuestions = infos.filter((info) => !info.fixed)
    let sectionScore: number

    if (section.questions.length === 0) {
      sectionScore = section.score
    } else if (autoQuestions.length === 0) {
      sectionScore = infos.reduce((sum, info) => sum + info.score, 0)
      if (section.score !== sectionScore) {
        out.adjustments.push({ kind: 'section', id: section.id, from: section.score, to: sectionScore })
      }
    } else {
      sectionScore = section.score
      const fixedSum = infos.filter((info) => info.fixed).reduce((sum, info) => sum + info.score, 0)
      const remaining = sectionScore - fixedSum
      if (remaining < 0) {
        out.issues.push({
          path: `sections[${si}]`,
          message: `阶段分 ${sectionScore} 小于已定题目分之和 ${fixedSum}`,
        })
        for (const info of autoQuestions) info.score = 0
      } else {
        const base = Math.floor(remaining / autoQuestions.length)
        const rest = remaining - base * autoQuestions.length
        autoQuestions.forEach((info, index) => {
          info.score = base + (index < rest ? 1 : 0)
        })
      }
    }

    out.sections[section.id] = sectionScore

    for (const info of infos) {
      const { question, leaves, manualSum } = info
      out.questions[question.id] = info.score

      if (leaves.length > 0) {
        const autoLeaves = leaves.filter((leaf) => leaf.manual === undefined)
        if (autoLeaves.length === 0) {
          for (const leaf of leaves) setLeaf(out, leaf, leaf.manual ?? 0)
        } else {
          const remaining = info.score - manualSum
          if (remaining < 0) {
            out.issues.push({
              path: `sections[${si}].questions[${info.index}]`,
              message: `题目分 ${info.score} 小于已定叶子分之和 ${manualSum}`,
            })
            for (const leaf of leaves) setLeaf(out, leaf, leaf.manual ?? 0)
          } else {
            for (const leaf of leaves) {
              if (leaf.manual !== undefined) setLeaf(out, leaf, leaf.manual)
            }
            const base = Math.floor(remaining / autoLeaves.length)
            const rest = remaining - base * autoLeaves.length
            autoLeaves.forEach((leaf, index) => {
              setLeaf(out, leaf, base + (index < rest ? 1 : 0))
            })
          }
        }
      }

      // 编程小问的分 = 用例之和；填空小问的分 = 各空之和（没有子叶子也写 0）
      for (const sub of question.subs) {
        if (sub.spec.kind === 'code') {
          let total = 0
          sub.spec.cases.forEach((_, index) => {
            total += out.cases[`${sub.id}#${index}`] ?? 0
          })
          out.subs[sub.id] = total
          continue
        }
        if (sub.spec.kind === 'blank') {
          let total = 0
          for (let index = 0; index < sub.spec.blanks; index += 1) {
            total += out.blanks[`${sub.id}#b${index}`] ?? 0
          }
          out.subs[sub.id] = total
        }
      }
    }

    out.total += sectionScore
  })

  return out
}
