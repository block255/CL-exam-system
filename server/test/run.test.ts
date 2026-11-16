/**
 * `run.json` 的读写往返：**可选字段不能读丢了**。
 *
 * `loadRun()` 是"读出来 → 校验 → 重新拼一个对象"，所以每加一个字段都必须在这里补一行；
 * 漏了的表现很隐蔽：服务能起、但 `title` 变回卷里的、`batchDir` 直接没了
 * （2026-11-16 加 `batchDir` 时踩到，`title` 其实从 schema 2 起就一直丢）。
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { ServerConfig } from '../src/config.ts'
import { loadRun, saveRun } from '../src/run.ts'

async function withDataRoot(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'hust-run-'))
  try {
    // loadRun 只用到 dataRoot 这一项
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('title 与 batchDir 读回来还在', async () => {
  await withDataRoot(async (dir) => {
    await writeFile(
      join(dir, 'run.json'),
      JSON.stringify({
        examId: 'dev-exam',
        title: '开发场次 · 20 分钟',
        status: 'ended',
        startAt: '2026-11-16T10:00:00.000Z',
        endAt: '2026-11-16T10:20:00.000Z',
        paperFile: 'dev-exam-paper.json',
        rosterFile: 'students.json',
        batchDir: 'D:\\考试包',
        publishedAt: null,
        startedAt: null,
        endedAt: null,
      }),
    )
    const run = await loadRun({ dataRoot: dir } as ServerConfig)
    assert.equal(run.title, '开发场次 · 20 分钟')
    assert.equal(run.batchDir, 'D:\\考试包')
  })
})

test('存一次再读：title 与 batchDir 不丢', async () => {
  await withDataRoot(async (dir) => {
    const config = { dataRoot: dir } as ServerConfig
    await saveRun(config, {
      examId: 'dev-exam',
      title: '开发场次',
      status: 'ready',
      startAt: '2026-11-16T10:00:00.000Z',
      endAt: '2026-11-16T10:20:00.000Z',
      paperFile: 'dev-exam-paper.json',
      rosterFile: 'students.json',
      batchDir: 'D:\\考试包',
      publishedAt: null,
      startedAt: null,
      endedAt: null,
    })
    const run = await loadRun(config)
    assert.equal(run.title, '开发场次')
    assert.equal(run.batchDir, 'D:\\考试包')
  })
})
