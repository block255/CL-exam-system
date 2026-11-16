/**
 * 收卷完成判定（`管理端.md` §6.7）。
 *
 * **判据只有时间**：已经 `ended`，且离真正结束（`min(endAt, endedAt)`）满 60 秒。
 *
 * 为什么不再看"还有没有人在考试中"：那条判据会让一台卡在答题页、心跳还在的机器
 * **永远挡住老师回到首页**。谁还没交改成页面列出来 + 按钮确认框点名 —— 由老师知情决定。
 * 顺带一句：判据也从来不是"未交人数 = 0"，缺考的人永远不会交。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RunConfig } from '@hust-exam/shared'
import { collectionOf } from '../src/run.ts'

const END = '2026-11-16T10:20:00.000Z'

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

test('还没结束：不算完成，也不报倒计时', () => {
  const status = collectionOf(runOf({ status: 'running', endedAt: null }), at(0))
  assert.equal(status.done, false)
  assert.equal(status.readyInSec, null)
})

test('刚结束 30 秒：时间条件没到', () => {
  const status = collectionOf(runOf(), at(30))
  assert.equal(status.done, false)
  assert.equal(status.readyInSec, 30)
})

test('结束满 60 秒：完成', () => {
  const status = collectionOf(runOf(), at(60))
  assert.equal(status.done, true)
  assert.equal(status.readyInSec, 0)
})

test('强制提前收卷：从 endedAt 起算，不等原来的 endAt', () => {
  // endAt 还有 1 小时，但老师已经强制收卷了
  const endedAt = '2026-11-16T09:30:00.000Z'
  const status = collectionOf(runOf({ endedAt }), new Date(Date.parse(endedAt) + 60_000))
  assert.equal(status.done, true)
})
