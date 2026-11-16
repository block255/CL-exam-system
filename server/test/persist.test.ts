/**
 * 落盘的并发契约（2026-11-16 用探针实测到的两个坑）：
 *
 * 1. `writeFileAtomic` 用固定 `${path}.tmp` → 并发写同一路径互相踩（`rename` ENOENT）；
 * 2. 每个请求各自把整份状态写盘 → **旧快照盖掉新快照**（实测 `tokens.json` 最后 0 条）。
 *
 * 关键事实：Windows 上**两个 rename 抢同一个目标文件也会 EPERM**，
 * 所以"同一路径同时只有一个写者"不是性能优化，是正确性前提 —— 靠 `writeSoon` 保证。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ServerConfig } from '../src/config.ts'
import { saveTokens, type TokenStore } from '../src/auth.ts'
import { writeFileAtomic } from '../src/file.ts'
import { writeSoon } from '../src/persist.ts'

async function withDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'hust-persist-'))
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const storeOf = (): TokenStore => ({ tokens: new Map(), byStudent: new Map() })

test('20 个并发登录同时落盘：tokens.json 不炸、不丢人', async () => {
  await withDir(async (dir) => {
    const config = { dataRoot: dir } as unknown as ServerConfig
    const store = storeOf()

    // 每个"登录"改完内存就落盘，20 个一起在飞 —— 真实情况就是这么发生的
    const saves: Promise<void>[] = []
    for (let i = 0; i < 20; i++) {
      store.tokens.set(`t${i}`, { studentId: `S${i}`, issuedAt: new Date().toISOString() })
      saves.push(saveTokens(config, store))
    }
    await Promise.all(saves)

    const written = JSON.parse(await readFile(join(dir, 'tokens.json'), 'utf8')) as Record<string, unknown>
    // 盘上必须是"最后一次快照"：20 个人全在
    assert.equal(Object.keys(written).length, 20)
  })
})

test('writeSoon：50 个并发写者，全部等到之后盘上是最新那份', async () => {
  await withDir(async (dir) => {
    const path = join(dir, 'tokens.json')
    const texts = Array.from({ length: 50 }, (_, i) => `{"n":${i}}`)

    await Promise.all(texts.map((text) => writeSoon(path, text)))

    assert.equal(await readFile(path, 'utf8'), texts[texts.length - 1])
  })
})

test('writeSoon：连续 await 时，每次返回盘上就是自己那份', async () => {
  await withDir(async (dir) => {
    const path = join(dir, 'run.json')
    for (let i = 0; i < 6; i++) {
      const text = `{"step":${i}}`
      await writeSoon(path, text)
      assert.equal(await readFile(path, 'utf8'), text)
    }
  })
})

test('writeFileAtomic：写完不留 .tmp 垃圾', async () => {
  await withDir(async (dir) => {
    const path = join(dir, 'run.json')
    await writeFileAtomic(path, '{"ok":true}')
    assert.deepEqual(await readdir(dir), ['run.json'])
  })
})
