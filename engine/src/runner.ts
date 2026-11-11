/**
 * 运行：spawn 学生程序，流式转发 stdout/stderr，管 stdin、超时与输出上限。
 *
 * 不引 ConPTY / node-pty：输出即时性靠编译期的 prelude 关缓冲解决（架构方案 §10.5）。
 *
 * 输出**合批**：关掉缓冲后，死循环 printf 一秒能产生上万次写，
 * 逐次发 WS 消息会把前端和通道打满。这里攒 16 ms 发一批，肉眼看不出延迟。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { MAX_OUTPUT_BYTES } from './config.ts'

export type StopReason = 'exit' | 'timeout' | 'killed' | 'truncated'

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
  kill(): void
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

export function startProcess(
  input: {
    command: string[]
    cwd: string
    env?: NodeJS.ProcessEnv
    timeoutMs: number
    outputLimitBytes?: number
  },
  hooks: RunnerHooks,
): Runner {
  const [file, ...args] = input.command
  if (file === undefined) throw new Error('运行命令为空')

  const limitBytes = input.outputLimitBytes ?? MAX_OUTPUT_BYTES
  const started = Date.now()
  let forwarded = 0
  let settled = false
  let stopReason: StopReason = 'exit'

  const child = spawn(file, args, {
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

  const finish = (exitCode: number | null) => {
    if (settled) return
    settled = true
    if (timer !== undefined) clearTimeout(timer)
    if (flushTimer !== undefined) clearTimeout(flushTimer)
    flush() // 收尾把剩下的吐干净
    hooks.onExit({ exitCode, stopReason, durationMs: Date.now() - started })
  }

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
  }
}
