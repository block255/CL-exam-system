/**
 * 局域发现与 `client.json` 的契约（`notes/design/契约/通信协议.md` §11）。
 *
 * 这几条是"坏报文必须被静默忽略"的判据：发现失败不该弹窗、不该崩溃。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildDiscoveryReply,
  dedupeDiscovered,
  discoveryRequestJson,
  ipv4Broadcast,
  normalizeServerUrl,
  parseClientConfig,
  parseDiscoveryReply,
  parseDiscoveryRequest,
} from '../src/index.ts'

const reply = {
  title: 'C 语言程序设计（上机）',
  status: 'ready' as const,
  examId: 'exam-20261124-093000',
  serverName: 'DESKTOP-7Q2K',
  port: 8080,
  version: '0.1.0',
}

test('询问：发出去能被自己认出来', () => {
  assert.equal(parseDiscoveryRequest(discoveryRequestJson()), true)
})

test('询问：协议号不对 / 类型不对 / 不是 JSON 一律拒绝', () => {
  assert.equal(parseDiscoveryRequest('{"type":"discover","protocol":2}'), false)
  assert.equal(parseDiscoveryRequest('{"type":"exam","protocol":1}'), false)
  assert.equal(parseDiscoveryRequest('not json'), false)
  assert.equal(parseDiscoveryRequest('null'), false)
})

test('应答：往返一致', () => {
  const parsed = parseDiscoveryReply(buildDiscoveryReply(reply))
  assert.deepEqual(parsed, {
    type: 'exam',
    protocol: 1,
    title: reply.title,
    status: 'ready',
    examId: reply.examId,
    serverName: reply.serverName,
    port: 8080,
    version: reply.version,
  })
})

test('应答：协议号不是 1 就忽略（不猜、不降级）', () => {
  const raw = JSON.stringify({ ...JSON.parse(buildDiscoveryReply(reply)), protocol: 2 })
  assert.equal(parseDiscoveryReply(raw), null)
})

test('应答：缺字段 / 类型不对 / 端口越界一律 null', () => {
  const good = JSON.parse(buildDiscoveryReply(reply)) as Record<string, unknown>
  assert.equal(parseDiscoveryReply(JSON.stringify({ ...good, title: '   ' })), null)
  assert.equal(parseDiscoveryReply(JSON.stringify({ ...good, title: undefined })), null)
  assert.equal(parseDiscoveryReply(JSON.stringify({ ...good, port: 0 })), null)
  assert.equal(parseDiscoveryReply(JSON.stringify({ ...good, port: 70000 })), null)
  assert.equal(parseDiscoveryReply(JSON.stringify({ ...good, port: '8080' })), null)
  assert.equal(parseDiscoveryReply(JSON.stringify({ ...good, status: 'starting' })), null)
  assert.equal(parseDiscoveryReply(JSON.stringify({ ...good, examId: '' })), null)
  assert.equal(parseDiscoveryReply(JSON.stringify({ ...good, type: 'discover' })), null)
  assert.equal(parseDiscoveryReply('{'), null)
})

test('应答：超长报文直接丢（上限 2 KB）', () => {
  const raw = JSON.stringify({ ...JSON.parse(buildDiscoveryReply(reply)), title: 'x'.repeat(4000) })
  assert.equal(parseDiscoveryReply(raw), null)
})

test('地址规范化：去尾斜杠、只认 http(s)', () => {
  assert.equal(normalizeServerUrl('http://192.168.1.10:8080/'), 'http://192.168.1.10:8080')
  assert.equal(normalizeServerUrl('  http://192.168.1.10:8080  '), 'http://192.168.1.10:8080')
  assert.equal(normalizeServerUrl('http://192.168.1.10:8080/exam/'), 'http://192.168.1.10:8080/exam')
  assert.equal(normalizeServerUrl('192.168.1.10:8080'), null)
  assert.equal(normalizeServerUrl('ftp://192.168.1.10'), null)
  assert.equal(normalizeServerUrl(''), null)
})

test('client.json：正常读出来，名字可省', () => {
  assert.deepEqual(parseClientConfig('{"server":{"url":"http://10.0.0.5:8080/","name":" 机房 "}}'), {
    url: 'http://10.0.0.5:8080',
    name: '机房',
  })
  assert.deepEqual(parseClientConfig('{"server":{"url":"http://10.0.0.5:8080"}}'), {
    url: 'http://10.0.0.5:8080',
    name: '',
  })
})

test('client.json：带 BOM、缺 server、地址非法都返回 null（不抛）', () => {
  assert.equal(parseClientConfig('\uFEFF{"server":{"url":"http://10.0.0.5:8080"}}') !== null, true)
  assert.equal(parseClientConfig('{}'), null)
  assert.equal(parseClientConfig('{"server":{"url":"10.0.0.5"}}'), null)
  assert.equal(parseClientConfig('{"server":{}}'), null)
  assert.equal(parseClientConfig('??'), null)
})

test('定向广播：按掩码算（多网卡时每张网卡各喊一次）', () => {
  assert.equal(ipv4Broadcast('192.168.1.10', '255.255.255.0'), '192.168.1.255')
  assert.equal(ipv4Broadcast('10.20.3.7', '255.255.0.0'), '10.20.255.255')
  assert.equal(ipv4Broadcast('172.16.5.4', '255.255.255.252'), '172.16.5.7')
  assert.equal(ipv4Broadcast('192.168.1.10', '255.255.255.255'), '192.168.1.10')
  assert.equal(ipv4Broadcast('bad', '255.255.255.0'), null)
  assert.equal(ipv4Broadcast('1.2.3.4', '255.255.255'), null)
  assert.equal(ipv4Broadcast('1.2.3.256', '255.255.255.0'), null)
})

test('去重：同一场次从两张网卡各回一次 → 只留一条', () => {
  const base = {
    title: 'C 语言程序设计（上机）',
    status: 'ready' as const,
    examId: 'exam-1',
    serverName: 'HOST-A',
    port: 8080,
    version: '0.1.0',
  }
  const list = [
    { ...base, url: 'http://192.168.1.10:8080' },
    { ...base, url: 'http://10.20.3.7:8080' },
    { ...base, examId: 'exam-2', url: 'http://192.168.1.11:8080' },
  ]
  const out = dedupeDiscovered(list)
  assert.deepEqual(
    out.map((item) => item.url),
    ['http://192.168.1.10:8080', 'http://192.168.1.11:8080'],
  )
})