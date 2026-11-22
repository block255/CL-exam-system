/**
 * 作答进度（`packages/exam-ui/src/answers.ts` 的 `isQuestionAnswered`）与
 * 进题默认文件（`packages/exam-ui/src/files.ts` 的 `initialFilePath`）。
 *
 * 守住 2026-11-22 考试手测发现的两个 bug：
 *  1. 卷子开了 `policy.drawer` 时，非编程题会被导出一条 `submit: false` 的草稿抽屉；
 *     旧实现遍历全部小问，抽屉永远没被碰过 → 选择题/填空题填了也永远不亮"已答"。
 *  2. 题目把只读入口（main.c）排在 `files[0]`，进题默认落在只读文件上，
 *     学生要点一下才能到要写的 util.c。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SourceFile, SubQuestion } from '@hust-exam/shared'
import { isQuestionAnswered, type AnswerView } from '../../packages/exam-ui/src/answers.ts'
import { initialFilePath } from '../../packages/exam-ui/src/files.ts'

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

const readonlyMain: SourceFile = { path: 'main.c', content: 'int main(void) { return 0; }', role: 'readonly' }
const editableUtil: SourceFile = { path: 'util.c', content: '' }

test('默认文件：题目把只读入口排第一时，落在第一个可编辑文件', () => {
  assert.equal(initialFilePath([readonlyMain, editableUtil]), 'util.c')
})

test('默认文件：全只读（纯阅读题）退回第一个文件', () => {
  assert.equal(initialFilePath([readonlyMain, { path: 'util.h', content: '', role: 'readonly' }]), 'main.c')
})

test('默认文件：没有文件时没有默认', () => {
  assert.equal(initialFilePath([]), undefined)
})
