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
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer, type WebSocket } from 'ws'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..')
/**
 * 包态：后端被 esbuild 打成 `<包>\app\server\server.mjs`，旁边没有 `scripts\`。
 * 这时 `REPO` 指到的不是仓库，而是**控制台这个包自己**（`<大包>\console\`）。
 * 日志要改写到用户目录，清单换成包态那份。
 */
const BUNDLED = !existsSync(join(REPO, 'scripts', 'console'))
/**
 * 大包根 —— 清单里 `${BUNDLE}` 展开成它。
 *
 * 包态**不是 `REPO`**：`REPO` 是控制台包（`<大包>\console\`），而 `${BUNDLE}\client\…`
 * 指的是**大包根**下的兄弟目录，所以得上跳一级（`<大包>`）。大包约定
 * `console\` 直接位于大包根下（见 `notes\design\交付形态.md` §2）。
 * 开发态没有"大包"，就是仓库根。
 */
const BUNDLE_ROOT = BUNDLED ? resolve(REPO, '..') : REPO
/**
 * 绿色目录根。
 *
 * 包态就是大包根（包里只有一套程序，没有"另一个绿色目录"）。
 * 开发态默认在工作区**外**的 `D:\Hust-CL-Exam-System\run`：从仓库往上三级再往下两级，
 * **不写字面盘符**——写死了换台机器就炸（见 `全局笔记/文档守则.md` §四）。
 * 换机器/换布局用 `HUST_EXAM_RUN` 覆盖。
 */
const RUN_ROOT =
  process.env.HUST_EXAM_RUN ?? (BUNDLED ? BUNDLE_ROOT : resolve(REPO, '..', '..', '..', 'Hust-CL-Exam-System', 'run'))
const PAGE = join(HERE, 'page', 'index.html')
const LOG_TAIL = 500
const HEALTH_TIMEOUT_MS = 1200
const HEALTH_INTERVAL_MS = 1000

/**
 * 自己的日志写文件，不依赖外面怎么起我。
 *
 * 为什么：这个后端常被**壳**以隐藏窗口拉起（包态是大包的 `start-console.cmd` → 壳），而隐藏窗口里的进程如果只是
 * `console.log`，输出会跑进启动它的那个控制台（在 DSH 里就是 launcher 窗口），
 * 把别人的日志搅乱；在那儿按 Ctrl+C 还会把整组一起终止。
 *
 * `HUST_CONSOLE_QUIET=1` 时**只写文件、不打屏**（给壳用）；
 * 命令行前台跑（`dev.cmd console`）时照常打屏，方便看。
 */
const LOG_DIR = BUNDLED
  ? join(process.env.LOCALAPPDATA ?? tmpdir(), 'hust-exam-console')
  : join(REPO, '_cache', 'console')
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
  /** 属于哪个组（组定义在 Manifest.groups，页面按它分区） */
  group?: string
  hint?: string
  implemented?: boolean
  kind?: 'script' | 'exe'
  script?: string
  entry?: string
  /** 配合 `kind: 'exe'`：命令行参数（Electron 壳要传 app 目录） */
  args?: string[]
  port?: number
  health?: string
  /** 有它才显示「打开」按钮（例如浏览器形态的 localhost:5730） */
  openUrl?: string
  env?: Record<string, string>
  prepare?: string
  /**
   * 同一张卡的**可选变体**（现在只有客户端：正常版 / debug 版）。
   * 选中项是后端状态：起停都用选中的那一项，刷新页面不丢（`开发控制台.md` §3.2）。
   */
  variants?: VariantDef[]
  /** 默认选中的变体 id；没写就用 `variants` 的第一个 */
  defaultVariant?: string
}

interface VariantDef {
  id: string
  name: string
  /** 覆盖卡片自己的 entry / args / env / port；没写的沿用外层 */
  entry?: string
  args?: string[]
  port?: number
  env?: Record<string, string>
}

interface GroupDef {
  id: string
  title: string
  hint?: string
  /** 组级动作（如「打包绿色目录」），按钮挂在组标题右边 */
  action?: string
  actionLabel?: string
}

interface ActionDef {
  id: string
  name: string
  hint?: string
  command: string
  args: string[]
  env?: Record<string, string>
}

interface Manifest {
  consolePort: number
  groups: GroupDef[]
  processes: ProcDef[]
  stack: string[]
  actions: ActionDef[]
}

/** 把 `${REPO}` / `${RUN}` / `${BUNDLE}` 展开；对整份清单递归处理 */
function expand<T>(value: T): T {
  if (typeof value === 'string') {
    const out = value
      .replaceAll('${REPO}', REPO)
      .replaceAll('${RUN}', RUN_ROOT)
      .replaceAll('${BUNDLE}', BUNDLE_ROOT)
    // URL 里的 '/' 是协议分隔符，不能换成反斜杠 —— 换了以后 fetch 还能凑合，
    // 但交给 `start` 打开就会失败（health / openUrl 都会踩）
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(out)) return out as unknown as T
    return (process.platform === 'win32' ? out.replaceAll('/', '\\') : out) as unknown as T
  }
  if (Array.isArray(value)) return value.map((item) => expand(item)) as unknown as T
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = expand(item)
    return out as T
  }
  return value
}

// 包态优先用同目录的包态清单（里面全是 kind:exe 的大包内程序，不依赖 pnpm）
const manifestName =
  BUNDLED && existsSync(join(HERE, 'processes.bundle.json')) ? 'processes.bundle.json' : 'processes.json'
const manifest: Manifest = expand(JSON.parse(readFileSync(join(HERE, manifestName), 'utf8')) as Manifest)

/**
 * 包态布局自检：清单里的 `${BUNDLE}\<兄弟目录>` 应当真的存在。
 *
 * 这里最容易错的是"`${BUNDLE}` 到底指哪一层"（2026-11-19 就多算了一层，
 * 清单指到 `<大包>\console\client\…`）。错了就当场喊，别等人点了按钮才发现。
 */
if (manifestName === 'processes.bundle.json') {
  // 注意：清单**已经展开过**（`${BUNDLE}` 换成绝对路径了），所以这里比的是相对位置，
  // 不能再拿 `${BUNDLE}` 去匹配（那样永远匹配不上，等于这条自检从来没跑过）
  const entries = manifest.processes.flatMap((def) => [
    def.entry,
    ...(def.variants ?? []).map((variant) => variant.entry),
  ])
  const missing = entries
    .map((entry) => {
      if (entry === undefined) return undefined
      const rel = relative(BUNDLE_ROOT, entry)
      if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return undefined
      return rel.split(/[\\/]/)[0]
    })
    .filter((segment): segment is string => segment !== undefined)
    .filter((segment, index, all) => all.indexOf(segment) === index)
    .filter((segment) => !existsSync(join(BUNDLE_ROOT, segment)))
  if (missing.length > 0) {
    log(
      `[console] 警告：大包根 ${BUNDLE_ROOT} 下找不到 ${missing.join('、')} —— ` +
        '清单里的 ${BUNDLE} 可能算错了一层（应当是 console\\ 的上一级）',
    )
  }
}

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
  /** 选中的变体 id（没有变体的卡片永远是 null） */
  variant: string | null

  // 注意：不能用 TS 的"参数属性"写法（constructor(readonly def: ProcDef)），
  // Node 的类型擦除只做删除、不做转换，那种写法会直接报 ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX
  constructor(def: ProcDef) {
    this.def = def
    // 默认变体：清单写了就用它（测试大包默认 debug 版），否则用第一个
    const wanted = def.defaultVariant
    const known = def.variants?.find((item) => item.id === wanted)
    this.variant = known?.id ?? def.variants?.[0]?.id ?? null
  }

  /** 选中的变体定义（没有就是 undefined） */
  get variantDef(): VariantDef | undefined {
    const id = this.variant
    return id === null ? undefined : this.def.variants?.find((item) => item.id === id)
  }

  /** 真正要起的 exe：变体优先，其次卡片自己 */
  get entry(): string | undefined {
    return this.variantDef?.entry ?? this.def.entry
  }

  get args(): string[] {
    return this.variantDef?.args ?? this.def.args ?? []
  }

  get env(): Record<string, string> | undefined {
    const base = this.def.env
    const extra = this.variantDef?.env
    if (base === undefined) return extra
    if (extra === undefined) return base
    return { ...base, ...extra }
  }

  get port(): number | undefined {
    return this.variantDef?.port ?? this.def.port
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
    /** 包态：页面据此隐藏开发夹具那一块（包里没有 `_cache\server-test`）*/
    bundled: BUNDLED,
    stack: manifest.stack,
    groups: manifest.groups,
    processes: manifest.processes.map((def) => {
      const p = procs.get(def.id)!
      return {
        id: def.id,
        name: def.name,
        group: def.group ?? '',
        hint: def.hint ?? '',
        implemented: def.implemented !== false,
        variants: (def.variants ?? []).map((variant) => ({ id: variant.id, name: variant.name })),
        /** 当前选中的变体（没有变体就是 null） */
        selected: p.variant,
        port: p.port ?? null,
        health: def.health ?? null,
        openUrl: def.openUrl ?? null,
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

/**
 * 子进程的环境变量。
 *
 * **必须摘掉 `ELECTRON_RUN_AS_NODE`**：包态下这个后端自己就是
 * `<包>\console\runtime\HUST-Exam-Console.exe` + `ELECTRON_RUN_AS_NODE=1` 跑起来的
 * （壳这么干，见 `console-shell/src/backend.ts`），它拉起的 exe 会原样继承这个变量
 * → 客户端、管理端这些 Electron 程序被当成 Node 跑，把 app 目录当脚本 → 立刻退出。
 * 2026-11-19 实测：管理端 `code 1`、一个字日志都没有（手工双击同一个 exe 却正常）。
 */
/**
 * 客户端那张卡当前选的是哪个版本：打包动作要跟着它走。
 * 没有变体的清单（比如只打包服务端）一律按 release。
 */
function clientEdition(): 'release' | 'debug' {
  for (const proc of procs.values()) {
    if (proc.def.variants === undefined) continue
    return proc.variant === 'debug' ? 'debug' : 'release'
  }
  return 'release'
}

/** 换变体：**必须先停**（两个版本都占 5731，同时起就是自己踩自己） */
function setVariant(id: string, variantId: string): void {
  const proc = procs.get(id)
  if (proc === undefined) throw new Error(`没有这个进程：${id}`)
  if (proc.def.variants?.some((item) => item.id === variantId) !== true) {
    throw new Error(`${proc.def.name} 没有这个变体：${variantId}`)
  }
  if (proc.state !== 'stopped') throw new Error('先停止再换版本')
  proc.variant = variantId
  broadcastState()
}

function envOf(proc: Proc): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...(proc.env ?? {}) }
  delete env.ELECTRON_RUN_AS_NODE
  return env
}

function spawnProc(proc: Proc): void {
  const def = proc.def
  const isExe = def.kind === 'exe'
  const entry = proc.entry
  if (isExe && entry === undefined) throw new Error(`${def.id} 缺少 entry`)

  const child = isExe
    ? spawn(entry!, proc.args, { cwd: dirname(entry!), env: envOf(proc), windowsHide: false })
    : spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `pnpm.cmd run ${def.script ?? ''}`], {
        cwd: REPO,
        env: envOf(proc),
        windowsHide: true,
      })

  proc.child = child
  proc.pid = child.pid ?? null
  proc.exitCode = null
  proc.healthy = false
  proc.startedAt = Date.now()
  proc.push(`$ ${isExe ? [entry, ...proc.args].join(' ') : `pnpm run ${def.script}`}`)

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

// ── 测试数据（夹具）─────────────────────────────────────
//
// 面板只做「看场次 + 三件低风险操作」：改开考时间、清交卷记录、删提交包。
// 边界见 `开发控制台.md` §5：**不动试卷内容、不动名单内容**——那些留在编辑器与 CLI。

interface Fixtures {
  configPath: string
  dataRoot: string
  examId: string
  runPath: string
  paperPath: string
  rosterPath: string
}

/**
 * 场次从「考试服务（预设数据）」那张卡的 env 反推，不硬编码路径。
 *
 * `server.json` 只给 `dataRoot`；**场次本身（examId / 文件名 / 状态 / 时间轴）一律读 `run.json`**
 * ——那是权威（ADR-030）。旧版从 `server.json` 读 `examId`，新服务端已经不认它了。
 */
function fixturePaths(): Fixtures {
  const def = manifest.processes.find((item) => item.id === 'server')
  const configPath = def?.env?.HUST_EXAM_SERVER_CONFIG
  if (configPath === undefined) throw new Error('清单里「考试服务（预设数据）」没配 HUST_EXAM_SERVER_CONFIG')
  if (!existsSync(configPath)) throw new Error(`找不到服务端配置：${configPath}`)
  const raw = JSON.parse(readFileSync(configPath, 'utf8')) as { dataRoot?: unknown }
  const dataRootRaw = String(raw.dataRoot ?? './data')
  const dataRoot = isAbsolute(dataRootRaw) ? dataRootRaw : resolve(REPO, dataRootRaw)

  const runPath = join(dataRoot, 'run.json')
  const run = readRunFile(runPath)
  if (run === null) {
    throw new Error(`场次还没建：${runPath} 不存在（先跑一次 scripts\\make_test_exam.ps1）`)
  }
  return {
    configPath,
    dataRoot,
    examId: run.examId,
    runPath,
    paperPath: join(dataRoot, run.paperFile),
    rosterPath: join(dataRoot, run.rosterFile),
  }
}

interface RunFile {
  examId: string
  status: string
  startAt: string
  endAt: string
  paperFile: string
  rosterFile: string
  publishedAt: string | null
  startedAt: string | null
  endedAt: string | null
  [key: string]: unknown
}

/** 读 `run.json`；读不到 / 缺关键字段就当没有（面板会提示去造一份）*/
function readRunFile(path: string): RunFile | null {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<RunFile>
    if (typeof raw.examId !== 'string' || raw.examId === '') return null
    if (typeof raw.status !== 'string' || raw.status === '') return null
    return {
      examId: raw.examId,
      status: raw.status,
      startAt: String(raw.startAt ?? ''),
      endAt: String(raw.endAt ?? ''),
      paperFile: String(raw.paperFile ?? `${raw.examId}-paper.json`),
      rosterFile: String(raw.rosterFile ?? 'students.json'),
      publishedAt: raw.publishedAt ?? null,
      startedAt: raw.startedAt ?? null,
      endedAt: raw.endedAt ?? null,
    }
  } catch {
    return null
  }
}

/** 安全阀：只肯动 `_cache\` 下的场次目录 */
function assertFixtureDir(dataRoot: string): void {
  const cacheRoot = join(REPO, '_cache').toLowerCase()
  if (resolve(dataRoot).toLowerCase().startsWith(cacheRoot)) return
  throw new Error(`拒绝操作：${resolve(dataRoot)} 不在 _cache\\ 下`)
}

function isoLocal(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  const offsetMin = -date.getTimezoneOffset()
  const sign = offsetMin >= 0 ? '+' : '-'
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(Math.abs(offsetMin) / 60))}:${pad(Math.abs(offsetMin) % 60)}`
  )
}

interface PaperFile {
  title?: unknown
  startAt?: unknown
  endAt?: unknown
  [key: string]: unknown
}

function readPaper(path: string): PaperFile {
  return JSON.parse(readFileSync(path, 'utf8')) as PaperFile
}

function countFiles(dir: string): number {
  if (!existsSync(dir)) return 0
  let total = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    total += entry.isDirectory() ? countFiles(full) : 1
  }
  return total
}

function countDirs(dir: string): number {
  if (!existsSync(dir)) return 0
  return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).length
}

/**
 * 8080 上**真正在跑**的是哪一场。
 *
 * 开发控制台的测试数据区只认它自己那张卡的数据根（`_cache\server-test`），
 * 但考试可能是**管理端**开的（数据根在管理端自己的 `data\` 下，不在夹具目录里）。
 * 两者不是同一个目录时，面板上的"清空交卷记录"看起来就像没生效——
 * 2026-11-15 用户就这么被坑了一次。所以这里读一下 `/api/meta` 的 examId，
 * 对不上就明说，并且把四个动作按钮禁掉。
 */
async function liveExam(): Promise<{ up: boolean; status: string | null; examId: string | null }> {
  try {
    const res = await fetch('http://127.0.0.1:8080/api/meta', { signal: AbortSignal.timeout(800) })
    if (!res.ok) return { up: false, status: null, examId: null }
    const body = (await res.json()) as { data?: { status?: string; exam?: { examId?: string } } }
    return {
      up: true,
      status: body.data?.status ?? null,
      examId: body.data?.exam?.examId ?? null,
    }
  } catch {
    return { up: false, status: null, examId: null }
  }
}

async function fixturesView(): Promise<unknown> {
  const fx = fixturePaths()
  // 8080 上真正在跑的是哪一场：与管理端开的场次可能不是同一个数据根
  const live = await liveExam()
  const run = readRunFile(fx.runPath)
  const paper = existsSync(fx.paperPath) ? readPaper(fx.paperPath) : null
  const roster = existsSync(fx.rosterPath)
    ? (JSON.parse(readFileSync(fx.rosterPath, 'utf8')) as { students?: unknown })
    : { students: [] }
  const subsDir = join(fx.dataRoot, 'submissions')
  const batchesDir = join(fx.dataRoot, 'batches')
  const batches = existsSync(batchesDir)
    ? readdirSync(batchesDir, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => {
          const full = join(batchesDir, entry.name)
          return { name: entry.name, size: statSync(full).size, mtime: statSync(full).mtimeMs }
        })
        .sort((a, b) => b.mtime - a.mtime)
    : []

  return {
    configPath: fx.configPath,
    dataRoot: fx.dataRoot,
    examId: fx.examId,
    live,
    // 状态与时间轴只认 run.json（ADR-030）；试卷文件只贡献"卷名"
    run:
      run === null
        ? null
        : {
            status: run.status,
            startAt: run.startAt,
            endAt: run.endAt,
            publishedAt: run.publishedAt,
          },
    paper:
      paper === null
        ? null
        : { file: basename(fx.paperPath), title: String(paper.title ?? '') },
    students: Array.isArray(roster.students) ? roster.students : [],
    submissions: { students: countDirs(subsDir), files: countFiles(subsDir) },
    batches,
  }
}

/** 停 → 起，等新的健康。改完文件必须重启：服务端是启动时把配置与试卷读进内存的 */
async function restartProc(id: string): Promise<void> {
  await stopProc(id)
  await sleep(300)
  await startProc(id)
}

/**
 * 「30 秒后开考」：改**场次**（`run.json`）的时间轴并置为 `ready`，然后重启服务端。
 *
 * 为什么连状态一起改：`idle` 的场次学生连登录页都进不去，只改开考时刻什么也看不到。
 * 这一步等价于管理端的「准备开始考试 + 把开考定在 30 秒后」。
 * 试卷文件一个字不碰。
 */
async function startInThirtySeconds(): Promise<{ startAt: string; endAt: string; status: string }> {
  const fx = fixturePaths()
  assertFixtureDir(fx.dataRoot)
  const run = readRunFile(fx.runPath)
  if (run === null) throw new Error(`找不到场次文件：${fx.runPath}`)
  const start = new Date(Date.now() + 30_000)
  const end = new Date(start.getTime() + 20 * 60_000)
  const next: RunFile = {
    ...run,
    status: 'ready',
    startAt: isoLocal(start),
    endAt: isoLocal(end),
    publishedAt: run.status === 'idle' ? isoLocal(new Date()) : (run.publishedAt ?? isoLocal(new Date())),
    startedAt: null,
    endedAt: null,
  }
  writeFileSync(fx.runPath, JSON.stringify(next, null, 2), 'utf8')
  await restartProc('server')
  return { startAt: next.startAt, endAt: next.endAt, status: next.status }
}

/** 清交卷记录：删 submissions\ 与 tokens.json（token 是跟回执配套的，留着会互相矛盾）*/
async function clearSubmissions(): Promise<{ students: number; files: number }> {
  const fx = fixturePaths()
  assertFixtureDir(fx.dataRoot)
  const subsDir = join(fx.dataRoot, 'submissions')
  const students = countDirs(subsDir)
  const files = countFiles(subsDir)
  rmSync(subsDir, { recursive: true, force: true })
  rmSync(join(fx.dataRoot, 'tokens.json'), { force: true })
  await restartProc('server')
  return { students, files }
}

/** 删提交包：只删 batches\*.zip，不动 submissions（那些是原始提交） */
function deleteBatches(): { files: number; names: string[] } {
  const fx = fixturePaths()
  assertFixtureDir(fx.dataRoot)
  const dir = join(fx.dataRoot, 'batches')
  const names = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.zip')) : []
  for (const name of names) rmSync(join(dir, name), { force: true })
  return { files: names.length, names }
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

  // 动作参数里的 `${EDITION}` / `${EDITION_SUFFIX}` 在**点的时候**才换：
  // 打包哪一份取决于客户端卡当时选的是哪个变体（清单里不能写死）。
  const edition = clientEdition()
  const args = def.args.map((item) =>
    item.replaceAll('${EDITION}', edition).replaceAll('${EDITION_SUFFIX}', edition === 'debug' ? '-debug' : ''),
  )
  const child = spawn(def.command, args, {
    cwd: REPO,
    windowsHide: true,
    // 动作也要能拿到自己的配置（例如打批次包要读 server.json）
    env: { ...process.env, ...(def.env ?? {}) },
  })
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

  // 换变体（正常版 / debug 版）：必须先停
  const variantMatch = /^\/api\/processes\/([\w-]+)\/variant$/.exec(path)
  if (method === 'POST' && variantMatch !== null) {
    try {
      setVariant(variantMatch[1]!, url.searchParams.get('v') ?? '')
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

  // ── 测试数据（夹具）────────────────────────────────────

  if (method === 'GET' && path === '/api/fixtures') {
    try {
      return sendJson(res, 200, { ok: true, data: await fixturesView() })
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: (err as Error).message })
    }
  }

  if (method === 'POST' && path === '/api/fixtures/start-soon') {
    try {
      return sendJson(res, 200, { ok: true, ...(await startInThirtySeconds()) })
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: (err as Error).message })
    }
  }

  if (method === 'POST' && path === '/api/fixtures/clear-submissions') {
    try {
      return sendJson(res, 200, { ok: true, ...(await clearSubmissions()) })
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: (err as Error).message })
    }
  }

  if (method === 'POST' && path === '/api/fixtures/delete-batches') {
    try {
      return sendJson(res, 200, { ok: true, ...deleteBatches() })
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: (err as Error).message })
    }
  }

  // 「浏览器」卡的「打开」：交给 shell 打开 URL。
  // 直接 spawn 浏览器会继承父进程的显示状态（最小化/隐藏），见 开发控制台.md §6.1 ③
  if (method === 'POST' && path === '/api/open-web') {
    const def = manifest.processes.find((item) => item.id === 'web')
    if (def?.openUrl === undefined) return sendJson(res, 400, { ok: false, error: '清单里没有 openUrl' })
    spawn(process.env.ComSpec ?? 'cmd.exe', ['/c', 'start', '', def.openUrl], {
      detached: true,
      stdio: 'ignore',
    }).unref()
    return sendJson(res, 200, { ok: true, url: def.openUrl })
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
