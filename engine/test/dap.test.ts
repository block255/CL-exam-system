/**
 * DAP 通道：帧编解码 + 请求/响应配对。
 *
 * 这一层不碰进程，所以能用两条内存流把三种真实故障验掉：
 * 粘包/拆包、中文长度算错、adapter 发反向请求不回。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { createFrameReader, encodeFrame } from '../src/dap/protocol.ts'
import { DapClient, type DapEvent } from '../src/dap/client.ts'

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

function collect(): { reader: ReturnType<typeof createFrameReader>; messages: unknown[] } {
  const messages: unknown[] = []
  return { reader: createFrameReader((m) => messages.push(m)), messages }
}

// ── 帧编解码 ──────────────────────────────────────────────

test('往返：编码一帧再解，拿到同样的对象', () => {
  const { reader, messages } = collect()
  reader.push(encodeFrame({ type: 'event', event: 'output', body: { text: 'hi' } }))
  assert.deepEqual(messages, [{ type: 'event', event: 'output', body: { text: 'hi' } }])
})

test('粘包：一个 chunk 里两帧，要解出两条', () => {
  const { reader, messages } = collect()
  reader.push(Buffer.concat([encodeFrame({ seq: 1 }), encodeFrame({ seq: 2 })]))
  assert.equal(messages.length, 2)
  assert.deepEqual(messages[1], { seq: 2 })
})

test('拆包：一帧分两次喂，第一次不能回调', () => {
  const { reader, messages } = collect()
  const frame = encodeFrame({ type: 'event', event: 'stopped' })
  reader.push(frame.subarray(0, 7))
  assert.equal(messages.length, 0)
  assert.ok(reader.pending() > 0)
  reader.push(frame.subarray(7))
  assert.equal(messages.length, 1)
})

test('中文：Content-Length 按字节算，不按字符算', () => {
  const { reader, messages } = collect()
  const text = '数组大小缺失'          // 6 个字符、18 个字节
  reader.push(encodeFrame({ type: 'output', body: { text } }))
  assert.deepEqual(messages, [{ type: 'output', body: { text } }])
})

test('头字段大小写不敏感，且允许别的头夹在中间', () => {
  const { reader, messages } = collect()
  const body = JSON.stringify({ ok: true })
  reader.push(Buffer.from(`Content-Type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\n\r\n${body}`, 'ascii'))
  assert.deepEqual(messages, [{ ok: true }])
})

test('缺 Content-Length 的帧要报错，而不是静默丢掉', () => {
  const { reader } = collect()
  assert.throws(() => reader.push(Buffer.from('X-Nonsense: 1\r\n\r\n{}', 'ascii')), /Content-Length/)
})

// ── 请求 / 响应 / 事件 ────────────────────────────────────

function makePair() {
  const toAdapter = new PassThrough()
  const fromAdapter = new PassThrough()
  const sent: Array<Record<string, unknown>> = []
  const reader = createFrameReader((m) => sent.push(m as Record<string, unknown>))
  toAdapter.on('data', (chunk: Buffer) => reader.push(chunk))

  const events: DapEvent[] = []
  const reverse: string[] = []
  const client = new DapClient({
    input: fromAdapter,
    output: toAdapter,
    timeoutMs: 200,
    onReverseRequest: (command) => reverse.push(command),
  })
  client.onEvent((event) => events.push(event))

  return { client, toAdapter, fromAdapter, sent, events, reverse }
}

test('请求按 seq 配对，成功响应把 body 交给调用方', async () => {
  const { client, fromAdapter, sent } = makePair()
  const pending = client.request<{ threads: number[] }>('threads')
  await tick()

  const request = sent[0] ?? {}
  assert.equal(request.command, 'threads')
  fromAdapter.write(encodeFrame({ type: 'response', request_seq: request.seq, success: true, command: 'threads', body: { threads: [1] } }))

  assert.deepEqual(await pending, { threads: [1] })
  client.dispose()
})

test('失败响应 reject，并带上 adapter 说的话', async () => {
  const { client, fromAdapter, sent } = makePair()
  const pending = client.request('setBreakpoints')
  await tick()
  const request = sent[0] ?? {}
  fromAdapter.write(encodeFrame({ type: 'response', request_seq: request.seq, success: false, command: 'setBreakpoints', message: '没有这个文件' }))

  await assert.rejects(pending, /没有这个文件/)
  client.dispose()
})

test('事件分发给订阅者，互不干扰', async () => {
  const { client, fromAdapter, events } = makePair()
  fromAdapter.write(encodeFrame({ type: 'event', event: 'stopped', body: { reason: 'breakpoint' } }))
  await tick()

  assert.equal(events.length, 1)
  assert.equal(events[0]?.event, 'stopped')
  assert.deepEqual(events[0]?.body, { reason: 'breakpoint' })
  client.dispose()
})

test('adapter 发反向请求时要立刻回 success:false（不能让它干等）', async () => {
  const { client, fromAdapter, sent, reverse } = makePair()
  fromAdapter.write(encodeFrame({ seq: 99, type: 'request', command: 'runInTerminal', arguments: {} }))
  await tick()

  assert.deepEqual(reverse, ['runInTerminal'])
  const reply = sent.find((m) => m.type === 'response')
  assert.equal(reply?.request_seq, 99)
  assert.equal(reply?.success, false)
  client.dispose()
})

test('超时：adapter 不回就 reject，不挂死调用方', async () => {
  const { client } = makePair()
  await assert.rejects(client.request('evaluate'), /没有响应/)
  client.dispose()
})

test('销毁：在等的请求全部 reject，之后的请求立刻失败', async () => {
  const { client } = makePair()
  const pending = client.request('variables')
  client.dispose()
  await assert.rejects(pending, /已结束/)
  await assert.rejects(client.request('scopes'), /已结束/)
})
