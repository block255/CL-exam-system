/**
 * 心跳请求体：`HeartbeatPush` 里有的字段，**必须真的发出去**。
 *
 * 2026-11-16 踩过：`httpSource.heartbeat` 是手写 body 的（只挑 `entered` / `machineName`），
 * 加了 `submitting` 之后忘了在这儿加一行 —— 于是客户端明明停在"正在交卷"四五秒，
 * 监考页一直是「考试中」。类型检查发现不了（字段是可选的），只能靠这条测试。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { HeartbeatPush } from '@hust-exam/shared'
import { createHttpSource } from '../src/session/httpSource.ts'

/** 把 fetch 换掉，抓请求体 */
async function captureHeartbeat(push: HeartbeatPush | undefined): Promise<{ sent: Record<string, unknown> | null }> {
  const realFetch = globalThis.fetch
  const seen: { body: string | undefined }[] = []
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    seen.push({ body: init.body as string | undefined })
    return new Response(
      JSON.stringify({
        ok: true,
        serverTime: new Date().toISOString(),
        data: { phase: 'in-exam', endAt: new Date().toISOString(), received: false, commands: [], autosubmitJitterSec: 8 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }) as typeof fetch

  try {
    await createHttpSource('http://example.invalid').heartbeat('t', push)
  } finally {
    globalThis.fetch = realFetch
  }

  const raw = seen[0]?.body
  return { sent: raw === undefined ? null : (JSON.parse(raw) as Record<string, unknown>) }
}

test('HeartbeatPush 的每个字段都要出现在请求体里（缺一个就是静默丢状态）', async () => {
  const full: HeartbeatPush = { entered: true, submitting: true, machineName: 'PC-305' }
  const { sent } = await captureHeartbeat(full)

  assert.notEqual(sent, null)
  for (const key of Object.keys(full)) {
    assert.ok(key in (sent as Record<string, unknown>), `字段 ${key} 没发出去（监考页就看不到它）`)
  }
})

test('交卷中那一拍必须带 submitting: true', async () => {
  const { sent } = await captureHeartbeat({ entered: true, submitting: true })
  assert.equal(sent?.submitting, true)
})

test('不动交卷时不能凭空带 submitting（否则监考页永远显示交卷中）', async () => {
  const { sent } = await captureHeartbeat({ entered: true })
  assert.equal('submitting' in (sent ?? {}), false)
})

test('机器名为空串时不发（浏览器里拿不到主机名）', async () => {
  const { sent } = await captureHeartbeat({ entered: false, machineName: '' })
  assert.equal(sent?.machineName, undefined)
})
