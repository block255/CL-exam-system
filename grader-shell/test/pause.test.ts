/**
 * 暂停兜底的守卫：暂停后 5 秒内点「继续」，旧定时器不能杀新 worker。
 *
 * 改前红（2026-11-24 实测）：48 人跑到 12 人时暂停、立刻继续，旧定时器
 * 把新 worker 杀掉，界面卡在 paused、inFlight 4 人不再前进。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPauseFallback } from '../src/pause.ts'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

test('暂停后起了新 worker：旧兜底到点也不杀新 worker', async () => {
  let current: object | null = { id: 'old' }
  let fired = 0
  const guard = createPauseFallback(() => current, 20)
  guard.arm(current, () => {
    fired += 1
  })
  current = { id: 'new' }
  await sleep(50)
  assert.equal(fired, 0)
})

test('同一个 worker 一直没退出：兜底正常触发', async () => {
  const current = { id: 'old' }
  let fired = 0
  const guard = createPauseFallback(() => current, 20)
  guard.arm(current, () => {
    fired += 1
  })
  await sleep(50)
  assert.equal(fired, 1)
})

test('worker 正常退出后 clear：兜底不再触发', async () => {
  const current = { id: 'old' }
  let fired = 0
  const guard = createPauseFallback(() => current, 20)
  guard.arm(current, () => {
    fired += 1
  })
  guard.clear()
  await sleep(50)
  assert.equal(fired, 0)
})
