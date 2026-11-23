import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exportBlockers } from '../src/records.ts'

const ok = {
  paired: true,
  phase: 'done' as const,
  studentCount: 4,
  pendingCount: 0,
  unresolvedErrorCount: 0,
  runRemaining: 0,
  dirty: false,
}

test('exportBlockers：全满足时为空', () => {
  assert.deepEqual(exportBlockers(ok), [])
})

test('exportBlockers：未配对 / 判题中 / 本轮没跑完 / 交卷损坏 / 未保存', () => {
  const blockers = exportBlockers({
    paired: false,
    phase: 'grading',
    studentCount: 4,
    pendingCount: 3,
    unresolvedErrorCount: 1,
    runRemaining: 2,
    dirty: true,
  })
  assert.equal(blockers.length, 5)
  assert.match(blockers[0] ?? '', /还没有配对/)
  assert.match(blockers[1] ?? '', /判题还没结束/)
  assert.match(blockers[2] ?? '', /本轮还有 2 人/)
  assert.match(blockers[3] ?? '', /1 个交卷损坏/)
  assert.match(blockers[4] ?? '', /还没保存/)
})

test('exportBlockers：暂停时只列本轮剩余，不重复列 pending', () => {
  assert.deepEqual(
    exportBlockers({ ...ok, phase: 'paused', pendingCount: 2, runRemaining: 2 }),
    ['本轮还有 2 人没批改完'],
  )
})

test('exportBlockers：没有进行中的一轮时按 pending 拦', () => {
  assert.deepEqual(exportBlockers({ ...ok, phase: 'paused', pendingCount: 2 }), ['还有 2 人没判完'])
})

test('exportBlockers：环境异常拦住', () => {
  assert.deepEqual(exportBlockers({ ...ok, phase: 'error' }), ['判题环境异常，先处理'])
})

test('exportBlockers：交卷损坏拦住；人工处理后放行', () => {
  assert.deepEqual(exportBlockers({ ...ok, unresolvedErrorCount: 2 }), ['还有 2 个交卷损坏未处理'])
  // 缺考与已处理的损坏都不在 unresolvedErrorCount 里，不拦。
  assert.deepEqual(exportBlockers({ ...ok, unresolvedErrorCount: 0 }), [])
})

test('exportBlockers：空批次拦住', () => {
  assert.deepEqual(exportBlockers({ ...ok, studentCount: 0 }), ['这一批没有学生'])
})
