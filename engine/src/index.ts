/**
 * 引擎入口（骨架版）。
 *
 * 现在只做两件事，用来证明「引擎这条链路是通的」：
 *  1. HTTP `/health`：返回 EngineInfo，浏览器或探测脚本可直接看
 *  2. WebSocket `/ws`：最小 JSON-RPC（支持 engine.ping / engine.health）
 *
 * 后续批次往里填：workspace / build / runner / judge / lsp / adapters。
 * 本文件保持"只做装配"，业务逻辑一律落到 src/<模块>/ 下。
 */
import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'
import { PROTOCOL_VERSION, Rpc, type EngineInfo } from '@hust-exam/shared'

const DEFAULT_PORT = 5731
const port = Number(process.env.HUST_EXAM_ENGINE_PORT ?? DEFAULT_PORT)

const info: EngineInfo = {
  name: 'hust-exam-engine',
  version: '0.1.0',
  protocol: PROTOCOL_VERSION,
  mode: 'agent',
  port,
  // 工具链探测在 tools 批次里做；现在如实报告「还没探测」
  languages: [],
}

const http = createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(info))
    return
  }
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
  res.end('not found')
})

const wss = new WebSocketServer({ server: http, path: '/ws' })

wss.on('connection', (socket) => {
  socket.on('message', (raw) => {
    let msg: { id?: number | string; method?: string }
    try {
      msg = JSON.parse(String(raw))
    } catch {
      socket.send(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }))
      return
    }

    const reply = (result: unknown) => {
      if (msg.id !== undefined) socket.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }))
    }

    switch (msg.method) {
      case Rpc.ping:
        reply({ pong: true, protocol: PROTOCOL_VERSION })
        break
      case Rpc.health:
        reply(info)
        break
      default:
        if (msg.id !== undefined) {
          socket.send(
            JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Unknown method: ${msg.method}` } }),
          )
        }
    }
  })
})

http.listen(port, '127.0.0.1', () => {
  console.log(`[engine] listening on http://127.0.0.1:${port}  (health: /health, ws: /ws)`)
})
