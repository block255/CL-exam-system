import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addCase,
  addQuestion,
  addQuestionOfType,
  addSection,
  addSub,
  applyCaseOutputs,
  findSub,
  moveQuestion,
  moveSub,
  newDraft,
  nextQuestionId,
  removeBlank,
  removeCase,
  removeQuestion,
  removeSection,
  updateSub,
} from '../src/index.ts'

test('新建卷：两段 40/60、默认策略、语言 C、examId 自动生成', () => {
  const draft = newDraft({ now: new Date(2026, 4, 8, 15, 20, 0) })
  assert.equal(draft.meta.examId, 'exam-20260508-152000')
  assert.equal(draft.meta.defaultLanguage, 'c')
  assert.equal(draft.meta.durationMin, 120)
  assert.deepEqual(
    draft.sections.map((section) => [section.id, section.title, section.access, section.score]),
    [
      ['part-a', '一、选择与填空', 'open', 40],
      ['part-b', '二、编程题', 'gate', 60],
    ],
  )
  assert.equal(draft.policy.compile, true)
  assert.equal(draft.policy.run, true)
  assert.equal(draft.policy.test, true)
  assert.equal(draft.policy.debug, true)
  assert.equal(draft.policy.hint, false)
  assert.equal(draft.policy.completion, false)
  assert.equal(draft.policy.drawer, false)
  assert.equal(draft.policy.gate, true)
  assert.equal(draft.policy.diagnostics, 'all')
  // 2026-11-22 起与契约 §5 的缺省一致：新卷默认标出差异位置（曾经是 verdict）
  assert.equal(draft.policy.diff, 'detail')
  assert.deepEqual(draft.policy.languages, ['c'])
})

test('语言记忆：传 python 就建 python 卷，编程小问入口是 main.py', () => {
  let draft = newDraft({ language: 'python' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'code')
  assert.equal(draft.meta.defaultLanguage, 'python')
  assert.deepEqual(draft.policy.languages, ['python'])
  const sub = draft.sections[0]?.questions[0]?.subs[0]
  assert.equal(sub?.spec.kind, 'code')
  if (sub?.spec.kind === 'code') {
    assert.equal(sub.spec.language, 'python')
    assert.equal(sub.spec.entryFile, 'main.py')
    assert.equal(sub.spec.files[0]?.path, 'main.py')
    assert.equal(sub.spec.files[0]?.content, '')
  }
})

test('题目 id：只增不改；删了也不复用', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addQuestion(draft, 'part-a')
  assert.deepEqual(draft.sections[0]?.questions.map((q) => q.id), ['q1', 'q2'])
  assert.equal(nextQuestionId(draft), 'q3')

  draft = removeQuestion(draft, 'q1')
  assert.deepEqual(draft.sections[0]?.questions.map((q) => q.id), ['q2'])
  assert.equal(nextQuestionId(draft), 'q3')

  draft = addQuestion(draft, 'part-a')
  assert.deepEqual(draft.sections[0]?.questions.map((q) => q.id), ['q2', 'q3'])
})

test('重排题目不改 id', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addQuestion(draft, 'part-a')
  draft = moveQuestion(draft, 'q2', -1)
  assert.deepEqual(draft.sections[0]?.questions.map((q) => q.id), ['q2', 'q1'])
})

test('小问 id 按题目内最大序号 + 1', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'choice')
  draft = addSub(draft, 'q1', 'blank')
  draft = addSub(draft, 'q1', 'code')
  assert.deepEqual(draft.sections[0]?.questions[0]?.subs.map((s) => s.id), ['q1-1', 'q1-2', 'q1-3'])
})

test('用例：默认名「用例 N」，删了之后补最小空号', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'code')
  draft = addCase(draft, 'q1-1')
  draft = addCase(draft, 'q1-1')
  const code = draft.sections[0]?.questions[0]?.subs[0]
  assert.equal(code?.spec.kind, 'code')
  if (code?.spec.kind === 'code') {
    assert.deepEqual(code.spec.cases.map((c) => c.name), ['用例 1', '用例 2', '用例 3'])
  }
  draft = removeCase(draft, 'q1-1', 0)
  draft = addCase(draft, 'q1-1')
  const after = draft.sections[0]?.questions[0]?.subs[0]
  if (after?.spec.kind === 'code') {
    assert.deepEqual(after.spec.cases.map((c) => c.name), ['用例 2', '用例 3', '用例 1'])
  }
})

test('区段 id：part-a / part-b / part-c，删掉后不复用空位', () => {
  let draft = newDraft({ title: 'T' })
  draft = addSection(draft)
  assert.equal(draft.sections[2]?.id, 'part-c')
  draft = removeSection(draft, 'part-a')
  draft = addSection(draft)
  assert.equal(draft.sections[2]?.id, 'part-d')
})

test('findSub：按 id 找到小问，连它属于哪道题一起返回', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'code')
  const found = findSub(draft, 'q1-1')
  assert.equal(found?.questionId, 'q1')
  assert.equal(found?.sub.spec.kind, 'code')
  assert.equal(findSub(draft, 'q9-9'), undefined)
})

test('applyCaseOutputs：只写选中的行，空输出照写，越界忽略', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'code')
  draft = addCase(draft, 'q1-1')
  const before = draft.sections[0]?.questions[0]?.subs[0]
  assert.equal(before?.spec.kind, 'code')
  if (before?.spec.kind !== 'code') return
  assert.deepEqual(
    before.spec.cases.map((item) => item.expectedStdout),
    [undefined, undefined],
    '初始两条都没填',
  )

  const next = applyCaseOutputs(draft, 'q1-1', [
    { index: 1, stdout: '' },
    { index: 9, stdout: '越界不写' },
  ])
  const after = next.sections[0]?.questions[0]?.subs[0]
  if (after?.spec.kind !== 'code') throw new Error('小问丢了')
  assert.deepEqual(after.spec.cases.map((item) => item.expectedStdout), [undefined, ''])
  // 原对象不动（纯函数）
  assert.deepEqual(before.spec.cases.map((item) => item.expectedStdout), [undefined, undefined])
})

test('applyCaseOutputs：no-crash 用例不写期望输出（参考解的输出不采用）', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'code')
  draft = addCase(draft, 'q1-1')
  draft = updateSub(draft, 'q1-1', (sub) => {
    if (sub.spec.kind !== 'code') return sub
    return {
      ...sub,
      spec: {
        ...sub.spec,
        cases: sub.spec.cases.map((item, index) => (index === 0 ? { ...item, expect: 'no-crash' as const } : item)),
      },
    }
  })

  const next = applyCaseOutputs(draft, 'q1-1', [
    { index: 0, stdout: '不该被采用' },
    { index: 1, stdout: '照写' },
  ])
  const after = next.sections[0]?.questions[0]?.subs[0]
  if (after?.spec.kind !== 'code') throw new Error('小问丢了')
  assert.deepEqual(after.spec.cases.map((item) => item.expectedStdout), [undefined, '照写'])
})

test('applyCaseOutputs：一条都没对上时返回原对象', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'code')
  const same = applyCaseOutputs(draft, 'q1-1', [{ index: 5, stdout: 'x' }])
  assert.equal(same, draft)
  assert.equal(applyCaseOutputs(draft, '不存在的小问', [{ index: 0, stdout: 'x' }]), draft)
})

// ── 新建题目：先选类型，立刻带最小内容 ───────────────────

test('新建选择题：一个空题干 + 一个小问（2 个空选项）', () => {
  let draft = addQuestionOfType(newDraft({ title: 'T' }), 'part-a', 'choice')
  const question = draft.sections[0]?.questions[0]
  assert.deepEqual(question?.content, [{ kind: 'text', md: '' }])
  assert.equal(question?.subs.length, 1)
  assert.deepEqual(question?.subs[0]?.spec, { kind: 'choice', multiple: false, options: ['', ''] })
})

test('新建填空题：一个小问、1 个空、答案空串', () => {
  const draft = addQuestionOfType(newDraft({ title: 'T' }), 'part-a', 'blank')
  const sub = draft.sections[0]?.questions[0]?.subs[0]
  assert.deepEqual(sub?.spec, { kind: 'blank', blanks: 1 })
  assert.deepEqual(sub?.key, { kind: 'blank', blanks: [{ answer: '' }] })
})

test('新建编程题：空白 main.c + 一条空用例 + 入口指向它', () => {
  const draft = addQuestionOfType(newDraft({ title: 'T' }), 'part-b', 'code')
  const spec = draft.sections[1]?.questions[0]?.subs[0]?.spec
  assert.equal(spec?.kind, 'code')
  if (spec?.kind !== 'code') return
  assert.equal(spec.entryFile, 'main.c')
  assert.deepEqual(spec.files, [{ path: 'main.c', content: '', role: 'editable' }])
  assert.deepEqual(spec.cases.map((item) => item.name), ['用例 1'])
})

test('新建编程题：三个参数直接落库（10s / 10s / 512）', () => {
  const draft = addQuestionOfType(newDraft({ title: 'T' }), 'part-b', 'code')
  const spec = draft.sections[1]?.questions[0]?.subs[0]?.spec
  if (spec?.kind !== 'code') throw new Error('应当是编程小问')
  assert.equal(spec.timeLimitMs, 10_000)
  assert.equal(spec.judgeTimeLimitMs, 10_000)
  assert.equal(spec.memoryLimitMb, 512)
})

// ── 小问排序：编程小问固定在最后 ─────────────────────────

function codeWithPrompts(): ReturnType<typeof newDraft> {
  let draft = newDraft({ title: 'T' })
  draft = addQuestionOfType(draft, 'part-b', 'code')
  draft = addSub(draft, 'q1', 'choice')
  draft = addSub(draft, 'q1', 'blank')
  return draft
}

test('小问上移/下移：只在前菜之间换位，编程小问不动', () => {
  let draft = codeWithPrompts()
  // 前菜永远排在编程小问之前（q1-1 是编程小问，q1-2/q1-3 是前菜）
  assert.deepEqual(draft.sections[1]?.questions[0]?.subs.map((sub) => sub.id), ['q1-2', 'q1-3', 'q1-1'])

  draft = moveSub(draft, 'q1-2', 1)
  assert.deepEqual(draft.sections[1]?.questions[0]?.subs.map((sub) => sub.id), ['q1-3', 'q1-2', 'q1-1'])

  draft = moveSub(draft, 'q1-2', 1)
  assert.deepEqual(draft.sections[1]?.questions[0]?.subs.map((sub) => sub.id), ['q1-3', 'q1-2', 'q1-1'])

  // 编程小问不参与排序
  const before = draft.sections[1]?.questions[0]?.subs.map((sub) => sub.id)
  draft = moveSub(draft, 'q1-1', -1)
  assert.deepEqual(draft.sections[1]?.questions[0]?.subs.map((sub) => sub.id), before)
})

test('小问下移到底：不会越过编程小问', () => {
  let draft = codeWithPrompts()
  draft = moveSub(draft, 'q1-3', -1)
  draft = moveSub(draft, 'q1-3', 1)
  draft = moveSub(draft, 'q1-3', 1)
  const ids = draft.sections[1]?.questions[0]?.subs.map((sub) => sub.id)
  assert.equal(ids?.at(-1), 'q1-1', '编程小问永远最后')
  assert.deepEqual(ids, ['q1-2', 'q1-3', 'q1-1'])
})

// ── 填空：加空 / 删空 ───────────────────────────────────

function blanksOf(draft: ReturnType<typeof newDraft>, subId: string): { answers: string[]; scores: (number | undefined)[] } {
  for (const section of draft.sections) {
    for (const question of section.questions) {
      const sub = question.subs.find((item) => item.id === subId)
      if (sub !== undefined) {
        const key = sub.key
        if (key?.kind !== 'blank') return { answers: [], scores: [] }
        return { answers: key.blanks.map((slot) => slot.answer), scores: key.blanks.map((slot) => slot.score) }
      }
    }
  }
  return { answers: [], scores: [] }
}

test('填空：删中间那一空，后面的空与分顺延', () => {
  let draft = addQuestionOfType(newDraft({ title: 'T' }), 'part-a', 'blank')
  draft = updateSub(draft, 'q1-1', (sub) => ({
    ...sub,
    spec: { kind: 'blank', blanks: 3 },
    key: {
      kind: 'blank',
      blanks: [
        { answer: 'a', score: 1 },
        { answer: 'b', score: 2 },
        { answer: 'c', score: 3 },
      ],
    },
  }))

  draft = removeBlank(draft, 'q1-1', 1)
  const spec = draft.sections[0]?.questions[0]?.subs[0]?.spec
  assert.equal(spec?.kind === 'blank' ? spec.blanks : 0, 2)
  assert.deepEqual(blanksOf(draft, 'q1-1'), { answers: ['a', 'c'], scores: [1, 3] })
})

test('填空：只剩一空时删不掉', () => {
  const draft = addQuestionOfType(newDraft({ title: 'T' }), 'part-a', 'blank')
  const after = removeBlank(draft, 'q1-1', 0)
  const spec = after.sections[0]?.questions[0]?.subs[0]?.spec
  assert.equal(spec?.kind === 'blank' ? spec.blanks : 0, 1)
})
