/**
 * 引擎入口：只做装配。
 *
 *  1. HTTP `/health` → EngineInfo
 *  2. WebSocket `/ws` → JSON-RPC（见 api.ts）
 *  3. 启动后异步探测语言包（不阻塞监听）
 *
 * 后续批次：静态文件托管（给浏览器用）、LSP 网关、adapters。
 */
import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'
import { PROTOCOL_VERSION, type EngineInfo } from '@hust-exam/shared'
import { attachApi } from './api.ts'
import { DATA_ROOT, TOOLS_ROOT } from './config.ts'
import { allPacks, availableIds, loadBuiltinPacks, probePack } from './languages.ts'

const DEFAULT_PORT = 5731
const port = Number(process.env.HUST_EXAM_ENGINE_PORT ?? DEFAULT_PORT)

loadBuiltinPacks()

const info: EngineInfo = {
  name: 'hust-exam-engine',
  version: '0.2.0',
  protocol: PROTOCOL_VERSION,
  mode: 'agent',
  port,
  languages: [],
  languageStatus: [],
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
wss.on('connection', (socket) => attachApi(socket, () => info))

http.listen(port, '127.0.0.1', () => {
  console.log(`[engine] listening on http://127.0.0.1:${port}  (health: /health, ws: /ws)`)
  console.log(`[engine] tools = ${TOOLS_ROOT}`)
  console.log(`[engine] data  = ${DATA_ROOT}`)
  void probeLanguages()
})

/** 探测语言包：可执行文件在不在、`--version` 跑不跑得通 */
async function probeLanguages(): Promise<void> {
  const packs = allPacks()
  await Promise.all(packs.map((pack) => probePack(pack)))

  info.languages = availableIds()
  info.languageStatus = packs.map((pack) => ({
    id: pack.id,
    name: pack.name,
    available: pack.available === true,
    reason: pack.unavailableReason,
  }))

  for (const pack of packs) {
    console.log(`[engine] 语言 ${pack.id}: ${pack.available === true ? 'ok' : `不可用（${pack.unavailableReason ?? '未知'}）`}`)
  }
}
