/**
 * 读判题器的两份输入：批次包 + 答案。
 *
 * 判据见 `notes/design/契约/提交格式.md` §8 / `契约/答案格式.md` §6：
 *  - 批次包里有 `paper.json`（原样字节），`sha256` 必须等于 `meta.paperSha256`；
 *  - 答案的 `paperSha256` 必须与批次包一致，`examId` 也一致；
 *  - 逐份提交包按 `checksums.json` 校验，对不上的记进 `submissionErrors`（该生 error）。
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'
import {
  SCHEMA,
  type AnswerFile,
  type BatchChecksums,
  type BatchMeta,
  type Paper,
  type RosterEntry,
} from '@hust-exam/shared'
import { checkPairing, validateAnswer, type PairCheck } from '@hust-exam/grader-core'

export interface LoadedBatch {
  path: string
  bytes: Uint8Array
  meta: BatchMeta
  paper: Paper
  paperBytes: Uint8Array
  /** 批次包里 paper.json 的字节哈希（与 meta.paperSha256 已核对一致） */
  paperSha256: string
  students: RosterEntry[]
  /** 校验通过的提交包（原始 zip 字节） */
  submissions: Map<string, Uint8Array>
  /** 校验不通过的提交：学号 → 原因 */
  submissionErrors: Map<string, string>
}

export interface LoadedAnswer {
  path: string
  bytes: Uint8Array
  sha256: string
  answer: AnswerFile
}

export interface LoadedInputs {
  batch: LoadedBatch
  answer: LoadedAnswer
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const decoder = new TextDecoder()

function parseJson<T>(bytes: Uint8Array | undefined, what: string): T {
  if (bytes === undefined) throw new Error(`批次包里没有 ${what}`)
  try {
    return JSON.parse(decoder.decode(bytes)) as T
  } catch (error) {
    throw new Error(`${what} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
}

export async function loadBatch(path: string, opts: { allowPaperHashMismatch?: boolean } = {}): Promise<LoadedBatch> {
  const bytes = new Uint8Array(await readFile(path))
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(bytes)
  } catch (error) {
    throw new Error(`批次包打不开：${error instanceof Error ? error.message : String(error)}`)
  }

  const meta = parseJson<BatchMeta>(entries['meta.json'], 'meta.json')
  if (meta.contract !== 'batch') throw new Error(`meta.contract 应为 batch，实际是 ${String(meta.contract)}`)
  if (meta.schema !== SCHEMA.batch) throw new Error(`不认识的 batch.schema：${String(meta.schema)}`)

  const paperBytes = entries['paper.json']
  if (paperBytes === undefined) throw new Error('批次包里没有 paper.json')
  const paper = parseJson<Paper>(paperBytes, 'paper.json')
  if (paper.contract !== 'paper') throw new Error(`paper.contract 应为 paper，实际是 ${String(paper.contract)}`)
  if (paper.schema !== SCHEMA.paper) throw new Error(`不认识的 paper.schema：${String(paper.schema)}`)

  const paperSha256 = sha256(paperBytes)
  if (paperSha256 !== meta.paperSha256 && opts.allowPaperHashMismatch !== true) {
    throw new Error(`paper.json 的哈希（${paperSha256.slice(0, 8)}…）与 meta.paperSha256（${meta.paperSha256.slice(0, 8)}…）不一致`)
  }

  const students = parseJson<RosterEntry[]>(entries['students.json'], 'students.json')
  if (!Array.isArray(students) || students.length === 0) throw new Error('students.json 是空名单')

  const checksums = parseJson<BatchChecksums>(entries['checksums.json'], 'checksums.json')
  const submissions = new Map<string, Uint8Array>()
  const submissionErrors = new Map<string, string>()

  for (const [rel, submissionBytes] of Object.entries(entries)) {
    const match = /^submissions\/([^/]+)\/submission\.zip$/.exec(rel)
    if (match === null) continue
    const studentId = match[1]
    if (studentId === undefined) continue
    const expected = checksums[rel]
    if (expected === undefined) {
      submissionErrors.set(studentId, 'checksums.json 里没有这一份')
      continue
    }
    const actual = sha256(submissionBytes)
    if (actual !== expected) {
      submissionErrors.set(studentId, `提交包哈希不符（${actual.slice(0, 8)}… ≠ ${expected.slice(0, 8)}…）`)
      continue
    }
    submissions.set(studentId, submissionBytes)
  }

  return { path, bytes, meta, paper, paperBytes, paperSha256, students, submissions, submissionErrors }
}

export async function loadAnswer(path: string): Promise<LoadedAnswer> {
  const bytes = new Uint8Array(await readFile(path))
  let answer: AnswerFile
  try {
    answer = JSON.parse(decoder.decode(bytes)) as AnswerFile
  } catch (error) {
    throw new Error(`答案不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  const errors = validateAnswer(answer)
  if (errors.length > 0) throw new Error(`答案不合法：\n- ${errors.join('\n- ')}`)
  return { path, bytes, sha256: sha256(bytes), answer }
}

export async function loadInputs(batchPath: string, answerPath: string): Promise<LoadedInputs> {
  const [batch, answer] = await Promise.all([loadBatch(batchPath), loadAnswer(answerPath)])
  const pairing = checkPairing({
    meta: batch.meta,
    answer: answer.answer,
    paperBytesSha256: batch.paperSha256,
  })
  if (!pairing.ok) throw new Error(`批次包与答案配不上：\n- ${pairing.errors.join('\n- ')}`)
  return { batch, answer }
}

export type LoadedInputsChecked =
  | { ok: true; inputs: LoadedInputs; checks: PairCheck[] }
  | { ok: false; errors: string[]; checks: PairCheck[] }

/**
 * 配对页用：配不上也把三项 ✓/✗ 带回来，而不是只丢一句"配不上"。
 * 批次包/答案本身读不出来时没有可展示的三项，`checks` 为空，错误照旧列。
 */
export async function loadInputsChecked(batchPath: string, answerPath: string): Promise<LoadedInputsChecked> {
  let batch: LoadedBatch
  let answer: LoadedAnswer
  try {
    batch = await loadBatch(batchPath, { allowPaperHashMismatch: true })
    answer = await loadAnswer(answerPath)
  } catch (error) {
    return { ok: false, errors: [error instanceof Error ? error.message : String(error)], checks: [] }
  }
  const pairing = checkPairing({
    meta: batch.meta,
    answer: answer.answer,
    paperBytesSha256: batch.paperSha256,
  })
  if (!pairing.ok) return { ok: false, errors: pairing.errors, checks: pairing.checks }
  return { ok: true, inputs: { batch, answer }, checks: pairing.checks }
}
