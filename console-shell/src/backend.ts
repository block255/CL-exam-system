/**
 * 控制台后端（Node 进程）的生命周期：探测、拉起、优雅退出。
 *
 * 壳只管这一件事，进程监督与页面都在 `scripts/console/` 里。
 *
 * 两条约定：
 *  1. **端口上已经有后端就复用**，不硬起第二个（否则 EADDRINUSE 崩一脸）。
 *  2. 退出走 `POST /api/quit`：Windows 上给子进程发 SIGINT 不可靠，这是最干净的口子。
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'

export interface ProcView {
  id: string
  name: string
  state: string
  implemented?: boolean
}

export interface StateView {
  processes: ProcView[]
}

export interface BackendOptions {
  /** 仓库根：从这里起后端、探活地址也由它决定 */
  repo: string
  port: number
  /** 壳的日志（后端 stdout/stderr 也往这里写） */
  log: (line: string) => void
  /** 没主动停它，它自己退了 */
  onUnexpectedExit: (code: number | null) => void
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms))
}

export class ConsoleBackend {
  readonly base: string
  private child: ChildProcess | null = null
  private stopping = false
  private opts: BackendOptions

  constructor(opts: BackendOptions) {
    this.opts = opts
    this.base = `http://127.0.0.1:${opts.port}`
  }

  /** 后端是我们拉起来的（= 关壳时要负责收掉） */
  get owned(): boolean {
    return this.child !== null
  }

  /** 读一次状态；连不上返回 null（不用抛异常，调用方按 null 处理） */
  async state(timeoutMs = 1000): Promise<StateView | null> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetch(`${this.base}/api/state`, { signal: controller.signal })
      if (!res.ok) return null
      const body = (await res.json()) as { processes?: unknown }
      return Array.isArray(body.processes) ? (body as StateView) : null
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  /** 确保有一个能用的后端：有就复用，没有就拉起。返回 null 表示准备好，否则是给人看的失败原因 */
  async ensure(): Promise<string | null> {
    if ((await this.state(1200)) !== null) {
      this.opts.log('[backend] 5740 上已有后端，直接复用')
      return null
    }

    // 包态：后端被 esbuild 打成 `<app>\server\server.mjs`，用 Electron 自带的 Node 跑
    // （别人的机器既没有这个仓库，也不一定有系统 Node）
    const bundled = join(app.getAppPath(), 'server', 'server.mjs')
    const useBundled = existsSync(bundled)
    const entry = useBundled ? bundled : join(this.opts.repo, 'scripts', 'console', 'server.ts')
    this.opts.log(`[backend] 拉起后端：${useBundled ? '包内' : 'node'} ${entry}`)
    const child = useBundled
      ? spawn(process.execPath, [bundled], {
          cwd: dirname(bundled),
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        })
      : spawn('node', [entry], {
          cwd: this.opts.repo,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
    this.child = child
    this.stopping = false

    const pipe = (chunk: Buffer): void => {
      for (const line of chunk.toString('utf8').split('\n')) {
        const text = line.trimEnd()
        if (text !== '') this.opts.log(`[backend] ${text}`)
      }
    }
    child.stdout?.on('data', pipe)
    child.stderr?.on('data', pipe)
    child.on('error', (err) => this.opts.log(`[backend] 启动失败：${err.message}`))
    child.on('exit', (code) => {
      this.child = null
      if (!this.stopping) this.opts.onUnexpectedExit(code)
    })

    // 冷启动要建 WS、读清单、探活一轮；10 秒足够，超过就是真出问题了
    for (let i = 0; i < 50; i += 1) {
      await sleep(200)
      if (this.child === null) return '后端启动后立刻退出了（看 _cache\\console\\server.log）'
      if ((await this.state(800)) !== null) return null
    }
    return '后端 10 秒内没有就绪（端口被占？看 _cache\\console\\server.log）'
  }

  /** 优雅退出：先请后端自己收尾（它会 taskkill 掉所有受管进程），超时再强杀。返回耗时毫秒 */
  async quit(waitMs = 4000): Promise<number> {
    this.stopping = true
    const t0 = Date.now()
    try {
      await fetch(`${this.base}/api/quit`, { method: 'POST', signal: AbortSignal.timeout(2000) })
    } catch {
      /* 后端已经不在也无所谓 */
    }

    const child = this.child
    if (child !== null && typeof child.pid === 'number') {
      const exited = await this.waitExit(child, waitMs)
      if (!exited) {
        this.opts.log('[backend] 没在时间内退出，强制结束')
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
        this.child = null
      }
      return Date.now() - t0
    }

    // 复用来的后端：它不归我们管，等端口释放就算完
    for (let i = 0; i < 30; i += 1) {
      if ((await this.state(200)) === null) break
      await sleep(100)
    }
    return Date.now() - t0
  }

  private waitExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
    return new Promise((done) => {
      if (child.exitCode !== null) return done(true)
      const timer = setTimeout(() => {
        child.off('exit', onExit)
        done(false)
      }, timeoutMs)
      const onExit = (): void => {
        clearTimeout(timer)
        done(true)
      }
      child.once('exit', onExit)
    })
  }
}
