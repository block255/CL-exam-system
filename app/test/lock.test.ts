/**
 * 全屏锁定的阶段判定（`app/src/session/lock.ts`）。
 *
 * 每条测试钉的是规格 `notes/design/客户端/全屏锁定.md` §2 里的一行：
 * 锁定必须从**进入登录页**开始、到**回首页或考试结束**为止。
 * 少一屏会有一种"退不出去"或"白锁住"的故障，所以七屏逐个点名。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shouldLock } from '../src/session/lock.ts'
import type { Phase } from '../src/session/useSession.ts'

test('锁：登录页（锁定从这一刻开始）', () => {
  assert.equal(shouldLock('login'), true)
})

test('锁：待考页', () => {
  assert.equal(shouldLock('waiting'), true)
})

test('锁：考试中', () => {
  assert.equal(shouldLock('inExam'), true)
})

test('锁：交卷中（屏幕锁定但不清屏）', () => {
  assert.equal(shouldLock('submitting'), true)
})

test('不锁：首页 —— 连不上服务端时学生要能关窗去叫老师', () => {
  assert.equal(shouldLock('home'), false)
})

test('不锁：交卷成功页 —— 学生自己关程序', () => {
  assert.equal(shouldLock('submitted'), false)
})

test('不锁：结束页 —— 学生自己关程序', () => {
  assert.equal(shouldLock('ended'), false)
})

test('七个阶段全覆盖：只有四屏锁', () => {
  const all: Phase[] = ['home', 'login', 'waiting', 'inExam', 'submitting', 'submitted', 'ended']
  assert.deepEqual(
    all.filter((phase) => shouldLock(phase)),
    ['login', 'waiting', 'inExam', 'submitting'],
  )
})
