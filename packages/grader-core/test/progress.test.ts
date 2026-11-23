import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SCHEMA, type AnswerFile, type Paper } from '@hust-exam/shared'
import { countProgressUnits } from '../src/index.ts'

const paper: Paper = {
  schema: SCHEMA.paper,
  contract: 'paper',
  examId: 'exam-progress',
  title: '进度测试卷',
  durationMin: 60,
  sections: [
    {
      id: 's1',
      title: '一段',
      access: 'open',
      questions: [
        {
          id: 'q1',
          editor: 'off',
          content: [],
          subs: [
            { id: 'q1-1', score: 2, answer: { kind: 'choice', multiple: false, options: ['a', 'b'] } },
            { id: 'q1-2', score: 3, answer: { kind: 'blank', blanks: 2 } },
            { id: 'q1-3', score: 6, answer: { kind: 'code', language: 'c', entryFile: 'main.c', files: [] } },
          ],
        },
        {
          id: 'q2',
          editor: 'off',
          content: [],
          subs: [
            {
              id: 'q2-1',
              score: 0,
              submit: false,
              answer: { kind: 'code', language: 'c', entryFile: 'main.c', files: [] },
            },
          ],
        },
      ],
    },
  ],
}

const answer: AnswerFile = {
  schema: SCHEMA.answer,
  contract: 'answer',
  examId: 'exam-progress',
  paperSha256: 'a'.repeat(64),
  subs: {
    'q1-1': { kind: 'choice', questionId: 'q1', max: 2, correct: [0] },
    'q1-2': { kind: 'blank', questionId: 'q1', max: 3, blanks: [{ answer: 'a' }, { answer: 'b' }] },
    'q1-3': {
      kind: 'code',
      questionId: 'q1',
      max: 6,
      language: 'c',
      entryFile: 'main.c',
      cases: [
        { name: 'h1', stdin: '', expectedStdout: '', score: 2 },
        { name: 'h2', stdin: '', expectedStdout: '', score: 2 },
        { name: 'h3', stdin: '', expectedStdout: '', score: 2 },
      ],
    },
  },
}

test('countProgressUnits：小问 1 格 + 编程每条用例 1 格；抽屉不算', () => {
  assert.deepEqual(countProgressUnits(paper, answer), { subs: 3, units: 1 + 1 + (1 + 3) })
})

test('countProgressUnits：答案里没有的小问（抽屉 / 不判分）不计', () => {
  const withoutCode = { ...answer, subs: { 'q1-1': answer.subs['q1-1']! } }
  assert.deepEqual(countProgressUnits(paper, withoutCode), { subs: 1, units: 1 })
})
