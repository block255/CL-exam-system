/**
 * 子进程收尾的两条底线：
 *  1. 宽限期过了要**强杀**（不然挂住的 clangd / debugpy 永远不退）；
 *  2. 返回时 `exit` 事件必须已经触发（不然上层删目录会撞 EBUSY）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { stopChild } from '../src/child-stop.ts'

test('stopChild：宽限期过了要强杀，并且等到它真的结束', async () => {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
    stdio: 'ignore',
    windowsHide: true,
  })
  let exitEvent = false
  child.once('exit', () => {
    exitEvent = true
  })
  try {
    const exited = await stopChild(child, { graceMs: 100, waitMs: 5000 })
    assert.equal(exited, true, '应该强杀并等到它结束')
    assert.equal(exitEvent, true, '返回时 exit 事件必须已经触发')
  } finally {
    child.kill()
  }
})

test('stopChild：自己退的进程不用杀，直接 true', async () => {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 100)'], {
    stdio: 'ignore',
    windowsHide: true,
  })
  try {
    assert.equal(await stopChild(child, { graceMs: 3000, waitMs: 1000 }), true)
  } finally {
    child.kill()
  }
})
