import type { PaperDraft } from '@hust-exam/editor-core'

/** 全卷显示序号（跨区段连续）：q3 在 part-b 里也显示成「第 3 题」。 */
export function questionNumber(draft: PaperDraft, id: string): number {
  let n = 0
  for (const section of draft.sections) {
    for (const question of section.questions) {
      n += 1
      if (question.id === id) return n
    }
  }
  return 0
}
