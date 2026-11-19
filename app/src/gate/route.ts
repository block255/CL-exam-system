/**
 * 门控路由：**目标题该不该被拦住、该去哪个 gate 页**。
 *
 * 纯函数，不碰状态也不碰界面——`Workbench` 在切题那一个点上调用它。
 * 规则（[`契约/试卷格式.md`](../../../notes/design/契约/试卷格式.md) §4.1）：
 * 目标题所在区段之前，有尚未通过的 `access: "gate"` 段 → 路由到**最靠前**的那一个。
 */
import type { Paper, Section } from '@hust-exam/shared'

export interface GateStop {
  section: Section
  /** 区段在卷面上的序号（0 起） */
  index: number
}

/** 题目在哪个区段 */
export function sectionOfQuestion(paper: Paper, questionId: string): GateStop | null {
  for (let index = 0; index < paper.sections.length; index++) {
    const section = paper.sections[index]
    if (section === undefined) continue
    if (section.questions.some((question) => question.id === questionId)) return { section, index }
  }
  return null
}

/**
 * 目标题前面**最靠前的未通过 gate**；没有就返回 null（可以直接跳）。
 *
 * 注意是 `<=` 目标区段：**想进 gate 段本身也要先过这道门**——
 * 反之（只查 `<`）会让"直接点 gate 段里的题"绕过 gate 页。
 *
 * `passed` 是已经通过的门控段 id 清单——它只增不减，落盘在 `progress.json`。
 */
export function pendingGate(
  paper: Paper,
  questionId: string,
  passed: readonly string[],
): GateStop | null {
  const target = sectionOfQuestion(paper, questionId)
  if (target === null) return null

  for (let index = 0; index <= target.index; index++) {
    const section = paper.sections[index]
    if (section === undefined) continue
    if (section.access !== 'gate') continue
    if (passed.includes(section.id)) continue
    return { section, index }
  }
  return null
}

/** 通过某个门控段时，要锁住的是**它前面所有区段**的 id */
export function sectionsLockedBy(paper: Paper, sectionId: string): string[] {
  const at = paper.sections.findIndex((section) => section.id === sectionId)
  if (at <= 0) return []
  return paper.sections.slice(0, at).map((section) => section.id)
}

/** 这一题是否落在锁定区段里（已锁 + `policy.gate` 生效才算，调用方先判 gate 开关） */
export function isLockedQuestion(
  paper: Paper,
  questionId: string,
  locked: readonly string[],
): boolean {
  if (locked.length === 0) return false
  const target = sectionOfQuestion(paper, questionId)
  return target !== null && locked.includes(target.section.id)
}

/** 该段的第一题（通过门控后落在这里） */
export function firstQuestionOf(section: Section): string | null {
  return section.questions[0]?.id ?? null
}
