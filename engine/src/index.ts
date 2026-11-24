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
import {
  allPacks,
  availableIds,
  configureRunnerCore,
  initSandbox,
  loadBuiltinPacks,
  probePack,
} from '@hust-exam/runner-core'
import { attachApi } from './api.ts'
import { killTrackedChildren } from './child-track.ts'
import { DATA_ROOT, HOST, PORT as port, REPO_ROOT, RUNNER_HOST, RUNNER_HOST_IN_REPO, TOOLS_IN_REPO, TOOLS_ROOT } from './config.ts'

/*
 * 退出时把不在容器里的子进程（clangd / debugpy）带走。
 * 这里只能同步：`process.on('exit')` 的回调里没有 await，所以发的是同步 taskkill。
 */
process.on('exit', () => {
  killTrackedChildren()
})

// 先把工具链与数据根告诉 runner-core，再加载语言包（探测要用到工具链）
configureRunnerCore({ toolsRoot: TOOLS_ROOT, dataRoot: DATA_ROOT, installRoot: REPO_ROOT })
loadBuiltinPacks()

/*
 * 容器自检放在监听之前：它要跑一次 `runner-host --print-sid --create`、首次还要给工具链授权
 * （6997 个文件约 4 秒）。宁可启动慢几秒，也不要"第一题跑在沙箱外面"。
 * `--create` 只在这里（以及判题器预检）出现：profile 建一次，之后所有子进程只 derive。
 * 开发机上它必然失败（工作区标记，见沙箱规格 §7），那就不隔离，日志里写明。
 */
const sandbox = await initSandbox({
  hostPath: RUNNER_HOST,
  toolsRoot: TOOLS_ROOT,
  allowUnisolated: true,
  inRepo: RUNNER_HOST_IN_REPO || TOOLS_IN_REPO,
})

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

http.listen(port, HOST, () => {
  console.log(`[engine] listening on http://${HOST}:${port}  (health: /health, ws: /ws)`)
  console.log(`[engine] tools = ${TOOLS_ROOT}`)
  console.log(`[engine] data  = ${DATA_ROOT}`)
  console.log(`[engine] 沙箱 ${sandbox.host === null ? `未启用（${sandbox.reason}）` : sandbox.reason}`)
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
