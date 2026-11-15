/**
 * 考试服务的生命周期（管理端专用）。
 *
 * 跟控制台壳的 `ConsoleBackend` 只共用"形状"，细节全是自己的：
 *
 * | 差异 | 这里怎么做 |
 * |---|---|
 * | 服务要带管理口令 | spawn 时给 `HUST_EXAM_ADMIN_TOKEN`，壳是父进程才知道它 |
 * | 可能早就有一个在跑 | 先探 `/api/meta`：通了就是**接上**（崩溃后重开面板，§8.2），不重启 |
 * | 关面板要停它 | 先 `/admin/unpublish` 吊销学生，再 `/admin/shutdown` 让它自己优雅退出 |
 * | 崩溃后服务**不许**跟着死 | 子进程脱离；这里不做自动重启，只在界面上说清楚 |
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import type { AdminState, ExamMeta } from '@hust-exam/shared'

export interface ServerProbe {
  /** 学生接口通不通（决定有没有服务）*/
  up: boolean
  /** `/api/meta` 的内容；连着但读不出就是 null */
  meta: ExamMeta | null
  /** 管理接口通不通（口令不对也是 false）*/
  adminUp: boolean
  /** 这次的服务是不是我们拉起来的 */
  owned: boolean
  pid: number | null
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms))
}

export class ExamServer {
  readonly base = 'http://127.0.0.1:8080'
  readonly adminBase = 'http://127.0.0.1:8081'

  private child: ChildProcess | null = null
  private stopping = false
  private readonly log: (line: string) => void

  constructor(log: (line: string) => void) {
    this.log = log
  }

  get owned(): boolean {
    return this.child !== null
  }

  get pid(): number | null {
    return typeof this.child?.pid === 'number' ? this.child.pid : null
  }

  /** 读 `/api/meta`；没有服务或读不动都返回 null */
  async meta(timeoutMs = 1200): Promise<ExamMeta | null> {
    try {
      const res = await fetch(`${this.base}/api/meta`, { signal: AbortSignal.timeout(timeoutMs) })
      if (!res.ok) return null
      const body = (await res.json()) as { data?: ExamMeta }
      return body.data ?? null
    } catch {
      return null
    }
  }

  /** 读 `/admin/state`；口令不对/没服务都返回 null */
  async adminState(token: string, timeoutMs = 1200): Promise<AdminState | null> {
    if (token === '') return null
    try {
      const res = await fetch(`${this.adminBase}/admin/state`, {
        headers: { 'x-admin-token': token },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res.ok) return null
      const body = (await res.json()) as { data?: AdminState }
      return body.data ?? null
    } catch {
      return null
    }
  }

  async probe(token: string): Promise<ServerProbe> {
    const meta = await this.meta()
    const state = await this.adminState(token)
    return {
      up: meta !== null,
      meta,
      adminUp: state !== null,
      owned: this.child !== null,
      pid: this.pid,
    }
  }

  /**
   * 起服务并等它活。
   *
   * **已经有服务在跑就直接接上**，不硬起第二个（`EADDRINUSE` 会崩一脸）。
   * @returns `null` = 就绪；否则是给人看的失败原因
   */
  async ensure(input: {
    repo: string
    dataRoot: string
    token: string
    /** 探活上限，考前有时间可以慢慢等 */
    waitMs?: number
  }): Promise<string | null> {
    if ((await this.meta()) !== null) {
      this.log('[server] 8080 上已有服务，直接接上（不重启）')
      return null
    }

    const entry = `${input.repo}\\server\\src\\index.ts`
    this.log(`[server] 拉起考试服务：node ${entry}`)

    const child = spawn('node', [entry], {
      cwd: input.repo,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        HUST_EXAM_SERVER_CONFIG: `${input.dataRoot}\\server.json`,
        HUST_EXAM_ADMIN_TOKEN: input.token,
      },
    })
    this.child = child
    this.stopping = false

    const pipe = (chunk: Buffer): void => {
      for (const line of chunk.toString('utf8').split('\n')) {
        const text = line.trimEnd()
        if (text !== '') this.log(`[server] ${text}`)
      }
    }
    child.stdout?.on('data', pipe)
    child.stderr?.on('data', pipe)
    child.on('error', (err) => this.log(`[server] 启动失败：${err.message}`))
    child.on('exit', (code) => {
      this.child = null
      // 崩溃后服务就该脱离：这里只记一行，不自动重启（§8.1）
      if (!this.stopping) this.log(`[server] 进程退出 code=${String(code)}（不是我们停的）`)
    })

    const deadline = Date.now() + (input.waitMs ?? 10_000)
    while (Date.now() < deadline) {
      await sleep(200)
      if (this.child === null) return '服务启动后立刻退出了（看日志里的最后几行）'
      if ((await this.meta(800)) !== null) {
        this.log('[server] 服务已就绪')
        return null
      }
    }
    return '服务 10 秒内没有就绪（端口被占？看日志）'
  }

  /**
   * 停服务：先吊销全部学生会话，再让服务自己退出。
   *
   * 两步都**尽力而为**：`unpublish` 在场次已结束时是 409（正常），
   * `shutdown` 连不上说明它已经没了。**最后都要确认端口真的空了**。
   */
  async stop(token: string): Promise<{ ok: boolean; detail: string }> {
    this.stopping = true
    const notes: string[] = []

    if (token !== '') {
      try {
        const res = await fetch(`${this.adminBase}/admin/unpublish`, {
          method: 'POST',
          headers: { 'x-admin-token': token },
          signal: AbortSignal.timeout(2000),
        })
        notes.push(res.ok ? '已吊销全部会话' : `吊销跳过（HTTP ${res.status}）`)
      } catch {
        notes.push('吊销跳过（连不上）')
      }

      try {
        await fetch(`${this.adminBase}/admin/shutdown`, {
          method: 'POST',
          headers: { 'x-admin-token': token },
          signal: AbortSignal.timeout(2000),
        })
        notes.push('已请求服务退出')
      } catch {
        notes.push('退出请求没送达')
      }
    }

    // 等它真的走（它自己 exit，或者被我们强杀）
    const child = this.child
    if (child !== null && typeof child.pid === 'number') {
      const exited = await this.waitExit(child, 4000)
      if (!exited) {
        notes.push('没在时间内退出，强制结束')
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
        this.child = null
      }
    }

    // 不管是谁拉起的，最后都以"端口空了"为准
    for (let i = 0; i < 40; i += 1) {
      if ((await this.meta(200)) === null) return { ok: true, detail: notes.join('；') }
      await sleep(100)
    }
    return { ok: false, detail: `${notes.join('；')}；但 8080 还在应答` }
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
