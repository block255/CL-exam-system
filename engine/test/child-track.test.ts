/**
 * 引擎退出时，不在容器里的子进程（clangd / debugpy）必须被一起带走。
 *
 * 这里只测机制本身：登记 → 退出钩子调用的那个同步强杀 → 进程真的没了。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { killTrackedChildren, trackChild, trackedCount } from '../src/child-track.ts'
import { waitExit } from '../src/child-stop.ts'

test('引擎退出：登记过的子进程被一起带走', async () => {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
    stdio: 'ignore',
    windowsHide: true,
  })
  trackChild(child)
  assert.equal(trackedCount(), 1, '登记之后应该在名单里')

  killTrackedChildren()

  assert.equal(await waitExit(child, 5000), true, '应该被强杀')
  assert.equal(trackedCount(), 0, '名单要清空')
})

test('已经退出的子进程不会留在名单里', async () => {
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore', windowsHide: true })
  trackChild(child)
  assert.equal(await waitExit(child, 5000), true)
  // exit 事件是异步的，给它一拍
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(trackedCount(), 0, '自己退掉的要自动移出')
})
