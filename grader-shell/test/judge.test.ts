import assert from 'node:assert/strict'
import { test } from 'node:test'
import { judgeCase, preview } from '../src/judge.ts'

test('stdout：输出对上就算过，退出码不参与', () => {
  const pass = judgeCase('3', { stdout: '3\n', stderr: '', exitCode: 1, stopReason: 'exit', durationMs: 10 })
  assert.equal(pass.verdict, 'pass')

  const fail = judgeCase('3', { stdout: '4\n', stderr: '', exitCode: 0, stopReason: 'exit', durationMs: 10 })
  assert.equal(fail.verdict, 'fail')
})

test('no-crash：不看输出与退出码，崩溃/超时/内存/被停才不过', () => {
  const pass = judgeCase('', { stdout: 'whatever', stderr: '', exitCode: 3, stopReason: 'exit', durationMs: 8 }, 'no-crash')
  assert.equal(pass.verdict, 'pass')

  const crash = judgeCase('', { stdout: '', stderr: '', exitCode: -1073741819, stopReason: 'exit', durationMs: 8 }, 'no-crash')
  assert.equal(crash.verdict, 'crash')
  assert.match(crash.label ?? '', /崩溃/)

  const timeout = judgeCase('', { stdout: '', stderr: '', exitCode: null, stopReason: 'timeout', durationMs: 1000 }, 'no-crash')
  assert.equal(timeout.verdict, 'timeout')

  const mem = judgeCase('', { stdout: '', stderr: '', exitCode: null, stopReason: 'mem', durationMs: 1000 }, 'stdout')
  assert.equal(mem.verdict, 'mem')

  const killed = judgeCase('', { stdout: '', stderr: '', exitCode: null, stopReason: 'killed', durationMs: 1000 }, 'stdout')
  assert.equal(killed.verdict, 'killed')
})

test('判题器自身起不了进程 = error，不算学生崩溃', () => {
  const result = judgeCase('3', { stdout: '', stderr: '', exitCode: null, stopReason: 'exit', durationMs: 0, error: '起不了进程' })
  assert.equal(result.verdict, 'error')
  assert.match(result.label ?? '', /起不了进程/)
})

test('输出预览只留前后各 200 字符', () => {
  const long = `${'a'.repeat(300)}${'b'.repeat(300)}`
  const result = preview(long)
  assert.equal(result.length, 401)
  assert.match(result, /…/)
  assert.equal(preview('短输出'), '短输出')
})
