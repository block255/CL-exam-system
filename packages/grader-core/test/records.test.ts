import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { StudentResult } from '@hust-exam/shared'
import { exportBlockers, mergeRegraded } from '../src/records.ts'

function student(overrides: Partial<StudentResult> = {}): StudentResult {
  return {
    studentId: 'S1',
    name: '学生一',
    status: 'graded',
    autoTotal: 6,
    total: 6,
    gradedAt: '2026-11-23T10:00:00+08:00',
    subs: [
      {
        subId: 'q1-1',
        questionId: 'q1',
        kind: 'choice',
        max: 4,
        autoScore: 4,
        score: 4,
        verdict: 'correct',
      },
      {
        subId: 'q2-1',
        questionId: 'q2',
        kind: 'code',
        max: 2,
        autoScore: 2,
        score: 2,
        verdict: 'correct',
      },
    ],
    ...overrides,
  }
}

test('mergeRegraded：没有旧结果时原样返回新结果', () => {
  const fresh = student()
  assert.equal(mergeRegraded(undefined, fresh), fresh)
})

test('mergeRegraded：保留老师改过的小问分，机器分/判定用新值', () => {
  const old = student({
    subs: [
      { subId: 'q1-1', questionId: 'q1', kind: 'choice', max: 4, autoScore: 4, score: 3.5, verdict: 'correct' },
      { subId: 'q2-1', questionId: 'q2', kind: 'code', max: 2, autoScore: 2, score: 2, verdict: 'correct' },
    ],
    edits: [{ target: 'q1-1', from: 4, to: 3.5, at: '2026-11-23T09:00:00+08:00' }],
    manualTotal: 20,
    total: 20,
  })
  const fresh = student({
    subs: [
      { subId: 'q1-1', questionId: 'q1', kind: 'choice', max: 4, autoScore: 0, score: 0, verdict: 'wrong' },
      { subId: 'q2-1', questionId: 'q2', kind: 'code', max: 2, autoScore: 1, score: 1, verdict: 'partial' },
    ],
  })
  const merged = mergeRegraded(old, fresh)
  const q1 = merged.subs.find((sub) => sub.subId === 'q1-1')
  const q2 = merged.subs.find((sub) => sub.subId === 'q2-1')
  assert.equal(q1?.autoScore, 0)
  assert.equal(q1?.verdict, 'wrong')
  assert.equal(q1?.score, 3.5, '老师改过的分要保留')
  assert.equal(q2?.score, 1, '没改过的用新机器分')
  assert.equal(merged.total, 4.5, '总分按合并后的子级求和')
  assert.equal(merged.manualTotal, undefined, '手动总分清除')
  assert.equal(merged.edits?.length, 1, '留痕保留')
})

test('mergeRegraded：保留的分按新满分夹住', () => {
  const old = student({
    subs: [{ subId: 'q1-1', questionId: 'q1', kind: 'choice', max: 10, autoScore: 8, score: 10, verdict: 'correct' }],
    edits: [{ target: 'q1-1', from: 8, to: 10, at: '2026-11-23T09:00:00+08:00' }],
  })
  const fresh = student({
    subs: [{ subId: 'q1-1', questionId: 'q1', kind: 'choice', max: 5, autoScore: 0, score: 0, verdict: 'wrong' }],
  })
  assert.equal(mergeRegraded(old, fresh).subs[0]?.score, 5)
})

test('mergeRegraded：旧记录没有 edits 但分数被改过，也按改过处理', () => {
  const old = student({
    subs: [{ subId: 'q1-1', questionId: 'q1', kind: 'choice', max: 4, autoScore: 4, score: 2, verdict: 'correct' }],
  })
  const fresh = student({
    subs: [{ subId: 'q1-1', questionId: 'q1', kind: 'choice', max: 4, autoScore: 0, score: 0, verdict: 'wrong' }],
  })
  assert.equal(mergeRegraded(old, fresh).subs[0]?.score, 2)
})

test('exportBlockers：全满足时为空', () => {
  assert.deepEqual(
    exportBlockers({ paired: true, phase: 'done', studentCount: 4, gradedCount: 4, pendingCount: 0, dirty: false }),
    [],
  )
})

test('exportBlockers：未配对 / 判题中 / 有 pending / 未保存各一条', () => {
  const blockers = exportBlockers({
    paired: false,
    phase: 'grading',
    studentCount: 4,
    gradedCount: 1,
    pendingCount: 3,
    dirty: true,
  })
  assert.equal(blockers.length, 4)
  assert.match(blockers[0] ?? '', /还没有配对/)
  assert.match(blockers[1] ?? '', /判题还没结束/)
  assert.match(blockers[2] ?? '', /还有 3 人/)
  assert.match(blockers[3] ?? '', /还没保存/)
})

test('exportBlockers：停止后仍有 pending 时只拦 pending', () => {
  const blockers = exportBlockers({
    paired: true,
    phase: 'cancelled',
    studentCount: 4,
    gradedCount: 2,
    pendingCount: 2,
    dirty: false,
  })
  assert.deepEqual(blockers, ['还有 2 人没判完'])
})

test('exportBlockers：缺考/出错不拦导出', () => {
  assert.deepEqual(
    exportBlockers({ paired: true, phase: 'done', studentCount: 4, gradedCount: 3, pendingCount: 0, dirty: false }),
    [],
  )
})
