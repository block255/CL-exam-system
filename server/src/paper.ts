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
  /** 原样字节：批次包里的 `paper.json` 用它，别再序列化一遍 */
  bytes: Uint8Array
  maxTotal: number
  questionCount: number
  sectionCount: number
}

function fail(message: string): never {
  throw new Error(`试卷不合法：${message}`)
}

/**
 * 加载并校验试卷。
 *
 * **时间轴不从这里来**：`startAt` / `endAt` 归场次（`run.json`，ADR-030）。
 * 试卷只有题目、策略与**默认时长**；发卷时把场次的时刻组装进去（`index.ts` 里那一行）。
 */
export async function loadPaper(config: ServerConfig, examId: string, paperFile: string): Promise<LoadedPaper> {
  const path = paperPath(config, paperFile)
  let bytes: Buffer
  try {
    bytes = await readFile(path)
  } catch {
    throw new Error(`找不到试卷：${path}`)
  }

  const sha256 = createHash('sha256').update(bytes).digest('hex')

  let paper: Paper
  try {
    paper = JSON.parse(stripBom(bytes.toString('utf8'))) as Paper
  } catch (err) {
    fail(`不是合法 JSON（${(err as Error).message}）`)
  }

  if (paper.contract !== 'paper') fail(`contract 应为 "paper"，实际是 ${String(paper.contract)}`)
  // 磁盘上的文件不受类型约束：`Paper` 只描述"我们认为对的样子"，旧版照样得能认出来并说人话
  const schema = (paper as { schema?: unknown }).schema
  if (schema === 1) {
    fail(
      '这份卷是旧版（schema 1）：开考/结束时刻已改由场次（run.json）管，' +
        '并新增了默认时长；请重新导出这份卷',
    )
  }
  if (schema !== 2) fail(`不认识的 schema：${String(schema)}`)
  if (paper.examId !== examId) {
    fail(`试卷里的 examId（${paper.examId}）与场次里的（${examId}）不一致`)
  }
  const durationMin = Number(paper.durationMin)
  if (!Number.isInteger(durationMin) || durationMin < 1 || durationMin > 600) {
    fail(`默认时长 durationMin 应是 1~600 的整数，实际是 ${String(paper.durationMin)}`)
  }
  if (!Array.isArray(paper.sections) || paper.sections.length === 0) fail('没有区段')

  let questionCount = 0
  let maxTotal = 0
  for (const section of paper.sections) {
    for (const question of section.questions) {
      questionCount += 1
      if (question.subs.length === 0) fail(`题目 ${question.id} 没有小问`)
      for (const sub of question.subs) {
        // 抽屉（`submit: false`）是草稿，不判分也不进交卷包：不要求正分值、不计入总分
        if (sub.submit === false) continue
        if (!(sub.score > 0)) fail(`小问 ${sub.id} 的分值不是正数`)
        maxTotal += sub.score
      }
    }
  }

  return {
    paper,
    sha256,
    bytes,
    maxTotal,
    questionCount,
    sectionCount: paper.sections.length,
  }
}
