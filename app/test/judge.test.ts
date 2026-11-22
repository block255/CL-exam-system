/**
 * 可见用例的判定（`app/src/engine/judge.ts`）。
 *
 * 规则（2026-11-22）：
 *  - stdout：输出匹配就过，退出码不影响；
 *  - no-crash：只要不是崩溃/没跑完就过，输出与退出码都不看。
 * 两种判定都不过：超时 / 内存超限 / 被停 / 输出超限 / 崩溃码。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { judgeCase, type Outcome } from '../src/engine/judge.ts'

function outcome(patch: Partial<Outcome> = {}): Outcome {
  return {
    buildOk: true,
    stdout: '',
    stderr: '',
    exitCode: 0,
    stopReason: 'exit',
    durationMs: 1,
    ...patch,
  }
}

test('stdout：输出匹配就过——退出码 1 不影响', () => {
  assert.equal(judgeCase('3\n', outcome({ stdout: '3\n', exitCode: 1 })).status, 'pass')
})

test('stdout：输出匹配就过——return -1 也不影响', () => {
  assert.equal(judgeCase('7\n', outcome({ stdout: '7\n', exitCode: -1 })).status, 'pass')
})

test('stdout：输出不匹配 → diff', () => {
  const verdict = judgeCase('3\n', outcome({ stdout: '4\n' }))
  assert.equal(verdict.status, 'diff')
  assert.ok(verdict.diff !== undefined)
})

test('stdout：崩溃不过（哪怕输出恰好一样）', () => {
  const verdict = judgeCase('3\n', outcome({ stdout: '3\n', exitCode: -1073741819 }))
  assert.equal(verdict.status, 'crash')
})

test('stdout：超时 / 内存 / 输出超限不过', () => {
  assert.equal(judgeCase('', outcome({ stopReason: 'timeout' })).status, 'timeout')
  assert.equal(judgeCase('', outcome({ stopReason: 'mem' })).status, 'crash')
  assert.equal(judgeCase('', outcome({ stopReason: 'truncated' })).status, 'crash')
})

test('no-crash：非零退出码也过，不看输出', () => {
  assert.equal(judgeCase('', outcome({ stdout: '随便什么', exitCode: 3 }), 'no-crash').status, 'pass')
})

test('no-crash：崩溃 / 超时照旧不过', () => {
  assert.equal(judgeCase('', outcome({ exitCode: 0xc0000005 }), 'no-crash').status, 'crash')
  assert.equal(judgeCase('', outcome({ stopReason: 'timeout' }), 'no-crash').status, 'timeout')
})
