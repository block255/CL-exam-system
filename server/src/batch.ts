/**
 * 打批次包：把一场考试的全部提交装进一个 zip。
 *
 * 用法：
 *   node server/src/batch.ts            （读 server.json）
 *   node server/src/batch.ts --exam 2026-spring-c-mid-20260512-0900
 *
 * 产物：`<dataRoot>/batches/batch-<examId>-<yyyyMMdd-HHmm>.zip`
 *
 * **包里没有答案**：答案由老师单独交给判题器。这样批次包传丢、被拷走，
 * 也不会泄露隐藏用例（`契约/提交格式.md` §8.4）。
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { zipSync, type Zippable } from 'fflate'
import type { BatchChecksums, BatchMeta } from '@hust-exam/shared'
import { loadConfig } from './config.ts'
import { loadPaper } from './paper.ts'
import { loadRoster } from './roster.ts'

const SERVER_VERSION = '0.1.0'

async function main(): Promise<void> {
  const config = loadConfig()
  const paper = await loadPaper(config)
  const roster = await loadRoster(config)

  const submissionsRoot = join(config.dataRoot, 'submissions')
  let dirs: string[] = []
  try {
    dirs = (await readdir(submissionsRoot, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
  } catch {
    throw new Error(`没有 submissions 目录：${submissionsRoot}`)
  }

  /** 学号 → 包内相对路径 */
  const entries: Zippable = {}
  const checksums: BatchChecksums = {}
  const received: string[] = []
  let count = 0

  for (const dirName of dirs) {
    const zipPath = join(submissionsRoot, dirName, 'submission.zip')
    let bytes: Buffer
    try {
      bytes = await readFile(zipPath)
    } catch {
      console.log(`[batch] 跳过 ${dirName}（没有 submission.zip）`)
      continue
    }
    const rel = `submissions/${dirName}/submission.zip`
    entries[rel] = new Uint8Array(bytes)
    checksums[rel] = createHash('sha256').update(bytes).digest('hex')
    count += 1

    // 收卷时间范围用回执里的 receivedAt
    try {
      const receipt = JSON.parse(await readFile(join(submissionsRoot, dirName, 'receipt.json'), 'utf8')) as {
        receivedAt?: string
      }
      if (typeof receipt.receivedAt === 'string') received.push(receipt.receivedAt)
    } catch {
      // 没有回执的也照样打包，判题器那边会按 checksums 校验
    }
  }

  if (count === 0) throw new Error('一份提交都没有，不打包')

  received.sort()
  const stamp = formatStamp(new Date())
  const batchId = `${config.examId}-${stamp}`

  const meta: BatchMeta = {
    schema: 1,
    contract: 'batch',
    batchId,
    examId: config.examId,
    examTitle: paper.paper.title,
    paperSha256: paper.sha256,
    receivedFrom: received[0] ?? new Date().toISOString(),
    receivedTo: received[received.length - 1] ?? new Date().toISOString(),
    studentCount: count,
    serverVersion: SERVER_VERSION,
    createdAt: new Date().toISOString(),
  }

  // 名单里**含没交卷的人**，判题器据此标"缺考"
  const students = [...roster.values()].map((entry) => ({ studentId: entry.studentId, name: entry.name }))

  const encode = (text: string) => new TextEncoder().encode(text)
  entries['meta.json'] = encode(JSON.stringify(meta, null, 2))
  entries['students.json'] = encode(JSON.stringify(students, null, 2))
  entries['checksums.json'] = encode(JSON.stringify(checksums, null, 2))

  const zip = zipSync(entries, { level: 0 }) // stored：内部已经是 zip，再压一遍没意义
  const dir = join(config.dataRoot, 'batches')
  await mkdir(dir, { recursive: true })
  const out = join(dir, `batch-${batchId}.zip`)
  await writeFile(out, zip)

  console.log('')
  console.log(`[batch] 已生成 ${out}`)
  console.log(`[batch] 场次   ${config.examId}`)
  console.log(`[batch] 提交   ${count} 份（名单 ${students.length} 人，缺考 ${students.length - count} 人）`)
  console.log(`[batch] 试卷   sha256 ${paper.sha256.slice(0, 12)}…`)
  console.log(`[batch] 大小   ${(zip.length / 1024 / 1024).toFixed(2)} MB`)
  console.log(`[batch] 提示   包里**没有答案**；答案由老师单独交给判题器`)
  console.log('')
}

function formatStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`
}

void main().catch((err: unknown) => {
  console.error(`[batch] 失败：${(err as Error).message}`)
  process.exit(1)
})
