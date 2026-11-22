import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addCase,
  addQuestion,
  addSub,
  allocate,
  allLeavesManual,
  allQuestionsManual,
  computeScores,
  newDraft,
  rescaleChildren,
  setBlankScore,
  setCaseScore,
  setQuestionScore,
  updateSub,
  type PaperDraft,
} from '../src/index.ts'

function twoChoices(): PaperDraft {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'choice')
  draft = updateSub(draft, 'q1-1', (sub) => ({
    ...sub,
    spec: { kind: 'choice', multiple: false, options: ['1', '2'] },
    key: { kind: 'choice', correct: [0] },
  }))
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q2', 'choice')
  draft = updateSub(draft, 'q2-1', (sub) => ({
    ...sub,
    spec: { kind: 'choice', multiple: false, options: ['1', '2'] },
    key: { kind: 'choice', correct: [0] },
  }))
  return draft
}

test('allocate：按比例分、和恰好等于总数、余数给小数大的', () => {
  assert.deepEqual(allocate(30, [10, 8, 6, 6]), [10, 8, 6, 6])
  assert.deepEqual(allocate(20, [10, 8, 6, 6]), [7, 5, 4, 4])
  assert.deepEqual(allocate(20, [1, 1, 1]), [7, 7, 6])
  assert.deepEqual(allocate(10, [1, 1, 1, 1]), [3, 3, 2, 2])
  assert.deepEqual(allocate(0, [5, 5]), [0, 0])
})

test('allocate：权重全 0 → 退化成均分', () => {
  assert.deepEqual(allocate(10, [0, 0, 0]), [4, 3, 3])
  assert.deepEqual(allocate(9, []), [])
})

test('全手动判定：阶段看题目，题目看叶子', () => {
  let draft = twoChoices()
  assert.equal(allQuestionsManual(draft, 'part-a'), false)
  draft = setQuestionScore(draft, 'q1', 10)
  draft = setQuestionScore(draft, 'q2', 10)
  assert.equal(allQuestionsManual(draft, 'part-a'), true)

  let code = newDraft({ title: 'T' })
  code = addQuestion(code, 'part-a')
  code = addSub(code, 'q1', 'code')
  code = addCase(code, 'q1-1')
  assert.equal(allLeavesManual(code, 'q1'), false)
  code = setCaseScore(code, 'q1-1', 0, 3)
  code = setCaseScore(code, 'q1-1', 1, 3)
  assert.equal(allLeavesManual(code, 'q1'), true)
})

test('rescaleChildren（阶段）：全手写 20/20 → 阶段改 30 → 15/15，阶段分跟着变', () => {
  let draft = twoChoices()
  draft = setQuestionScore(draft, 'q1', 20)
  draft = setQuestionScore(draft, 'q2', 20)
  draft = rescaleChildren(draft, { kind: 'section', id: 'part-a' }, 30)
  const scores = computeScores(draft)
  assert.deepEqual(scores.questions, { q1: 15, q2: 15 })
  assert.equal(scores.sections['part-a'], 30)
  assert.equal(draft.sections[0]?.score, 30)
})

test('rescaleChildren（题目）：3 条用例 5/5/5 → 题目 20 → 7/7/6（比例摊）', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'code')
  draft = addCase(draft, 'q1-1')
  draft = addCase(draft, 'q1-1')
  draft = setCaseScore(draft, 'q1-1', 0, 5)
  draft = setCaseScore(draft, 'q1-1', 1, 5)
  draft = setCaseScore(draft, 'q1-1', 2, 5)
  assert.equal(allLeavesManual(draft, 'q1'), true)

  draft = rescaleChildren(draft, { kind: 'question', id: 'q1' }, 20)
  const scores = computeScores(draft)
  assert.deepEqual([0, 1, 2].map((i) => scores.cases[`q1-1#${i}`]), [7, 7, 6])
  assert.equal(scores.questions['q1'], 20)
})

test('rescaleChildren（填空）：按各空原比例重算，并写回每空分', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'blank')
  draft = updateSub(draft, 'q1-1', (sub) => ({
    ...sub,
    spec: { kind: 'blank', blanks: 2 },
    key: { kind: 'blank', blanks: [{ answer: 'x', score: 6 }, { answer: 'y', score: 4 }] },
  }))
  draft = setQuestionScore(draft, 'q1', 10)
  draft = rescaleChildren(draft, { kind: 'question', id: 'q1' }, 20)
  const scores = computeScores(draft)
  assert.deepEqual([0, 1].map((i) => scores.blanks[`q1-1#b${i}`]), [12, 8])
  assert.equal(scores.subs['q1-1'], 20)
})

test('rescaleChildren：子级全 0 分时退化成均分', () => {
  let draft = twoChoices()
  draft = setQuestionScore(draft, 'q1', 0)
  draft = setQuestionScore(draft, 'q2', 0)
  draft = rescaleChildren(draft, { kind: 'section', id: 'part-a' }, 10)
  const scores = computeScores(draft)
  assert.deepEqual(scores.questions, { q1: 5, q2: 5 })
})

test('rescaleChildren：负数夹到 0', () => {
  let draft = twoChoices()
  draft = rescaleChildren(draft, { kind: 'section', id: 'part-a' }, -5)
  assert.equal(draft.sections[0]?.score, 0)
  assert.deepEqual(
    draft.sections[0]?.questions.map((question) => question.manualScore),
    [0, 0],
  )
})

test('setBlankScore：undefined = 恢复自动', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'blank')
  draft = setBlankScore(draft, 'q1-1', 0, 7)
  let key = draft.sections[0]?.questions[0]?.subs[0]?.key
  assert.equal(key?.kind === 'blank' ? key.blanks[0]?.score : undefined, 7)
  draft = setBlankScore(draft, 'q1-1', 0, undefined)
  key = draft.sections[0]?.questions[0]?.subs[0]?.key
  assert.equal(key?.kind === 'blank' ? key.blanks[0]?.score : 1, undefined)
})
