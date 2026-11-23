import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { SCHEMA, type ResultsFile } from '@hust-exam/shared'
import { exportResults } from '../src/export.ts'

const results: ResultsFile = {
  schema: SCHEMA.results,
  contract: 'results',
  examId: 'exam-1',
  examTitle: '测试卷',
  batchId: 'exam-1-20261123-1000',
  paperSha256: 'a'.repeat(64),
  answerSha256: 'b'.repeat(64),
  gradedAt: '2026-11-23T12:00:00+08:00',
  graderVersion: '0.1.0',
  maxTotal: 20,
  studentCount: 4,
  gradedCount: 1,
  missingCount: 1,
  errorCount: 2,
  pendingCount: 0,
  students: [
    {
      studentId: 'S1',
      name: '学生一',
      status: 'graded',
      autoTotal: 12.5,
      total: 12.5,
      subs: [
        { subId: 'q1-1', questionId: 'q1', kind: 'choice', max: 10, autoScore: 10, score: 10, verdict: 'correct' },
        {
          subId: 'q2-1',
          questionId: 'q2',
          kind: 'code',
          max: 10,
          autoScore: 2.5,
          score: 2.5,
          manual: true,
          verdict: 'partial',
        },
      ],
    },
    { studentId: 'S2', name: '学生二', status: 'missing', autoTotal: 0, total: 0, subs: [] },
    { studentId: 'S3', name: '学生三', status: 'error', autoTotal: 0, total: 0, subs: [], error: '提交包坏了' },
    {
      studentId: 'S4',
      name: '学生四',
      status: 'error',
      autoTotal: 0,
      total: 0,
      subs: [],
      error: '提交包坏了',
      resolved: true,
    },
  ],
}

test('导出 csv：带 BOM、列齐、状态不混 0 分', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grader-export-'))
  try {
    const path = await exportResults(results, dir, 'csv')
    assert.ok(existsSync(path))
    const bytes = await readFile(path)
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf])
    const text = bytes.toString('utf8')
    assert.match(text, /学号,姓名,状态,总分/)
    assert.match(text, /S1,学生一,已判,12\.50/)
    assert.match(text, /S1,学生一,已判,12\.50,[^,]*,[^,]*,是,/)
    assert.match(text, /S2,学生二,缺考,0\.00/)
    assert.match(text, /S3,学生三,交卷损坏,0\.00/)
    assert.match(text, /S4,学生四,交卷损坏（已处理）,0\.00/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('导出 xlsx：文件能生成', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grader-export-'))
  try {
    const path = await exportResults(results, dir, 'xlsx')
    assert.ok(existsSync(path))
    assert.match(path, /测试卷-成绩-\d{8}-\d{4}\.xlsx$/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
