/**
 * 虚拟工作区：前端只见"相对路径"，真实目录由引擎管。
 *
 * 目录约定（功能结构 §15）：
 *   sessions/<examId>/workspace/<qid>/   学生文件（可写）
 *   sessions/<examId>/build/<qid>/       编译产物（每次运行前清空，不进提交）
 */
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import type { SourceFile } from '@hust-exam/shared'
import { options } from './config.ts'

export interface QuestionPaths {
  sessionDir: string
  workspaceDir: string
  buildDir: string
}

/** 只接受朴素相对路径：挡住 `..`、绝对路径、盘符 */
export function safeRelPath(path: string): string {
  const norm = path.replace(/\\/g, '/')
  if (norm.startsWith('/') || /^[a-zA-Z]:/.test(norm)) throw new Error(`文件路径非法：${path}`)
  const parts = norm.split('/').filter((s) => s !== '' && s !== '.')
  if (parts.length === 0 || parts.some((s) => s === '..')) throw new Error(`文件路径非法：${path}`)
  return parts.join('/')
}

/** examId / questionId 来自试卷，进文件系统前必须收敛成安全目录名 */
function safeSegment(value: string): string {
  const out = value.replace(/[^\w.-]/g, '_')
  if (out === '' || out === '.' || out === '..') throw new Error(`非法标识：${value}`)
  return out
}

export function pathsOf(examId: string, questionId: string): QuestionPaths {
  const sessionDir = join(options().dataRoot, 'sessions', safeSegment(examId))
  return {
    sessionDir,
    workspaceDir: join(sessionDir, 'workspace', safeSegment(questionId)),
    buildDir: join(sessionDir, 'build', safeSegment(questionId)),
  }
}

/**
 * 把这一题的文件落盘。
 * 不删除多余文件——学生可能另存了别的文件，删了就是丢答案。
 */
export async function materializeWorkspace(paths: QuestionPaths, files: SourceFile[]): Promise<void> {
  const root = resolve(paths.workspaceDir)
  await mkdir(root, { recursive: true })

  for (const file of files) {
    const rel = safeRelPath(file.path)
    const abs = resolve(root, rel)
    // 双保险：解析后仍必须在本题目录内
    if (!abs.startsWith(root + sep)) throw new Error(`文件越界：${file.path}`)
    await mkdir(dirname(abs), { recursive: true })
    await writeFile(abs, file.content, 'utf8')
  }
}

/** 每次运行前清空 build：否则可能拿上一版的旧 exe 骗自己 */
export async function cleanBuild(paths: QuestionPaths): Promise<void> {
  await rm(paths.buildDir, { recursive: true, force: true })
  await mkdir(paths.buildDir, { recursive: true })
  // 编译器和学生程序的 TMP/TEMP 指到这里：系统 TEMP 未必可写，而且这样能随题清理
  await mkdir(join(paths.buildDir, 'tmp'), { recursive: true })
}
