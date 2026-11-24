/**
 * 首页"该连谁"的判据（`app/src/session/lan.ts`，契约 §11）。
 *
 * 这张表就是降级链：发现为主 → 配置认领 → 配置兜底 → 等待。
 * 以后改顺序先改这里。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DiscoveredServer } from '@hust-exam/shared'
import { decideTarget, sameUrl, sortServers } from '../src/session/lan.ts'

function server(over: Partial<DiscoveredServer> = {}): DiscoveredServer {
  return {
    title: 'C 语言程序设计（上机）',
    status: 'ready',
    examId: 'exam-1',
    serverName: 'HOST-A',
    url: 'http://192.168.1.10:8080',
    port: 8080,
    version: '0.1.0',
    ...over,
  }
}

test('一台都没发现 + 没配置 → 等待（不连 127.0.0.1）', () => {
  assert.deepEqual(decideTarget('', []), { kind: 'wait' })
})

test('一台都没发现 + 有配置 → 用配置兜底（广播被禁的机房靠这条）', () => {
  assert.deepEqual(decideTarget('http://10.0.0.5:8080', []), {
    kind: 'fallback',
    url: 'http://10.0.0.5:8080',
  })
})

test('只发现一台 → 直接连（不等确认）', () => {
  assert.deepEqual(decideTarget('', [server()]), { kind: 'connect', url: 'http://192.168.1.10:8080' })
})

test('发现多台、其中一台与配置一致 → 连它，不弹列表（母盘同传零点击）', () => {
  const a = server({ url: 'http://192.168.1.10:8080', title: 'A 卷' })
  const b = server({ url: 'http://192.168.1.20:8080', title: 'B 卷', serverName: 'HOST-B' })
  assert.deepEqual(decideTarget('http://192.168.1.20:8080', [a, b]), {
    kind: 'connect',
    url: 'http://192.168.1.20:8080',
  })
})

test('发现多台、没有一台与配置一致 → 列表（按状态排，能考的在前）', () => {
  const ready = server({ url: 'http://192.168.1.10:8080', title: 'B 卷（已就绪）' })
  const running = server({ url: 'http://192.168.1.20:8080', title: 'A 卷（考试中）', status: 'running' })
  const decision = decideTarget('http://192.168.9.9:8080', [running, ready])
  assert.equal(decision.kind, 'choose')
  if (decision.kind !== 'choose') return
  assert.deepEqual(
    decision.servers.map((s) => s.title),
    ['B 卷（已就绪）', 'A 卷（考试中）'],
  )
})

test('配置指向失效 IP、但发现到一台 → 连发现的（IP 变了自愈）', () => {
  const found = server({ url: 'http://192.168.1.30:8080' })
  assert.deepEqual(decideTarget('http://192.168.1.10:8080', [found]), {
    kind: 'connect',
    url: 'http://192.168.1.30:8080',
  })
})

test('地址比较：尾斜杠 / 大小写不影响', () => {
  assert.equal(sameUrl('http://192.168.1.10:8080/', 'http://192.168.1.10:8080'), true)
  assert.equal(sameUrl('HTTP://HOST:8080', 'http://host:8080'), true)
  assert.equal(sameUrl('http://192.168.1.10:8080', 'http://192.168.1.11:8080'), false)
  assert.equal(sameUrl('', ''), false)
})

test('排序：ready → running → idle → ended，同状态按标题', () => {
  const list = [
    server({ url: 'u4', status: 'ended', title: 'D' }),
    server({ url: 'u2', status: 'running', title: 'B' }),
    server({ url: 'u3', status: 'idle', title: 'C' }),
    server({ url: 'u1', status: 'ready', title: 'A' }),
  ]
  assert.deepEqual(
    sortServers(list).map((s) => s.status),
    ['ready', 'running', 'idle', 'ended'],
  )
})
