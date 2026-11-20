/**
 * 草稿抽屉（`submit: false` 的编程小问）**不进交卷包**。
 *
 * 2026-11-20 定：抽屉 = 非编程题上的半开卷编辑器，能力与编程题一样（能跑能调试能存档），
 * 唯一区别是内容属于草稿。所以这条守卫盯的是"包里有它/没它"这件事——
 * 一旦有人把过滤那行删了，学生的草稿就会跟着交上去，还会在服务端被当成一只没答案的小问。
 *
 * 同时锁住反向：**正常的编程小问必须照旧进包**，别把过滤写成"所有 code 都跳过"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_POLICY, type Paper } from '@hust-exam/shared'
import type { ExamState } from '../src/state/exam.ts'

;(globalThis as Record<string, unknown>).__EDITION__ = 'release'

/** 一道选择题，外加一条抽屉；另有一道真编程题当对照 */
const paper: Paper = {
  schema: 2,
  contract: 'paper',
  examId: 'e-drawer',
  title: '抽屉样卷',
  durationMin: 60,
  policy: {},
  sections: [
    {
      id: 's1',
      title: '第一段',
      access: 'open',
      questions: [
        {
          id: 'q1',
          editor: 'on',
          content: [{ kind: 'text', md: '选择题' }],
          subs: [
            {
              id: 'q1-1',
              score: 2,
              answer: { kind: 'choice', multiple: false, options: ['A', 'B'] },
            },
            {
              id: 'q1-drawer',
              score: 0,
              submit: false,
              answer: {
                kind: 'code',
                language: 'c',
                entryFile: 'main.c',
                files: [{ path: 'main.c', content: 'int main(void){return 0;}\n' }],
              },
            },
          ],
        },
        {
          id: 'q2',
          editor: 'on',
          content: [{ kind: 'text', md: '编程题' }],
          subs: [
            {
              id: 'q2-1',
              score: 10,
              answer: {
                kind: 'code',
                language: 'c',
                entryFile: 'main.c',
                files: [{ path: 'main.c', content: 'int main(void){return 0;}\n' }],
              },
            },
          ],
        },
      ],
    },
  ],
}

const state: ExamState = {
  paper,
  currentQuestionId: 'q1',
  choiceAnswers: { 'q1-1': [1] },
  blankAnswers: {},
  codeFiles: {
    'q1-drawer': { 'main.c': '// 草稿：这段不许进包\nint main(void){return 0;}\n' },
    'q2-1': { 'main.c': 'int main(void){return 1;}\n' },
  },
  activeFile: {},
  codeTouched: { 'q1-drawer': true, 'q2-1': true },
  marks: {},
  savedAt: null,
}

test('抽屉不进交卷包：答案里没有它、文件内容里也没有它', async () => {
  const { buildSubmission } = await import('../src/submission/build.ts')
  const built = await buildSubmission({
    paper,
    paperSha256: 'sha-test',
    studentId: 'U202315001',
    name: '张三',
    state,
    startedAt: '2026-11-20T09:00:00+08:00',
    reason: 'manual',
    policy: DEFAULT_POLICY,
  })

  assert.equal('q1-drawer' in built.pkg.answers, false, '抽屉不该产生答案项')
  assert.equal('q1-drawer' in built.contents, false, '抽屉的文件不该进包')
  const packed = JSON.stringify(built.contents)
  assert.equal(packed.includes('这段不许进包'), false, '草稿内容一个字都不许进包')
})

test('正常的编程小问照旧进包（别把过滤写成"所有 code 都跳过"）', async () => {
  const { buildSubmission } = await import('../src/submission/build.ts')
  const built = await buildSubmission({
    paper,
    paperSha256: 'sha-test',
    studentId: 'U202315001',
    name: '张三',
    state,
    startedAt: '2026-11-20T09:00:00+08:00',
    reason: 'manual',
    policy: DEFAULT_POLICY,
  })

  assert.equal('q2-1' in built.pkg.answers, true)
  assert.equal(built.pkg.answers['q1-1'] !== undefined, true, '选择题照旧')
  assert.equal(JSON.stringify(built.contents).includes('return 1'), true)
})
