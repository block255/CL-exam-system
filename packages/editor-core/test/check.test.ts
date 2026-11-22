import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  checkDraft,
  moveSection,
  newDraft,
  setSectionScore,
  setSubScore,
  updateSub,
} from '../src/index.ts'
import { validDraft } from './helpers.ts'

test('check：合法卷没有问题', () => {
  assert.deepEqual(checkDraft(validDraft()), [])
})

test('check：空标题、区段没题都会列出来', () => {
  const issues = checkDraft(newDraft({ title: '' }))
  assert.ok(issues.some((issue) => issue.path === 'meta.title'))
  assert.ok(issues.some((issue) => issue.path === 'sections[0].questions'))
  assert.ok(issues.some((issue) => issue.path === 'sections[1].questions'))
})

test('check：第一个区段不能是门控段', () => {
  const draft = moveSection(validDraft(), 'part-b', -1)
  const issues = checkDraft(draft)
  assert.ok(issues.some((issue) => issue.path === 'sections[0].access'))
})

test('check：阶段分不能是负数', () => {
  const draft = setSectionScore(validDraft(), 'part-a', -1)
  const issues = checkDraft(draft)
  assert.ok(issues.some((issue) => issue.path === 'sections[0].score'))
})

test('check：选择题至少 2 个选项、正确答案至少 1 个', () => {
  let draft = validDraft()
  draft = updateSub(draft, 'q1-1', (sub) => ({
    ...sub,
    spec: { kind: 'choice', multiple: false, options: ['1'] },
    key: { kind: 'choice', correct: [] },
  }))
  const issues = checkDraft(draft)
  assert.ok(issues.some((issue) => issue.path === 'sections[0].questions[0].subs[0].spec.options'))
  assert.ok(issues.some((issue) => issue.path === 'sections[0].questions[0].subs[0].key.correct'))
})

test('check：用例的期望输出不能是 undefined', () => {
  let draft = validDraft()
  draft = updateSub(draft, 'q2-1', (sub) => {
    if (sub.spec.kind !== 'code') return sub
    return {
      ...sub,
      spec: {
        ...sub.spec,
        cases: sub.spec.cases.map((item, index) => (index === 0 ? { ...item, expectedStdout: undefined } : item)),
      },
    }
  })
  const issues = checkDraft(draft)
  assert.ok(issues.some((issue) => issue.path === 'sections[1].questions[0].subs[0].spec.cases[0]'))
})

test('check：编程小问不能设手动分（分数由用例决定）', () => {
  const draft = setSubScore(validDraft(), 'q2-1', 5)
  const issues = checkDraft(draft)
  assert.ok(issues.some((issue) => issue.path === 'sections[1].questions[0].subs[0].manualScore'))
})
