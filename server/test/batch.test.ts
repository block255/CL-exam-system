/**
 * 批次包：**包导出到老师选的目录**，数据根只留一条记录。
 *
 * 这是 `数据落盘.md` §5 的判据：包是导出物（要拷走交给判题器），
 * 数据根里的 `batches\` 只放 `batch-<batchId>.json`，不再放 zip。
 *
 * 2026-11-23 起包里还带 `paper.json`（原样字节）：判题器靠它显示题面/选项/原文，
 * 并核对 `sha256(paper.json) === meta.paperSha256 === answer.paperSha256`。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { unzipSync } from 'fflate'
import { buildBatch, readLatestBatch } from '../src/batch.ts'

const paperBytes = Buffer.from('{"schema":2,"contract":"paper","examId":"dev-exam"}\n', 'utf8')
const paperSha256 = createHash('sha256').update(paperBytes).digest('hex')

async function makeDataRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'hust-batch-'))
  await mkdir(join(root, 'submissions', 'DEV0001'), { recursive: true })
  await writeFile(join(root, 'submissions', 'DEV0001', 'submission.zip'), Buffer.from('fake-submission-zip'))
  await writeFile(
    join(root, 'submissions', 'DEV0001', 'receipt.json'),
    JSON.stringify({ receivedAt: '2026-11-16T10:00:00.000Z' }),
  )
  return root
}

const roster = new Map([
  ['DEV0001', { studentId: 'DEV0001', name: '学生甲' }],
  ['DEV0002', { studentId: 'DEV0002', name: '学生乙' }],
])

test('包写到 outDir，带 paper.json 与标题文件名，数据根只留一条 json', async () => {
  const root = await makeDataRoot()
  const outDir = await mkdtemp(join(tmpdir(), 'hust-batch-out-'))
  try {
    const info = await buildBatch({
      dataRoot: root,
      outDir,
      examId: 'dev-exam',
      paperTitle: '开发场次',
      paperSha256,
      paperBytes,
      roster,
    })

    assert.ok(info.path.startsWith(outDir), `包应该落在导出目录，实际是 ${info.path}`)
    assert.ok(existsSync(info.path))
    assert.match(basename(info.path), /^开发场次-batch-\d{8}-\d{4}\.zip$/)
    assert.equal(info.submitted, 1)
    assert.equal(info.roster, 2)

    // 包里有原样字节的 paper.json，meta 里的哈希就是那一份
    const entries = unzipSync(new Uint8Array(await readFile(info.path)))
    assert.ok(entries['paper.json'] !== undefined, '包里必须有 paper.json')
    assert.deepEqual(Buffer.from(entries['paper.json']!), paperBytes)
    const meta = JSON.parse(new TextDecoder().decode(entries['meta.json'])) as {
      paperSha256: string
      batchId: string
    }
    assert.equal(meta.paperSha256, paperSha256)
    assert.equal(meta.batchId, info.batchId)

    // 数据根里只有记录，没有 zip
    const latest = await readLatestBatch({ dataRoot: root })
    assert.equal(latest?.batchId, info.batchId)
    assert.equal(latest?.path, info.path)
    assert.equal(latest?.bytes, info.bytes)
    assert.equal(latest?.sha256, info.sha256)
    assert.ok(!existsSync(join(root, 'batches', `batch-${info.batchId}.zip`)), '数据根里不该再有 zip')
    const record = JSON.parse(await readFile(join(root, 'batches', `batch-${info.batchId}.json`), 'utf8')) as {
      submitted: number
    }
    assert.equal(record.submitted, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outDir, { recursive: true, force: true })
  }
})

test('标题里的 Windows 非法字符换成 _', async () => {
  const root = await makeDataRoot()
  const outDir = await mkdtemp(join(tmpdir(), 'hust-batch-out-'))
  try {
    const info = await buildBatch({
      dataRoot: root,
      outDir,
      examId: 'dev-exam',
      paperTitle: '开:发/场次',
      paperSha256,
      paperBytes,
      roster,
    })
    assert.match(basename(info.path), /^开_发_场次-batch-/)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outDir, { recursive: true, force: true })
  }
})

test('试卷字节与 meta.paperSha256 不一致就拒绝打包', async () => {
  const root = await makeDataRoot()
  const outDir = await mkdtemp(join(tmpdir(), 'hust-batch-out-'))
  try {
    await assert.rejects(
      buildBatch({
        dataRoot: root,
        outDir,
        examId: 'dev-exam',
        paperTitle: '开发场次',
        paperSha256: 'a'.repeat(64),
        paperBytes,
        roster,
      }),
      /试卷字节与 meta\.paperSha256 不一致/,
    )
    assert.equal(await readLatestBatch({ dataRoot: root }), null)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outDir, { recursive: true, force: true })
  }
})

test('没给导出目录就拒绝打包', async () => {
  const root = await makeDataRoot()
  try {
    await assert.rejects(
      buildBatch({
        dataRoot: root,
        outDir: '   ',
        examId: 'dev-exam',
        paperTitle: '开发场次',
        paperSha256,
        paperBytes,
        roster,
      }),
      /没有指定批次包导出到哪个目录/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('一份提交都没有就不打包', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hust-batch-empty-'))
  const outDir = await mkdtemp(join(tmpdir(), 'hust-batch-out-'))
  try {
    await mkdir(join(root, 'submissions'), { recursive: true })
    await assert.rejects(
      buildBatch({
        dataRoot: root,
        outDir,
        examId: 'dev-exam',
        paperTitle: '开发场次',
        paperSha256,
        paperBytes,
        roster,
      }),
      /一份提交都没有/,
    )
    assert.equal(await readLatestBatch({ dataRoot: root }), null)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outDir, { recursive: true, force: true })
  }
})
