import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SCHEMA, type AnswerFile, type BatchMeta } from '@hust-exam/shared'
import { checkPairing, validateAnswer } from '../src/index.ts'

const PAPER = 'a'.repeat(64)
const EXAM = 'exam-20261123-0900'

function answer(over: Partial<AnswerFile> = {}): AnswerFile {
  return {
    schema: SCHEMA.answer,
    contract: 'answer',
    examId: EXAM,
    paperSha256: PAPER,
    subs: {
      'q1-1': { kind: 'choice', questionId: 'q1', max: 5, correct: [1] },
      'q2-1': {
        kind: 'blank',
        questionId: 'q2',
        max: 10,
        blanks: [
          { answer: 'a', score: 5 },
          { answer: 'b', score: 5 },
        ],
      },
      'q3-1': {
        kind: 'code',
        questionId: 'q3',
        max: 10,
        language: 'c',
        entryFile: 'main.c',
        cases: [
          { name: 'h1', stdin: '', expectedStdout: '', score: 5 },
          { name: 'h2', stdin: '', expectedStdout: '', score: 5 },
        ],
      },
    },
    ...over,
  }
}

function meta(over: Partial<BatchMeta> = {}): BatchMeta {
  return {
    schema: SCHEMA.batch,
    contract: 'batch',
    batchId: `${EXAM}-20261123-1000`,
    examId: EXAM,
    paperSha256: PAPER,
    receivedFrom: '2026-11-23T09:00:00+08:00',
    receivedTo: '2026-11-23T10:00:00+08:00',
    studentCount: 3,
    serverVersion: '0.1.0',
    createdAt: '2026-11-23T10:01:00+08:00',
    ...over,
  }
}

test('配对：三方哈希与 examId 一致就通过', () => {
  const result = checkPairing({ meta: meta(), answer: answer(), paperBytesSha256: PAPER })
  assert.equal(result.ok, true)
  assert.deepEqual(result.errors, [])
})

test('配对：论文哈希、答案哈希、examId 任一不对都拒绝', () => {
  const badPaper = checkPairing({ meta: meta(), answer: answer(), paperBytesSha256: 'b'.repeat(64) })
  assert.equal(badPaper.ok, false)
  assert.match(badPaper.errors.join('\n'), /paper\.json 哈希/)

  const badAnswer = checkPairing({ meta: meta(), answer: answer({ paperSha256: 'c'.repeat(64) }), paperBytesSha256: PAPER })
  assert.equal(badAnswer.ok, false)
  assert.match(badAnswer.errors.join('\n'), /答案的 paperSha256/)

  const badExam = checkPairing({ meta: meta(), answer: answer({ examId: 'other' }), paperBytesSha256: PAPER })
  assert.equal(badExam.ok, false)
  assert.match(badExam.errors.join('\n'), /examId/)
})

test('答案校验：cases 分值和必须等于 max', () => {
  const bad = answer({
    subs: {
      'q3-1': {
        kind: 'code',
        questionId: 'q3',
        max: 10,
        language: 'c',
        entryFile: 'main.c',
        cases: [{ name: 'h1', stdin: '', expectedStdout: '', score: 5 }],
      },
    },
  })
  const errors = validateAnswer(bad)
  assert.ok(errors.some((message) => message.includes('cases[].score 之和')))
})

test('答案校验：空的 subs / 空 correct / 重名用例都拒绝', () => {
  assert.ok(validateAnswer(answer({ subs: {} })).some((message) => message.includes('subs 是空的')))
  const emptyCorrect = answer({
    subs: { 'q1-1': { kind: 'choice', questionId: 'q1', max: 5, correct: [] } },
  })
  assert.ok(validateAnswer(emptyCorrect).some((message) => message.includes('correct 是空的')))
  const duplicate = answer({
    subs: {
      'q3-1': {
        kind: 'code',
        questionId: 'q3',
        max: 10,
        language: 'c',
        entryFile: 'main.c',
        cases: [
          { name: 'h1', stdin: '', expectedStdout: '', score: 5 },
          { name: 'h1', stdin: '', expectedStdout: '', score: 5 },
        ],
      },
    },
  })
  assert.ok(validateAnswer(duplicate).some((message) => message.includes('重名')))
})
