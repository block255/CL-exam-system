/**
 * 预览适配：`PaperDraft` 的某道题 → `exam-ui` 认识的 `Question`。
 *
 * 预览用空答案 + `readOnly`，所以这里只造题面侧；编程题的初始文件在右栏
 * 由编辑器另画（exam-ui 的 `QuestionView` 不带编辑器）。
 */
import type { CaseExpect, CodeAnswer, PresetCase, Question, SourceFile, SubQuestion } from '@hust-exam/shared'
import { computeScores } from './score.ts'
import type { DraftFile, PaperDraft } from './types.ts'

function toSourceFile(file: DraftFile): SourceFile {
  return file.role === 'readonly'
    ? { path: file.path, content: file.content, role: 'readonly' }
    : { path: file.path, content: file.content }
}

function presetsOf(
  cases: Array<{ name: string; stdin: string; expectedStdout?: string; visible: boolean; expect?: CaseExpect }>,
): PresetCase[] {
  return cases
    .filter((item) => item.visible)
    .map((item) => ({
      name: item.name,
      stdin: item.stdin,
      expectedStdout: item.expect === 'no-crash' ? '' : (item.expectedStdout ?? ''),
      ...(item.expect === 'no-crash' ? { expect: 'no-crash' as const } : {}),
    }))
}

export function toQuestion(draft: PaperDraft, questionId: string): Question | null {
  const scores = computeScores(draft)

  for (const section of draft.sections) {
    for (const question of section.questions) {
      if (question.id !== questionId) continue

      const realCode = question.subs.some((sub) => sub.spec.kind === 'code')
      const subs: SubQuestion[] = question.subs.map((sub) => {
        const base = {
          id: sub.id,
          score: scores.subs[sub.id] ?? 0,
          ...(sub.prompt !== undefined ? { prompt: sub.prompt } : {}),
        }
        if (sub.spec.kind === 'choice') {
          const scoring = sub.key?.kind === 'choice' ? sub.key.scoring : undefined
          return { ...base, answer: { ...sub.spec, ...(scoring !== undefined ? { scoring } : {}) } }
        }
        if (sub.spec.kind === 'blank') {
          // 每空分跟着预览走：学生视角要能看到"每空几分"（只显示，判分在答案里）
          const blankScores = Array.from(
            { length: sub.spec.blanks },
            (_, index) => scores.blanks[`${sub.id}#b${index}`] ?? 0,
          )
          const scoring = sub.key?.kind === 'blank' ? sub.key.scoring : undefined
          return {
            ...base,
            answer: { ...sub.spec, ...(scoring !== undefined ? { scoring } : {}), blankScores },
          }
        }
        const presets = presetsOf(sub.spec.cases)
        const answer: CodeAnswer = {
          kind: 'code',
          language: sub.spec.language,
          entryFile: sub.spec.entryFile,
          ...(sub.spec.compileArgs !== undefined ? { compileArgs: sub.spec.compileArgs } : {}),
          ...(sub.spec.timeLimitMs !== undefined ? { timeLimitMs: sub.spec.timeLimitMs } : {}),
          files: sub.spec.files.map(toSourceFile),
          ...(presets.length > 0 ? { presets } : {}),
          ...(sub.spec.scoring !== undefined ? { scoring: sub.spec.scoring } : {}),
        }
        return { ...base, answer }
      })

      return {
        id: question.id,
        ...(question.title !== undefined ? { title: question.title } : {}),
        score: scores.questions[question.id] ?? 0,
        editor: realCode ? 'on' : 'off',
        content: question.content,
        subs,
      }
    }
  }

  return null
}
