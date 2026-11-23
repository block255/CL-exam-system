/**
 * 底栏人数口径的守卫（界面规格 §3.5）。
 *
 * 改前红：把 `done` 与 worker 的本轮增量相加时，4 人全场重判会显示 `学生 6/4`。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gradingCounts } from '../src/counts.ts'

test('全场重判：已落盘 3 人、worker 也报 3 人 → 3/4，不是 6/4', () => {
  const counts = gradingCounts({ runDone: 3, runTargets: 4, messageGraded: 3, messageTotal: 4 })
  assert.deepEqual(counts, { gradedCount: 3, totalCount: 4, runRemaining: 1 })
})

test('续批：基线 2 人已落盘、本轮又完成 1 人（done 变 3）→ 3/4', () => {
  const counts = gradingCounts({ runDone: 3, runTargets: 4, messageGraded: 1, messageTotal: 4 })
  assert.deepEqual(counts, { gradedCount: 3, totalCount: 4, runRemaining: 1 })
})

test('刚开始一轮：done 还是 0 → 0/4', () => {
  assert.deepEqual(gradingCounts({ runDone: 0, runTargets: 4, messageGraded: 0, messageTotal: 4 }), {
    gradedCount: 0,
    totalCount: 4,
    runRemaining: 4,
  })
})

test('没有进行中的一轮时才用 worker 报的数（兜底）', () => {
  assert.deepEqual(gradingCounts({ runDone: null, runTargets: null, messageGraded: 2, messageTotal: 5 }), {
    gradedCount: 2,
    totalCount: 5,
    runRemaining: 3,
  })
})

test('分子永不大于分母', () => {
  const counts = gradingCounts({ runDone: 4, runTargets: 4, messageGraded: 9, messageTotal: 4 })
  assert.equal(counts.gradedCount <= counts.totalCount, true)
})
