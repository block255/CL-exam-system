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
  /**
   * 判题环境自己坏了（不是学生代码的错）：容器宿主失败、或容器里的 TEMP 不可写。
   * 判题器遇到它必须整批停，不能记学生 0 分（`判题流程.md` §6）。
   */
  hostFailure?: string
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
  // 编译集合按"判题编译规则"从入口推出（判题流程 §4.3）：入口 + 头文件对应的实现，
  // 被 #include 进来的源文件不再单独编译。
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
  const hostFailure = hostFailureFrom(run.stderr)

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
    ...(hostFailure !== undefined ? { hostFailure } : {}),
    compileLine,
    execLine: shorten(exePath),
  }
}

/**
 * 判题环境自己坏了（不是学生代码的错）：容器宿主失败、或容器里的 TEMP 不可写。
 * 返回给人看的一句话；不是这类错误时 `undefined`。
 *
 * 为什么要在编译侧认这个：gcc 的 `Cannot create temporary file in ...\AC\Temp` 长得像
 * 编译错误，但它说明的是"容器那几秒没有 TEMP 写权限"——记到学生头上就是静默扣分。
 */
export function hostFailureFrom(stderr: string): string | undefined {
  for (const line of stderr.split(/\r?\n/)) {
    const host = /^\s*runner-host:\s*(.+)$/.exec(line)
    if (host !== null) return (host[1] ?? '').trim()
    if (/Cannot create temporary file in .*\\AC\\Temp/i.test(line)) return line.trim()
  }
  return undefined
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

/** 头文件后缀：`#include "x.h"` 时去找同名实现文件 */
const HEADER_EXTENSIONS = ['.h', '.hpp', '.hh', '.hxx']
/** 扫 include 时读文件的上限；超过就不当源码看（数据文件不该有 include） */
const SCAN_LIMIT = 1024 * 1024

export interface CompileSetInput {
  entryFile: string
  /** 工作区里的源文件/头文件：相对路径 → 文本内容 */
  files: Map<string, string>
  /** 该语言的源文件后缀（语言包 `extensions`，带点、小写） */
  sourceExtensions: string[]
}

/**
 * 判题编译规则（规格：`notes/design/判题器/判题流程.md` §4.3）。
 *
 * 从**入口**出发，只按引号 `#include "..."` 推编译集合：
 *
 *  - `#include "x.h"` → 同名实现（`x` + 该语言的源文件后缀）参与编译，并继续扫它；
 *  - `#include "x.c"` → 已经作为文本贴进当前单元，**不再单独编译**；
 *  - 没被引到的源文件不编（要用就得先声明：include 头文件或源文件）。
 */
export function resolveCompileSet(input: CompileSetInput): string[] {
  const lookup = new Map<string, string>()
  for (const path of input.files.keys()) lookup.set(joinKey(path), path)

  const sourceExtensions = input.sourceExtensions.map((ext) => ext.toLowerCase())
  const compiled: string[] = [input.entryFile]
  const compileSet = new Set<string>([input.entryFile])
  const included = new Set<string>()
  const scanned = new Set<string>()
  const queue: string[] = [input.entryFile]

  const resolveInclude = (spec: string): string | undefined => {
    const clean = spec.replace(/\\/g, '/').trim()
    if (clean === '') return undefined
    const direct = lookup.get(clean.toLowerCase())
    if (direct !== undefined) return direct
    const base = clean.slice(clean.lastIndexOf('/') + 1)
    return lookup.get(base.toLowerCase())
  }

  const dropCompiled = (path: string): void => {
    if (path === input.entryFile) return
    if (!compileSet.delete(path)) return
    const index = compiled.indexOf(path)
    if (index >= 0) compiled.splice(index, 1)
  }

  while (queue.length > 0) {
    const current = queue.shift() as string
    if (scanned.has(current)) continue
    scanned.add(current)
    const content = input.files.get(current)
    if (content === undefined) continue

    for (const match of content.matchAll(/#\s*include\s*"([^"]+)"/g)) {
      const target = resolveInclude(match[1] ?? '')
      if (target === undefined) continue
      const lower = target.toLowerCase()

      if (sourceExtensions.some((ext) => lower.endsWith(ext))) {
        // 被 include 进来的源文件：不单独编译；它自己的 include 仍属于这个编译单元
        included.add(target)
        dropCompiled(target)
        if (!scanned.has(target)) queue.push(target)
        continue
      }
      if (!HEADER_EXTENSIONS.some((ext) => lower.endsWith(ext))) continue

      // 头文件：同名实现也参与编译
      const stem = target.slice(0, target.length - extname(target).length)
      for (const ext of sourceExtensions) {
        const impl = lookup.get(`${stem}${ext}`.toLowerCase())
        if (impl === undefined || included.has(impl) || compileSet.has(impl)) continue
        compileSet.add(impl)
        compiled.push(impl)
        queue.push(impl)
      }
    }
  }

  return compiled
}

function joinKey(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase()
}

/**
 * 读工作区里的源文件与头文件，交给 `resolveCompileSet()` 算编译集合。
 * 入口永远在结果里（读不出来时只编入口，让编译器给出真正的错误）。
 */
async function collectSources(root: string, extensions: string[], entryFile: string): Promise<string[]> {
  const files = new Map<string, string>()
  const wanted = (name: string): boolean =>
    [...extensions, ...HEADER_EXTENSIONS].some((ext) => name.toLowerCase().endsWith(ext))

  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        await walk(join(dir, entry.name), rel)
        continue
      }
      if (!wanted(entry.name)) continue
      try {
        const content = await readFile(join(dir, entry.name), 'utf8')
        if (content.length <= SCAN_LIMIT) files.set(rel, content)
      } catch {
        /* 读不出来就当它没有 include，编译时由编译器报错 */
      }
    }
  }

  try {
    await walk(root, '')
  } catch {
    return [entryFile]
  }

  if (!files.has(entryFile)) return [entryFile]
  return resolveCompileSet({ entryFile, files, sourceExtensions: extensions })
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
