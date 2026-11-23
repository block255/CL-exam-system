import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BlankKey, ChoiceKey, CodeKey } from '@hust-exam/shared'
import {
  allocateBlankScores,
  computeAutoTotal,
  computeTotal,
  round2,
  scoreBlank,
  scoreChoice,
  scoreCode,
} from '../src/index.ts'

const choice = (over: Partial<ChoiceKey> = {}): ChoiceKey => ({
  kind: 'choice',
  questionId: 'q1',
  max: 10,
  correct: [0, 2],
  ...over,
})

const blank = (over: Partial<BlankKey> = {}): BlankKey => ({
  kind: 'blank',
  questionId: 'q2',
  max: 10,
  blanks: [{ answer: 'a' }, { answer: 'b' }, { answer: 'c' }],
  ...over,
})

const code = (over: Partial<CodeKey> = {}): CodeKey => ({
  kind: 'code',
  questionId: 'q3',
  max: 10,
  language: 'c',
  entryFile: 'main.c',
  cases: [
    { name: 'h1', stdin: '', expectedStdout: '', score: 5 },
    { name: 'h2', stdin: '', expectedStdout: '', score: 5 },
  ],
  ...over,
})

test('round2：四舍五入到两位', () => {
  assert.equal(round2(3.333), 3.33)
  assert.equal(round2(3.335), 3.34)
  assert.equal(round2(10), 10)
})

test('选择题 strict：集合相等才给满分', () => {
  assert.deepEqual(scoreChoice(choice(), [2, 0]), { score: 10, verdict: 'correct' })
  assert.deepEqual(scoreChoice(choice(), [0]), { score: 0, verdict: 'wrong' })
  assert.deepEqual(scoreChoice(choice(), []), { score: 0, verdict: 'unanswered' })
})

test('选择题 partial：漏选按比例、错选 0', () => {
  const key = choice({ scoring: 'partial' })
  assert.deepEqual(scoreChoice(key, [0]), { score: 5, verdict: 'partial' })
  assert.deepEqual(scoreChoice(key, [1]), { score: 0, verdict: 'wrong' })
  assert.deepEqual(scoreChoice(key, [2, 0]), { score: 10, verdict: 'correct' })
})

test('填空：缺省分按剩余均分，Σ 等于 max', () => {
  const key = blank()
  const scores = allocateBlankScores(key)
  assert.equal(scores.length, 3)
  assert.equal(round2(scores.reduce((sum, item) => sum + item, 0)), 10)
})

test('填空 partial：对几空给几空；全空是 unanswered', () => {
  const partial = scoreBlank(blank(), ['a', 'x', ''])
  assert.equal(partial.verdict, 'partial')
  assert.equal(partial.score, 3.34)
  assert.equal(partial.slots.filter((slot) => slot.ok).length, 1)

  const full = scoreBlank(blank(), ['a', 'b', 'c'])
  assert.equal(full.verdict, 'correct')
  assert.equal(full.score, 10)

  const empty = scoreBlank(blank(), ['', '', ''])
  assert.equal(empty.verdict, 'unanswered')
  assert.equal(empty.score, 0)
})

test('填空 strict：一空错就 0', () => {
  const result = scoreBlank(blank({ scoring: 'strict' }), ['a', 'b', 'x'])
  assert.deepEqual({ score: result.score, verdict: result.verdict }, { score: 0, verdict: 'wrong' })
})

test('编程 partial：通过用例的分数相加', () => {
  const cases = [
    { name: 'h1', verdict: 'pass' as const, score: 5, max: 5 },
    { name: 'h2', verdict: 'fail' as const, score: 5, max: 5 },
  ]
  assert.deepEqual(scoreCode(code(), cases, true), { score: 5, verdict: 'partial' })
  assert.deepEqual(scoreCode(code(), cases.map((item) => ({ ...item, verdict: 'pass' as const })), true), {
    score: 10,
    verdict: 'correct',
  })
})

test('编程 strict：必须全过；编译失败是 compile-error', () => {
  const cases = [
    { name: 'h1', verdict: 'pass' as const, score: 5, max: 5 },
    { name: 'h2', verdict: 'timeout' as const, score: 5, max: 5 },
  ]
  const key = code({ scoring: 'strict' })
  assert.deepEqual(scoreCode(key, cases, true), { score: 0, verdict: 'wrong' })
  assert.deepEqual(scoreCode(key, cases, false), { score: 0, verdict: 'compile-error' })
})

test('总分：两位小数相加；有手动总分取 max', () => {
  const subs = [{ score: 5 }, { score: 3.33 }]
  assert.equal(computeTotal(subs), 8.33)
  assert.equal(computeTotal(subs, 9), 9)
  assert.equal(computeTotal(subs, 7), 8.33)
  assert.equal(computeAutoTotal([{ autoScore: 5 }, { autoScore: 3.33 }]), 8.33)
})
