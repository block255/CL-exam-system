/**
 * 作答进度（`packages/exam-ui/src/answers.ts` 的 `isQuestionAnswered`）。
 *
 * 守的是 2026-11-22 考试手测发现的 bug：卷子开了 `policy.drawer` 时，非编程题会被导出一条
 * `submit: false` 的草稿抽屉；旧实现遍历全部小问，抽屉永远没被碰过 →
 * 选择题/填空题填了也永远不亮"已答"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SubQuestion } from '@hust-exam/shared'
import { isQuestionAnswered, type AnswerView } from '../../packages/exam-ui/src/answers.ts'

const choice: SubQuestion = {
  id: 'q1-1',
  score: 4,
  answer: { kind: 'choice', multiple: false, options: ['a', 'b'] },
}

const drawer: SubQuestion = {
  id: 'q1-d',
  score: 0,
  submit: false,
  answer: { kind: 'code', language: 'c', entryFile: 'main.c', files: [{ path: 'main.c', content: '' }] },
}

test('已答判定：草稿抽屉（submit:false）不算作答项', () => {
  const subs = [choice, drawer]
  assert.equal(isQuestionAnswered(subs, {}), false)

  const answers: AnswerView = { choices: { 'q1-1': [1] } }
  assert.equal(isQuestionAnswered(subs, answers), true)
})

test('已答判定：没有作答项的题不算已答', () => {
  assert.equal(isQuestionAnswered([], {}), false)
})
