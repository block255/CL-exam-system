/**
 * 导出后自检：读完的两个文件必须互相配得上（`产物与校验.md` §7）。
 *
 * 做法是真的 `build()` 一份，再逐项改坏，看每条检查是否都能抓住。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import {
  addQuestionOfType,
  build,
  setQuestionScore,
  updateQuestion,
  updateSub,
  verifyDelivery,
  type BuiltFiles,
  type Issue,
} from '../src/index.ts'
import { validDraft } from './helpers.ts'

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

async function built(): Promise<BuiltFiles> {
  return build(validDraft(), {
    sha256,
    now: new Date('2026-05-08T15:20:00+08:00'),
    editorVersion: '0.1.0',
  })
}

async function verifyPair(paperText: string, answerText: string): Promise<Issue[]> {
  return verifyDelivery({ paperText, answerText }, { sha256 })
}

function paths(issues: Issue[]): string[] {
  return issues.map((issue) => issue.path)
}

test('自检：正常导出的一对 → 没有意见', async () => {
  const files = await built()
  assert.deepEqual(await verifyPair(files.paperText, files.answerText), [])
})

test('自检：试卷文本被改动一个字节 → 哈希对不上', async () => {
  const files = await built()
  const issues = await verifyPair(`${files.paperText}\n`, files.answerText)
  assert.ok(paths(issues).includes('answer.paperSha256'), paths(issues).join(', '))
})

test('自检：答案里改小问满分 → 抓住', async () => {
  const files = await built()
  const answer = JSON.parse(files.answerText) as { subs: Record<string, { max: number }> }
  answer.subs['q2-1']!.max = 99
  const issues = await verifyPair(files.paperText, JSON.stringify(answer))
  assert.ok(paths(issues).includes('answer.subs.q2-1.max'), paths(issues).join(', '))
})

test('自检：答案里少一个判分小问 → 抓住', async () => {
  const files = await built()
  const answer = JSON.parse(files.answerText) as { subs: Record<string, unknown> }
  delete answer.subs['q1-1']
  const issues = await verifyPair(files.paperText, JSON.stringify(answer))
  assert.ok(paths(issues).includes('answer.subs.q1-1'), paths(issues).join(', '))
})

test('自检：答案里多一个不判分的小问 → 抓住', async () => {
  const files = await built()
  const answer = JSON.parse(files.answerText) as { subs: Record<string, unknown> }
  answer.subs['q9-9'] = { kind: 'choice', questionId: 'q9', max: 1, correct: [0] }
  const issues = await verifyPair(files.paperText, JSON.stringify(answer))
  assert.ok(paths(issues).includes('answer.subs.q9-9'), paths(issues).join(', '))
})

test('自检：展示用例与答案里 visible 的不一致 → 抓住', async () => {
  const files = await built()
  const paper = JSON.parse(files.paperText) as {
    sections: Array<{ questions: Array<{ subs: Array<{ id: string; answer: { presets?: Array<{ expectedStdout: string }> } }> }> }>
  }
  const codeSub = paper.sections[1]!.questions[0]!.subs[0]!
  codeSub.answer.presets![0]!.expectedStdout = '被改过'
  // 改的是试卷文本，哈希也会对不上；这里只关心 presets 这条也报了
  const issues = await verifyPair(JSON.stringify(paper), files.answerText)
  assert.ok(paths(issues).some((path) => path.includes('.presets')), paths(issues).join(', '))
})

test('自检：只读文件原文被改 → 抓住', async () => {
  const files = await built()
  const answer = JSON.parse(files.answerText) as {
    subs: Record<string, { readonlyFiles?: Array<{ path: string; content: string }> }>
  }
  answer.subs['q2-1']!.readonlyFiles![0]!.content = '不同了'
  const issues = await verifyPair(files.paperText, JSON.stringify(answer))
  assert.ok(paths(issues).includes('answer.subs.q2-1.readonlyFiles'), paths(issues).join(', '))
})

test('自检：试卷里的每空分与答案不一致 → 抓住（两边该是同一份分数树）', async () => {
  let draft = addQuestionOfType(validDraft(), 'part-a', 'blank')
  draft = updateQuestion(draft, 'q3', (question) => ({ ...question, content: [{ kind: 'text', md: '填两个空' }] }))
  draft = updateSub(draft, 'q3-1', (sub) => ({
    ...sub,
    spec: { kind: 'blank', blanks: 2 },
    key: { kind: 'blank', blanks: [{ answer: '甲' }, { answer: '乙' }] },
  }))
  draft = setQuestionScore(draft, 'q3', 6)

  const files = await build(draft, { sha256, now: new Date('2026-05-08T15:20:00+08:00') })
  const paper = JSON.parse(files.paperText) as {
    sections: Array<{ questions: Array<{ subs: Array<{ id: string; answer: { blankScores?: number[] } }> }> }>
  }
  paper.sections[0]!.questions[1]!.subs[0]!.answer.blankScores = [1, 5]
  const issues = await verifyPair(JSON.stringify(paper), files.answerText)
  assert.ok(paths(issues).includes('paper.subs.q3-1.blankScores'), paths(issues).join(', '))
})

test('自检：no-crash 标记两边不一致 → 抓住', async () => {
  let draft = validDraft()
  draft = updateSub(draft, 'q2-1', (sub) => {
    if (sub.spec.kind !== 'code') return sub
    return {
      ...sub,
      spec: {
        ...sub.spec,
        cases: sub.spec.cases.map((item, index) =>
          index === 0 ? { ...item, expect: 'no-crash' as const } : item,
        ),
      },
    }
  })

  const files = await build(draft, { sha256, now: new Date('2026-05-08T15:20:00+08:00') })
  const paper = JSON.parse(files.paperText) as {
    sections: Array<{ questions: Array<{ subs: Array<{ answer: { presets?: Array<{ expect?: string }> } }> }> }>
  }
  delete paper.sections[1]!.questions[0]!.subs[0]!.answer.presets![0]!.expect
  const issues = await verifyPair(JSON.stringify(paper), files.answerText)
  assert.ok(
    paths(issues).some((path) => path.includes('.presets[0]')),
    paths(issues).join(', '),
  )
})
