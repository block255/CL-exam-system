import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import type { ResultsFile } from '@hust-exam/shared'
import { isRecordFileName, recordFileName, safeFileBase } from '../src/file-name.ts'
import {
  deleteRecordFolder,
  listRecords,
  recordPath,
  writeResults,
  writeSource,
} from '../src/store.ts'

function results(batchId: string, title: string): ResultsFile {
  return {
    schema: 1,
    contract: 'results',
    examId: 'exam-1',
    examTitle: title,
    batchId,
    paperSha256: 'a'.repeat(64),
    answerSha256: 'b'.repeat(64),
    gradedAt: '2026-11-23T12:00:00+08:00',
    graderVersion: '0.1.0',
    maxTotal: 10,
    studentCount: 2,
    gradedCount: 1,
    missingCount: 1,
    errorCount: 0,
    pendingCount: 0,
    students: [],
  }
}

test('recordFileName：带标题与批次打包时刻，非法字符清洗', () => {
  const name = recordFileName('期中/模拟：C 语言', 'exam-1', 'exam-1-20261123-1250')
  assert.equal(name, '期中_模拟：C 语言-判题记录-20261123-1250.json')
  assert.ok(isRecordFileName(name))
  assert.equal(recordFileName('', 'exam-1', 'exam-1-20261123-1250'), 'exam-1-判题记录-20261123-1250.json')
  assert.equal(safeFileBase('CON', 'x'), '_CON')
})

test('listRecords：列出记录、标题、计数与来源可用性', async () => {
  const root = await mkdtemp(join(tmpdir(), 'grader-records-'))
  try {
    const batchId = 'exam-1-20261123-1250'
    const path = recordPath(root, batchId, '期中模拟', 'exam-1')
    await writeResults(path, results(batchId, '期中模拟'))
    const batchFile = join(root, 'batch.zip')
    const answerFile = join(root, 'answer.json')
    await writeFile(batchFile, 'zip', 'utf8')
    await writeFile(answerFile, 'json', 'utf8')
    await writeSource(root, batchId, {
      batchPath: batchFile,
      answerPath: answerFile,
      title: '期中模拟',
      at: '2026-11-23T13:00:00+08:00',
    })

    const entries = await listRecords(root)
    assert.equal(entries.length, 1)
    const entry = entries[0]
    assert.equal(entry?.batchId, batchId)
    assert.equal(entry?.title, '期中模拟')
    assert.equal(entry?.studentCount, 2)
    assert.equal(entry?.gradedCount, 1)
    assert.equal(entry?.sourceOk, true)
    assert.equal(entry?.broken, false)
    assert.match(entry?.recordName ?? '', /期中模拟-判题记录-20261123-1250\.json$/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('listRecords：来源文件不在了就标 sourceOk=false', async () => {
  const root = await mkdtemp(join(tmpdir(), 'grader-records-'))
  try {
    const batchId = 'exam-2-20261123-1300'
    await writeResults(recordPath(root, batchId, '卷', 'exam-2'), results(batchId, '卷'))
    await writeSource(root, batchId, {
      batchPath: join(root, 'nope.zip'),
      answerPath: join(root, 'nope.json'),
      at: '2026-11-23T13:00:00+08:00',
    })
    const entry = (await listRecords(root))[0]
    assert.equal(entry?.sourceOk, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('deleteRecordFolder：删整个批次文件夹，越界 id 拒绝', async () => {
  const root = await mkdtemp(join(tmpdir(), 'grader-records-'))
  try {
    const batchId = 'exam-3-20261123-1400'
    await writeResults(recordPath(root, batchId, '卷', 'exam-3'), results(batchId, '卷'))
    assert.equal(existsSync(join(root, batchId)), true)
    await deleteRecordFolder(root, batchId)
    assert.equal(existsSync(join(root, batchId)), false)

    await assert.rejects(() => deleteRecordFolder(root, '..\\outside'))
    await assert.rejects(() => deleteRecordFolder(root, 'a..b'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
