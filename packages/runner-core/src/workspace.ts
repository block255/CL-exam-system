/**
 * 虚拟工作区：前端只见"相对路径"，真实目录由引擎管。
 *
 * 目录约定（功能结构 §15）：
 *   sessions/<examId>/workspace/<qid>/   学生文件（可写）
 *   sessions/<examId>/build/<qid>/       编译产物（每次运行前清空，不进提交）
 */
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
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

// ── 作答存档 ────────────────────────────────────────────
//
// 与 materializeWorkspace 的区别：
//  - 那个是"运行测试前铺一遍工作区"，**只写不删**（学生可能另存了别的文件）
//  - 这个是"作答存档"，**目录必须等于快照**：多出来的旧文件要删掉，
//    否则学生删了 util.c，崩溃恢复时它又冒出来

/** 单文件原子写：先写 .tmp 并 fsync，再 rename 覆盖 */
async function writeFileAtomic(abs: string, content: string): Promise<void> {
  const tmp = `${abs}.tmp`
  const handle = await open(tmp, 'w')
  try {
    await handle.writeFile(content, 'utf8')
    // 不 fsync 的话，断电后可能拿到长度正确但内容是零的文件
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(tmp, abs)
}

/** 递归列出目录下的文件（相对路径，正斜杠） */
async function listFiles(root: string, prefix = ''): Promise<string[]> {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return []
  }
  const out: string[] = []
  for (const entry of entries) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) {
      out.push(...(await listFiles(`${root}/${entry.name}`, rel)))
      continue
    }
    if (rel.endsWith('.tmp')) continue
    out.push(rel)
  }
  return out
}

/**
 * 写作答存档：**目录内容 = 快照内容**。
 *
 * 每个文件单独原子写，写完再删掉不在快照里的旧文件。
 * 这样断电最坏是"一部分新一部分旧"，不会有"整个目录消失"的窗口。
 */
export async function writeSnapshot(paths: QuestionPaths, files: SourceFile[]): Promise<string> {
  const root = resolve(paths.workspaceDir)
  await mkdir(root, { recursive: true })

  const keep = new Set<string>()
  for (const file of files) {
    const rel = safeRelPath(file.path)
    keep.add(rel)
    const abs = resolve(root, rel)
    if (!abs.startsWith(root + sep)) throw new Error(`文件越界：${file.path}`)
    await mkdir(dirname(abs), { recursive: true })
    await writeFileAtomic(abs, file.content)
  }

  // 删掉快照里没有的旧文件（学生删过的东西不该在恢复时复活）
  for (const rel of await listFiles(root)) {
    if (keep.has(rel)) continue
    await rm(resolve(root, rel), { force: true })
  }

  return new Date().toISOString()
}

/** 读作答存档；没有存档时返回空数组 */
export async function readSnapshot(paths: QuestionPaths): Promise<{ files: SourceFile[]; savedAt?: string }> {
  const root = resolve(paths.workspaceDir)
  const rels = await listFiles(root)
  if (rels.length === 0) return { files: [] }

  let latest = 0
  const files: SourceFile[] = []
  for (const rel of rels) {
    const abs = resolve(root, rel)
    const info = await stat(abs)
    latest = Math.max(latest, info.mtimeMs)
    files.push({ path: rel, content: await readFile(abs, 'utf8') })
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return { files, savedAt: new Date(latest).toISOString() }
}

/** 整个考试会话目录（清场与卷缓存都在这下面） */
export function sessionDirOf(examId: string): string {
  return join(options().dataRoot, 'sessions', safeSegment(examId))
}

/** 交卷成功后清场：删掉整个 sessions/<examId>，返回删掉的顶层条目 */
export async function clearSession(examId: string): Promise<string[]> {
  const dir = sessionDirOf(examId)
  let removed: string[] = []
  try {
    removed = await readdir(dir)
  } catch {
    return []
  }
  await rm(dir, { recursive: true, force: true })
  return removed
}

/** 试卷缓存：进入考试页时落盘，供崩溃恢复用 */
export async function savePaperCache(examId: string, paper: unknown): Promise<string> {
  const dir = join(sessionDirOf(examId), 'paper')
  await mkdir(dir, { recursive: true })
  await writeFileAtomic(join(dir, 'paper.json'), JSON.stringify(paper, null, 2))
  return new Date().toISOString()
}

/**
 * 交卷回执落盘。
 *
 * **不放在 sessions/ 里**：sessions 交卷成功后整目录删掉，而回执要永久保留
 * （断网后重新登录靠它显示"已交卷"）。
 */
export async function saveReceipt(examId: string, receipt: unknown): Promise<string> {
  const dir = join(options().dataRoot, 'receipts')
  await mkdir(dir, { recursive: true })
  await writeFileAtomic(join(dir, `${safeSegment(examId)}.json`), JSON.stringify(receipt, null, 2))
  return new Date().toISOString()
}

/** 每次运行前清空 build：否则可能拿上一版的旧 exe 骗自己 */
export async function cleanBuild(paths: QuestionPaths): Promise<void> {
  await rm(paths.buildDir, { recursive: true, force: true })
  await mkdir(paths.buildDir, { recursive: true })
  // 编译器和学生程序的 TMP/TEMP 指到这里：系统 TEMP 未必可写，而且这样能随题清理
  await mkdir(join(paths.buildDir, 'tmp'), { recursive: true })
}
