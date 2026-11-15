/**
 * 落盘日志。学生机/老师机出问题时，第一件事就是让他们把日志发过来 ——
 * 所以壳自己的日志和引擎的 stdout/stderr 都要写文件，不能只打在控制台上。
 *
 * 一个文件一个流，追加写；启动时若超过 5 MB 先轮转成 `.1`。
 */
import { createWriteStream, mkdirSync, renameSync, statSync, type WriteStream } from 'node:fs'
import { join } from 'node:path'

const MAX_BYTES = 5 * 1024 * 1024

let mainStream: WriteStream | null = null
let engineStream: WriteStream | null = null
let directory = ''

function open(dir: string, name: string): WriteStream {
  const file = join(dir, name)
  try {
    if (statSync(file).size > MAX_BYTES) renameSync(file, `${file}.1`)
  } catch {
    /* 文件不存在或轮转失败都不影响继续写 */
  }
  return createWriteStream(file, { flags: 'a' })
}

/** 初始化日志目录，返回两个日志文件的绝对路径（界面/排查要用） */
export function initLogs(dir: string): { main: string; engine: string } {
  directory = dir
  mkdirSync(dir, { recursive: true })
  mainStream = open(dir, 'main.log')
  engineStream = open(dir, 'engine.log')
  return { main: join(dir, 'main.log'), engine: join(dir, 'engine.log') }
}

function write(stream: WriteStream | null, scope: string, text: string): void {
  const line = `[${new Date().toISOString()}] [${scope}] ${text}`
  console.log(line)
  stream?.write(line + '\n')
}

/** 壳自己的日志 */
export function logInfo(scope: string, text: string): void {
  write(mainStream, scope, text)
}

/** 引擎输出（原样转发，不加时间戳前缀，免得破坏它自己的行格式） */
export function logEngine(chunk: string): void {
  engineStream?.write(chunk)
}

export function logDir(): string {
  return directory
}
