import assert from 'node:assert/strict'
import { test } from 'node:test'
import { toQuestion } from '../src/index.ts'
import { validDraft } from './helpers.ts'

test('预览：选择题题面与空答案', () => {
  const question = toQuestion(validDraft(), 'q1')
  assert.ok(question)
  assert.equal(question?.editor, 'off')
  assert.equal(question?.score, 4)
  const sub = question?.subs[0]
  assert.equal(sub?.answer.kind, 'choice')
  if (sub?.answer.kind === 'choice') {
    assert.deepEqual(sub.answer.options, ['1', '2'])
  }
})

test('预览：编程题带初始文件与「展示用例」，不带不展示的用例', () => {
  const question = toQuestion(validDraft(), 'q2')
  assert.ok(question)
  assert.equal(question?.editor, 'on')
  assert.equal(question?.score, 20)
  const sub = question?.subs[0]
  assert.equal(sub?.answer.kind, 'code')
  if (sub?.answer.kind === 'code') {
    assert.equal(sub.answer.files.length, 2)
    assert.equal(sub.answer.files[1]?.role, 'readonly')
    assert.deepEqual(sub.answer.presets?.map((item) => item.name), ['样例 1'])
    assert.equal(sub.answer.presets?.[0]?.expectedStdout, '3\n')
  }
})

test('预览：题号不存在返回 null', () => {
  assert.equal(toQuestion(validDraft(), 'q9'), null)
})
