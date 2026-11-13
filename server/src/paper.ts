/**
 * 加载并校验试卷。
 *
 * 服务端**只需要 `paper.json`**：答案不归它管（老师自己保管，判题器才用），
 * 所以这里也不该出现任何答案相关的东西。
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { stripBom } from './file.ts'
import type { Paper } from '@hust-exam/shared'
import { paperPath, type ServerConfig } from './config.ts'

export interface LoadedPaper {
  paper: Paper
  /** **文件字节**的 sha256：客户端算不出来，靠元信息下发、交卷时带回 */
  sha256: string
  maxTotal: number
  questionCount: number
  sectionCount: number
  startMs: number
  endMs: number
}

function fail(message: string): never {
  throw new Error(`试卷不合法：${message}`)
}

export async function loadPaper(config: ServerConfig): Promise<LoadedPaper> {
  const path = paperPath(config)
  let bytes: Buffer
  try {
    bytes = await readFile(path)
  } catch {
    throw new Error(`找不到试卷：${path}\n（文件名必须是 <examId>-paper.json）`)
  }

  const sha256 = createHash('sha256').update(bytes).digest('hex')

  let paper: Paper
  try {
    paper = JSON.parse(stripBom(bytes.toString('utf8'))) as Paper
  } catch (err) {
    fail(`不是合法 JSON（${(err as Error).message}）`)
  }

  if (paper.contract !== 'paper') fail(`contract 应为 "paper"，实际是 ${String(paper.contract)}`)
  if (paper.schema !== 1) fail(`不认识的 schema：${String(paper.schema)}`)
  if (paper.examId !== config.examId) {
    fail(`试卷里的 examId（${paper.examId}）与 server.json 里的（${config.examId}）不一致`)
  }
  if (!Array.isArray(paper.sections) || paper.sections.length === 0) fail('没有区段')

  const startMs = Date.parse(paper.startAt)
  const endMs = Date.parse(paper.endAt)
  if (Number.isNaN(startMs)) fail(`startAt 解析不了：${paper.startAt}`)
  if (Number.isNaN(endMs)) fail(`endAt 解析不了：${paper.endAt}`)
  if (endMs <= startMs) fail('endAt 必须晚于 startAt')

  let questionCount = 0
  let maxTotal = 0
  for (const section of paper.sections) {
    for (const question of section.questions) {
      questionCount += 1
      if (question.subs.length === 0) fail(`题目 ${question.id} 没有小问`)
      for (const sub of question.subs) {
        if (!(sub.score > 0)) fail(`小问 ${sub.id} 的分值不是正数`)
        maxTotal += sub.score
      }
    }
  }

  return {
    paper,
    sha256,
    maxTotal,
    questionCount,
    sectionCount: paper.sections.length,
    startMs,
    endMs,
  }
}
