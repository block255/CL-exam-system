/**
 * 打批次包：把一场考试的全部提交装进一个 zip。
 *
 * 两个入口：
 *   - 管理端按按钮 → `POST /admin/batch` → `buildBatch()`
 *   - 命令行       → `node server/src/batch.ts`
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
import { batchesRoot, loadConfig } from './config.ts'
import { loadPaper } from './paper.ts'
import { loadRoster } from './roster.ts'
import { loadRun } from './run.ts'

const SERVER_VERSION = '0.1.0'

export interface BatchInput {
  dataRoot: string
  examId: string
  paperTitle: string
  paperSha256: string
  /** 名单（含**没交卷**的人，判题器据此标缺考）*/
  roster: ReadonlyMap<string, { studentId: string; name: string }>
}

export interface BatchOutput {
  /** 产物绝对路径 */
  path: string
  bytes: number
  /** 打进去的提交份数 */
  submitted: number
  /** 名单人数 */
  roster: number
}

/**
 * 打一个批次包。
 *
 * 抽成函数是为了让管理端的按钮和命令行**走同一条路**——两套实现迟早对不上。
 */
export async function buildBatch(input: BatchInput): Promise<BatchOutput> {
  const root = join(input.dataRoot, 'submissions')
  let dirs: string[] = []
  try {
    dirs = (await readdir(root, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
  } catch {
    throw new Error(`没有 submissions 目录：${root}`)
  }

  const entries: Zippable = {}
  const checksums: BatchChecksums = {}
  const received: string[] = []
  let count = 0

  for (const dirName of dirs) {
    const zipPath = join(root, dirName, 'submission.zip')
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
      const receipt = JSON.parse(await readFile(join(root, dirName, 'receipt.json'), 'utf8')) as {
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
  const batchId = `${input.examId}-${stamp}`

  const meta: BatchMeta = {
    schema: 1,
    contract: 'batch',
    batchId,
    examId: input.examId,
    examTitle: input.paperTitle,
    paperSha256: input.paperSha256,
    receivedFrom: received[0] ?? new Date().toISOString(),
    receivedTo: received[received.length - 1] ?? new Date().toISOString(),
    studentCount: count,
    serverVersion: SERVER_VERSION,
    createdAt: new Date().toISOString(),
  }

  const students = [...input.roster.values()].map((entry) => ({ studentId: entry.studentId, name: entry.name }))

  const encode = (text: string) => new TextEncoder().encode(text)
  entries['meta.json'] = encode(JSON.stringify(meta, null, 2))
  entries['students.json'] = encode(JSON.stringify(students, null, 2))
  entries['checksums.json'] = encode(JSON.stringify(checksums, null, 2))

  const zip = zipSync(entries, { level: 0 }) // stored：内部已经是 zip，再压一遍没意义
  const dir = batchesRoot(input)
  await mkdir(dir, { recursive: true })
  const out = join(dir, `batch-${batchId}.zip`)
  await writeFile(out, zip)

  return { path: out, bytes: zip.length, submitted: count, roster: students.length }
}

function formatStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`
}

/** 命令行入口：不传参，一切从 server.json + run.json 来 */
async function main(): Promise<void> {
  const config = loadConfig()
  const run = await loadRun(config)
  const paper = await loadPaper(config, run.examId, run.paperFile)
  const roster = await loadRoster(config, run.rosterFile)

  const out = await buildBatch({
    dataRoot: config.dataRoot,
    examId: run.examId,
    paperTitle: paper.paper.title,
    paperSha256: paper.sha256,
    roster,
  })

  console.log('')
  console.log(`[batch] 已生成 ${out.path}`)
  console.log(`[batch] 场次   ${run.examId}`)
  console.log(`[batch] 提交   ${out.submitted} 份（名单 ${out.roster} 人，缺考 ${out.roster - out.submitted} 人）`)
  console.log(`[batch] 试卷   sha256 ${paper.sha256.slice(0, 12)}…`)
  console.log(`[batch] 大小   ${(out.bytes / 1024 / 1024).toFixed(2)} MB`)
  console.log(`[batch] 提示   包里**没有答案**；答案由老师单独交给判题器`)
  console.log('')
}

// 只有直接跑这个文件时才走命令行（被 admin.ts import 时不要自动执行）
if (process.argv[1] !== undefined && process.argv[1].replace(/\\/g, '/').endsWith('/batch.ts')) {
  void main().catch((err: unknown) => {
    console.error(`[batch] 失败：${(err as Error).message}`)
    process.exit(1)
  })
}
