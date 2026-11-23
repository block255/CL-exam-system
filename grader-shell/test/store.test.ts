import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { SCHEMA, type AnswerFile, type StudentResult } from '@hust-exam/shared'
import type { LoadedBatch } from '../src/batch.ts'
import { assembleResults, clearRun, readResults, readRun, writeResults, writeRun } from '../src/store.ts'

const answer: AnswerFile = {
  schema: SCHEMA.answer,
  contract: 'answer',
  examId: 'exam-1',
  paperSha256: 'a'.repeat(64),
  subs: {
    'q1-1': { kind: 'choice', questionId: 'q1', max: 10, correct: [1] },
  },
}

const batch = {
  meta: {
    schema: SCHEMA.batch,
    contract: 'batch',
    batchId: 'exam-1-20261123-1000',
    examId: 'exam-1',
    examTitle: '测试卷',
    paperSha256: answer.paperSha256,
    receivedFrom: '2026-11-23T09:00:00+08:00',
    receivedTo: '2026-11-23T10:00:00+08:00',
    studentCount: 1,
    serverVersion: '0.1.0',
    createdAt: '2026-11-23T10:01:00+08:00',
  },
  students: [
    { studentId: 'S1', name: '学生一' },
    { studentId: 'S2', name: '学生二' },
  ],
} as unknown as LoadedBatch

test('assembleResults：名单里每个人都在，缺的补 pending，计数对', () => {
  const graded: StudentResult = {
    studentId: 'S1',
    name: '学生一',
    status: 'graded',
    autoTotal: 10,
    total: 10,
    subs: [
      {
        subId: 'q1-1',
        questionId: 'q1',
        kind: 'choice',
        max: 10,
        autoScore: 10,
        score: 10,
        verdict: 'correct',
        detail: { chosen: [1], correct: [1] },
      },
    ],
  }
  const results = assembleResults({
    batch,
    answer,
    byStudent: new Map([['S1', graded]]),
    answerSha256: 'b'.repeat(64),
    gradedAt: '2026-11-23T12:00:00+08:00',
  })
  assert.equal(results.maxTotal, 10)
  assert.equal(results.studentCount, 2)
  assert.equal(results.gradedCount, 1)
  assert.equal(results.pendingCount, 1)
  assert.equal(results.students[1]?.status, 'pending')
})

test('store：results / run 读写往返', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grader-store-'))
  try {
    const resultsPath = join(dir, 'results.json')
    const results = assembleResults({
      batch,
      answer,
      byStudent: new Map(),
      answerSha256: 'b'.repeat(64),
    })
    await writeResults(resultsPath, results)
    const loaded = await readResults(resultsPath)
    assert.equal(loaded?.batchId, results.batchId)
    assert.equal(loaded?.students.length, 2)

    const run = {
      id: 'run-1',
      answerSha256: 'b'.repeat(64),
      startedAt: '2026-11-23T12:00:00+08:00',
      targets: ['S1', 'S2'],
      done: ['S1'],
    }
    await writeRun(dir, batch.meta.batchId, run)
    assert.deepEqual(await readRun(dir, batch.meta.batchId), run)
    await clearRun(dir, batch.meta.batchId)
    assert.equal(await readRun(dir, batch.meta.batchId), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('readRun：旧版 {学号: 哈希} 当作没有进行中的一轮', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grader-store-'))
  try {
    const batchDir = join(dir, batch.meta.batchId)
    await mkdir(batchDir, { recursive: true })
    await writeFile(join(batchDir, 'grading.json'), JSON.stringify({ S1: 'c'.repeat(64) }), 'utf8')
    assert.equal(await readRun(dir, batch.meta.batchId), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('readResults：损坏的文件返回 null，不抛', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grader-store-'))
  try {
    const path = join(dir, 'bad.json')
    await writeFile(path, '{not json', 'utf8')
    assert.equal(await readResults(path), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
