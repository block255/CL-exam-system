/**
 * 发现应答器（`server/src/discovery.ts`，契约见 `通信协议.md` §11.1）。
 *
 * 判据两条：收到询问要回一条能解析的应答；应答内容**每次现取**（场次状态会变）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSocket, type Socket } from 'node:dgram'
import { discoveryRequestJson, parseDiscoveryReply } from '@hust-exam/shared'
import { startDiscovery } from '../src/discovery.ts'

function once(socket: Socket, event: 'listening' | 'message'): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`等 ${event} 超时`)), 2_000)
    socket.once(event, (value: unknown) => {
      clearTimeout(timer)
      resolve(value)
    })
  })
}

async function ask(port: number, payload: string): Promise<string | null> {
  const client = createSocket({ type: 'udp4' })
  try {
    client.bind(0, '127.0.0.1')
    await once(client, 'listening')
    const answer = new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 500)
      client.once('message', (msg) => {
        clearTimeout(timer)
        resolve(msg.toString('utf8'))
      })
    })
    client.send(payload, port, '127.0.0.1')
    return await answer
  } finally {
    client.close()
  }
}

test('收到询问 → 回一条能解析的应答，端口用实际 HTTP 端口', async () => {
  let status: 'ready' | 'running' = 'ready'
  const server = startDiscovery(
    () => ({
      title: 'C 语言程序设计（上机）',
      status,
      examId: 'exam-test-1',
      serverName: 'TEST-HOST',
      port: 18080, // 应答里报的 HTTP 端口（不是 UDP 端口）
      version: '0.1.0',
    }),
    0,
  )
  try {
    await once(server, 'listening')
    const udpPort = server.address().port

    const first = await ask(udpPort, discoveryRequestJson())
    assert.notEqual(first, null)
    const parsed = parseDiscoveryReply(first as string)
    assert.deepEqual(parsed, {
      type: 'exam',
      protocol: 1,
      title: 'C 语言程序设计（上机）',
      status: 'ready',
      examId: 'exam-test-1',
      serverName: 'TEST-HOST',
      port: 18080,
      version: '0.1.0',
    })

    // 状态变了，应答要跟着变（回调每次现取）
    status = 'running'
    const second = parseDiscoveryReply((await ask(udpPort, discoveryRequestJson())) as string)
    assert.equal(second?.status, 'running')
  } finally {
    server.close()
  }
})

test('乱码 / 协议号不对 → 不回（不报错、不崩）', async () => {
  const server = startDiscovery(
    () => ({ title: 'x', status: 'ready', examId: 'e', serverName: 'h', port: 8080, version: '0' }),
    0,
  )
  try {
    await once(server, 'listening')
    const udpPort = server.address().port
    assert.equal(await ask(udpPort, '随便什么'), null)
    assert.equal(await ask(udpPort, '{"type":"discover","protocol":9}'), null)
  } finally {
    server.close()
  }
})
