/**
 * 打批次包：把一场考试的全部提交装进一个 zip。
 *
 * 两个入口：
 *   - 管理端按按钮 → `POST /admin/batch` → `buildBatch()`
 *   - 命令行       → `node server/src/batch.ts --out <目录>`
 *
 * 产物：**导出到老师选的目录**（`run.json` 的 `batchDir`），例如
 * `D:\考试包\batch-<examId>-<yyyyMMdd-HHmm>.zip`。
 * 数据根里只留一条记录：`<dataRoot>/batches/batch-<batchId>.json`。
 *
 * **包里没有答案**：答案由老师单独交给判题器。这样批次包传丢、被拷走，
 * 也不会泄露隐藏用例（`契约/提交格式.md` §8.4）。
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { zipSync, type Zippable } from 'fflate'
import type { AdminBatchInfo, BatchChecksums, BatchMeta } from '@hust-exam/shared'
import { batchesRoot, loadConfig } from './config.ts'
import { loadPaper } from './paper.ts'
import { loadRoster } from './roster.ts'
import { loadRun } from './run.ts'

const SERVER_VERSION = '0.1.0'

export interface BatchInput {
  dataRoot: string
  /** 包导出到哪（绝对路径）*/
  outDir: string
  examId: string
  paperTitle: string
  paperSha256: string
  /** 试卷文件的原样字节：写进包里的 `paper.json`，判题器要它显示题面/选项/原文 */
  paperBytes: Uint8Array
  /** 名单（含**没交卷**的人，判题器据此标缺考）*/
  roster: ReadonlyMap<string, { studentId: string; name: string }>
}

export type BatchOutput = AdminBatchInfo

/**
 * 打一个批次包。
 *
 * 抽成函数是为了让管理端的按钮和命令行**走同一条路**——两套实现迟早对不上。
 */
export async function buildBatch(input: BatchInput): Promise<BatchOutput> {
  // 包里放的是**原样字节**：这里先确认它确实是那一份试卷，别把两份文件拼错
  const actualSha = createHash('sha256').update(input.paperBytes).digest('hex')
  if (actualSha !== input.paperSha256) {
    throw new Error(`试卷字节与 meta.paperSha256 不一致（算出来 ${actualSha.slice(0, 12)}…）`)
  }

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
  if (input.outDir.trim() === '') throw new Error('没有指定批次包导出到哪个目录（场次页没选 batchDir）')

  received.sort()
  const at = new Date()
  const stamp = formatStamp(at)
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
  entries['paper.json'] = new Uint8Array(input.paperBytes)
  entries['meta.json'] = encode(JSON.stringify(meta, null, 2))
  entries['students.json'] = encode(JSON.stringify(students, null, 2))
  entries['checksums.json'] = encode(JSON.stringify(checksums, null, 2))

  const zip = zipSync(entries, { level: 0 }) // stored：内部已经是 zip，再压一遍没意义

  // ① 包本身导出到老师选的目录（U 盘 / 桌面 / 共享盘）。
  //    文件名给人看：`<试卷标题>-batch-<时刻>.zip`；`batchId` 仍是身份，不带标题。
  const out = join(input.outDir, `${safeFileBase(input.paperTitle, input.examId)}-batch-${stamp}.zip`)
  await mkdir(input.outDir, { recursive: true })
  await writeFile(out, zip)

  // ② 数据根只留一条**记录**：事后能对账"这一场打过几次包、包在哪、多大"
  const info: AdminBatchInfo = {
    batchId,
    at: at.toISOString(),
    path: out,
    bytes: zip.length,
    submitted: count,
    roster: students.length,
    sha256: createHash('sha256').update(zip).digest('hex'),
  }
  const recordDir = batchesRoot(input)
  await mkdir(recordDir, { recursive: true })
  await writeFile(join(recordDir, `batch-${batchId}.json`), `${JSON.stringify(info, null, 2)}\n`, 'utf8')

  return info
}

function formatStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`
}

/** Windows 保留名：`CON-batch-…` 一样打不开，得绕开 */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/**
 * 试卷标题 → 安全的文件名主干。
 *
 * **规则与 `editor-shell/src/draft-file.ts` 的 `safeBase` 一致**（那里是编辑器导出的
 * `<标题>-paper.json` / `<标题>-answer.json`）：非法字符换 `_`、去结尾的点与空格、
 * 保留名前加 `_`、最多 120 字、空了用 examId 兜底。
 */
function safeFileBase(title: string, fallback: string): string {
  let base = title
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim()
    .replace(/[. ]+$/, '')
  if (base === '') base = fallback
  if (RESERVED.test(base)) base = `_${base}`
  if (base.length > 120) base = base.slice(0, 120).trim() || fallback
  return base
}

/**
 * 读数据根里**最新**那条批次记录（没有就是 `null`）。
 *
 * 收卷页要显示"上次打到哪"，壳的自动打包也要靠它避免重复打包。
 */
export async function readLatestBatch(config: { dataRoot: string }): Promise<AdminBatchInfo | null> {
  const dir = batchesRoot(config)
  let names: string[] = []
  try {
    names = (await readdir(dir)).filter((name) => name.startsWith('batch-') && name.endsWith('.json')).sort()
  } catch {
    return null
  }
  const last = names[names.length - 1]
  if (last === undefined) return null
  try {
    const raw = JSON.parse(await readFile(join(dir, last), 'utf8')) as Partial<AdminBatchInfo>
    if (typeof raw.path !== 'string' || typeof raw.batchId !== 'string') return null
    return {
      batchId: raw.batchId,
      at: typeof raw.at === 'string' ? raw.at : '',
      path: raw.path,
      bytes: Number(raw.bytes) || 0,
      submitted: Number(raw.submitted) || 0,
      roster: Number(raw.roster) || 0,
      sha256: typeof raw.sha256 === 'string' ? raw.sha256 : '',
    }
  } catch {
    return null
  }
}

/** `--out <目录>`；没给就用 `run.json` 的 `batchDir` */
function outDirFromArgv(argv: readonly string[]): string | null {
  const i = argv.indexOf('--out')
  if (i < 0) return null
  const value = argv[i + 1]
  return value === undefined || value.startsWith('--') ? null : value
}

/** 命令行入口：场次信息从 server.json + run.json 来，导出位置用 `--out` 或 `batchDir` */
async function main(): Promise<void> {
  const config = loadConfig()
  const run = await loadRun(config)
  const paper = await loadPaper(config, run.examId, run.paperFile)
  const roster = await loadRoster(config, run.rosterFile)

  const outDir = outDirFromArgv(process.argv.slice(2)) ?? run.batchDir ?? ''
  if (outDir.trim() === '') {
    throw new Error('这个场次没有选批次包位置：给 --out <目录>，或先在管理端场次页选一个')
  }

  const out = await buildBatch({
    dataRoot: config.dataRoot,
    outDir,
    examId: run.examId,
    paperTitle: paper.paper.title,
    paperSha256: paper.sha256,
    paperBytes: paper.bytes,
    roster,
  })

  console.log('')
  console.log(`[batch] 已导出 ${out.path}`)
  console.log(`[batch] 记录   ${join(batchesRoot(config), `batch-${out.batchId}.json`)}`)
  console.log(`[batch] 场次   ${run.examId}`)
  console.log(`[batch] 提交   ${out.submitted} 份（名单 ${out.roster} 人，缺考 ${out.roster - out.submitted} 人）`)
  console.log(`[batch] 试卷   sha256 ${paper.sha256.slice(0, 12)}…`)
  console.log(`[batch] 大小   ${(out.bytes / 1024).toFixed(0)} KB`)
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
