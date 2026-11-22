import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pickChoice, reconcileChoice } from '../src/index.ts'

// ── 点选 ────────────────────────────────────────────────

test('单选：点第二个选项后只剩第二个（radio 语义，不能累积）', () => {
  assert.deepEqual(pickChoice([0], 1, false), [1])
})

test('单选：点已经选中的那个，不变（也不会被取消）', () => {
  assert.deepEqual(pickChoice([1], 1, false), [1])
})

test('单选：从空开始点任意一项', () => {
  assert.deepEqual(pickChoice([], 3, false), [3])
})

test('多选：点新项是追加，点已选项是取消', () => {
  assert.deepEqual(pickChoice([0], 2, true), [0, 2])
  assert.deepEqual(pickChoice([0, 2], 0, true), [2])
})

// ── 选项增删后的下标 ────────────────────────────────────

test('删选项：它后面的正确答案下标要顺延（A B C D 选中 C，删 A → 变 B）', () => {
  assert.deepEqual(reconcileChoice([2], 3, 0), [1])
})

test('删选项：被删掉的那一项如果本来是正确答案，要去掉', () => {
  assert.deepEqual(reconcileChoice([1, 3], 3, 1), [2])
})

test('删选项：删最后一项，正确答案不受影响', () => {
  assert.deepEqual(reconcileChoice([0], 3, 3), [0])
})

test('只加选项 / 改名：下标不动，只挡越界', () => {
  assert.deepEqual(reconcileChoice([1], 4), [1])
  assert.deepEqual(reconcileChoice([1, 5], 4), [1])
})
