/**
 * 局域发现（`契约/通信协议.md` §11.1）。
 *
 * 在**主进程**里做：渲染进程是沙箱，拿不到 `dgram`。界面每次问一句，
 * 这里广播一轮、收 1.5 秒、把应答整理成候选列表交回去。
 *
 * **对每张网卡各喊一次**：只发 `255.255.255.255` 时，包只走默认路由那张网卡，
 * 装了 VPN / 虚拟网卡的机器会正好喊错地方。
 */
import { createSocket } from 'node:dgram'
import { networkInterfaces } from 'node:os'
import {
  DISCOVERY_PORT,
  DISCOVERY_WINDOW_MS,
  dedupeDiscovered,
  discoveryRequestJson,
  ipv4Broadcast,
  parseDiscoveryReply,
  type DiscoveredServer,
} from '@hust-exam/shared'

/** 本机所有 IPv4 网卡的定向广播地址（去重）＋ 受限广播兜底 */
export function broadcastAddresses(): string[] {
  const addresses = new Set<string>()
  for (const list of Object.values(networkInterfaces())) {
    for (const nic of list ?? []) {
      if (nic.family !== 'IPv4' || nic.internal) continue
      const broadcast = ipv4Broadcast(nic.address, nic.netmask)
      if (broadcast !== null) addresses.add(broadcast)
    }
  }
  addresses.add('255.255.255.255')
  return [...addresses]
}

/**
 * 广播一轮并收集应答。**永不抛**：网络不可用时返回空数组，
 * 界面据此停在"等待考试服务"，而不是弹错误。
 */
export function discoverServers(timeoutMs: number = DISCOVERY_WINDOW_MS, port: number = DISCOVERY_PORT): Promise<DiscoveredServer[]> {
  return new Promise((resolve) => {
    const socket = createSocket({ type: 'udp4' })
    /** 同一台服务器会从每张网卡各回一次，先按 URL 粗去重，结束时再按场次去重 */
    const found: DiscoveredServer[] = []
    const seenUrls = new Set<string>()
    let settled = false

    const finish = (): void => {
      if (settled) return
      settled = true
      try {
        socket.close()
      } catch {
        // 已经关了
      }
      resolve(dedupeDiscovered(found))
    }

    socket.on('error', finish)
    socket.on('message', (msg, rinfo) => {
      const reply = parseDiscoveryReply(msg.toString('utf8'))
      if (reply === null) return
      // URL 用**应答来源 IP** 拼，不读报文里的地址：服务器多网卡时走对那张
      const url = `http://${rinfo.address}:${reply.port}`
      if (seenUrls.has(url)) return
      seenUrls.add(url)
      found.push({
        title: reply.title,
        status: reply.status,
        examId: reply.examId,
        serverName: reply.serverName,
        url,
        port: reply.port,
        version: reply.version,
      })
    })

    socket.bind(0, () => {
      socket.setBroadcast(true)
      const payload = discoveryRequestJson()
      for (const address of broadcastAddresses()) {
        socket.send(payload, port, address, () => {
          // 某张网卡发不出去不影响其它网卡
        })
      }
      setTimeout(finish, timeoutMs)
    })
  })
}
