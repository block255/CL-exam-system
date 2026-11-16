/**
 * 场次状态机的**守卫矩阵**。
 *
 * 规格是 `notes/design/服务端/管理端界面.md` §6「状态 × 元素可用性」那张表：
 *
 * ```
 * 元素        idle   ready   running   ended
 * 强制开始     —      ✅       —        —
 * 撤销发布     —      ✅       —        —
 * 强制收卷     —      —        ✅       —
 * ```
 *
 * 这三个守卫最初都写成 `ready || running`（照一个模板抄的），于是
 * `running` 时还能"强制开始"（把 `startAt` 改成此刻，时间轴当场错乱）、
 * `running` 时还能"撤销发布"（吊销全部 token，学生被踢下线）、
 * `ready` 时还能"强制收卷"（把没开考的场次标成 ended）。
 *
 * 界面不给入口只是第一道闸，接口必须自己也挡住。这份测试就是那张表本身。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RunConfig, RunStatus } from '@hust-exam/shared'
import { canForceStart, canForceSubmit, canUnpublish } from '../src/run.ts'

const ALL: readonly RunStatus[] = ['idle', 'ready', 'running', 'ended']

/** 其余字段与判定无关，填一份合法的就行 */
function runOf(status: RunStatus): RunConfig {
  return {
    examId: 'dev-exam',
    status,
    startAt: '2026-11-16T10:00:00.000Z',
    endAt: '2026-11-16T10:20:00.000Z',
    paperFile: 'dev-exam-paper.json',
    rosterFile: 'students.json',
    publishedAt: status === 'idle' ? null : '2026-11-16T09:50:00.000Z',
    startedAt: null,
    endedAt: null,
  }
}

const MATRIX: ReadonlyArray<{
  name: string
  can: (run: RunConfig) => boolean
  allowed: readonly RunStatus[]
}> = [
  { name: '强制开始考试', can: canForceStart, allowed: ['ready'] },
  { name: '撤销发布', can: canUnpublish, allowed: ['ready'] },
  { name: '强制收卷', can: canForceSubmit, allowed: ['running'] },
]

for (const row of MATRIX) {
  test(`${row.name}：只在这些状态可用`, () => {
    for (const status of ALL) {
      const expected = row.allowed.includes(status)
      assert.equal(row.can(runOf(status)), expected, `${row.name} 在 ${status} 这一态的判定`)
    }
  })
}
