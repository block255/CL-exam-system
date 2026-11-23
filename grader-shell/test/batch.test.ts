import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { zipSync } from 'fflate'
import { SCHEMA, type AnswerFile, type BatchMeta, type Paper } from '@hust-exam/shared'
import { loadAnswer, loadBatch, loadInputs } from '../src/batch.ts'

const text = (value: string): Uint8Array => new TextEncoder().encode(value)
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

const EXAM = 'exam-20261123-0900'
const paper: Paper = {
  schema: SCHEMA.paper,
  contract: 'paper',
  examId: EXAM,
  title: '测试卷',
  durationMin: 60,
  sections: [],
}
const paperBytes = text(JSON.stringify(paper))
const paperSha256 = sha256(paperBytes)

const submissionZip = zipSync({ 'submission.json': text('{"contract":"submission"}') }, { level: 0 })
const submissionSha256 = sha256(submissionZip)

function meta(over: Partial<BatchMeta> = {}): BatchMeta {
  return {
    schema: SCHEMA.batch,
    contract: 'batch',
    batchId: `${EXAM}-20261123-1000`,
    examId: EXAM,
    examTitle: '测试卷',
    paperSha256,
    receivedFrom: '2026-11-23T09:00:00+08:00',
    receivedTo: '2026-11-23T10:00:00+08:00',
    studentCount: 1,
    serverVersion: '0.1.0',
    createdAt: '2026-11-23T10:01:00+08:00',
    ...over,
  }
}

async function writeBatch(dir: string, over: { meta?: BatchMeta; checksum?: string } = {}): Promise<string> {
  const entries = {
    'paper.json': paperBytes,
    'meta.json': text(JSON.stringify(over.meta ?? meta())),
    'students.json': text(JSON.stringify([{ studentId: 'S1', name: '学生一' }])),
    'submissions/S1/submission.zip': submissionZip,
    'checksums.json': text(JSON.stringify({ 'submissions/S1/submission.zip': over.checksum ?? submissionSha256 })),
  }
  const path = join(dir, 'batch.zip')
  await writeFile(path, zipSync(entries, { level: 0 }))
  return path
}

const answer: AnswerFile = {
  schema: SCHEMA.answer,
  contract: 'answer',
  examId: EXAM,
  paperSha256,
  subs: {
    'q1-1': { kind: 'choice', questionId: 'q1', max: 5, correct: [1] },
  },
}

test('readBatch：包里有 paper.json，提交按 checksums 校验', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grader-batch-'))
  try {
    const path = await writeBatch(dir)
    const batch = await loadBatch(path)
    assert.equal(batch.meta.batchId, `${EXAM}-20261123-1000`)
    assert.equal(batch.paperSha256, paperSha256)
    assert.equal(batch.students.length, 1)
    assert.ok(batch.submissions.has('S1'))
    assert.equal(batch.submissionErrors.size, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('readBatch：paper.json 哈希对不上就拒绝整批', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grader-batch-'))
  try {
    const path = await writeBatch(dir, { meta: meta({ paperSha256: 'b'.repeat(64) }) })
    await assert.rejects(loadBatch(path), /paper\.json 的哈希/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('readBatch：提交包哈希对不上 = 该生 error，不拒绝整批', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grader-batch-'))
  try {
    const path = await writeBatch(dir, { checksum: 'c'.repeat(64) })
    const batch = await loadBatch(path)
    assert.equal(batch.submissions.has('S1'), false)
    assert.match(batch.submissionErrors.get('S1') ?? '', /哈希不符/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('loadInputs：配对通过；答案不合法 / 哈希不符就拒绝', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grader-batch-'))
  try {
    const batchPath = await writeBatch(dir)
    const answerPath = join(dir, 'answer.json')
    await writeFile(answerPath, JSON.stringify(answer))
    const inputs = await loadInputs(batchPath, answerPath)
    assert.equal(inputs.batch.meta.examId, EXAM)
    assert.equal(inputs.answer.answer.examId, EXAM)

    const bad = { ...answer, paperSha256: 'd'.repeat(64) }
    const badPath = join(dir, 'bad-answer.json')
    await writeFile(badPath, JSON.stringify(bad))
    await assert.rejects(loadInputs(batchPath, badPath), /配不上/)

    const invalid = { ...answer, subs: {} }
    const invalidPath = join(dir, 'invalid-answer.json')
    await writeFile(invalidPath, JSON.stringify(invalid))
    await assert.rejects(loadAnswer(invalidPath), /答案不合法/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
