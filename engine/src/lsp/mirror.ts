/**
 * 语言服务的镜像工作区（ADR-036）。
 *
 * 每道题一份：`sessions/<examId>/lsp/<qid>/`，里面是这一题文件的影子、
 * `compile_flags.txt`（或 `pyrightconfig.json`）、prelude 副本。
 *
 * **为什么不和答题工作区合用**：自动存档按"目录 = 快照"删多余文件，会把 `compile_flags.txt`
 * 当残留删掉；`cleanBuild()` 每次运行测试前清空 build，会把 prelude 一起删掉。
 * 两者都会让语言服务在下一分钟开始乱报。
 */
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import type { SourceFile } from '@hust-exam/shared'
import {
  options,
  resolveLsp,
  safeRelPath,
  type LanguagePack,
  type QuestionPaths,
} from '@hust-exam/runner-core'
import { rmWithRetry } from '../teardown.ts'

/**
 * `compile_flags.txt` 的内容（一行一个参数）。
 *
 * **口径必须与语言包的编译命令一致**，而且是从编译命令里**派生**出来的，不是另抄一份：
 * 少一条 `-Wno-error=implicit-function-declaration`，语言服务就会在"gcc 能编过"的代码上飘红，
 * 学生改了反而多此一举。
 *
 * 丢掉的东西都是有理由的：编译器本体、`{sources}` / `{out}` 这类占位符、
 * `-fdiagnostics-color=never`（语言服务的输出不走终端）。
 */
export function compileFlags(pack: LanguagePack, mirrorDir: string, preludePath?: string): string[] {
  const argv = pack.compile?.command ?? []
  const flags: string[] = []
  for (const arg of argv.slice(1)) {
    if (!arg.startsWith('-')) continue
    if (arg === '-o' || arg.includes('{')) continue
    if (arg === '-fdiagnostics-color=never') continue
    flags.push(arg)
  }
  flags.push(`-I${mirrorDir}`)
  if (preludePath !== undefined) {
    // 两行：clangd 把每一行当成一个独立参数
    flags.push('-include', preludePath)
  }
  return flags
}

export interface MirrorResult {
  /** 镜像目录（绝对路径），也是语言服务的 rootUri */
  dir: string
  /** 写了哪个参数文件（编译型） */
  flagsFile?: string
}

/**
 * 铺镜像：清空后重写这一题的全部文件 + 参数文件。
 *
 * 一题只铺一次（起服务时）。之后的编辑走 `didChange`，不再碰磁盘。
 */
export async function prepareMirror(
  pack: LanguagePack,
  paths: QuestionPaths,
  files: SourceFile[],
): Promise<MirrorResult> {
  const dir = resolve(paths.lspDir)
  // 上一轮的 clangd 可能刚死还没放掉这个目录：删不掉就等一等再试（见 teardown.ts）
  await rmWithRetry(dir)
  await mkdir(dir, { recursive: true })

  for (const file of files) {
    const rel = safeRelPath(file.path)
    const abs = resolve(dir, rel)
    // 双保险：解析后仍必须在本题目录内（和 materializeWorkspace 同一条规矩）
    if (!abs.startsWith(dir + sep)) throw new Error(`文件越界：${file.path}`)
    await mkdir(dirname(abs), { recursive: true })
    await writeFile(abs, file.content, 'utf8')
  }

  const spec = resolveLsp(pack)
  if (spec?.flagsFile !== undefined) {
    const prelude = await copyPrelude(pack, dir)
    const flags = compileFlags(pack, dir, prelude)
    await writeFile(join(dir, spec.flagsFile), `${flags.join('\n')}\n`, 'utf8')
    return { dir, flagsFile: spec.flagsFile }
  }

  // 解释型语言：给 pyright 一个最小配置，避免默认档把"没写类型标注"也报出来
  await writeFile(
    join(dir, 'pyrightconfig.json'),
    `${JSON.stringify({ typeCheckingMode: 'basic' }, null, 2)}\n`,
    'utf8',
  )
  return { dir }
}

/** prelude 从 runtime/ 复制进镜像，返回它的绝对路径（`compile.flags` 用） */
async function copyPrelude(pack: LanguagePack, dir: string): Promise<string | undefined> {
  const prelude = pack.compile?.prelude
  if (prelude === undefined) return undefined
  const src = join(options().runtimeDir, prelude.file)
  const dst = join(dir, prelude.file)
  await mkdir(dirname(dst), { recursive: true })
  await copyFile(src, dst)
  return dst
}

/** 收服务时清掉镜像（交卷清场会删整个 sessions/<examId>，这里只兜中途切题） */
export async function disposeMirror(paths: QuestionPaths): Promise<void> {
  await rm(resolve(paths.lspDir), { recursive: true, force: true })
}
