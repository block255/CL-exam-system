import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addQuestionOfType,
  addSub,
  checkDraft,
  moveSection,
  newDraft,
  setSectionScore,
  setSubScore,
  updateQuestion,
  updateSub,
} from '../src/index.ts'
import { validDraft } from './helpers.ts'

test('check：合法卷没有问题', () => {
  assert.deepEqual(checkDraft(validDraft()), [])
})

test('check：空标题、区段没题都会列出来', () => {
  const issues = checkDraft(newDraft({ title: '' }))
  assert.ok(issues.some((issue) => issue.path === 'meta.title'))
  assert.ok(issues.some((issue) => issue.path === 'sections[0].questions'))
  assert.ok(issues.some((issue) => issue.path === 'sections[1].questions'))
})

test('check：第一个区段不能是门控段', () => {
  const draft = moveSection(validDraft(), 'part-b', -1)
  const issues = checkDraft(draft)
  assert.ok(issues.some((issue) => issue.path === 'sections[0].access'))
})

test('check：阶段分不能是负数', () => {
  const draft = setSectionScore(validDraft(), 'part-a', -1)
  const issues = checkDraft(draft)
  assert.ok(issues.some((issue) => issue.path === 'sections[0].score'))
})

test('check：选择题至少 2 个选项、正确答案至少 1 个', () => {
  let draft = validDraft()
  draft = updateSub(draft, 'q1-1', (sub) => ({
    ...sub,
    spec: { kind: 'choice', multiple: false, options: ['1'] },
    key: { kind: 'choice', correct: [] },
  }))
  const issues = checkDraft(draft)
  assert.ok(issues.some((issue) => issue.path === 'sections[0].questions[0].subs[0].spec.options'))
  assert.ok(issues.some((issue) => issue.path === 'sections[0].questions[0].subs[0].key.correct'))
})

test('check：用例的期望输出不能是 undefined（stdout 模式）', () => {
  let draft = validDraft()
  draft = updateSub(draft, 'q2-1', (sub) => {
    if (sub.spec.kind !== 'code') return sub
    return {
      ...sub,
      spec: {
        ...sub.spec,
        cases: sub.spec.cases.map((item, index) => (index === 0 ? { ...item, expectedStdout: undefined } : item)),
      },
    }
  })
  const issues = checkDraft(draft)
  assert.ok(issues.some((issue) => issue.path === 'sections[1].questions[0].subs[0].spec.cases[0]'))
})

test('check：no-crash 用例不要求填期望输出', () => {
  let draft = validDraft()
  draft = updateSub(draft, 'q2-1', (sub) => {
    if (sub.spec.kind !== 'code') return sub
    return {
      ...sub,
      spec: {
        ...sub.spec,
        cases: sub.spec.cases.map((item, index) =>
          index === 0 ? { ...item, expectedStdout: undefined, expect: 'no-crash' as const } : item,
        ),
      },
    }
  })
  const issues = checkDraft(draft)
  assert.equal(
    issues.filter((issue) => issue.path.startsWith('sections[1].questions[0].subs[0].spec.cases[0]')).length,
    0,
  )
})

test('check：编程小问不能设手动分（分数由用例决定）', () => {
  const draft = setSubScore(validDraft(), 'q2-1', 5)
  const issues = checkDraft(draft)
  assert.ok(issues.some((issue) => issue.path === 'sections[1].questions[0].subs[0].manualScore'))
})

// ── 填空：每空一个答案、每空可设分 ──────────────────────

function blankDraft(): ReturnType<typeof validDraft> {
  // 在合法卷上再加一道填空题（part-a 的第二题），这样两段都还有题
  let draft = addQuestionOfType(validDraft(), 'part-a', 'blank')
  draft = updateQuestion(draft, 'q3', (question) => ({
    ...question,
    content: [{ kind: 'text', md: '输出是 ____，复杂度是 ____。' }],
  }))
  draft = updateSub(draft, 'q3-1', (sub) => ({
    ...sub,
    spec: { kind: 'blank', blanks: 2 },
    key: {
      kind: 'blank',
      blanks: [
        { answer: '15', score: 6 },
        { answer: 'O(n)' },
      ],
      normalize: ['trim'],
    },
  }))
  return draft
}

test('check：填空每空都有答案 → 通过', () => {
  assert.deepEqual(checkDraft(blankDraft()), [])
})

test('check：某一空没答案 → 拦住（不是 0 分，是没填完）', () => {
  let draft = blankDraft()
  draft = updateSub(draft, 'q3-1', (sub) => {
    if (sub.key?.kind !== 'blank') return sub
    return {
      ...sub,
      key: { ...sub.key, blanks: [sub.key.blanks[0]!, { answer: '' }] },
    }
  })
  const issues = checkDraft(draft)
  assert.ok(issues.some((issue) => issue.path === 'sections[0].questions[1].subs[0].key.blanks[1]'))
})

test('check：填空小问不能设手动分（分数由各空决定）', () => {
  const draft = setSubScore(blankDraft(), 'q3-1', 5)
  const issues = checkDraft(draft)
  assert.ok(issues.some((issue) => issue.path === 'sections[0].questions[1].subs[0].manualScore'))
})

test('check：选择题/填空题只能有一个作答项', () => {
  let draft = blankDraft()
  draft = addSub(draft, 'q3', 'choice')
  const issues = checkDraft(draft)
  assert.ok(issues.some((issue) => issue.path === 'sections[0].questions[1].subs'))
})

test('check：题干还没写 → 拦住', () => {
  let draft = validDraft()
  draft = updateQuestion(draft, 'q1', (question) => ({ ...question, content: [{ kind: 'text', md: '  ' }] }))
  const issues = checkDraft(draft)
  assert.ok(issues.some((issue) => issue.path === 'sections[0].questions[0].content'))
})

test('check：时限/内存清空后没填 → 拦住（新建时会填好，删了就得补）', () => {
  let draft = validDraft()
  draft = updateSub(draft, 'q2-1', (sub) => {
    if (sub.spec.kind !== 'code') return sub
    const { judgeTimeLimitMs, memoryLimitMb, timeLimitMs, ...rest } = sub.spec
    return { ...sub, spec: rest }
  })
  const issues = checkDraft(draft)
  const path = 'sections[1].questions[0].subs[0].spec'
  assert.ok(issues.some((issue) => issue.path === `${path}.judgeTimeLimitMs`))
  assert.ok(issues.some((issue) => issue.path === `${path}.memoryLimitMb`))
  assert.ok(issues.some((issue) => issue.path === `${path}.timeLimitMs`))
})
