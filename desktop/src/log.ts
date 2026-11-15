/**
 * 落盘日志（薄壳）。
 *
 * 实现在 `packages/desktop-kit` 的 `logging.ts`——三个壳共用同一份：
 * boot 日志在拿不到任何配置时就能写、子进程输出原样转发、超过 5 MB 轮转。
 *
 * 这里只是把它做成模块级单例，好让 `main.ts` 各处直接 `logInfo(...)`。
 */
import { join } from 'node:path'
import { createLogger, type Logger } from '@hust-exam/desktop-kit'

let logger: Logger | null = null

export interface LogFiles {
  main: string
  engine: string
}

function current(): Logger {
  if (logger === null) throw new Error('initLogs 还没调：日志目录必须先确定')
  return logger
}

/** 初始化日志目录，返回两个日志文件的绝对路径（界面/排查要用）*/
export function initLogs(homeDir: string): LogFiles {
  logger = createLogger({ homeDir, childFile: 'engine.log' })
  return { main: logger.mainPath(), engine: join(logger.dir(), 'engine.log') }
}

/** 启动第一行就落盘（在这之前不需要任何配置）*/
export function bootLog(line: string): void {
  current().boot(line)
}

/** 壳自己的日志 */
export function logInfo(scope: string, text: string): void {
  current().info(scope, text)
}

/** 引擎输出（原样转发，不加时间戳前缀，免得破坏它自己的行格式）*/
export function logEngine(chunk: string): void {
  current().child(chunk)
}

export function logDir(): string {
  return current().dir()
}
