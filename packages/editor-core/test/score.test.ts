import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addCase,
  addQuestion,
  addSub,
  computeScores,
  newDraft,
  setBlankScore,
  setCaseScore,
  setQuestionScore,
  setSectionScore,
  updateSub,
  type PaperDraft,
} from '../src/index.ts'

function draftWithQuestions(count: number, sectionId = 'part-a'): PaperDraft {
  let draft = newDraft({ title: 'T' })
  for (let i = 0; i < count; i += 1) {
    draft = addQuestion(draft, sectionId)
    const section = draft.sections.find((item) => item.id === sectionId)
    const qid = section?.questions.at(-1)?.id
    if (qid !== undefined) draft = addSub(draft, qid, 'choice')
  }
  return draft
}

function codeQuestion(cases: number, questionScore: number): { draft: PaperDraft; subId: string } {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'code')
  for (let i = 1; i < cases; i += 1) draft = addCase(draft, 'q1-1')
  draft = setQuestionScore(draft, 'q1', questionScore)
  return { draft, subId: 'q1-1' }
}

test('两道自动题：40 分均分 20/20，卷总分 100', () => {
  const scores = computeScores(draftWithQuestions(2))
  assert.deepEqual(scores.questions, { q1: 20, q2: 20 })
  assert.equal(scores.sections['part-a'], 40)
  assert.equal(scores.sections['part-b'], 60)
  assert.equal(scores.total, 100)
  assert.deepEqual(scores.adjustments, [])
  assert.deepEqual(scores.issues, [])
})

test('除不尽：40 / 3 → 14、13、13（余数补前几项）', () => {
  const scores = computeScores(draftWithQuestions(3))
  assert.deepEqual(scores.questions, { q1: 14, q2: 13, q3: 13 })
  assert.equal(scores.sections['part-a'], 40)
})

test('手动题踢出平均：40 分，一道手动 20 → 另一道 20', () => {
  let draft = draftWithQuestions(2)
  draft = setQuestionScore(draft, 'q1', 20)
  const scores = computeScores(draft)
  assert.deepEqual(scores.questions, { q1: 20, q2: 20 })
  assert.equal(scores.sections['part-a'], 40)
})

test('全手动：父级跟随子级之和（阶段 40 → 30），带提示', () => {
  let draft = draftWithQuestions(2)
  draft = setQuestionScore(draft, 'q1', 10)
  draft = setQuestionScore(draft, 'q2', 20)
  const scores = computeScores(draft)
  assert.deepEqual(scores.questions, { q1: 10, q2: 20 })
  assert.equal(scores.sections['part-a'], 30)
  assert.equal(scores.total, 90)
  assert.deepEqual(scores.adjustments, [{ kind: 'section', id: 'part-a', from: 40, to: 30 }])
})

test('编程题：20 分 / 4 条用例 → 每条 5，编程小问 20', () => {
  const { draft, subId } = codeQuestion(4, 20)
  const scores = computeScores(draft)
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => scores.cases[`${subId}#${i}`]),
    [5, 5, 5, 5],
  )
  assert.equal(scores.subs[subId], 20)
  assert.equal(scores.questions['q1'], 20)
})

test('前菜小问与用例同级：1 个选择 + 4 条用例 = 5 个叶子，各 4 分', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'choice')
  draft = addSub(draft, 'q1', 'code')
  for (let i = 1; i < 4; i += 1) draft = addCase(draft, 'q1-2')
  draft = setQuestionScore(draft, 'q1', 20)

  const scores = computeScores(draft)
  assert.equal(scores.subs['q1-1'], 4)
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => scores.cases[`q1-2#${i}`]),
    [4, 4, 4, 4],
  )
  assert.equal(scores.subs['q1-2'], 16)
  assert.equal(scores.questions['q1'], 20)
})

test('单条用例手动 8：其余 3 条分 12 → 各 4', () => {
  const { draft: base, subId } = codeQuestion(4, 20)
  const draft = setCaseScore(base, subId, 0, 8)
  const scores = computeScores(draft)
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => scores.cases[`${subId}#${i}`]),
    [8, 4, 4, 4],
  )
  assert.equal(scores.subs[subId], 20)
})

test('0 分合法：题目 2 分 / 3 条用例 → 1、1、0', () => {
  const { draft, subId } = codeQuestion(3, 2)
  const scores = computeScores(draft)
  assert.deepEqual(
    [0, 1, 2].map((i) => scores.cases[`${subId}#${i}`]),
    [1, 1, 0],
  )
  assert.equal(scores.subs[subId], 2)
  assert.deepEqual(scores.issues, [])
})

test('手动叶子之和超过题目分：报 issue，不静默', () => {
  const { draft: base, subId } = codeQuestion(4, 20)
  let draft = setCaseScore(base, subId, 0, 15)
  draft = setCaseScore(draft, subId, 1, 10)
  const scores = computeScores(draft)
  assert.equal(scores.issues.length, 1)
  assert.match(scores.issues[0]?.message ?? '', /小于已定叶子分之和/)
})

test('全部叶子手动：题目分跟随叶子之和（20 → 6），带提示', () => {
  const { draft: base, subId } = codeQuestion(2, 20)
  let draft = setCaseScore(base, subId, 0, 3)
  draft = setCaseScore(draft, subId, 1, 3)
  const scores = computeScores(draft)
  assert.equal(scores.questions['q1'], 6)
  assert.equal(scores.subs[subId], 6)
  assert.deepEqual(scores.adjustments, [
    { kind: 'question', id: 'q1', from: 20, to: 6 },
    { kind: 'section', id: 'part-a', from: 40, to: 6 },
  ])
})

test('改阶段分：自动题重新均分', () => {
  let draft = draftWithQuestions(2)
  draft = setSectionScore(draft, 'part-a', 30)
  const scores = computeScores(draft)
  assert.deepEqual(scores.questions, { q1: 15, q2: 15 })
  assert.equal(scores.sections['part-a'], 30)
  assert.equal(scores.total, 90)
})

// ── 填空题：每个空是一片叶子 ─────────────────────────────

function blankQuestion(blanks: number, questionScore: number): { draft: PaperDraft; subId: string } {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'blank')
  draft = updateSub(draft, 'q1-1', (sub) => ({
    ...sub,
    spec: { kind: 'blank', blanks },
    key: { kind: 'blank', blanks: Array.from({ length: blanks }, (_, i) => ({ answer: `a${i}` })) },
  }))
  draft = setQuestionScore(draft, 'q1', questionScore)
  return { draft, subId: 'q1-1' }
}

test('填空：3 空 / 题目 30 → 每空 10，小问分 = 30', () => {
  const { draft, subId } = blankQuestion(3, 30)
  const scores = computeScores(draft)
  assert.deepEqual([0, 1, 2].map((i) => scores.blanks[`${subId}#b${i}`]), [10, 10, 10])
  assert.equal(scores.subs[subId], 30)
  assert.equal(scores.questions['q1'], 30)
})

test('填空：除不尽按余数补前几项（20 / 3 → 7、7、6）', () => {
  const { draft, subId } = blankQuestion(3, 20)
  const scores = computeScores(draft)
  assert.deepEqual([0, 1, 2].map((i) => scores.blanks[`${subId}#b${i}`]), [7, 7, 6])
  assert.equal(scores.subs[subId], 20)
})

test('填空：单空手写 8 → 其余两空分 12（6/6），小问仍是 20', () => {
  const base = blankQuestion(3, 20)
  const draft = setBlankScore(base.draft, base.subId, 0, 8)
  const scores = computeScores(draft)
  assert.deepEqual([0, 1, 2].map((i) => scores.blanks[`${base.subId}#b${i}`]), [8, 6, 6])
  assert.equal(scores.subs[base.subId], 20)
})

test('填空：全部空手写 → 题目分跟随空之和，带提示', () => {
  const base = blankQuestion(2, 20)
  let draft = setBlankScore(base.draft, base.subId, 0, 3)
  draft = setBlankScore(draft, base.subId, 1, 4)
  const scores = computeScores(draft)
  assert.equal(scores.subs[base.subId], 7)
  assert.equal(scores.questions['q1'], 7)
  assert.deepEqual(scores.adjustments, [
    { kind: 'question', id: 'q1', from: 20, to: 7 },
    { kind: 'section', id: 'part-a', from: 40, to: 7 },
  ])
})

test('填空与用例同级：一道编程题带一个 2 空的填空前菜 + 2 条用例 → 4 片叶子', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'blank')
  draft = updateSub(draft, 'q1-1', (sub) => ({
    ...sub,
    spec: { kind: 'blank', blanks: 2 },
    key: { kind: 'blank', blanks: [{ answer: 'x' }, { answer: 'y' }] },
  }))
  draft = addSub(draft, 'q1', 'code')
  draft = addCase(draft, 'q1-2')
  draft = setQuestionScore(draft, 'q1', 20)

  const scores = computeScores(draft)
  assert.deepEqual([0, 1].map((i) => scores.blanks[`q1-1#b${i}`]), [5, 5])
  assert.equal(scores.subs['q1-1'], 10)
  assert.deepEqual([0, 1].map((i) => scores.cases[`q1-2#${i}`]), [5, 5])
  assert.equal(scores.subs['q1-2'], 10)
})
