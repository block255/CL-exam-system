import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AnswerKey } from '@hust-exam/shared'
import {
  BuildError,
  addQuestionOfType,
  build,
  checkDraft,
  newDraft,
  setPolicyField,
  setQuestionScore,
  updateQuestion,
  updateSub,
} from '../src/index.ts'
import { validDraft } from './helpers.ts'

const NOW = new Date('2026-05-12T10:00:00+08:00')
const sha256 = (text: string): string => `sha-${text.length}`

test('build：paper 与 answer 配对，可见用例只进 paper，全部用例进 answer', async () => {
  const draft = validDraft()
  const built = await build(draft, { sha256, now: NOW })

  assert.equal(built.paper.schema, 2)
  assert.equal(built.paper.contract, 'paper')
  assert.equal(built.answer.contract, 'answer')
  assert.equal(built.answer.paperSha256, `sha-${built.paperText.length}`)
  assert.equal(built.answer.meta?.createdAt, NOW.toISOString())
  assert.deepEqual(Object.keys(built.answer.subs), ['q1-1', 'q2-1'])

  const q1 = built.answer.subs['q1-1'] as AnswerKey | undefined
  assert.equal(q1?.kind, 'choice')
  if (q1?.kind === 'choice') {
    assert.equal(q1.max, 4)
    assert.equal(q1.questionId, 'q1')
    assert.deepEqual(q1.correct, [1])
  }

  const q2 = built.answer.subs['q2-1'] as AnswerKey | undefined
  assert.equal(q2?.kind, 'code')
  if (q2?.kind === 'code') {
    assert.equal(q2.max, 20)
    assert.equal(q2.entryFile, 'main.c')
    assert.equal(q2.timeLimitMs, 10_000, '判题时限显式写进答案，不靠契约缺省')
    assert.equal(q2.memoryLimitMb, 512)
    assert.equal(q2.cases.length, 2)
    assert.deepEqual(q2.cases.map((item) => item.score), [10, 10])
    assert.equal(q2.cases[0]?.visible, true)
    assert.equal(q2.cases[1]?.visible, undefined)
    assert.deepEqual(q2.readonlyFiles, [{ path: 'util.h', content: '#pragma once' }])
    assert.deepEqual(q2.display, { title: '统计', prompt: '在右侧编辑器中完成' })
  }

  const paperQ2 = built.paper.sections[1]?.questions[0]
  assert.equal(paperQ2?.editor, 'on')
  const codeSub = paperQ2?.subs[0]
  assert.equal(codeSub?.answer.kind, 'code')
  if (codeSub?.answer.kind === 'code') {
    assert.equal(codeSub.answer.files.length, 2)
    assert.equal(codeSub.answer.files[1]?.role, 'readonly')
    assert.equal(codeSub.answer.timeLimitMs, 10_000, '展示用例时限也显式写')
    assert.deepEqual(codeSub.answer.presets?.map((item) => item.name), ['样例 1'])
  }

  assert.equal(built.paper.sections[0]?.score, 4)
  assert.equal(built.paper.sections[1]?.score, 20)
  assert.deepEqual(built.paper.policy?.languages, ['c'])
})

test('build：同一草稿、同一时刻 → 同字节', async () => {
  const draft = validDraft()
  const a = await build(draft, { sha256, now: NOW })
  const b = await build(draft, { sha256, now: NOW })
  assert.equal(a.paperText, b.paperText)
  assert.equal(a.answerText, b.answerText)
  assert.equal(a.answer.paperSha256, b.answer.paperSha256)
})

test('build：常驻编辑器打开 → 非编程题补一条空白抽屉，不进答案', async () => {
  const draft = setPolicyField(validDraft(), 'drawer', true)
  const built = await build(draft, { sha256, now: NOW })

  const paperQ1 = built.paper.sections[0]?.questions[0]
  assert.equal(paperQ1?.editor, 'off')
  const drawer = paperQ1?.subs.find((sub) => sub.submit === false)
  assert.ok(drawer, '应当有抽屉小问')
  assert.equal(drawer?.score, 0)
  assert.equal(drawer?.answer.kind, 'code')
  if (drawer?.answer.kind === 'code') {
    assert.equal(drawer.answer.entryFile, 'main.c')
    assert.deepEqual(drawer.answer.files, [{ path: 'main.c', content: '' }])
  }
  assert.equal(built.answer.subs[drawer?.id ?? ''], undefined)

  // 已经有真编程小问的题不补抽屉
  const paperQ2 = built.paper.sections[1]?.questions[0]
  assert.equal(paperQ2?.subs.filter((sub) => sub.submit === false).length, 0)
})

test('build：no-crash 用例带 expect，paper 与 answer 一致，期望输出占位为空串', async () => {
  let draft = validDraft()
  draft = updateSub(draft, 'q2-1', (sub) => {
    if (sub.spec.kind !== 'code') return sub
    return {
      ...sub,
      spec: {
        ...sub.spec,
        cases: sub.spec.cases.map((item, index) =>
          index === 0
            ? { name: '除零', stdin: '0 0\n', expectedStdout: '旧文本', visible: true, expect: 'no-crash' as const }
            : item,
        ),
      },
    }
  })

  const built = await build(draft, { sha256, now: NOW })
  const paperSub = built.paper.sections[1]?.questions[0]?.subs[0]
  assert.equal(paperSub?.answer.kind, 'code')
  if (paperSub?.answer.kind === 'code') {
    const preset = paperSub.answer.presets?.[0]
    assert.equal(preset?.expect, 'no-crash')
    assert.equal(preset?.expectedStdout, '')
  }

  const key = built.answer.subs['q2-1']
  assert.equal(key?.kind, 'code')
  if (key?.kind === 'code') {
    assert.equal(key.cases[0]?.expect, 'no-crash')
    assert.equal(key.cases[0]?.expectedStdout, '')
  }
})

test('build：评分规则写进 paper（只显示）与 answer', async () => {
  let draft = validDraft()
  draft = updateSub(draft, 'q1-1', (sub) => {
    if (sub.key?.kind !== 'choice') return sub
    return { ...sub, key: { ...sub.key, scoring: 'partial' } }
  })

  const built = await build(draft, { sha256, now: NOW })
  const paperSub = built.paper.sections[0]?.questions[0]?.subs[0]
  assert.equal(paperSub?.answer.kind, 'choice')
  if (paperSub?.answer.kind === 'choice') assert.equal(paperSub.answer.scoring, 'partial')

  const key = built.answer.subs['q1-1']
  assert.equal(key?.kind, 'choice')
  if (key?.kind === 'choice') assert.equal(key.scoring, 'partial')

  // 编程题没写 scoring：两边都不写，界面按缺省 partial 显示
  const codePaper = built.paper.sections[1]?.questions[0]?.subs[0]
  assert.equal(codePaper?.answer.kind, 'code')
  if (codePaper?.answer.kind === 'code') assert.equal(codePaper.answer.scoring, undefined)
})

test('build：校验不过时抛 BuildError，带全部问题', async () => {
  const draft = newDraft({ title: '' })
  assert.ok(checkDraft(draft).length > 0)
  await assert.rejects(
    () => build(draft, { sha256 }),
    (error: unknown) => error instanceof BuildError && error.issues.length > 0,
  )
})

test('build：填空导出每空的答案与分，Σ空分 = 小问 max；paper 小问分 = 和', async () => {
  let draft = addQuestionOfType(validDraft(), 'part-a', 'blank')
  draft = updateQuestion(draft, 'q3', (question) => ({ ...question, content: [{ kind: 'text', md: '填三个空' }] }))
  draft = updateSub(draft, 'q3-1', (sub) => ({
    ...sub,
    spec: { kind: 'blank', blanks: 3 },
    key: {
      kind: 'blank',
      blanks: [{ answer: '甲' }, { answer: '乙' }, { answer: '丙', score: 4 }],
      normalize: ['trim', 'ignoreCase'],
    },
  }))
  draft = setQuestionScore(draft, 'q3', 10)

  const built = await build(draft, { sha256, now: NOW })
  const key = built.answer.subs['q3-1']
  assert.equal(key?.kind, 'blank')
  if (key?.kind !== 'blank') return
  assert.equal(key.max, 10)
  assert.deepEqual(key.blanks.map((slot) => slot.answer), ['甲', '乙', '丙'])
  assert.deepEqual(key.blanks.map((slot) => slot.score), [3, 3, 4])
  assert.equal(key.blanks.reduce((sum, slot) => sum + (slot.score ?? 0), 0), key.max)
  assert.deepEqual(key.normalize, ['trim', 'ignoreCase'])

  const paperSub = built.paper.sections[0]?.questions[1]?.subs[0]
  assert.equal(paperSub?.score, 10)
  assert.equal(paperSub?.answer.kind, 'blank')
  if (paperSub?.answer.kind === 'blank') {
    // paper 也带每空分：学生端要显示"每空几分"，判分仍以答案为准
    assert.deepEqual(paperSub.answer.blankScores, [3, 3, 4])
    assert.equal(
      paperSub.answer.blankScores.reduce((sum, score) => sum + score, 0),
      paperSub.score,
    )
  }
})
