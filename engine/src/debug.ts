/**
 * 调试会话：编译 → 起适配器 → DAP 握手 → 之后一直在中间翻译。
 *
 * 前端的九个方法在这里落地；DAP 的原始结构不出去（`stackFrames[].source.path`
 * 这种绝对路径会被翻成工作区相对路径，学生代码之外的帧直接丢）。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  cleanBuild,
  compileQuestion,
  getPack,
  materializeWorkspace,
  pathsOf,
  type LanguagePack,
} from '@hust-exam/runner-core'
import type {
  BuildDiagnostic,
  DebugEvent,
  DebugFrame,
  DebugScope,
  DebugStartParams,
  DebugVariable,
} from '@hust-exam/shared'
import { DapClient, type DapEvent } from './dap/client.ts'
import { startDebugpyAdapter, startGdbAdapter, type AdapterHandle } from './dap/adapters.ts'
import { ensureWorkspaceGranted, sandboxSpec } from './sandbox.ts'

export interface DebugSession {
  readonly id: string
  setBreakpoints(path: string, lines: number[]): Promise<number[]>
  continue(threadId: number): Promise<void>
  next(threadId: number): Promise<void>
  stepIn(threadId: number): Promise<void>
  stepOut(threadId: number): Promise<void>
  pause(threadId: number): Promise<void>
  stackTrace(threadId: number): Promise<DebugFrame[]>
  scopes(frameId: number): Promise<DebugScope[]>
  variables(variablesReference: number): Promise<DebugVariable[]>
  stop(): Promise<void>
}

export type DebugStartOutcome =
  | { ok: true; session: DebugSession }
  | { ok: false; diagnostics: BuildDiagnostic[]; message: string }

/** 等 `initialized` 事件：gdb 与 debugpy 都会发，但别为它卡住启动 */
const INIT_TIMEOUT_MS = 5_000

export async function startDebug(
  params: DebugStartParams,
  onEvent: (event: DebugEvent) => void,
): Promise<DebugStartOutcome> {
  const pack = getPack(params.language)
  if (!pack) return { ok: false, diagnostics: [], message: `未知语言：${params.language}` }
  if (pack.available === false) {
    return { ok: false, diagnostics: [], message: `语言不可用：${pack.unavailableReason ?? pack.id}` }
  }

  const paths = pathsOf(params.examId, params.questionId)

  let entryFile: string
  try {
    entryFile = resolveEntry(pack, params)
  } catch (err) {
    return { ok: false, diagnostics: [], message: (err as Error).message }
  }

  try {
    await materializeWorkspace(paths, params.files)
    await cleanBuild(paths)
  } catch (err) {
    return { ok: false, diagnostics: [], message: (err as Error).message }
  }

  // 编译：和运行测试同一条前置，只多一个 -g（解释型语言会忽略它）
  // 会话目录先授权给容器身份——编译要写 build\，gdb 与 inferior 也要在里面读写
  await ensureWorkspaceGranted(dirname(paths.sessionDir))
  const built = await compileQuestion({
    pack,
    paths,
    entryFile,
    extraArgs: [...(params.compileArgs ?? []), '-g'],
    sandbox: sandboxSpec(),
  })
  if (!built.ok) {
    return { ok: false, diagnostics: built.diagnostics, message: built.reason ?? '编译失败' }
  }

  onEvent({ type: 'starting' })

  // 调试输入写成文件：C 侧靠 `run < 该文件`，Python 侧靠管道（写完即 EOF）
  await mkdir(paths.buildDir, { recursive: true })
  const stdinFile = join(paths.buildDir, 'debug-stdin.txt')
  await writeFile(stdinFile, params.stdin ?? '', 'utf8')

  const isPython = pack.compile === undefined
  let adapter: AdapterHandle
  try {
    adapter = isPython
      ? await startDebugpyAdapter({
          scriptPath: join(paths.workspaceDir, entryFile),
          cwd: paths.workspaceDir,
          stdinText: params.stdin ?? '',
        })
      : startGdbAdapter({ sandbox: sandboxSpec(), cwd: paths.workspaceDir })
  } catch (err) {
    return { ok: false, diagnostics: [], message: `调试适配器起不来：${(err as Error).message}` }
  }

  const client = new DapClient({ input: adapter.input, output: adapter.output })
  const session = new Session(String(params.examId) + ':' + params.questionId, client, adapter, paths.workspaceDir, onEvent)
  // C 侧握手期间先静音：gdb 会先吐版本横幅、再停在 main 入口（为了能绑断点），
  // 这两件事都不是给学生看的。放行点见下面 `session.mute(false)`。
  if (!isPython) session.mute(true)

  try {
    // ★ 监听要在发 initialize **之前**注册：gdb 会在 initialize 的响应后立刻发 `initialized`，
    //   晚一步注册就永远收不到（只能吃满 5 秒超时，白白拖慢每一次启动）。
    const initialized = waitForEvent(client, 'initialized', INIT_TIMEOUT_MS)
    await client.request('initialize', {
      clientID: 'hust-exam',
      adapterID: isPython ? 'debugpy' : 'gdb',
      linesStartAt1: true,
      columnsStartAt1: true,
      pathFormat: 'path',
    })

    // ★ launch / attach 是 DAP 的"延迟请求"：响应要等 configurationDone 之后才发
    //   （gdb 的实现是 _LaunchOrAttachDeferredRequest）。所以这里**不能 await**，
    //   否则必然卡到 15 秒超时——第一版就是这么错的。
    const launched = isPython
      ? // debugpy 已经带着脚本在等客户端，所以是 attach 语义
        client.request('attach', { justMyCode: false })
      : client.request('launch', {
          program: built.exePath,
          cwd: paths.workspaceDir,
          // 见 notes/design/客户端/调试.md §3：这是给 gdb 打的补丁唯一的落点
          stdin: stdinFile,
          // ★ 必须先停在 main：gdb 的 launch 是延迟请求，configurationDone 之前
          //   它连 `file` 都还没执行。那时设的断点全是未绑定（返回 line: null），
          //   程序跑起来不会停 —— 第一版就是这么"调试卡在运行中"的。
          stopAtBeginningOfMainSubprogram: true,
        })
    launched.catch(() => {
      /* 真正的错误在下面 await；这里只防未处理的 rejection */
    })

    await initialized

    if (isPython) {
      // debugpy 在 configurationDone 之后才开始跑脚本，所以断点这时候设得上
      await session.applyAllBreakpoints(params.breakpoints)
      await client.request('configurationDone', {})
      await launched
    } else {
      // C：先让 gdb 把程序载入并停在 main 入口，再设断点，然后放它跑到断点。
      // ★ 等"停在 main"的监听也要在 configurationDone **之前**注册：那条 stopped 就在
      //   configurationDone 之后立刻到，晚注册同样会漏。
      const entryStop = waitForStop(client, 5_000)
      await client.request('configurationDone', {})
      // 这一次 stopped 是"为了能设断点"的握手。转发给界面会让它闪一下 main 入口、
      // 而且前端拿到它就去拉栈，那时程序已经 continue 了 —— gdb 回 `notStopped`，
      // 界面上就留一条假错误（2026-11-19 真机上就是这么冒出来的）。
      const entryThread = await entryStop
      if (entryThread === null) {
        // 等不到"停在 main"就说明程序根本没按调试方式跑起来（最常见的根因是
        // 容器里找不到随包运行库，见 `dap/adapters.ts` 里 PATH 那段）。
        // 这时候**不能**假装成功：界面会以为在调试，实际上程序已经退出。
        const detail = adapter.diagnostics().trim()
        client.dispose()
        adapter.kill()
        return {
          ok: false,
          diagnostics: [],
          message: `调试器没有停在 main：程序没能按调试方式启动${detail === '' ? '' : `\n${detail}`}`,
        }
      }
      await session.applyAllBreakpoints(params.breakpoints)
      session.mute(false)
      await client.request('continue', { threadId: entryThread })
      await launched
    }
  } catch (err) {
    const detail = adapter.diagnostics().trim()
    client.dispose()
    adapter.kill()
    return {
      ok: false,
      diagnostics: [],
      message: `调试启动失败：${(err as Error).message}${detail === '' ? '' : `\n${detail}`}`,
    }
  }

  // 适配器自己死掉（崩溃、被关）也要收尾，否则前端一直以为还在调试。
  // 主动 stop 过就别再补一条 terminated —— 前端会看到重复的收尾事件。
  adapter.onExit(() => {
    client.dispose()
    if (session.isClosed) return
    onEvent({ type: 'terminated' })
  })

  return { ok: true, session }
}

class Session implements DebugSession {
  readonly id: string
  private readonly client: DapClient
  private readonly adapter: AdapterHandle
  private readonly workspaceDir: string
  private readonly onEvent: (event: DebugEvent) => void
  /** 断点按文件存一份：`setBreakpoints` 是"整体替换该文件" */
  private readonly breakpoints = new Map<string, number[]>()
  private closed = false
  /** 静音：握手期间适配器自己的事件（版本横幅、停在 main 入口）不给界面看 */
  private muted = false

  constructor(
    id: string,
    client: DapClient,
    adapter: AdapterHandle,
    workspaceDir: string,
    onEvent: (event: DebugEvent) => void,
  ) {
    this.id = id
    this.client = client
    this.adapter = adapter
    this.workspaceDir = workspaceDir
    this.onEvent = onEvent

    client.onEvent((event) => {
      void this.handleDapEvent(event)
    })
  }

  async setBreakpoints(path: string, lines: number[]): Promise<number[]> {
    this.breakpoints.set(path, lines)
    return this.applyBreakpoints(path, lines)
  }

  async applyAllBreakpoints(list: Array<{ path: string; line: number }>): Promise<void> {
    const byFile = new Map<string, number[]>()
    for (const item of list) {
      const lines = byFile.get(item.path) ?? []
      lines.push(item.line)
      byFile.set(item.path, lines)
    }
    for (const [path, lines] of byFile) {
      this.breakpoints.set(path, lines)
      await this.applyBreakpoints(path, lines)
    }
  }

  async continue(threadId: number): Promise<void> {
    await this.client.request('continue', { threadId })
  }

  async next(threadId: number): Promise<void> {
    await this.client.request('next', { threadId })
  }

  async stepIn(threadId: number): Promise<void> {
    await this.client.request('stepIn', { threadId })
  }

  async stepOut(threadId: number): Promise<void> {
    await this.client.request('stepOut', { threadId })
  }

  async pause(threadId: number): Promise<void> {
    await this.client.request('pause', { threadId })
  }

  async stackTrace(threadId: number): Promise<DebugFrame[]> {
    const body = await this.client.request<{ stackFrames?: Array<Record<string, unknown>> }>('stackTrace', { threadId })
    const frames: DebugFrame[] = []
    for (const raw of body.stackFrames ?? []) {
      const source = raw.source as { path?: string } | undefined
      const rel = this.toRelative(source?.path ?? '')
      if (rel === null) continue // 适配器自己的帧（runpy、_pydevd_*）不进界面
      frames.push({
        id: Number(raw.id ?? 0),
        name: String(raw.name ?? '?'),
        source: rel,
        line: Number(raw.line ?? 0),
        column: Number(raw.column ?? 0),
      })
    }
    return frames
  }

  async scopes(frameId: number): Promise<DebugScope[]> {
    const body = await this.client.request<{ scopes?: Array<Record<string, unknown>> }>('scopes', { frameId })
    return (body.scopes ?? []).map((raw) => ({
      name: String(raw.name ?? '?'),
      variablesReference: Number(raw.variablesReference ?? 0),
      expensive: raw.expensive === true,
    }))
  }

  async variables(variablesReference: number): Promise<DebugVariable[]> {
    const body = await this.client.request<{ variables?: Array<Record<string, unknown>> }>('variables', {
      variablesReference,
    })
    return (body.variables ?? []).map((raw) => ({
      name: String(raw.name ?? '?'),
      value: String(raw.value ?? ''),
      variablesReference: Number(raw.variablesReference ?? 0),
    }))
  }

  /** 主动 stop 过之后，适配器的 exit 不该再补一条 terminated */
  get isClosed(): boolean {
    return this.closed
  }

  /** 握手期间静音：这段里的事件是调试器自己在说话，不是给学生看的 */
  mute(on: boolean): void {
    this.muted = on
  }

  async stop(): Promise<void> {
    if (this.closed) return
    this.closed = true
    try {
      await this.client.request('disconnect', { terminateDebuggee: true })
    } catch {
      /* 对面可能已经死了 */
    }
    this.client.dispose()
    this.adapter.kill()
  }

  private async applyBreakpoints(path: string, lines: number[]): Promise<number[]> {
    const body = await this.client.request<{
      breakpoints?: Array<Record<string, unknown>>
    }>('setBreakpoints', {
      source: { path: join(this.workspaceDir, path) },
      breakpoints: lines.map((line) => ({ line })),
    })
    const verified: number[] = []
    for (const item of body.breakpoints ?? []) {
      if (item.verified === true) verified.push(Number(item.line ?? 0))
    }
    return verified
  }

  private async handleDapEvent(event: DapEvent): Promise<void> {
    // 静音只针对"握手期间的噪声"（版本横幅、停在 main 入口那一下、随后的 continue）。
    // ★ `exited` / `terminated` **永远转发**：程序结束了而界面不知道，就会一直显示
    //   "运行中"，学生怎么点都没反应（2026-11-20 就是这么卡住的）。
    if (this.muted && (event.event === 'output' || event.event === 'stopped' || event.event === 'continued')) {
      return
    }
    switch (event.event) {
      case 'continued':
        this.onEvent({ type: 'continued', threadId: Number(event.body?.threadId ?? 1) })
        return

      case 'output': {
        const category = String(event.body?.category ?? 'stdout')
        const text = stripAdapterNoise(String(event.body?.output ?? ''))
        if (text === '') return
        this.onEvent({
          type: 'output',
          category: category === 'stderr' ? 'stderr' : category === 'console' ? 'console' : 'stdout',
          text,
        })
        return
      }

      case 'exited': {
        const code = event.body?.exitCode
        this.onEvent({ type: 'exited', exitCode: typeof code === 'number' ? code : null })
        return
      }

      case 'terminated':
        this.onEvent({ type: 'terminated' })
        return

      case 'stopped': {
        const threadId = Number(event.body?.threadId ?? 1)
        // DAP 的 stopped 不带位置，要再问一次栈顶
        let path: string | undefined
        let line: number | undefined
        try {
          const top = (await this.stackTrace(threadId))[0]
          if (top !== undefined) {
            path = top.source
            line = top.line
          }
        } catch {
          /* 拿不到位置也要把 stopped 报出去 */
        }
        this.onEvent({
          type: 'stopped',
          reason: String(event.body?.reason ?? 'breakpoint'),
          threadId,
          path,
          line,
        })
        return
      }

      default:
        return
    }
  }

  /** 绝对路径 → 工作区相对路径；不在工作区里就返回 null（内部帧） */
  private toRelative(abs: string): string | null {
    if (abs === '') return null
    const normalized = abs.replace(/\\/g, '/')
    const root = this.workspaceDir.replace(/\\/g, '/')
    // Windows 路径大小写不敏感
    if (normalized.toLowerCase() === root.toLowerCase()) return null
    if (!normalized.toLowerCase().startsWith(`${root.toLowerCase()}/`)) return null
    return normalized.slice(root.length + 1)
  }

  /** 给外部看当前断点表（调试面板刷新用） */
  breakpointMap(): ReadonlyMap<string, number[]> {
    return this.breakpoints
  }
}

/**
 * 调试器自己说的话（gdb 的线程/进程通知、断点落址），不该出现在学生的「终端」里。
 * 只按行丢这些固定形状；学生程序打印的内容原样保留。
 */
const ADAPTER_NOISE =
  /^(?:\[(?:New Thread|Thread|Inferior|Switching to)[^\]]*\]|Breakpoint \d+ at |No symbol table is loaded|Reading symbols from )/

function stripAdapterNoise(text: string): string {
  if (text === '') return ''
  const kept: string[] = []
  for (const line of text.split('\n')) {
    if (line === '') continue
    if (ADAPTER_NOISE.test(line)) continue
    kept.push(line)
  }
  return kept.length === 0 ? '' : kept.join('\n') + '\n'
}

function resolveEntry(pack: LanguagePack, params: DebugStartParams): string {
  const files = Array.isArray(params.files) ? params.files : []
  if (params.entryFile !== undefined && params.entryFile !== '') {
    if (files.some((item) => item.path === params.entryFile)) return params.entryFile
    throw new Error(`入口文件不存在：${params.entryFile}`)
  }
  const hit = files.find((item) => pack.extensions.some((ext) => item.path.toLowerCase().endsWith(ext)))
  if (!hit) throw new Error(`没有 ${pack.extensions.join(' / ')} 文件`)
  return hit.path
}

function waitForEvent(client: DapClient, name: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      off()
      resolve()
    }, timeoutMs)
    const off = client.onEvent((event) => {
      if (event.event !== name) return
      clearTimeout(timer)
      off()
      resolve()
    })
  })
}

/** 等第一次 stopped（停在 main 入口用），拿它的 threadId；超时返回 null */
function waitForStop(client: DapClient, timeoutMs: number): Promise<number | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      off()
      resolve(null)
    }, timeoutMs)
    const off = client.onEvent((event) => {
      if (event.event !== 'stopped') return
      clearTimeout(timer)
      off()
      resolve(Number(event.body?.threadId ?? 1))
    })
  })
}
