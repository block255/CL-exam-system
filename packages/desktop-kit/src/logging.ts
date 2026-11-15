/**
 * 落盘日志。
 *
 * 三条规矩，都是从真实事故里来的：
 *
 * 1. **boot 日志要在拿不到任何配置时就能写**。壳如果连窗口都没开就退了，
 *    事后唯一能查的就是这个文件（客户端踩过：区内启动连主进程代码都跑不到）。
 * 2. **子进程输出原样转发**，不加时间戳前缀——它自己的行格式不能被我们破坏。
 * 3. **超过 5 MB 就轮转成 `.1`**：考场机器一开就是一天，日志不能无限长。
 */
import { appendFileSync, createWriteStream, mkdirSync, renameSync, statSync, type WriteStream } from 'node:fs'
import { join } from 'node:path'

const MAX_BYTES = 5 * 1024 * 1024

export interface LoggerOptions {
  /** 壳自己的目录（`%LOCALAPPDATA%\hust-exam-xxx` 之类），日志写进它的 `logs\` */
  homeDir: string
  /** 主日志文件名。默认 `main.log`（控制台习惯叫 `shell.log`，可以覆盖）*/
  mainFile?: string
  /** 子进程日志文件名，例如 `engine.log` / `backend.log`。不传就不开这个流 */
  childFile?: string
  /** boot 日志文件名，默认 `boot.log` */
  bootFile?: string
}

export interface Logger {
  /** 启动早期就能调（自己找目录、自己吞错）*/
  boot(line: string): void
  /** 壳自己的日志：自动加 `[时间] [scope]` 前缀 */
  info(scope: string, text: string): void
  /**
   * 已经是完整一行的日志：**只加时间戳**，不再叠 scope。
   *
   * 用来转发"别人已经带好前缀"的东西（控制台把后端输出原样转进 `shell.log`，
   * 后端自己写了 `[backend] …`，这里再加一层就变成 `[shell] [backend] …` 了）。
   */
  raw(text: string): void
  /** 子进程输出（原样转发）*/
  child(text: string): void
  /** 日志目录 */
  dir(): string
  /** 主日志绝对路径（给界面/排查用；还没写过时也算得出来）*/
  mainPath(): string
}

function open(dir: string, name: string): WriteStream | null {
  try {
    mkdirSync(dir, { recursive: true })
    const file = join(dir, name)
    try {
      if (statSync(file).size > MAX_BYTES) renameSync(file, `${file}.1`)
    } catch {
      /* 文件不存在或轮转失败都不影响继续写 */
    }
    return createWriteStream(file, { flags: 'a' })
  } catch {
    // 目录建不出来也不能让壳起不来：日志没有就算了，界面还得出
    return null
  }
}

export function createLogger(options: LoggerOptions): Logger {
  const dir = join(options.homeDir, 'logs')
  const mainFile = options.mainFile ?? 'main.log'
  const bootFile = options.bootFile ?? 'boot.log'

  let mainStream: WriteStream | null = null
  let childStream: WriteStream | null = null

  const ensureStreams = (): void => {
    if (mainStream === null) mainStream = open(dir, mainFile)
    if (childStream === null && options.childFile !== undefined) childStream = open(dir, options.childFile)
  }

  /** 主日志写一行：时间戳 + 内容 */
  const writeLine = (body: string): void => {
    ensureStreams()
    const line = `[${new Date().toISOString()}] ${body}`
    console.log(line)
    mainStream?.write(`${line}\n`)
  }

  return {
    dir: () => dir,
    mainPath: () => join(dir, mainFile),

    /** 任何时刻都能调：每次现 append，不依赖流已经打开 */
    boot(line: string): void {
      const text = `[${new Date().toISOString()}] ${line}\n`
      try {
        mkdirSync(dir, { recursive: true })
        appendFileSync(join(dir, bootFile), text)
      } catch {
        /* 写不进去也不能影响启动 */
      }
    },

    info(scope: string, text: string): void {
      writeLine(`[${scope}] ${text}`)
    },

    raw(text: string): void {
      writeLine(text)
    },

    child(text: string): void {
      if (options.childFile === undefined) return
      ensureStreams()
      childStream?.write(text)
    },
  }
}
