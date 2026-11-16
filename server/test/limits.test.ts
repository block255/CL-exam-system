/**
 * 收卷并发闸门（`server/src/limits.ts`）。
 *
 * 守三条：同时处理的份数不超过上限、队列满了**立刻拒绝**（不吊连接）、
 * 释放之后队列能继续前进。第三条最容易写错 —— 槽位只在 `release()` 里交接。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createGate, GateFull } from '../src/limits.ts'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

test('同时处理不超过上限，超出的排队而不是一起冲进去', async () => {
  const gate = createGate(3, 100)
  let active = 0
  let peak = 0

  const task = async (): Promise<void> => {
    const release = await gate.acquire()
    try {
      active += 1
      peak = Math.max(peak, active)
      await sleep(10)
      active -= 1
    } finally {
      release()
    }
  }

  await Promise.all(Array.from({ length: 12 }, task))
  assert.equal(peak, 3, '峰值并发必须等于上限')
  assert.deepEqual(gate.stats(), { active: 0, queued: 0, rejected: 0 }, '跑完之后不能漏槽位')
})

test('队列满了：立刻拒绝，并记一次 rejected', async () => {
  const gate = createGate(1, 2)
  const held = await gate.acquire() // 占住唯一槽位
  const a = gate.acquire()
  const b = gate.acquire()
  await assert.rejects(gate.acquire(), GateFull, '第 3 个排队的应该被拒')

  assert.deepEqual(gate.stats(), { active: 1, queued: 2, rejected: 1 })

  held()
  const ra = await a
  ra()
  const rb = await b
  rb()
  assert.deepEqual(gate.stats(), { active: 0, queued: 0, rejected: 1 })
})

test('释放后队列按先来后到前进，不会漏人', async () => {
  const gate = createGate(1, 10)
  const order: number[] = []
  const first = await gate.acquire()

  const waiting = [0, 1, 2, 3].map(async (i) => {
    const release = await gate.acquire()
    order.push(i)
    release()
  })

  first()
  await Promise.all(waiting)
  assert.deepEqual(order, [0, 1, 2, 3])
  assert.deepEqual(gate.stats(), { active: 0, queued: 0, rejected: 0 })
})

test('队满后的拒绝不会占槽位（拒绝了 N 次之后仍然能正常干活）', async () => {
  const gate = createGate(1, 1)
  const held = await gate.acquire()
  const queued = gate.acquire()
  await assert.rejects(gate.acquire(), GateFull)
  held()
  const release = await queued
  release()

  const again = await gate.acquire()
  again()
  assert.deepEqual(gate.stats(), { active: 0, queued: 0, rejected: 1 })
})
