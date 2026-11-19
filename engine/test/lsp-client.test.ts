/**
 * 语言服务的客户端：帧 + 请求/响应配对 + 反向请求 + 超时。
 *
 * 全用内存流，不碰真进程——这四种故障都能在这里验掉。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { createFrameReader, encodeFrame } from '../src/frames.ts'
import { LspClient } from '../src/lsp/client.ts'

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

/** 造一对流：我们写 `toServer`，客户端从 `fromServer` 读 */
function harness() {
  const fromServer = new PassThrough()
  const toServer = new PassThrough()
  const sent: unknown[] = []
  const reader = createFrameReader((message) => sent.push(message))
  toServer.on('data', (chunk: Buffer) => reader.push(chunk))
  const notifications: { method: string; params: unknown }[] = []
  const reversals: string[] = []
  const client = new LspClient({
    input: fromServer,
    output: toServer,
    onNotification: (method, params) => notifications.push({ method, params }),
    onReverseRequest: (method) => reversals.push(method),
    timeoutMs: 200,
  })
  return { client, fromServer, sent, notifications, reversals }
}

test('请求/响应：按 id 配对，拿到 result', async () => {
  const h = harness()
  const pending = h.client.request<{ ok: boolean }>('textDocument/hover', { a: 1 })
  await tick()
  const request = h.sent[0] as { id: number; method: string; params: unknown }
  assert.equal(request.method, 'textDocument/hover')
  assert.deepEqual(request.params, { a: 1 })

  h.fromServer.write(encodeFrame({ jsonrpc: '2.0', id: request.id, result: { ok: true } }))
  assert.deepEqual(await pending, { ok: true })
  h.client.dispose()
})

test('错误响应：error.message 要变成 rejection 的文案', async () => {
  const h = harness()
  const pending = h.client.request('textDocument/completion')
  await tick()
  const request = h.sent[0] as { id: number }
  h.fromServer.write(encodeFrame({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: '不支持' } }))
  await assert.rejects(pending, /不支持/)
  h.client.dispose()
})

test('超时：服务不说话就 reject，不把调用方拖死', async () => {
  const h = harness()
  await assert.rejects(h.client.request('textDocument/completion'), /超过 200 ms/)
  h.client.dispose()
})

test('通知：没有 id 的消息进 onNotification', async () => {
  const h = harness()
  h.fromServer.write(encodeFrame({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: 'file:///x.c' } }))
  await tick()
  assert.equal(h.notifications.length, 1)
  assert.equal(h.notifications[0].method, 'textDocument/publishDiagnostics')
  assert.deepEqual(h.notifications[0].params, { uri: 'file:///x.c' })
  h.client.dispose()
})

test('反向请求：必须回一个 null，否则服务端一直等', async () => {
  const h = harness()
  h.fromServer.write(encodeFrame({ jsonrpc: '2.0', id: 7, method: 'workspace/configuration', params: {} }))
  await tick()
  assert.deepEqual(h.reversals, ['workspace/configuration'])
  const response = h.sent[0] as { id: number; result: unknown }
  assert.equal(response.id, 7)
  assert.equal(response.result, null)
  h.client.dispose()
})

test('两条通知粘在一个 chunk 里也要都收到', async () => {
  const h = harness()
  h.fromServer.write(
    Buffer.concat([
      encodeFrame({ jsonrpc: '2.0', method: 'window/logMessage', params: { message: '一' } }),
      encodeFrame({ jsonrpc: '2.0', method: 'window/logMessage', params: { message: '二' } }),
    ]),
  )
  await tick()
  assert.equal(h.notifications.length, 2)
  h.client.dispose()
})

test('dispose：在等的请求全部 reject，之后 request 立刻失败', async () => {
  const h = harness()
  const pending = h.client.request('textDocument/hover')
  await tick()
  h.client.dispose()
  await assert.rejects(pending, /语言服务已结束/)
  await assert.rejects(h.client.request('textDocument/hover'), /语言服务已结束/)
})
