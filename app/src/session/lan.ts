/**
 * 首页该连谁：把"发现到的"和"装机配的"变成一条决定（`契约/通信协议.md` §11）。
 *
 * 纯函数，方便单测；**不含任何网络动作**——UDP 在主进程（`desktop/src/discovery.ts`）。
 *
 * 规则（顺序即优先级）：
 *   1. 一台都没发现 → 有配置就连配置，没有就等
 *   2. 多台里有与配置一致的那台 → 直接连它（母盘同传的机器零点击）
 *   3. 只发现一台 → 直接连（配置指向旧 IP 时靠这条自愈）
 *   4. 多台且没有匹配 → 交给学生按标题选
 */
import type { DiscoveredServer } from '@hust-exam/shared'

export type TargetDecision =
  /** 直接连 */
  | { kind: 'connect'; url: string }
  /** 多场，等学生点 */
  | { kind: 'choose'; servers: DiscoveredServer[] }
  /** 发现不到，用装机配置兜底 */
  | { kind: 'fallback'; url: string }
  /** 什么都没有：停在首页等 */
  | { kind: 'wait' }

/** 列表排序：能马上考的排前面，同状态按标题 */
const STATUS_RANK: Record<DiscoveredServer['status'], number> = { ready: 0, running: 1, idle: 2, ended: 3 }

export function decideTarget(configUrl: string, servers: readonly DiscoveredServer[]): TargetDecision {
  if (servers.length === 0) {
    return configUrl === '' ? { kind: 'wait' } : { kind: 'fallback', url: configUrl }
  }

  const claimed = servers.find((server) => sameUrl(server.url, configUrl))
  if (claimed !== undefined) return { kind: 'connect', url: claimed.url }

  const only = servers[0]
  if (servers.length === 1 && only !== undefined) return { kind: 'connect', url: only.url }

  return { kind: 'choose', servers: sortServers(servers) }
}

/** 两个地址是不是同一台（大小写、尾斜杠不影响） */
export function sameUrl(a: string, b: string): boolean {
  if (a === '' || b === '') return false
  return trimUrl(a) === trimUrl(b)
}

function trimUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase()
}

export function sortServers(servers: readonly DiscoveredServer[]): DiscoveredServer[] {
  return [...servers].sort((a, b) => {
    const byStatus = STATUS_RANK[a.status] - STATUS_RANK[b.status]
    if (byStatus !== 0) return byStatus
    return a.title.localeCompare(b.title, 'zh-CN')
  })
}
