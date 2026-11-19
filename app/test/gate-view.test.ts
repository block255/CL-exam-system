/**
 * 门控视图（`app/src/gate/view.ts`）。
 *
 * 第一条测试钉的是真机踩到的 bug：从 gate 页点**前面没锁的题**，题号没变，
 * 于是 gate 页一直挂在屏幕上，学生回不去。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { navigate, type GateView } from '../src/gate/view.ts'
import type { Paper } from '@hust-exam/shared'

const question = (id: string) => ({ id, editor: 'on' as const, content: [], subs: [] })

const PAPER = {
  schema: 2,
  contract: 'paper',
  examId: 'e1',
  title: 't',
  durationMin: 120,
  sections: [
    { id: 'part-a', title: '一、选择与填空', access: 'open', questions: [question('q1'), question('q2')] },
    { id: 'part-b', title: '二、编程题', access: 'gate', questions: [question('q3')] },
  ],
} as unknown as Paper

const at = (questionId: string, gate: GateView['gate'] = null): GateView => ({ questionId, gate })

test('点被挡住的题：gate 页顶上来，当前题不动', () => {
  const next = navigate(at('q1'), PAPER, 'q3', [], true)
  assert.equal(next.gate?.section.id, 'part-b')
  assert.equal(next.questionId, 'q1')
})

test('点回原来那道没锁的题：gate 页必须收掉（题号没变也要收）', () => {
  // 学生从 q1 点 q3 → 被路由；再点 q1：题号还是 q1，但页面必须回到题目
  const routed = navigate(at('q1'), PAPER, 'q3', [], true)
  const back = navigate(routed, PAPER, 'q1', [], true)
  assert.equal(back.gate, null, 'gate 页必须收起，否则就卡在那儿了')
  assert.equal(back.questionId, 'q1')
})

test('点另一道没锁的题：gate 页收掉并切过去', () => {
  const routed = navigate(at('q1'), PAPER, 'q3', [], true)
  const next = navigate(routed, PAPER, 'q2', [], true)
  assert.equal(next.gate, null)
  assert.equal(next.questionId, 'q2')
})

test('门控关掉（policy.gate:false）：什么都不拦', () => {
  const next = navigate(at('q1'), PAPER, 'q3', [], false)
  assert.equal(next.gate, null)
  assert.equal(next.questionId, 'q3')
})

test('已经通过的 gate：不再拦，直接跳', () => {
  const next = navigate(at('q1'), PAPER, 'q3', ['part-b'], true)
  assert.equal(next.gate, null)
  assert.equal(next.questionId, 'q3')
})
