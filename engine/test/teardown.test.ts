/**
 * 清场的三条底线：
 *  1. 学生程序还占着工作区时也要删干净（先停再删）—— "交卷后残卷"的根因；
 *  2. 句柄晚一点才释放，靠重试兜住；
 *  3. `keep` 模式只停不删（回首页要靠它恢复答案）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { configureRunnerCore, sessionDirOf } from '@hust-exam/runner-core'
import { stopChild } from '../src/child-stop.ts'
import { teardownSession, rmWithRetry, type TeardownDeps } from '../src/teardown.ts'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

async function freshRoot(): Promise<string> {
  await mkdir(join(REPO, '_cache'), { recursive: true })
  const root = await mkdtemp(join(REPO, '_cache', 'teardown-'))
  configureRunnerCore({ toolsRoot: join(REPO, 'tools'), dataRoot: root, installRoot: REPO })
  return root
}

const noopDeps: TeardownDeps = {
  stopRuns: async () => 0,
  stopDebugs: async () => undefined,
  stopLsp: async () => undefined,
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true).catch(() => false)
}

test('清场：学生程序还占着工作区时，先停再删（不然 rm 撞 EBUSY）', async () => {
  await freshRoot()
  const examId = 'exam-busy'
  const dir = sessionDirOf(examId)
  const build = join(dir, 'build')
  await mkdir(build, { recursive: true })
  await writeFile(join(dir, 'workspace.txt'), 'x', 'utf8')

  // 一个 cwd 就在 build\ 里的进程：Windows 不肯删"任何进程的当前目录"
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
    cwd: build,
    stdio: 'ignore',
    windowsHide: true,
  })
  try {
    const deps: TeardownDeps = {
      ...noopDeps,
      stopRuns: async () => {
        await stopChild(child, { graceMs: 0, waitMs: 5000 })
        return 1
      },
    }
    const report = await teardownSession({ examId, mode: 'clear', deps })
    assert.equal(report.killed, 1)
    assert.equal(await exists(dir), false, '整个会话目录应该被删掉')
  } finally {
    await stopChild(child, { graceMs: 0, waitMs: 3000 })
    await rm(dir, { recursive: true, force: true })
  }
})

test('清场：占用晚 150 ms 才释放，靠重试删掉', async () => {
  await freshRoot()
  const examId = 'exam-retry'
  const dir = sessionDirOf(examId)
  const build = join(dir, 'build')
  await mkdir(build, { recursive: true })
  await writeFile(join(dir, 'main.c'), 'int main(void){return 0;}\n', 'utf8')

  // 占着 build\ 的进程 150 ms 后才被杀：第一次删必失败，重试才成功
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
    cwd: build,
    stdio: 'ignore',
    windowsHide: true,
  })
  const timer = setTimeout(() => {
    void stopChild(child, { graceMs: 0, waitMs: 3000 })
  }, 150)
  try {
    const report = await teardownSession({ examId, mode: 'clear', deps: noopDeps })
    assert.equal(report.retries >= 1, true, '第一次应该失败，靠重试成功')
    assert.equal(await exists(dir), false)
  } finally {
    clearTimeout(timer)
    await stopChild(child, { graceMs: 0, waitMs: 3000 })
    await rm(dir, { recursive: true, force: true })
  }
})

test('起服务前清旧镜像：占用晚 150 ms 释放也能清干净', async () => {
  const root = await freshRoot()
  const dir = join(root, 'lsp', 'q1')
  await mkdir(dir, { recursive: true })

  const child = spawn(
    process.execPath,
    ['-e', "require('fs').writeFileSync('ready.txt', ''); setTimeout(() => {}, 60000)"],
    { cwd: dir, stdio: 'ignore', windowsHide: true },
  )
  // spawn 是异步的：等它真的进到这个目录（写出标记）再删，否则会赶在它 chdir 之前
  for (let i = 0; i < 100; i += 1) {
    if (await exists(join(dir, 'ready.txt'))) break
    await new Promise((r) => setTimeout(r, 20))
  }
  const timer = setTimeout(() => {
    void stopChild(child, { graceMs: 0, waitMs: 3000 })
  }, 150)
  try {
    const retries = await rmWithRetry(dir)
    assert.equal(retries >= 1, true, '第一次应该失败，靠重试成功')
    assert.equal(await exists(dir), false)
  } finally {
    clearTimeout(timer)
    await stopChild(child, { graceMs: 0, waitMs: 3000 })
    await rm(dir, { recursive: true, force: true })
  }
})

test('keep：只停不删（回首页要靠这条恢复答案）', async () => {
  await freshRoot()
  const examId = 'exam-keep'
  const dir = sessionDirOf(examId)
  await mkdir(join(dir, 'workspace'), { recursive: true })

  const report = await teardownSession({ examId, mode: 'keep', deps: { ...noopDeps, stopRuns: async () => 1 } })
  assert.equal(report.removed.length, 0)
  assert.equal(report.killed, 1, 'keep 也要停干净')
  assert.equal(await exists(dir), true, '目录必须还在')
})
