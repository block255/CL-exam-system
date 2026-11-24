/**
 * 局域发现应答器（UDP 8082，`契约/通信协议.md` §11.1）。
 *
 * 学生对客户端不知道服务器 IP，靠这条通道问出地址；**只回单播**，不主动广播。
 * 绑定失败（端口被占）**不能让服务起不来**：HTTP 那两个监听才是考试本身，
 * 发现只是便利，缺了它客户端还能靠 `client.json` 连上。
 */
import { createSocket, type Socket } from 'node:dgram'
import { DISCOVERY_PORT, buildDiscoveryReply, parseDiscoveryRequest, type RunStatus } from '@hust-exam/shared'

export interface DiscoveryInfo {
  title: string
  status: RunStatus
  examId: string
  serverName: string
  /** 学生入口的 HTTP 端口（客户端拿应答来源 IP ＋ 它拼 URL）*/
  port: number
  version: string
}

/**
 * 起应答器。`info` 是函数而不是值：场次状态会变（开考/结束），应答必须跟着变。
 *
 * `port` 只在测试里传 0（让系统分配），生产一律 {@link DISCOVERY_PORT}。
 */
export function startDiscovery(info: () => DiscoveryInfo, port: number = DISCOVERY_PORT): Socket {
  const socket = createSocket({ type: 'udp4', reuseAddr: true })

  // EADDRINUSE / EACCES 都只记一条：不能让发现通道把服务拖死
  socket.on('error', (err) => {
    console.warn(`[discovery] UDP ${port} 不可用（${err.message}）：客户端只能靠 client.json 连`)
  })

  socket.on('message', (msg, rinfo) => {
    if (!parseDiscoveryRequest(msg.toString('utf8'))) return
    let reply: string
    try {
      reply = buildDiscoveryReply(info())
    } catch {
      return
    }
    socket.send(reply, rinfo.port, rinfo.address, () => {
      // 回不出去就算了：那台客户端下一轮会再问
    })
  })

  socket.on('listening', () => {
    console.log(`[discovery] 发现应答已开：UDP ${port}（学生端广播询问，单播应答）`)
  })

  socket.bind(port, '0.0.0.0')
  return socket
}
