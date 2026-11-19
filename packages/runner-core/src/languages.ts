/**
 * 语言包加载与工具链探测。
 *
 * 语言包 = 一份 JSON + 一份工具链目录，"加一门语言"不改代码。
 * 本期只加载**内置包**；用户包留给练习模式，届时走 options().userLanguagesDir。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { isAbsolute, join, resolve } from 'node:path'
import { options } from './config.ts'

export interface PreludeSpec {
  /** 相对 runtime/ 的文件名，runner-core 会复制进 build 目录 */
  file: string
  /** 注入参数，可用 {prelude} 占位 */
  args: string[]
}

/**
 * 语言服务（LSP）声明。
 *
 * 语言包 = 可执行命令的声明，所以语言服务也照这个来：**加一门语言不改代码**。
 * 完整形态（谁起进程、镜像目录、生命周期）见 `notes/design/客户端/语言智能.md`。
 */
export interface LspSpec {
  /** `native`（缺省）= 直接执行 `command[0]`；`node` = 用宿主自带的 Node 跑 JS */
  runtime?: 'native' | 'node'
  command: string[]
  args?: string[]
  /** 引擎写进该题镜像目录的编译参数文件名；只有编译型语言需要 */
  flagsFile?: string
}

export interface LanguagePack {
  schema: 1
  id: string
  name: string
  extensions: string[]
  monaco?: string
  toolchain?: { id: string; path: string }
  /** 编译型语言才有；解释型语言（Python）留空 */
  compile?: {
    command: string[]
    output?: string
    prelude?: PreludeSpec
  }
  run: { command: string[] }
  /** 单次运行超时（毫秒）；与请求取较小值 */
  timeoutMs?: number
  /** 单次运行的内存上限（MB）；不给则用引擎默认 */
  memoryLimitMb?: number
  /** 语言服务（补全/悬停/跳转/诊断）；没有这一段的包不参与语言智能 */
  lsp?: LspSpec
  capabilities?: string[]
  template?: string
  /** ↓ 运行时填写的探测结果 */
  available?: boolean
  unavailableReason?: string
}

const packs = new Map<string, LanguagePack>()

export function loadBuiltinPacks(): LanguagePack[] {
  packs.clear()
  const dir = options().languagesDir
  if (!existsSync(dir)) return []

  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue
    const path = join(dir, name)
    try {
      const pack = JSON.parse(readFileSync(path, 'utf8')) as LanguagePack
      if (!pack?.id || !Array.isArray(pack.run?.command)) {
        console.error(`[engine] 语言包缺字段，跳过：${name}`)
        continue
      }
      packs.set(pack.id, pack)
    } catch (err) {
      console.error(`[engine] 语言包解析失败：${name}`, err)
    }
  }
  return allPacks()
}

export function getPack(id: string): LanguagePack | undefined {
  return packs.get(id)
}

export function allPacks(): LanguagePack[] {
  return [...packs.values()]
}

export function availableIds(): string[] {
  return allPacks()
    .filter((p) => p.available)
    .map((p) => p.id)
}

/** 语言包里的工具链目录（绝对路径） */
export function toolchainDir(pack: LanguagePack): string {
  const raw = pack.toolchain?.path ?? '{tools}'
  const opts = options()
  const expanded = raw.replaceAll('{tools}', opts.toolsRoot)
  return isAbsolute(expanded) ? expanded : resolve(opts.installRoot, expanded)
}

/** 占位符上下文：一次编译/运行里与具体文件相关的那些值 */
export interface ExpandContext {
  /** 入口文件（工作区相对路径） */
  file: string
  /** 产物绝对路径 */
  out: string
  /** 工作区绝对路径 */
  dir: string
  workspace: string
  temp: string
  prelude?: string
  /** 参与编译的全部源文件（工作区相对路径，入口排第一） */
  sources?: string[]
}

function varsOf(pack: LanguagePack, ctx: ExpandContext): Record<string, string> {
  const vars: Record<string, string> = {
    tools: options().toolsRoot,
    file: ctx.file,
    out: ctx.out,
    dir: ctx.dir,
    workspace: ctx.workspace,
    temp: ctx.temp,
  }
  if (pack.toolchain) vars.toolchain = toolchainDir(pack)
  if (ctx.prelude) vars.prelude = ctx.prelude as string
  return vars
}

export function expandArgs(argv: string[], pack: LanguagePack, ctx: ExpandContext): string[] {
  const vars = varsOf(pack, ctx)
  const out: string[] = []

  for (const arg of argv) {
    // `{sources}` 会展开成**多个参数**，不能当普通占位符拼成一行
    if (arg === '{sources}') {
      out.push(...(ctx.sources ?? []))
      continue
    }
    out.push(arg.replace(/\{(\w+)\}/g, (match, key: string) => vars[key] ?? match))
  }

  return out
}

/**
 * 子进程环境：把工具链 bin 加进 PATH，并给编译器/学生程序一个**专属临时目录**。
 *
 * 编译用绝对路径调 gcc，不靠 PATH 找程序（学生塞假 gcc 劫持不了）；
 * 这里加 PATH 只是为了让学生程序能找到 libstdc++-6.dll 之类的运行库。
 *
 * TMP/TEMP 必须换掉：gcc 要在临时目录里放中间文件，而系统 TEMP 未必可写
 * （机房受限账户、还原卡、沙箱都可能只读）。指到 build\tmp 还能保证随题清理。
 */
export function envWithToolchain(pack: LanguagePack, tempDir?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  if (pack.toolchain) {
    const bin = join(toolchainDir(pack), 'bin')
    env.PATH = `${bin};${process.env.PATH ?? ''}`
  }
  if (tempDir !== undefined) {
    env.TMP = tempDir
    env.TEMP = tempDir
  }
  return env
}

const EMPTY_CTX: ExpandContext = { file: '', out: '', dir: '', workspace: '', temp: '' }

/** 用来探测的语言包主程序：编译型取编译器，解释型取解释器 */
function primaryExecutable(pack: LanguagePack): string | undefined {
  const argv = pack.compile?.command ?? pack.run.command
  const head = argv[0]
  if (!head) return undefined
  return expandArgs([head], pack, EMPTY_CTX)[0]
}

/**
 * 探测：可执行文件存在 + `--version` 能跑。
 * 失败就把原因记在包里，界面上直接显示，而不是等学生点「运行」才报错。
 */
export async function probePack(pack: LanguagePack): Promise<void> {
  const exe = primaryExecutable(pack)
  if (!exe) {
    pack.available = false
    pack.unavailableReason = '语言包没有可执行命令'
    return
  }
  if (!existsSync(exe)) {
    pack.available = false
    pack.unavailableReason = `找不到 ${exe}`
    return
  }
  try {
    await checkVersion(exe)
    pack.available = true
    pack.unavailableReason = undefined
  } catch (err) {
    pack.available = false
    pack.unavailableReason = `无法执行：${(err as Error).message}`
  }
}

function checkVersion(exe: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(exe, ['--version'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('--version 超时'))
    }, 3000)

    let stderr = ''
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolvePromise()
      else reject(new Error(`退出码 ${code ?? 'null'} ${stderr.trim()}`))
    })
  })
}

/**
 * 语言服务的命令（占位符已展开）+ 怎么跑。
 *
 * 这里只用 `{tools}` / `{toolchain}`：语言服务不针对某个文件，不需要 file/out/workspace 那一套。
 * 没有 `lsp` 段的语言包返回 undefined——调用方据此跳过语言智能，而不是报错。
 */
export function resolveLsp(
  pack: LanguagePack,
): { command: string[]; runtime: 'native' | 'node'; flagsFile?: string } | undefined {
  const spec = pack.lsp
  if (!spec || !Array.isArray(spec.command) || spec.command.length === 0) return undefined
  const argv = [...spec.command, ...(spec.args ?? [])]
  return {
    command: expandArgs(argv, pack, EMPTY_CTX),
    runtime: spec.runtime ?? 'native',
    flagsFile: spec.flagsFile,
  }
}
