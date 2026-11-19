/**
 * 运行：spawn 学生程序，流式转发 stdout/stderr，管 stdin、超时与输出上限。
 *
 * 不引 ConPTY / node-pty：输出即时性靠编译期的 prelude 关缓冲解决（见 共享/语言包.md）。
 *
 * 输出**合批**：关掉缓冲后，死循环 printf 一秒能产生上万次写，
 * 逐次发 WS 消息会把前端和通道打满。这里攒 16 ms 发一批，肉眼看不出延迟。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import type { StopReason } from '@hust-exam/shared'
import { MAX_OUTPUT_BYTES, MEMORY_POLL_MS } from './config.ts'

// 停止原因只有一份定义，在 @hust-exam/shared；这里转出去方便宿主直接用
export type { StopReason }

export interface RunResult {
  exitCode: number | null
  stopReason: StopReason
  durationMs: number
}

export interface RunnerHooks {
  onStdout(data: string): void
  onStderr(data: string): void
  /** 恰好调用一次 */
  onExit(result: RunResult): void
}

export interface Runner {
  write(text: string): void
  eof(): void
  /** 只发信号。要等它真的结束用 `killAndWait` */
  kill(): void
  /**
   * 连子孙一起杀掉，**并等到它真的结束**（`onExit` 已触发）。
   *
   * 删工作区之前必须用它：`kill()` 只是让 `taskkill` 去杀，返回时进程可能还在，
   * 这时 `rm` 会撞上 EBUSY（Windows 删不掉活进程占着的 exe / 工作目录）。
   *
   * @returns 是否在超时前结束；已经结束的进程直接返回 true
   */
  killAndWait(timeoutMs?: number): Promise<boolean>
}

/** 合批窗口（毫秒） */
const FLUSH_MS = 16

/**
 * 连子孙一起杀掉。
 *
 * Windows 上 `child.kill()` 只结束直接进程，学生程序 `system()` 起的东西会变孤儿；
 * `taskkill /T` 才会整棵树带走。
 */
function killTree(child: ChildProcess): void {
  const pid = child.pid
  if (pid === undefined) return
  if (process.platform !== 'win32') {
    child.kill('SIGKILL')
    return
  }
  try {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  } catch {
    child.kill()
  }
}

/**
 * 从 `tasklist /FO CSV /NH` 的一行里取内存（KB）。
 *
 * 形如：`"main.exe","1234","Console","1","12,345 K"`。
 * 解析不出来就当没测到（宁可不杀，也不误杀）。
 */
function parseTasklistKb(csv: string): number | undefined {
  const line = csv.trim().split(/\r?\n/)[0]
  if (line === undefined || line === '') return undefined
  const fields = line.split('","')
  const last = fields[fields.length - 1]
  if (last === undefined) return undefined
  const match = /([\d.,\s]+)\s*K/i.exec(last)
  if (match === null) return undefined
  const digits = (match[1] ?? '').replace(/[^\d]/g, '')
  if (digits === '') return undefined
  return Number(digits)
}

/**
 * 内存看门狗：每 500 ms 问一次子进程吃多少，超了就回调。
 *
 * Node 没有读子进程内存的接口，也不想为这一个数引原生模块（沙箱里也编不了），
 * 所以用 tasklist 轮询。看的是 WorkingSet（"Mem Usage"）——学生跑飞通常是
 * malloc 之后真的写了，页面被触碰，WorkingSet 会涨；只分配不碰不会拖死机器。
 *
 * @returns 停止监听的函数
 */
function watchMemory(pid: number, limitBytes: number, onExceed: () => void): () => void {
  if (process.platform !== 'win32') return () => {}

  let stopped = false
  const timer = setInterval(() => {
    if (stopped) return
    const probe = spawn('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true })
    let out = ''
    probe.stdout?.setEncoding('utf8')
    probe.stdout?.on('data', (chunk: string) => {
      out += chunk
    })
    probe.on('error', () => {})
    probe.on('close', () => {
      if (stopped) return
      const kb = parseTasklistKb(out)
      if (kb !== undefined && kb * 1024 > limitBytes) onExceed()
    })
  }, MEMORY_POLL_MS)

  return () => {
    stopped = true
    clearInterval(timer)
  }
}

/**
 * 沙箱参数：给了就通过 `runner-host.exe` 起进程（学生程序进 AppContainer + Job Object）。
 *
 * 不给就直连——开发机上引擎跑在工作区里，容器起不来（见 `notes/design/共享/沙箱.md` §7），
 * 那时由引擎那边的自检自动降级。
 */
export interface SandboxSpec {
  /** `runner-host.exe` 的绝对路径 */
  host: string
  /** 进程数上限（Job Object 的 ActiveProcessLimit） */
  maxProcs?: number
}

export function startProcess(
  input: {
    command: string[]
    cwd: string
    env?: NodeJS.ProcessEnv
    timeoutMs: number
    outputLimitBytes?: number
    /** 内存上限（MB）；不给就不盯 */
    memoryLimitMb?: number
    /** 给了就走容器（编译与运行都该给） */
    sandbox?: SandboxSpec
  },
  hooks: RunnerHooks,
): Runner {
  const [file, ...args] = input.command
  if (file === undefined) throw new Error('运行命令为空')

  const sandbox = input.sandbox
  const spawnTarget = sandbox === undefined ? file : sandbox.host
  const spawnArgs =
    sandbox === undefined
      ? args
      : [
          '--exe',
          file,
          '--cwd',
          input.cwd,
          ...(input.memoryLimitMb !== undefined && input.memoryLimitMb > 0
            ? ['--memory-mb', String(input.memoryLimitMb)]
            : []),
          ...(sandbox.maxProcs !== undefined ? ['--max-procs', String(sandbox.maxProcs)] : []),
          ...(args.length > 0 ? ['--', ...args] : []),
        ]

  const limitBytes = input.outputLimitBytes ?? MAX_OUTPUT_BYTES
  const started = Date.now()
  let forwarded = 0
  let settled = false
  let stopReason: StopReason = 'exit'

  const child = spawn(spawnTarget, spawnArgs, {
    cwd: input.cwd,
    env: input.env,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })

  let pendingOut = ''
  let pendingErr = ''
  let flushTimer: NodeJS.Timeout | undefined

  const flush = () => {
    flushTimer = undefined
    if (pendingOut !== '') {
      const data = pendingOut
      pendingOut = ''
      hooks.onStdout(data)
    }
    if (pendingErr !== '') {
      const data = pendingErr
      pendingErr = ''
      hooks.onStderr(data)
    }
  }

  const scheduleFlush = () => {
    if (flushTimer !== undefined) return
    flushTimer = setTimeout(flush, FLUSH_MS)
  }

  /** `killAndWait` 的等待者；`finish` 里统一叫醒（在 `onExit` 之后，保证"回调已跑过"） */
  const exitWaiters: ((exited: boolean) => void)[] = []

  const finish = (exitCode: number | null) => {
    if (settled) return
    settled = true
    if (timer !== undefined) clearTimeout(timer)
    if (flushTimer !== undefined) clearTimeout(flushTimer)
    stopWatch?.()
    flush() // 收尾把剩下的吐干净
    hooks.onExit({ exitCode, stopReason, durationMs: Date.now() - started })
    for (const waiter of exitWaiters.splice(0)) waiter(true)
  }

  const stopWatch =
    child.pid !== undefined && (input.memoryLimitMb ?? 0) > 0
      ? watchMemory(child.pid, (input.memoryLimitMb as number) * 1024 * 1024, () => {
          if (settled) return
          stopReason = 'mem'
          killTree(child)
        })
      : undefined

  let timer: NodeJS.Timeout | undefined
  if (Number.isFinite(input.timeoutMs) && input.timeoutMs > 0) {
    timer = setTimeout(() => {
      if (settled) return
      stopReason = 'timeout'
      killTree(child)
    }, input.timeoutMs)
  }

  const forward = (stream: 'stdout' | 'stderr') => (chunk: string) => {
    if (settled) return

    if (forwarded >= limitBytes) {
      if (stopReason === 'exit') {
        stopReason = 'truncated'
        const mb = (limitBytes / 1024 / 1024).toFixed(0)
        pendingOut += `\n[输出超过 ${mb} MB，已截断并终止]\n`
        flush()
        killTree(child)
      }
      return
    }

    forwarded += Buffer.byteLength(chunk, 'utf8')
    if (stream === 'stdout') pendingOut += chunk
    else pendingErr += chunk
    scheduleFlush()
  }

  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stdout?.on('data', forward('stdout'))
  child.stderr?.on('data', forward('stderr'))

  // 程序先退出、我们再写 stdin 时会 EPIPE；不接住会变成未处理异常
  child.stdin?.on('error', () => {})

  child.on('error', (err) => {
    pendingErr += `[无法启动：${err.message}]\n`
    finish(null)
  })
  child.on('close', (code) => finish(code))

  return {
    write(text: string) {
      if (settled) return
      child.stdin?.write(text)
    },
    eof() {
      if (settled) return
      child.stdin?.end()
    },
    kill() {
      if (settled) return
      stopReason = 'killed'
      killTree(child)
    },
    async killAndWait(timeoutMs = 3000) {
      if (settled) return true
      return new Promise<boolean>((resolveWait) => {
        let done = false
        const timer = setTimeout(() => {
          if (done) return
          done = true
          resolveWait(false)
        }, timeoutMs)
        exitWaiters.push((exited) => {
          if (done) return
          done = true
          clearTimeout(timer)
          resolveWait(exited)
        })
        // `finish` 还没跑过 = 进程还活着，现在才动手杀；杀完由 `finish` 叫醒上面那个 waiter
        if (!settled) {
          stopReason = 'killed'
          killTree(child)
        }
      })
    },
  }
}
