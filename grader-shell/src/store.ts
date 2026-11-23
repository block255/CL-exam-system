/**
 * 判题记录的落盘：`<dataRoot>\<batchId>\results.json` 与 `grading.json`。
 *
 * 一个批次一个文件夹（`batchId` 带打包时刻）；重新打一次包 = 新批次、新文件夹。
 * 写文件一律"临时文件 + rename"，断电不破坏上一份。
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AnswerFile, ResultsFile, StudentResult } from '@hust-exam/shared'
import { round2 } from '@hust-exam/grader-core'
import type { LoadedBatch } from './batch.ts'

export interface GradeProgress {
  /** 学号 → 提交包 sha256（判完且哈希未变就跳过） */
  [studentId: string]: string
}

export function batchDataDir(dataRoot: string, batchId: string): string {
  return join(dataRoot, batchId)
}

export function resultsPath(dataRoot: string, batchId: string): string {
  return join(batchDataDir(dataRoot, batchId), 'results.json')
}

export function progressPath(dataRoot: string, batchId: string): string {
  return join(batchDataDir(dataRoot, batchId), 'grading.json')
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

export async function readProgress(path: string): Promise<GradeProgress> {
  try {
    const text = await readFile(path, 'utf8')
    const parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as unknown
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as GradeProgress) : {}
  } catch {
    return {}
  }
}

export async function writeProgress(path: string, progress: GradeProgress): Promise<void> {
  await writeJsonAtomic(path, progress)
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

async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(tmp, path)
}
