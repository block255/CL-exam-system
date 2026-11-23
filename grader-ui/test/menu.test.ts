import assert from 'node:assert/strict'
import { test } from 'node:test'
import { studentMenuAvailability } from '../src/menu.ts'

test('本轮没跑完：两项都灰（含暂停 / 环境异常）', () => {
  for (const phase of ['grading', 'pausing', 'paused', 'error'] as const) {
    const actions = studentMenuAvailability(phase, 'graded')
    assert.equal(actions.regrade.enabled, false)
    assert.equal(actions.manualTotal.enabled, false)
    assert.match(actions.regrade.reason ?? '', /本轮还没跑完/)
  }
})

test('已批完：已判可重判、可改总分', () => {
  const actions = studentMenuAvailability('done', 'graded')
  assert.equal(actions.regrade.enabled, true)
  assert.equal(actions.manualTotal.enabled, true)
})

test('缺考：重判灰、手动改总分可', () => {
  const actions = studentMenuAvailability('done', 'missing')
  assert.equal(actions.regrade.enabled, false)
  assert.match(actions.regrade.reason ?? '', /缺考/)
  assert.equal(actions.manualTotal.enabled, true)
})

test('交卷损坏：重判灰、手动改总分可', () => {
  const actions = studentMenuAvailability('done', 'error')
  assert.equal(actions.regrade.enabled, false)
  assert.match(actions.regrade.reason ?? '', /交卷损坏/)
  assert.equal(actions.manualTotal.enabled, true)
})

test('待判：两项都灰', () => {
  const actions = studentMenuAvailability('idle', 'pending')
  assert.equal(actions.regrade.enabled, false)
  assert.equal(actions.manualTotal.enabled, false)
})
