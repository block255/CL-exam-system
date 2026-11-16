/**
 * 心跳的按阶段表（`app/src/session/heartbeat.ts`）。
 *
 * 这张表是"哪个阶段发心跳、带什么标记"的规格；以后加阶段先改这里。
 * 第一条测试就是防"每加一个阶段只补一个 `||`"那种补丁式修改。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HEARTBEAT, heartbeatPlanOf, phaseOnEnded } from '../src/session/heartbeat.ts'
import type { Phase } from '../src/session/useSession.ts'

const ALL: readonly Phase[] = ['home', 'login', 'waiting', 'inExam', 'submitting', 'submitted', 'ended']

test('每个阶段都有明确策略（不能漏一个阶段）', () => {
  for (const phase of ALL) {
    assert.ok(phase in HEARTBEAT, `阶段 ${phase} 没有心跳策略`)
  }
})

test('交卷期间必须发心跳，而且带 submitting 标记', () => {
  const plan = heartbeatPlanOf('submitting')
  assert.notEqual(plan.everyMs, null, '交卷期间不发心跳 → 服务端 30 秒后判离线、监考页看不到"交卷中"')
  assert.equal(plan.submitting, true)
  assert.equal(plan.entered, true, '交卷时人还在考试里，报位置要报 entered')
})

test('待考期与考试期照常发心跳', () => {
  assert.notEqual(heartbeatPlanOf('waiting').everyMs, null)
  assert.equal(heartbeatPlanOf('waiting').entered, false)
  assert.notEqual(heartbeatPlanOf('inExam').everyMs, null)
  assert.equal(heartbeatPlanOf('inExam').entered, true)
})

test('终局与未登录不发心跳（没 token，或页面不再上报位置）', () => {
  for (const phase of ['home', 'login', 'submitted', 'ended'] as const) {
    assert.equal(heartbeatPlanOf(phase).everyMs, null, `阶段 ${phase} 不该发心跳`)
  }
})

test('只有交卷阶段带 submitting 标记', () => {
  for (const phase of ALL) {
    if (phase === 'submitting') continue
    assert.equal(heartbeatPlanOf(phase).submitting, false, `阶段 ${phase} 不该报 submitting`)
  }
})

/**
 * 场次结束时心跳该怎么处理。踩过：写成"不是 inExam 就跳结束页"，
 * 于是**正在交卷的人被甩到「本场考试已结束」**，而卷子还在传。
 */
test('待考期听到"已结束"：跳结束页', () => {
  assert.equal(phaseOnEnded('waiting'), 'ended')
})

test('考试中听到"已结束"：不跳，交给"立刻交卷"那条路', () => {
  assert.equal(phaseOnEnded('inExam'), null)
})

test('交卷中听到"已结束"：绝不跳结束页（收尾归交卷流程）', () => {
  assert.equal(phaseOnEnded('submitting'), null)
})
