/**
 * 交卷包里的版本标记（**release 侧**）。
 *
 * `edition` 是编译期常量（vite 的 `define` 注入）。测试里在 import **之前**把
 * `__EDITION__` 塞到 globalThis 上，模拟构建。`node --test` 一个文件一个子进程，
 * 所以这里设 `release` 不会影响 `submission-debug.test.ts` 里的 `debug`。
 *
 * 守的是 ADR-041 的一半：**没传留痕就不许出现 `debugOverride` 字段**——
 * 这个字段存在本身就等于"这份卷的策略不可当环境证据"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_POLICY, type Paper } from '@hust-exam/shared'
import type { ExamState } from '../src/state/exam.ts'

;(globalThis as Record<string, unknown>).__EDITION__ = 'release'

const paper: Paper = {
  schema: 2,
  contract: 'paper',
  examId: 'e1',
  title: 't',
  durationMin: 60,
  policy: {},
  sections: [],
}

/**
 * 空作答状态。
 *
 * 不用 `createInitialState(paper)`：那个模块依赖 `@hust-exam/exam-ui`（含 `.tsx`），
 * `node --test` 的 TS 剥离加载不了 `.tsx`。这里只需要 `buildSubmission` 会读的三个表。
 */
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

test('release 版：edition 写 release，且没有 debugOverride 字段', async () => {
  const { buildSubmission } = await import('../src/submission/build.ts')

  const built = await buildSubmission({
    paper,
    paperSha256: 'sha-test',
    studentId: 'U202315001',
    name: '张三',
    state: emptyState,
    startedAt: '2026-11-19T09:00:00+08:00',
    reason: 'manual',
    policy: DEFAULT_POLICY,
  })

  assert.equal(built.pkg.edition, 'release')
  assert.equal('debugOverride' in built.pkg, false, '没传就一个字都不许写')
})
