/**
 * 收卷完成判定（`管理端.md` §6.7）。
 *
 * 判据不能是"未交人数 = 0"——缺考的人永远不会交。看的是：已 `ended`、
 * 离真正结束满一个迟到余量、**没有"考试中且在线"的人**。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RunConfig } from '@hust-exam/shared'
import { collectionOf } from '../src/run.ts'

const END = '2026-11-16T10:20:00.000Z'
const GRACE = 60

function runOf(over: Partial<RunConfig> = {}): RunConfig {
  return {
    examId: 'dev-exam',
    status: 'ended',
    startAt: '2026-11-16T10:00:00.000Z',
    endAt: END,
    paperFile: 'dev-exam-paper.json',
    rosterFile: 'students.json',
    publishedAt: '2026-11-16T09:50:00.000Z',
    startedAt: '2026-11-16T10:00:00.000Z',
    endedAt: END,
    ...over,
  }
}

const at = (ms: number): Date => new Date(Date.parse(END) + ms * 1000)
const row = (phase: string, online: boolean): { phase: string; online: boolean } => ({ phase, online })

test('还没结束：不算完成，也不报倒计时', () => {
  const status = collectionOf(runOf({ status: 'running', endedAt: null }), [], at(0), GRACE)
  assert.equal(status.done, false)
  assert.equal(status.readyInSec, null)
})

test('刚结束 30 秒：时间条件没到', () => {
  const status = collectionOf(runOf(), [], at(30), GRACE)
  assert.equal(status.done, false)
  assert.equal(status.readyInSec, 30)
})

test('结束满 60 秒、没人在考试中：完成', () => {
  const status = collectionOf(runOf(), [row('submitted', false)], at(60), GRACE)
  assert.equal(status.done, true)
  assert.equal(status.onlineInExam, 0)
})

test('有人还在考试中且在线：不算完成（哪怕时间到了）', () => {
  const status = collectionOf(runOf(), [row('in-exam', true)], at(600), GRACE)
  assert.equal(status.done, false)
  assert.equal(status.onlineInExam, 1)
})

test('考试中但已离线（关机/断网）：不挡完成', () => {
  const status = collectionOf(runOf(), [row('in-exam', false)], at(60), GRACE)
  assert.equal(status.done, true)
})

test('强制提前收卷：从 endedAt 起算，不等原来的 endAt', () => {
  // endAt 还有 1 小时，但老师已经强制收卷了
  const endedAt = '2026-11-16T09:30:00.000Z'
  const status = collectionOf(runOf({ endedAt }), [], new Date(Date.parse(endedAt) + 60_000), GRACE)
  assert.equal(status.done, true)
})
