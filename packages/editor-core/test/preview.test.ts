import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addQuestionOfType,
  setQuestionScore,
  toQuestion,
  updateQuestion,
  updateSub,
} from '../src/index.ts'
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

test('预览：选择题带评分规则（只显示）', () => {
  let draft = validDraft()
  draft = updateSub(draft, 'q1-1', (sub) => {
    if (sub.key?.kind !== 'choice') return sub
    return { ...sub, key: { ...sub.key, scoring: 'partial' } }
  })

  const sub = toQuestion(draft, 'q1')?.subs[0]
  assert.equal(sub?.answer.kind, 'choice')
  if (sub?.answer.kind === 'choice') assert.equal(sub.answer.scoring, 'partial')
})

test('预览：题号不存在返回 null', () => {
  assert.equal(toQuestion(validDraft(), 'q9'), null)
})

test('预览：展示用例带 no-crash 标记', () => {
  let draft = validDraft()
  draft = updateSub(draft, 'q2-1', (sub) => {
    if (sub.spec.kind !== 'code') return sub
    return {
      ...sub,
      spec: {
        ...sub.spec,
        cases: sub.spec.cases.map((item, index) =>
          index === 0 ? { ...item, expectedStdout: undefined, expect: 'no-crash' as const } : item,
        ),
      },
    }
  })

  const sub = toQuestion(draft, 'q2')?.subs[0]
  assert.equal(sub?.answer.kind, 'code')
  if (sub?.answer.kind === 'code') {
    assert.equal(sub.answer.presets?.[0]?.expect, 'no-crash')
    assert.equal(sub.answer.presets?.[0]?.expectedStdout, '')
  }
})

test('预览：填空带每空分（学生视角要显示每空几分）', () => {
  let draft = addQuestionOfType(validDraft(), 'part-a', 'blank')
  draft = updateQuestion(draft, 'q3', (question) => ({ ...question, content: [{ kind: 'text', md: '填三个空' }] }))
  draft = updateSub(draft, 'q3-1', (sub) => ({
    ...sub,
    spec: { kind: 'blank', blanks: 3 },
    key: { kind: 'blank', blanks: [{ answer: '甲' }, { answer: '乙' }, { answer: '丙', score: 4 }] },
  }))
  draft = setQuestionScore(draft, 'q3', 10)

  const question = toQuestion(draft, 'q3')
  assert.equal(question?.score, 10)
  const sub = question?.subs[0]
  assert.equal(sub?.score, 10)
  assert.equal(sub?.answer.kind, 'blank')
  if (sub?.answer.kind === 'blank') {
    assert.deepEqual(sub.answer.blankScores, [3, 3, 4])
  }
})
