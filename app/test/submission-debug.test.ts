/**
 * 交卷包里的版本标记（**debug 侧**，ADR-041）。
 *
 * 与 `submission-edition.test.ts` 成对：那边验 release 不写留痕，这边验 debug 写、
 * 而且**只在真用过时才写**。两件事必须同时成立，否则"没有 debugOverride 的卷就是
 * 真实环境"这条判据不成立。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_POLICY, type Paper } from '@hust-exam/shared'
import type { ExamState } from '../src/state/exam.ts'

;(globalThis as Record<string, unknown>).__EDITION__ = 'debug'

const paper: Paper = {
  schema: 2,
  contract: 'paper',
  examId: 'e1',
  title: 't',
  durationMin: 60,
  policy: {},
  sections: [],
}

/** 空作答状态（不用 `createInitialState`：它依赖带 `.tsx` 的 exam-ui） */
const emptyState: ExamState = {
  paper,
  currentQuestionId: '',
  choiceAnswers: {},
  blankAnswers: {},
  codeFiles: {},
  activeFile: {},
  codeTouched: {},
  marks: {},
  savedAt: null,
}

const base = {
  paper,
  paperSha256: 'sha-test',
  studentId: 'U202315001',
  name: '张三',
  state: emptyState,
  startedAt: '2026-11-19T09:00:00+08:00',
  reason: 'manual' as const,
  policy: DEFAULT_POLICY,
}

test('debug 版：edition 写 debug；没动过就是没有 debugOverride', async () => {
  const { buildSubmission } = await import('../src/submission/build.ts')

  const built = await buildSubmission(base)
  assert.equal(built.pkg.edition, 'debug')
  assert.equal('debugOverride' in built.pkg, false, '打开了面板但没改过，就不算用过')
})

test('debug 版：真改过就写进包，两个标志互相独立', async () => {
  const { buildSubmission } = await import('../src/submission/build.ts')

  const unlockedOnly = await buildSubmission({ ...base, debugOverride: { policy: false, unlocked: true } })
  assert.deepEqual(unlockedOnly.pkg.debugOverride, { policy: false, unlocked: true }, '只退了锁定也要留痕')
})
