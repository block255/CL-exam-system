/**
 * 连接感知的判据（`app/src/session/connectivity.ts`）。
 *
 * 这张表就是"哪个阶段断了多久回首页"的规格；以后改阈值先改这里。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DROP_AFTER_MS, shouldDropToHome } from '../src/session/connectivity.ts'
import type { Phase } from '../src/session/useSession.ts'

const ALL: readonly Phase[] = ['home', 'login', 'waiting', 'inExam', 'submitting', 'submitted', 'ended']

test('每个阶段都有明确策略（不能漏一个阶段）', () => {
  for (const phase of ALL) {
    assert.ok(phase in DROP_AFTER_MS, `阶段 ${phase} 没有策略`)
  }
})

test('登录页 / 待考页：5 秒', () => {
  assert.equal(shouldDropToHome('login', 4_999), false)
  assert.equal(shouldDropToHome('login', 5_000), true)
  assert.equal(shouldDropToHome('waiting', 4_999), false)
  assert.equal(shouldDropToHome('waiting', 5_000), true)
})

test('考试页：30 秒（答案每 2 秒落盘，把人留在断网页面才是害他）', () => {
  assert.equal(shouldDropToHome('inExam', 29_999), false)
  assert.equal(shouldDropToHome('inExam', 30_000), true)
})

test('成功页 / 结束页：10 秒（同一台机器要留给下一班）', () => {
  for (const phase of ['submitted', 'ended'] as const) {
    assert.equal(shouldDropToHome(phase, 9_999), false)
    assert.equal(shouldDropToHome(phase, 10_000), true)
  }
})

test('首页与交卷中：不因为连不上而跳页', () => {
  assert.equal(shouldDropToHome('home', 10 * 60_000), false)
  assert.equal(shouldDropToHome('submitting', 10 * 60_000), false)
})
