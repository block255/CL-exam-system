/**
 * 运行进程的收尾：`killAndWait()` 返回时，进程必须**真的结束**了。
 *
 * 这是"交卷清场删不掉"的根因守卫：`kill()` 只是发信号（`taskkill` 是另起一个进程去杀），
 * 上层要删工作区就必须有一个"等到它死"的手段，否则 rm 撞上活进程就是 EBUSY。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startProcess } from '../src/runner.ts'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

/** 起一个不会自己退出的进程（60 秒），拿它当"学生程序还在跑" */
async function startHanging(): Promise<{ runner: ReturnType<typeof startProcess>; dir: string; exited: () => boolean }> {
  await mkdir(join(REPO, '_cache'), { recursive: true })
  const dir = await mkdtemp(join(REPO, '_cache', 'runner-kill-'))
  let exited = false
  const runner = startProcess(
    { command: [process.execPath, '-e', 'setTimeout(() => {}, 60000)'], cwd: dir, timeoutMs: 0 },
    { onStdout() {}, onStderr() {}, onExit() { exited = true } },
  )
  return { runner, dir, exited: () => exited }
}

test('killAndWait：返回时 onExit 已经触发过（不是"发完信号就返回"）', async () => {
  const { runner, dir, exited } = await startHanging()
  try {
    const ok = await runner.killAndWait(10_000)
    assert.equal(ok, true, '进程应该在超时之前结束')
    assert.equal(exited(), true, 'killAndWait 返回时 onExit 必须已经跑过')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('killAndWait：已经结束的进程直接返回 true，不挂住', async () => {
  await mkdir(join(REPO, '_cache'), { recursive: true })
  const dir = await mkdtemp(join(REPO, '_cache', 'runner-kill-'))
  try {
    let exitCount = 0
    const runner = startProcess(
      { command: [process.execPath, '-e', 'process.exit(0)'], cwd: dir, timeoutMs: 0 },
      { onStdout() {}, onStderr() {}, onExit() { exitCount += 1 } },
    )
    // 等它自己退出（正常结束的路径）
    for (let i = 0; i < 100 && exitCount === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 50))
    }
    assert.equal(exitCount, 1, '进程应该已经自己退了')
    assert.equal(await runner.killAndWait(1000), true, '已经结束的进程不该再等')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
