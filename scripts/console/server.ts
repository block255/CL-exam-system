/**
 * 开发用全栈控制台 —— 后端。
 *
 * 它只做四件事：
 *   1. 按 `processes.json` 把各程序**拉起来 / 停掉**（走 package.json 里已经调好的 pnpm 脚本，
 *      所以构建顺序、信号处理、报错透传都跟命令行完全一致）
 *   2. 探活（HTTP 200 即健康）并把状态推给页面
 *   3. 收集子进程输出，供页面看日志
 *   4. 托管一个静态页面（浏览器和 Electron 壳打开的是同一份）
 *
 * **不做什么**：不重试、不自动重启。控制台是给开发看的，进程崩了要让人看见。
 *
 * 页面：`page/index.html`；清单：`processes.json`；命令行入口：`cli.ts`（dev.ps1 也走它）。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createWriteStream, mkdirSync, readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer, type WebSocket } from 'ws'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..')
const RUN_ROOT = process.env.HUST_EXAM_RUN ?? 'D:\\hust-exam-run'
const PAGE = join(HERE, 'page', 'index.html')
const LOG_TAIL = 500
const HEALTH_TIMEOUT_MS = 1200
const HEALTH_INTERVAL_MS = 1000

/**
 * 自己的日志写文件，不依赖外面怎么起我。
 *
 * 为什么：这个后端常被 `start.cmd` 以**隐藏窗口**拉起，而隐藏窗口里的进程如果只是
 * `console.log`，输出会跑进启动它的那个控制台（在 DSH 里就是 launcher 窗口），
 * 把别人的日志搅乱；在那儿按 Ctrl+C 还会把整组一起终止。
 *
 * `HUST_CONSOLE_QUIET=1` 时**只写文件、不打屏**（给 start.cmd 用）；
 * 命令行前台跑（`dev.cmd console`）时照常打屏，方便看。
 */
const LOG_DIR = join(REPO, '_cache', 'console')
mkdirSync(LOG_DIR, { recursive: true })
const logFile = createWriteStream(join(LOG_DIR, 'server.log'), { flags: 'a' })
const quiet = process.env.HUST_CONSOLE_QUIET === '1'

function log(message: string): void {
  const line = `[${new Date().toISOString()}] ${message}`
  logFile.write(line + '\n')
  if (!quiet) console.log(message)
}

// ── 清单 ────────────────────────────────────────────────

interface ProcDef {
  id: string
  name: string
  hint?: string
  implemented?: boolean
  kind?: 'script' | 'exe'
  script?: string
  entry?: string
  port?: number
  health?: string
  env?: Record<string, string>
  prepare?: string
}

interface ActionDef {
  id: string
  name: string
  hint?: string
  command: string
  args: string[]
}

interface Manifest {
  consolePort: number
  processes: ProcDef[]
  stack: string[]
  actions: ActionDef[]
}

/** 把 `${REPO}` / `${RUN}` 展开；对整份清单递归处理 */
function expand<T>(value: T): T {
  if (typeof value === 'string') {
    return value
      .replaceAll('${REPO}', REPO)
      .replaceAll('${RUN}', RUN_ROOT)
      .replaceAll('/', process.platform === 'win32' ? '\\' : '/') as unknown as T
  }
  if (Array.isArray(value)) return value.map((item) => expand(item)) as unknown as T
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = expand(item)
    return out as T
  }
  return value
}

const manifest: Manifest = expand(JSON.parse(readFileSync(join(HERE, 'processes.json'), 'utf8')) as Manifest)

// ── 进程状态 ────────────────────────────────────────────

type RunState = 'stopped' | 'starting' | 'running'

class Proc {
  readonly def: ProcDef
  state: RunState = 'stopped'
  child: ChildProcess | null = null
  pid: number | null = null
  healthy = false
  startedAt: number | null = null
  exitCode: number | null = null
  /** true = 是我们主动停的（不是自己崩的），页面据此显示"已停止"而不是退出码 */
  stoppedByUser = false
  logs: string[] = []

  // 注意：不能用 TS 的"参数属性"写法（constructor(readonly def: ProcDef)），
  // Node 的类型擦除只做删除、不做转换，那种写法会直接报 ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX
  constructor(def: ProcDef) {
    this.def = def
  }

  push(line: string): void {
    const text = line.replace(/\r?\n$/, '')
    if (text === '') return
    this.logs.push(text)
    if (this.logs.length > LOG_TAIL) this.logs.splice(0, this.logs.length - LOG_TAIL)
    broadcast({ type: 'log', id: this.def.id, line: text })
  }
}

const procs = new Map<string, Proc>()
for (const def of manifest.processes) procs.set(def.id, new Proc(def))

interface ActionState {
  running: boolean
  exitCode: number | null
  logs: string[]
}

const actions = new Map<string, ActionState>()
for (const def of manifest.actions) actions.set(def.id, { running: false, exitCode: null, logs: [] })

const sockets = new Set<WebSocket>()

/**
 * 桌面形态下"面板关了 = 全停"。
 *
 * 面板是一个 Edge 窗口，它跟后端的唯一联系就是这条 WebSocket：
 * 页一关，WS 就断。所以"没有任何客户端连着"持续一段时间，就说明面板没了。
 * 留 15 秒宽限是为了容忍刷新页面（刷新会断一下再连上）。
 */
let hasHadClient = false
let idleSince: number | null = null
/**
 * 浏览器形态专用：所有面板关掉这么久之后自己退出。
 *
 * 桌面壳形态不靠它 —— 壳会在关窗口时显式调 `/api/quit`。
 * 这里只需要盖住"刷新"（WS 断开 → 页面重新连上），实测刷新重连 <1 秒，3 秒足够。
 */
const IDLE_EXIT_MS = 3_000

function snapshot(): unknown {
  return {
    consolePort: manifest.consolePort,
    runRoot: RUN_ROOT,
    stack: manifest.stack,
    processes: manifest.processes.map((def) => {
      const p = procs.get(def.id)!
      return {
        id: def.id,
        name: def.name,
        hint: def.hint ?? '',
        implemented: def.implemented !== false,
        port: def.port ?? null,
        health: def.health ?? null,
        prepare: def.prepare ?? null,
        state: p.state,
        pid: p.pid,
        healthy: p.healthy,
        startedAt: p.startedAt,
        exitCode: p.exitCode,
        stoppedByUser: p.stoppedByUser,
        logLines: p.logs.length,
      }
    }),
    actions: manifest.actions.map((def) => {
      const a = actions.get(def.id)!
      return { id: def.id, name: def.name, hint: def.hint ?? '', running: a.running, exitCode: a.exitCode }
    }),
  }
}

function broadcast(message: unknown): void {
  const text = JSON.stringify(message)
  for (const socket of sockets) {
    if (socket.readyState === socket.OPEN) socket.send(text)
  }
}

function broadcastState(): void {
  broadcast({ type: 'state', data: snapshot() })
}

// ── 启停 ────────────────────────────────────────────────

function envOf(def: ProcDef): NodeJS.ProcessEnv {
  return { ...process.env, ...(def.env ?? {}) }
}

function spawnProc(proc: Proc): void {
  const def = proc.def
  const isExe = def.kind === 'exe'
  if (isExe && def.entry === undefined) throw new Error(`${def.id} 缺少 entry`)

  const child = isExe
    ? spawn(def.entry!, [], { cwd: dirname(def.entry!), env: envOf(def), windowsHide: false })
    : spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `pnpm.cmd run ${def.script ?? ''}`], {
        cwd: REPO,
        env: envOf(def),
        windowsHide: true,
      })

  proc.child = child
  proc.pid = child.pid ?? null
  proc.exitCode = null
  proc.healthy = false
  proc.startedAt = Date.now()
  proc.push(`$ ${isExe ? def.entry : `pnpm run ${def.script}`}`)

  const pipe = (chunk: Buffer, tag: string): void => {
    for (const line of chunk.toString('utf8').split('\n')) proc.push(tag === 'err' ? `[err] ${line}` : line)
  }
  child.stdout?.on('data', (chunk: Buffer) => pipe(chunk, 'out'))
  child.stderr?.on('data', (chunk: Buffer) => pipe(chunk, 'err'))

  child.on('error', (err) => {
    proc.push(`启动失败：${err.message}`)
    proc.state = 'stopped'
    proc.healthy = false
    broadcastState()
  })

  child.on('exit', (code) => {
    proc.child = null
    proc.pid = null
    proc.state = 'stopped'
    proc.healthy = false
    proc.exitCode = code
    proc.push(`进程退出 code=${String(code)}`)
    broadcastState()
  })
}

async function startProc(id: string): Promise<void> {
  const proc = procs.get(id)
  if (proc === undefined) throw new Error(`没有这个进程：${id}`)
  if (proc.def.implemented === false) throw new Error(`${proc.def.name} 还没实现`)
  if (proc.state !== 'stopped') return

  proc.state = 'starting'
  proc.stoppedByUser = false
  broadcastState()
  spawnProc(proc)

  // 有探活地址的等它变绿；没有的直接算起来
  if (proc.def.health === undefined) {
    proc.state = 'running'
    broadcastState()
    return
  }
  for (let i = 0; i < 60; i++) {
    await sleep(500)
    if (proc.child === null) return // 已经退出了，exit 事件会广播
    if (await probe(proc.def.health)) {
      proc.state = 'running'
      proc.healthy = true
      broadcastState()
      return
    }
  }
  proc.push('60 秒内没有就绪（端口被占或启动失败，看上面的输出）')
  broadcastState()
}

async function stopProc(id: string): Promise<void> {
  const proc = procs.get(id)
  if (proc === undefined) throw new Error(`没有这个进程：${id}`)
  const pid = proc.pid
  if (pid === null) {
    proc.state = 'stopped'
    broadcastState()
    return
  }
  proc.stoppedByUser = true
  // 走 taskkill /T：cmd → pnpm → node 是一条链，只杀第一层会留孤儿
  await new Promise<void>((resolveStop) => {
    const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })
    killer.on('exit', () => resolveStop())
    killer.on('error', () => resolveStop())
  })
}

// ── 探活 ────────────────────────────────────────────────

async function probe(url: string): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS)
  try {
    const res = await fetch(url, { signal: controller.signal })
    return res.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms))
}

setInterval(() => {
  void (async () => {
    let changed = false
    for (const proc of procs.values()) {
      if (proc.state === 'stopped' || proc.def.health === undefined) continue
      const ok = await probe(proc.def.health)
      if (ok !== proc.healthy) {
        proc.healthy = ok
        if (proc.state === 'running' && !ok) proc.push('探活失败：服务没有响应')
        changed = true
      }
    }
    if (changed) broadcastState()
  })()
}, HEALTH_INTERVAL_MS)

// ── 动作（如重新打包）───────────────────────────────────

function runAction(id: string): void {
  const def = manifest.actions.find((item) => item.id === id)
  const state = actions.get(id)
  if (def === undefined || state === undefined) throw new Error(`没有这个动作：${id}`)
  if (state.running) return

  state.running = true
  state.exitCode = null
  state.logs = []
  broadcastState()

  const child = spawn(def.command, def.args, { cwd: REPO, windowsHide: true })
  const push = (line: string): void => {
    const text = line.replace(/\r?\n$/, '')
    if (text === '') return
    state.logs.push(text)
    if (state.logs.length > LOG_TAIL) state.logs.splice(0, state.logs.length - LOG_TAIL)
    broadcast({ type: 'action-log', id, line: text })
  }
  child.stdout?.on('data', (chunk: Buffer) => chunk.toString('utf8').split('\n').forEach(push))
  child.stderr?.on('data', (chunk: Buffer) => chunk.toString('utf8').split('\n').forEach(push))
  child.on('exit', (code) => {
    state.running = false
    state.exitCode = code
    push(`动作结束 code=${String(code)}`)
    broadcastState()
  })
  child.on('error', (err) => {
    state.running = false
    push(`动作启动失败：${err.message}`)
    broadcastState()
  })
}

// ── HTTP ────────────────────────────────────────────────

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(text)
}

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const path = url.pathname
  const method = req.method ?? 'GET'

  if (method === 'GET' && (path === '/' || path === '/index.html')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(readFileSync(PAGE))
    return
  }
  if (method === 'GET' && path === '/api/state') return sendJson(res, 200, snapshot())

  const startMatch = /^\/api\/processes\/([\w-]+)\/start$/.exec(path)
  if (method === 'POST' && startMatch !== null) {
    try {
      await startProc(startMatch[1]!)
      return sendJson(res, 200, { ok: true })
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: (err as Error).message })
    }
  }

  const stopMatch = /^\/api\/processes\/([\w-]+)\/stop$/.exec(path)
  if (method === 'POST' && stopMatch !== null) {
    try {
      await stopProc(stopMatch[1]!)
      return sendJson(res, 200, { ok: true })
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: (err as Error).message })
    }
  }

  const restartMatch = /^\/api\/processes\/([\w-]+)\/restart$/.exec(path)
  if (method === 'POST' && restartMatch !== null) {
    try {
      await stopProc(restartMatch[1]!)
      await sleep(800)
      await startProc(restartMatch[1]!)
      return sendJson(res, 200, { ok: true })
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: (err as Error).message })
    }
  }

  const logsMatch = /^\/api\/processes\/([\w-]+)\/logs$/.exec(path)
  if (method === 'GET' && logsMatch !== null) {
    const proc = procs.get(logsMatch[1]!)
    if (proc === undefined) return sendJson(res, 404, { ok: false })
    const tail = Number(url.searchParams.get('tail') ?? '200')
    return sendJson(res, 200, { ok: true, lines: proc.logs.slice(-tail) })
  }

  if (method === 'POST' && path === '/api/stack/minimal') {
    const results: Record<string, string> = {}
    for (const id of manifest.stack) {
      try {
        await startProc(id)
        results[id] = 'ok'
      } catch (err) {
        results[id] = (err as Error).message
      }
    }
    return sendJson(res, 200, { ok: true, results })
  }

  if (method === 'POST' && path === '/api/stack/stop-all') {
    for (const proc of procs.values()) await stopProc(proc.def.id)
    return sendJson(res, 200, { ok: true })
  }

  // 桌面壳关窗口时走这里：先回响应，再收尾退出。
  // 不用 SIGINT —— Windows 上给子进程发信号不可靠，HTTP 口子最干净。
  if (method === 'POST' && path === '/api/quit') {
    sendJson(res, 200, { ok: true })
    void shutdown()
    return
  }

  const actionMatch = /^\/api\/actions\/([\w-]+)$/.exec(path)
  if (method === 'POST' && actionMatch !== null) {
    try {
      runAction(actionMatch[1]!)
      return sendJson(res, 200, { ok: true })
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: (err as Error).message })
    }
  }

  const actionLogs = /^\/api\/actions\/([\w-]+)\/logs$/.exec(path)
  if (method === 'GET' && actionLogs !== null) {
    const state = actions.get(actionLogs[1]!)
    if (state === undefined) return sendJson(res, 404, { ok: false })
    return sendJson(res, 200, { ok: true, lines: state.logs.slice(-200) })
  }

  return sendJson(res, 404, { ok: false, error: `没有这个接口：${method} ${path}` })
}

// ── 启动 ────────────────────────────────────────────────

const http = createServer((req, res) => {
  void route(req, res).catch((err: unknown) => {
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: (err as Error).message })
  })
})

const wss = new WebSocketServer({ server: http, path: '/ws' })
wss.on('connection', (socket) => {
  sockets.add(socket)
  hasHadClient = true
  idleSince = null
  socket.send(JSON.stringify({ type: 'state', data: snapshot() }))
  socket.on('close', () => {
    sockets.delete(socket)
    if (sockets.size === 0) idleSince = Date.now()
  })
})

http.listen(manifest.consolePort, '127.0.0.1', () => {
  log(`[console] http://127.0.0.1:${manifest.consolePort}`)
  log(`[console] 仓库 ${REPO}`)
  log(`[console] 绿色目录 ${RUN_ROOT}`)
  log(`[console] 本进程日志 ${join(LOG_DIR, 'server.log')}`)
  if (process.argv.includes('--open')) {
    openWindow()
    // 面板关了就把自己收掉（先等有人连上过，否则启动瞬间就会误判成空闲）
    setInterval(() => {
      if (!hasHadClient || idleSince === null) return
      if (Date.now() - idleSince < IDLE_EXIT_MS) return
      log(`[console] 面板已关闭超过 ${IDLE_EXIT_MS / 1000} 秒，退出`)
      shutdown()
    }, 2000)
  }
})

/**
 * 桌面形态：用**默认浏览器**打开自己。
 *
 * 试过的、都不行：直接 spawn `msedge --app=`（继承父进程的隐藏/最小化状态）、
 * `cmd /s /c start`（`/s` 吃掉首尾引号）、`cmd /c start` 参数数组（从 node 子进程里
 * 静默失败，Edge 窗口根本不出现）。
 * 能稳定工作的是 `cmd /c start "" <url>`：交给 shell 打开 URL，默认浏览器接住。
 *
 * 代价：是标签页不是无边框窗口。真正的桌面壳等 `electron-builder` 那批一次做对。
 * 窗口打不开也不影响后端——URL 贴在日志里，手工打开即可。
 */
function openWindow(): void {
  const url = `http://127.0.0.1:${manifest.consolePort}`
  log(`[console] 用默认浏览器打开 ${url}`)
  // 注意：三个参数分开传，不要在字符串里手工拼引号（cmd 的引号规则会吃掉它们）
  spawn(process.env.ComSpec ?? 'cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref()
}

/** 控制台退出时把拉起的进程一起收掉，别留孤儿 */
async function shutdown(): Promise<void> {
  log('[console] 关闭：停掉所有受管进程')
  const kills: Array<Promise<void>> = []
  for (const proc of procs.values()) {
    const pid = proc.pid
    if (pid === null) continue
    kills.push(
      new Promise<void>((done) => {
        const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })
        killer.on('exit', () => done())
        killer.on('error', () => done())
      }),
    )
  }
  await Promise.all(kills)
  process.exit(0)
}

process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
