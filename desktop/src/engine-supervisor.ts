/**
 * 引擎进程的监护人：起来、等它就绪、崩了拉起来、退出时收干净。
 *
 * 为什么值得单独一个文件：这堆逻辑（端口探测、健康等待、重启退避）最容易出 bug，
 * 而它又完全不需要窗口 —— 以后控制台也能直接复用这个类。
 *
 * 三条设计取舍：
 *  1. **端口被自己的引擎占着就复用**，不重复启动。好处是壳崩了留下的孤儿引擎
 *     不会让下一次启动失败（学生机重启后不用人工清进程）。
 *  2. **引擎跑在 Electron 自带的 Node 里**（`ELECTRON_RUN_AS_NODE`），
 *     所以机房机器不需要装 Node —— 实测 Electron 45 的 Node 是 24.22.2，能直接跑 .ts。
 *  3. **重启有上限**（3 次，退避 1s/2s/4s）。无限重启只会把日志刷爆，
 *     而且真出问题时界面上那句"起不来"比一个永远转圈的界面有用。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { request } from 'node:http'

export type EngineState = 'starting' | 'ready' | 'restarting' | 'failed' | 'stopped'

export interface EngineStatus {
  state: EngineState
  port: number
  message?: string
}

export interface SupervisorOptions {
  entry: string
  toolsRoot: string
  /** 容器宿主（沙箱用）；引擎那边拿不到就自己按仓库 `打包暂存\runner-host\` 猜 */
  runnerHost: string
  dataRoot: string
  port: number
  onChange: (status: EngineStatus) => void
  log: (scope: string, text: string) => void
  logEngine: (chunk: string) => void
}

/** 引擎 /health 里的 name 字段，用来判断"占着端口的是不是我们自己人" */
const ENGINE_NAME = 'hust-exam-engine'
const HEALTH_TIMEOUT_MS = 1200
const READY_TIMEOUT_MS = 25_000
const READY_POLL_MS = 250
const MAX_RESTARTS = 3

type Probe = { kind: 'ours' } | { kind: 'other'; name: string } | { kind: 'free' }

function probe(port: number): Promise<Probe> {
  return new Promise((resolve) => {
    const req = request({ host: '127.0.0.1', port, path: '/health', timeout: HEALTH_TIMEOUT_MS }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => {
        body += chunk
      })
      res.on('end', () => {
        try {
          const info = JSON.parse(body) as { name?: string }
          resolve(info.name === ENGINE_NAME ? { kind: 'ours' } : { kind: 'other', name: String(info.name ?? '未知程序') })
        } catch {
          resolve({ kind: 'other', name: '端口有响应但不是引擎' })
        }
      })
    })
    req.on('timeout', () => {
      req.destroy()
      resolve({ kind: 'other', name: '端口被占用但不应答 HTTP' })
    })
    req.on('error', (err: NodeJS.ErrnoException) => {
      resolve(err.code === 'ECONNREFUSED' ? { kind: 'free' } : { kind: 'other', name: err.code ?? err.message })
    })
    req.end()
  })
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export class EngineSupervisor {
  private child: ChildProcess | null = null
  private last: EngineStatus
  private stopping = false
  private restarts = 0
  /** true = 复用了已经在跑的引擎（不是本次启动的），退出时不要杀它 */
  private reused = false

  constructor(private readonly opts: SupervisorOptions) {
    this.last = { state: 'starting', port: opts.port }
  }

  status(): EngineStatus {
    return this.last
  }

  private set(state: EngineState, message?: string): void {
    this.last = { state, port: this.opts.port, ...(message !== undefined ? { message } : {}) }
    this.opts.onChange(this.last)
  }

  /** 启动（幂等：已经在跑就直接返回 ready） */
  async start(): Promise<void> {
    if (this.last.state === 'ready') return
    this.stopping = false
    this.set('starting')

    const p = await probe(this.opts.port)
    if (p.kind === 'ours') {
      this.reused = true
      this.opts.log('engine', `端口 ${this.opts.port} 上已有一个引擎在跑，直接复用（可能是上次残留）`)
      this.set('ready')
      return
    }
    if (p.kind === 'other') {
      const msg = `端口 ${this.opts.port} 被别的程序占用了（${p.name}）`
      this.opts.log('engine', msg)
      this.set('failed', msg)
      return
    }

    this.spawnEngine()
    const ready = await this.waitReady()
    if (!ready) {
      const msg = `引擎在 ${READY_TIMEOUT_MS / 1000} 秒内没有就绪`
      this.opts.log('engine', msg)
      this.killChild()
      this.set('failed', msg)
      return
    }
    this.restarts = 0
    this.reused = false
    this.set('ready')
  }

  /** 退出时调用：标记为主动停止，避免触发自动重启 */
  stop(): void {
    this.stopping = true
    if (this.reused) {
      this.opts.log('engine', '引擎是复用来的，不随壳退出而结束')
    } else {
      this.killChild()
    }
    this.set('stopped')
  }

  private spawnEngine(): void {
    this.opts.log('engine', `启动引擎：${this.opts.entry}`)
    const child = spawn(process.execPath, [this.opts.entry], {
      env: {
        ...process.env,
        // 让 electron.exe 以纯 Node 身份跑：机房不需要另装 Node
        ELECTRON_RUN_AS_NODE: '1',
        HUST_EXAM_TOOLS: this.opts.toolsRoot,
        HUST_EXAM_RUNNER_HOST: this.opts.runnerHost,
        HUST_EXAM_DATA: this.opts.dataRoot,
        HUST_EXAM_ENGINE_PORT: String(this.opts.port),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.child = child

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => this.opts.logEngine(chunk))
    child.stderr?.on('data', (chunk: string) => this.opts.logEngine(chunk))

    child.on('error', (err) => {
      this.opts.log('engine', `启动失败：${err.message}`)
      this.set('failed', `引擎启动失败：${err.message}`)
    })

    child.on('exit', (code, signal) => {
      this.child = null
      this.opts.log('engine', `引擎退出 code=${String(code)} signal=${String(signal)}`)
      if (this.stopping) {
        this.set('stopped')
        return
      }
      this.handleCrash(code)
    })
  }

  private handleCrash(code: number | null): void {
    if (this.restarts >= MAX_RESTARTS) {
      this.set('failed', `引擎连续 ${MAX_RESTARTS} 次异常退出（最后一次 code=${String(code)}），已停止重试`)
      return
    }
    this.restarts += 1
    const delay = 1000 * 2 ** (this.restarts - 1)
    this.set('restarting', `引擎意外退出，${delay / 1000} 秒后第 ${this.restarts} 次重启`)
    setTimeout(() => {
      if (this.stopping) return
      void this.restartOnce()
    }, delay)
  }

  private async restartOnce(): Promise<void> {
    const p = await probe(this.opts.port)
    if (p.kind === 'ours') {
      this.set('ready')
      return
    }
    if (p.kind === 'other') {
      this.set('failed', `端口 ${this.opts.port} 被别的程序占用了（${p.name}）`)
      return
    }
    this.spawnEngine()
    if (await this.waitReady()) {
      this.set('ready')
    } else {
      this.handleCrash(null)
    }
  }

  private async waitReady(): Promise<boolean> {
    const deadline = Date.now() + READY_TIMEOUT_MS
    while (Date.now() < deadline) {
      await sleep(READY_POLL_MS)
      if (this.child === null && !this.reused) return false // 进程已经没了，别空等
      const p = await probe(this.opts.port)
      if (p.kind === 'ours') return true
    }
    return false
  }

  private killChild(): void {
    const child = this.child
    if (child === null) return
    this.child = null
    try {
      child.kill()
    } catch (err) {
      this.opts.log('engine', `结束引擎进程时出错：${(err as Error).message}`)
    }
  }
}
