/**
 * 编译：语言包命令展开 → spawn → 解析 stderr 成结构化诊断。
 *
 * 两个要点：
 *  1. 编译器用**绝对路径**调，不靠 PATH 找（防学生放个假 gcc 劫持）
 *  2. prelude 复制进 build 目录再注入——不污染工作区，也不进提交
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, writeFile, readdir } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative } from 'node:path'
import type { BuildDiagnostic } from '@hust-exam/shared'
import { BUILD_TIMEOUT_MS, options } from './config.ts'
import { envWithToolchain, expandArgs, type ExpandContext, type LanguagePack } from './languages.ts'
import type { SandboxSpec } from './runner.ts'
import type { QuestionPaths } from './workspace.ts'

export interface BuildResult {
  ok: boolean
  /** 编译产物绝对路径；解释型语言为空串 */
  exePath: string
  /** 已展开占位符的运行命令 */
  runCommand: string[]
  diagnostics: BuildDiagnostic[]
  durationMs: number
  /** 失败时给界面看的短原因（不替代 diagnostics） */
  reason?: string
  /** 给终端回显的编译命令（绝对路径已缩成相对形式，prelude 注入不显示） */
  compileLine?: string
  /** 给终端回显的运行命令 */
  execLine?: string
}

export async function compileQuestion(input: {
  pack: LanguagePack
  paths: QuestionPaths
  entryFile: string
  extraArgs?: string[]
  /** 给了就让编译器也进容器（`#include "绝对路径"` 能把任意文件读进二进制，必须一起罩） */
  sandbox?: SandboxSpec
}): Promise<BuildResult> {
  const { pack, paths, entryFile } = input
  const ctx: ExpandContext = {
    file: entryFile,
    out: '',
    dir: paths.workspaceDir,
    workspace: paths.workspaceDir,
    temp: paths.buildDir,
  }

  const shorten = (text: string) =>
    text.split(paths.buildDir).join('./build').split(paths.workspaceDir).join('.').split('\\').join('/')

  // 解释型语言没有编译阶段，直接算通过
  if (!pack.compile) {
    const runCommand = expandArgs(pack.run.command, pack, ctx)
    return {
      ok: true,
      exePath: '',
      runCommand,
      diagnostics: [],
      durationMs: 0,
      execLine: shorten(runCommand.map((a, i) => (i === 0 ? basename(a) : a)).join(' ')),
    }
  }

  const started = Date.now()

  if (pack.compile.prelude) {
    const src = join(options().runtimeDir, pack.compile.prelude.file)
    const dst = join(paths.buildDir, pack.compile.prelude.file)
    await writeFile(dst, await readFile(src), 'utf8')
    ctx.prelude = dst
  }

  const exePath = join(paths.buildDir, `${basename(entryFile, extname(entryFile))}.exe`)
  ctx.out = exePath
  // 多文件题：把工作区里同后缀的源文件一起交给编译器（入口排第一，方便看命令）
  ctx.sources = await collectSources(paths.workspaceDir, pack.extensions, entryFile)

  const args = [
    ...expandArgs(pack.compile.command, pack, ctx),
    ...(pack.compile.prelude ? expandArgs(pack.compile.prelude.args, pack, ctx) : []),
    ...(input.extraArgs ?? []),
  ]

  const run = await execCapture(
    args[0] ?? '',
    args.slice(1),
    paths.workspaceDir,
    envWithToolchain(pack, join(paths.buildDir, 'tmp')),
    BUILD_TIMEOUT_MS,
    input.sandbox,
  )
  const diagnostics = parseDiagnostics(run.stderr, paths.workspaceDir)
  const ok = run.exitCode === 0 && existsSync(exePath)

  // 回显用：去掉 prelude 注入（那是我们的机制，不该混进学生看到的编译命令）
  const displayArgs = [
    ...expandArgs(pack.compile.command, pack, ctx),
    ...(input.extraArgs ?? []),
  ]
  const compileLine = shorten([basename(displayArgs[0] ?? ''), ...displayArgs.slice(1)].join(' '))

  return {
    ok,
    exePath,
    runCommand: [exePath],
    diagnostics,
    durationMs: Date.now() - started,
    reason: ok ? undefined : run.timedOut ? '编译超时' : (firstLine(run.stderr) ?? '编译失败'),
    compileLine,
    execLine: shorten(exePath),
  }
}

interface CaptureResult {
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

function execCapture(
  file: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  sandbox?: SandboxSpec,
): Promise<CaptureResult> {
  return new Promise((resolvePromise) => {
    if (file === '') {
      resolvePromise({ exitCode: null, stdout: '', stderr: '没有可执行的编译命令', timedOut: false })
      return
    }

    const target = sandbox === undefined ? file : sandbox.host
    const targetArgs =
      sandbox === undefined
        ? args
        : ['--exe', file, '--cwd', cwd, ...(args.length > 0 ? ['--', ...args] : [])]

    const child = spawn(target, targetArgs, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false

    const done = (exitCode: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise({ exitCode, stdout, stderr, timedOut })
    }

    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, timeoutMs)

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', (err) => {
      stderr += `${err.message}\n`
      done(null)
    })
    child.on('close', (code) => done(code))
  })
}

/**
 * 列工作区里所有该语言的源文件（相对路径，入口排第一）。
 *
 * 多文件题（main.c + util.c）必须一起编译，否则链接期就报 undefined reference。
 */
async function collectSources(root: string, extensions: string[], entryFile: string): Promise<string[]> {
  const found: string[] = []

  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        await walk(join(dir, entry.name), rel)
        continue
      }
      if (extensions.some((ext) => entry.name.toLowerCase().endsWith(ext))) found.push(rel)
    }
  }

  try {
    await walk(root, '')
  } catch {
    return [entryFile]
  }

  const rest = found.filter((path) => path !== entryFile).sort()
  return [entryFile, ...rest]
}

/**
 * `main.c:6:5: error: 'x' undeclared`
 *
 * 中文那一组是防 gcc 本地化：机房机器若把诊断译成中文，只认 `error` 就一条都匹配不上，
 * 表现是「编译失败 · 0 个编译问题」。
 */
const DIAG_RE =
  /^(.+?):(\d+):(?:(\d+):)?\s*(fatal error|error|warning|note|致命错误|错误|警告|注意)[:：]\s*(.*)$/

/** 认不出格式时贴几行原文就够（多了学生也读不完） */
const RAW_FALLBACK_LINES = 5

function severityOf(raw: string): BuildDiagnostic['severity'] {
  if (raw === 'warning' || raw === '警告') return 'warning'
  if (raw === 'note' || raw === '注意') return 'note'
  return 'error'
}

export function parseDiagnostics(stderr: string, workspaceDir: string): BuildDiagnostic[] {
  const out: BuildDiagnostic[] = []
  const lines = stderr.split(/\r?\n/)

  for (const line of lines) {
    const match = DIAG_RE.exec(line)
    if (!match) continue

    out.push({
      file: toWorkspaceRelative(match[1] ?? '', workspaceDir),
      line: Number(match[2] ?? 0),
      column: match[3] === undefined ? 0 : Number(match[3]),
      severity: severityOf(match[4] ?? 'error'),
      message: (match[5] ?? '').trim(),
    })
  }

  // 一条都没认出来 = 错误不在「文件:行:」格式里（链接器、驱动、找不到文件）。
  // 不兜底的话学生看到的是「编译失败 · 0 个编译问题」，等于什么都没告诉他。
  // 空 stderr 不兜底：那是编译超时/启动失败，原因由 build.ts 的 reason 给。
  if (out.length === 0) {
    const raw = lines
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .slice(0, RAW_FALLBACK_LINES)
    if (raw.length > 0) {
      out.push({ file: '', line: 0, column: 0, severity: 'error', message: raw.join('\n') })
    }
  }

  return out
}

function toWorkspaceRelative(file: string, workspaceDir: string): string {
  if (!isAbsolute(file)) return file.split('\\').join('/')
  const rel = relative(workspaceDir, file)
  return rel !== '' && !rel.startsWith('..') ? rel.split('\\').join('/') : file
}

function firstLine(text: string): string | undefined {
  const line = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== '')
  return line === undefined ? undefined : line.slice(0, 200)
}
