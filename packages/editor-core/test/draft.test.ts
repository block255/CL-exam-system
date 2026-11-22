import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addCase,
  addQuestion,
  addSection,
  addSub,
  moveQuestion,
  newDraft,
  nextQuestionId,
  removeCase,
  removeQuestion,
  removeSection,
} from '../src/index.ts'

test('新建卷：两段 40/60、默认策略、语言 C、examId 自动生成', () => {
  const draft = newDraft({ now: new Date(2026, 4, 8, 15, 20, 0) })
  assert.equal(draft.meta.examId, 'exam-20260508-152000')
  assert.equal(draft.meta.defaultLanguage, 'c')
  assert.equal(draft.meta.durationMin, 120)
  assert.deepEqual(
    draft.sections.map((section) => [section.id, section.title, section.access, section.score]),
    [
      ['part-a', '一、选择与填空', 'open', 40],
      ['part-b', '二、编程题', 'gate', 60],
    ],
  )
  assert.equal(draft.policy.compile, true)
  assert.equal(draft.policy.run, true)
  assert.equal(draft.policy.test, true)
  assert.equal(draft.policy.debug, true)
  assert.equal(draft.policy.hint, false)
  assert.equal(draft.policy.completion, false)
  assert.equal(draft.policy.drawer, false)
  assert.equal(draft.policy.gate, true)
  assert.equal(draft.policy.diagnostics, 'all')
  assert.equal(draft.policy.diff, 'verdict')
  assert.deepEqual(draft.policy.languages, ['c'])
})

test('语言记忆：传 python 就建 python 卷，编程小问入口是 main.py', () => {
  let draft = newDraft({ language: 'python' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'code')
  assert.equal(draft.meta.defaultLanguage, 'python')
  assert.deepEqual(draft.policy.languages, ['python'])
  const sub = draft.sections[0]?.questions[0]?.subs[0]
  assert.equal(sub?.spec.kind, 'code')
  if (sub?.spec.kind === 'code') {
    assert.equal(sub.spec.language, 'python')
    assert.equal(sub.spec.entryFile, 'main.py')
    assert.equal(sub.spec.files[0]?.path, 'main.py')
    assert.equal(sub.spec.files[0]?.content, '')
  }
})

test('题目 id：只增不改；删了也不复用', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addQuestion(draft, 'part-a')
  assert.deepEqual(draft.sections[0]?.questions.map((q) => q.id), ['q1', 'q2'])
  assert.equal(nextQuestionId(draft), 'q3')

  draft = removeQuestion(draft, 'q1')
  assert.deepEqual(draft.sections[0]?.questions.map((q) => q.id), ['q2'])
  assert.equal(nextQuestionId(draft), 'q3')

  draft = addQuestion(draft, 'part-a')
  assert.deepEqual(draft.sections[0]?.questions.map((q) => q.id), ['q2', 'q3'])
})

test('重排题目不改 id', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addQuestion(draft, 'part-a')
  draft = moveQuestion(draft, 'q2', -1)
  assert.deepEqual(draft.sections[0]?.questions.map((q) => q.id), ['q2', 'q1'])
})

test('小问 id 按题目内最大序号 + 1', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'choice')
  draft = addSub(draft, 'q1', 'blank')
  draft = addSub(draft, 'q1', 'code')
  assert.deepEqual(draft.sections[0]?.questions[0]?.subs.map((s) => s.id), ['q1-1', 'q1-2', 'q1-3'])
})

test('用例：默认名「用例 N」，删了之后补最小空号', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'code')
  draft = addCase(draft, 'q1-1')
  draft = addCase(draft, 'q1-1')
  const code = draft.sections[0]?.questions[0]?.subs[0]
  assert.equal(code?.spec.kind, 'code')
  if (code?.spec.kind === 'code') {
    assert.deepEqual(code.spec.cases.map((c) => c.name), ['用例 1', '用例 2', '用例 3'])
  }
  draft = removeCase(draft, 'q1-1', 0)
  draft = addCase(draft, 'q1-1')
  const after = draft.sections[0]?.questions[0]?.subs[0]
  if (after?.spec.kind === 'code') {
    assert.deepEqual(after.spec.cases.map((c) => c.name), ['用例 2', '用例 3', '用例 1'])
  }
})

test('区段 id：part-a / part-b / part-c，删掉后不复用空位', () => {
  let draft = newDraft({ title: 'T' })
  draft = addSection(draft)
  assert.equal(draft.sections[2]?.id, 'part-c')
  draft = removeSection(draft, 'part-a')
  draft = addSection(draft)
  assert.equal(draft.sections[2]?.id, 'part-d')
})
