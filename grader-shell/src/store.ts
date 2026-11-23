/**
 * 判题记录的落盘：`<dataRoot>\<batchId>\<标题>-判题记录-<时刻>.json`。
 *
 * - 一个批次一个文件夹（`batchId` 带打包时刻）；重新打一次包 = 新批次、新文件夹。
 * - 记录文件带试卷标题，老师的资源管理器里也认得出；同文件夹里还有来源信息与进度。
 * - 写文件一律"临时文件 + rename"，断电不破坏上一份；rename 失败会把临时文件清掉。
 */
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import type { AnswerFile, ResultsFile, StudentResult } from '@hust-exam/shared'
import { round2 } from '@hust-exam/grader-core'
import type { LoadedBatch } from './batch.ts'
import { isRecordFileName, recordFileName } from './file-name.ts'

export interface GradeRun {
  /** 本轮 id（只用于日志/排查，不展示） */
  id: string
  /** 开始这一轮时用的答案哈希；答案换了就作废 */
  answerSha256: string
  startedAt: string
  /** 这一轮要批改的学生 */
  targets: string[]
  /** 这一轮已经批改完的学生（先落盘结果，再记这里） */
  done: string[]
}

/** 记录旁边的一份来源信息：打开记录要靠它把批次包与答案找回来。 */
export interface RecordSource {
  batchPath: string
  answerPath: string
  title?: string
  at: string
}

/** 首页「判题记录」的一行。 */
export interface RecordEntry {
  batchId: string
  title: string
  recordName: string
  recordPath: string
  /** 文件修改时刻（ISO） */
  savedAt: string
  bytes: number
  studentCount: number
  gradedCount: number
  missingCount: number
  errorCount: number
  pendingCount: number
  /** `source.json` 在，且里面记的两份文件都还在 */
  sourceOk: boolean
  /** 记录文件读不出来（只允许删除） */
  broken: boolean
}

export function batchDataDir(dataRoot: string, batchId: string): string {
  return join(dataRoot, batchId)
}

export function recordPath(dataRoot: string, batchId: string, title: string, fallback: string): string {
  return join(batchDataDir(dataRoot, batchId), recordFileName(title, fallback, batchId))
}

/** 旧版本的固定文件名；只读兼容，不再写。 */
export function legacyResultsPath(dataRoot: string, batchId: string): string {
  return join(batchDataDir(dataRoot, batchId), 'results.json')
}

/** 本轮的进度文件（`grading.json`）。旧版是 `{学号: 哈希}`，读时当没有进行中的一轮。 */
export function runPath(dataRoot: string, batchId: string): string {
  return join(batchDataDir(dataRoot, batchId), 'grading.json')
}

export function sourcePath(dataRoot: string, batchId: string): string {
  return join(batchDataDir(dataRoot, batchId), 'source.json')
}

export async function readResults(path: string): Promise<ResultsFile | null> {
  try {
    const text = await readFile(path, 'utf8')
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as ResultsFile
  } catch {
    return null
  }
}

export async function writeResults(path: string, results: ResultsFile): Promise<void> {
  await writeJsonAtomic(path, results)
}

/** 新名字优先，旧的 `results.json` 兜底（老开发数据也能打开）。 */
export async function readRecord(
  dataRoot: string,
  batchId: string,
  title: string,
  fallback: string,
): Promise<ResultsFile | null> {
  const next = await readResults(recordPath(dataRoot, batchId, title, fallback))
  if (next !== null) return next
  return readResults(legacyResultsPath(dataRoot, batchId))
}

export async function readSource(dataRoot: string, batchId: string): Promise<RecordSource | null> {
  try {
    const raw = JSON.parse(await readFile(sourcePath(dataRoot, batchId), 'utf8')) as Partial<RecordSource>
    if (typeof raw.batchPath !== 'string' || typeof raw.answerPath !== 'string') return null
    return {
      batchPath: raw.batchPath,
      answerPath: raw.answerPath,
      ...(typeof raw.title === 'string' ? { title: raw.title } : {}),
      at: typeof raw.at === 'string' ? raw.at : '',
    }
  } catch {
    return null
  }
}

export async function writeSource(dataRoot: string, batchId: string, source: RecordSource): Promise<void> {
  await writeJsonAtomic(sourcePath(dataRoot, batchId), source)
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

/**
 * 读本轮进度。旧版 `{学号: 哈希}` 或坏文件都返回 `null` —— 视为没有进行中的一轮；
 * 这时按记录的 `pending` 决定是"继续"还是"从头"。
 */
export async function readRun(dataRoot: string, batchId: string): Promise<GradeRun | null> {
  let parsed: unknown
  try {
    const text = await readFile(runPath(dataRoot, batchId), 'utf8')
    parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as unknown
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const root = parsed as { schema?: unknown; run?: unknown }
  if (root.schema !== 1 || typeof root.run !== 'object' || root.run === null) return null
  const run = root.run as Partial<GradeRun>
  if (typeof run.id !== 'string' || typeof run.answerSha256 !== 'string' || typeof run.startedAt !== 'string') {
    return null
  }
  if (!stringArray(run.targets) || !stringArray(run.done)) return null
  return {
    id: run.id,
    answerSha256: run.answerSha256,
    startedAt: run.startedAt,
    targets: run.targets,
    done: run.done,
  }
}

export async function writeRun(dataRoot: string, batchId: string, run: GradeRun): Promise<void> {
  await writeJsonAtomic(runPath(dataRoot, batchId), { schema: 1, run })
}

export async function clearRun(dataRoot: string, batchId: string): Promise<void> {
  try {
    await unlink(runPath(dataRoot, batchId))
  } catch {
    /* 本来就没有 */
  }
}

/**
 * 把"已判的学生"拼成一份完整判题记录：名单里的每个人都在，
 * 没判的补 `pending`，缺考补 `missing`（由调用方先放进 map）。
 */
export function assembleResults(input: {
  batch: LoadedBatch
  answer: AnswerFile
  byStudent: ReadonlyMap<string, StudentResult>
  answerSha256: string
  gradedAt?: string
  machine?: string
}): ResultsFile {
  const { batch, answer, byStudent } = input
  const students: StudentResult[] = batch.students.map((item) => {
    const found = byStudent.get(item.studentId)
    if (found !== undefined) return found
    return { studentId: item.studentId, name: item.name, status: 'pending', autoTotal: 0, total: 0, subs: [] }
  })

  const maxTotal = round2(Object.values(answer.subs).reduce((sum, key) => sum + key.max, 0))
  return {
    schema: 1,
    contract: 'results',
    examId: batch.meta.examId,
    ...(batch.meta.examTitle !== undefined ? { examTitle: batch.meta.examTitle } : {}),
    batchId: batch.meta.batchId,
    paperSha256: batch.meta.paperSha256,
    answerSha256: input.answerSha256,
    gradedAt: input.gradedAt ?? new Date().toISOString(),
    graderVersion: '0.1.0',
    ...(input.machine !== undefined ? { machine: input.machine } : {}),
    maxTotal,
    studentCount: students.length,
    gradedCount: students.filter((item) => item.status === 'graded').length,
    missingCount: students.filter((item) => item.status === 'missing').length,
    errorCount: students.filter((item) => item.status === 'error').length,
    pendingCount: students.filter((item) => item.status === 'pending').length,
    students,
  }
}

/** 首页列出所有判题记录；读不出来的也列出来（标 broken，只给删）。 */
export async function listRecords(dataRoot: string): Promise<RecordEntry[]> {
  let dirs: string[] = []
  try {
    dirs = (await readdir(dataRoot, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && isSafeBatchId(entry.name))
      .map((entry) => entry.name)
  } catch {
    return []
  }

  const out: RecordEntry[] = []
  for (const batchId of dirs) {
    let files: string[] = []
    try {
      files = await readdir(join(dataRoot, batchId))
    } catch {
      continue
    }
    const recordName = files.find(isRecordFileName) ?? files.find((name) => name === 'results.json')
    if (recordName === undefined) continue

    const path = join(dataRoot, batchId, recordName)
    const info = await stat(path).catch(() => null)
    const parsed = await readResults(path)
    const source = await readSource(dataRoot, batchId)
    out.push({
      batchId,
      title: parsed?.examTitle ?? parsed?.examId ?? batchId,
      recordName,
      recordPath: path,
      savedAt: info?.mtime.toISOString() ?? '',
      bytes: info?.size ?? 0,
      studentCount: parsed?.studentCount ?? 0,
      gradedCount: parsed?.gradedCount ?? 0,
      missingCount: parsed?.missingCount ?? 0,
      errorCount: parsed?.errorCount ?? 0,
      pendingCount: parsed?.pendingCount ?? 0,
      sourceOk: source !== null && existsSync(source.batchPath) && existsSync(source.answerPath),
      broken: parsed === null,
    })
  }
  return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt))
}

/** 批次 id 只允许这些字符——它会被拼进路径，必须先挡住路径穿越。 */
export function isSafeBatchId(batchId: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(batchId) && !batchId.includes('..')
}

/** 删除一个批次文件夹（记录 + 来源 + 临时）。批次包与答案原件不在这里，不会被碰。 */
export async function deleteRecordFolder(dataRoot: string, batchId: string): Promise<void> {
  if (!isSafeBatchId(batchId)) throw new Error(`批次号不合法：${batchId}`)
  const root = resolve(dataRoot)
  const target = resolve(root, batchId)
  if (!target.startsWith(`${root}${sep}`)) throw new Error('批次目录不在判题目录里')
  const info = await stat(target).catch(() => null)
  if (info === null || !info.isDirectory()) throw new Error('这个批次文件夹已经不在')
  await rm(target, { recursive: true, force: true })
}

async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`
  try {
    await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await rename(tmp, path)
  } catch (error) {
    await unlink(tmp).catch(() => undefined)
    throw error
  }
}
