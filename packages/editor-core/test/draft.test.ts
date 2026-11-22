/**
 * 草稿文件（`.examdraft.json`）的序列化 / 解析。
 *
 * 规格：`notes/design/试卷编辑器/产物与校验.md` §8（序列化）、§9（草稿文件）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addQuestion,
  addSub,
  newDraft,
  parseDraft,
  serializeDraft,
  updateQuestion,
  updateSub,
  type Issue,
  type PaperDraft,
} from '../src/index.ts'
import { validDraft } from './helpers.ts'

const NOW = new Date('2026-05-08T15:20:00.000Z')

function parseOk(text: string): PaperDraft {
  const result = parseDraft(text)
  if (!result.ok) {
    assert.fail(`解析失败：${result.issues.map((issue) => `${issue.path === '' ? '(根)' : issue.path}: ${issue.message}`).join('；')}`)
  }
  return result.draft
}

function parseFail(text: string): Issue[] {
  const result = parseDraft(text)
  if (result.ok) assert.fail('本应解析失败，却成功了')
  return result.issues
}

function fileOf(text: string): Record<string, unknown> {
  return JSON.parse(text) as Record<string, unknown>
}

// ── 序列化 ──────────────────────────────────────────────

test('草稿：同一份草稿、同一时刻 → 同字节；2 空格、无 BOM', () => {
  const draft = validDraft()
  const first = serializeDraft(draft, { now: NOW })
  const second = serializeDraft(draft, { now: NOW })

  assert.equal(first, second)
  assert.equal(first.startsWith('\uFEFF'), false)
  assert.equal(first, JSON.stringify(JSON.parse(first), null, 2))
})

test('草稿：savedAt 由写盘时刻盖戳，内存里的旧值不参与', () => {
  const draft: PaperDraft = { ...validDraft(), savedAt: '2000-01-01T00:00:00.000Z' }
  const text = serializeDraft(draft, { now: NOW })
  assert.equal(fileOf(text).savedAt, NOW.toISOString())

  const later = serializeDraft(draft, { now: new Date('2026-05-09T08:00:00.000Z') })
  const before = fileOf(text)
  const after = fileOf(later)
  assert.equal(after.savedAt, '2026-05-09T08:00:00.000Z')
  before.savedAt = after.savedAt
  assert.deepEqual(after, before)
})

test('草稿：不写算出来的分数（题目分、总分都不落盘）', () => {
  const file = fileOf(serializeDraft(validDraft(), { now: NOW }))
  const sections = file.sections as Array<Record<string, unknown>>
  const questions = sections[0]?.questions as Array<Record<string, unknown>>

  assert.equal('total' in file, false)
  assert.equal('scores' in file, false)
  assert.equal(sections[0]?.score, 40, '阶段分是手动的，要写')
  assert.equal('score' in (questions[0] ?? {}), false, '题目分由分数树算，不进草稿')
  assert.equal(questions[0]?.manualScore, 4, '手动分要写')
})

test('草稿：缺省字段不写，空串要写', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = addSub(draft, 'q1', 'code')
  draft = updateSub(draft, 'q1-1', (sub) => {
    if (sub.spec.kind !== 'code') return sub
    return {
      ...sub,
      spec: {
        ...sub.spec,
        cases: [
          { name: '空输出', stdin: '', expectedStdout: '', visible: false },
          { name: '还没填', stdin: '', visible: false },
        ],
      },
    }
  })

  const file = fileOf(serializeDraft(draft, { now: NOW }))
  assert.equal('delivery' in file, false)

  const sections = file.sections as Array<Record<string, unknown>>
  const questions = sections[0]?.questions as Array<Record<string, unknown>>
  const subs = questions[0]?.subs as Array<Record<string, unknown>>
  const spec = subs[0]?.spec as Record<string, unknown>
  const cases = spec.cases as Array<Record<string, unknown>>

  assert.equal('title' in (questions[0] ?? {}), false, '没标题就不写')
  assert.equal(cases[0]?.expectedStdout, '', '空串是老师的选择，要写')
  assert.equal('expectedStdout' in (cases[1] ?? {}), false, 'undefined = 未填，不写')
})

// ── 往返 ────────────────────────────────────────────────

test('草稿：往返等值（含交付快照）', () => {
  const draft: PaperDraft = {
    ...validDraft(),
    delivery: {
      paperSha256: 'a'.repeat(64),
      answerSha256: 'b'.repeat(64),
      dir: 'D:\\考试\\2026春',
      at: '2026-05-08T15:20:00+08:00',
    },
  }

  const parsed = parseOk(serializeDraft(draft, { now: NOW }))
  assert.deepEqual(parsed, { ...draft, savedAt: NOW.toISOString() })
})

test('草稿：往返等值（题面块、填空归一化、参考解、时限）', () => {
  let draft = newDraft({ title: 'T' })
  draft = addQuestion(draft, 'part-a')
  draft = updateQuestion(draft, 'q1', (question) => ({
    ...question,
    content: [
      { kind: 'text', md: '读入一串字符' },
      { kind: 'code', language: 'c', source: 'int main(void){}', readonly: true },
      { kind: 'image', assetId: 'img-1', alt: '示意图' },
    ],
  }))
  draft = addSub(draft, 'q1', 'blank')
  draft = updateSub(draft, 'q1-1', (sub) => ({
    ...sub,
    prompt: '填两个空',
    spec: { kind: 'blank', blanks: 2, maxLength: 16 },
    key: {
      kind: 'blank',
      blanks: [{ answer: 'x', score: 3 }, { answer: '1' }],
      normalize: ['trim', 'fullWidth'],
      scoring: 'partial',
    },
  }))
  draft = addSub(draft, 'q1', 'code')
  draft = updateSub(draft, 'q1-2', (sub) => {
    if (sub.spec.kind !== 'code') return sub
    return {
      ...sub,
      spec: {
        ...sub.spec,
        compileArgs: ['-O0', '-fcommon'],
        timeLimitMs: 3000,
        judgeTimeLimitMs: 1000,
        memoryLimitMb: 256,
        scoring: 'strict',
        reference: {
          files: [{ path: 'main.c', content: 'int main(void){return 0;}', role: 'editable' }],
          entryFile: 'main.c',
        },
      },
    }
  })

  const parsed = parseOk(serializeDraft(draft, { now: NOW }))
  assert.deepEqual(parsed, { ...draft, savedAt: NOW.toISOString() })
})

test('草稿：读进来再写出去，语义不变（保存两次同字节）', () => {
  const first = serializeDraft(validDraft(), { now: NOW })
  const loaded = parseOk(first)
  const second = serializeDraft(loaded, { now: NOW })

  assert.deepEqual(parseOk(second), parseOk(first))
  assert.equal(serializeDraft(loaded, { now: NOW }), second, '同一份内存草稿写两次要同字节')
})

// ── 拒绝：坏文件与版本 ──────────────────────────────────

test('草稿：坏 JSON → 拒绝并说明', () => {
  const issues = parseFail('{ 这不是 json')
  assert.equal(issues[0]?.path, '')
  assert.match(issues[0]?.message ?? '', /合法 JSON/)
})

test('草稿：顶层不是对象 → 拒绝', () => {
  const issues = parseFail('[1, 2, 3]')
  assert.match(issues[0]?.message ?? '', /顶层必须是对象/)
})

test('草稿：contract 不是 draft → 拒绝', () => {
  const file = fileOf(serializeDraft(validDraft(), { now: NOW }))
  file.contract = 'paper'
  const issues = parseFail(JSON.stringify(file))
  assert.equal(issues[0]?.path, 'contract')
  assert.match(issues[0]?.message ?? '', /不是草稿文件/)
})

test('草稿：版本比当前新 → 拒绝，并提示用新版本编辑器', () => {
  const file = fileOf(serializeDraft(validDraft(), { now: NOW }))
  file.version = 3
  const issues = parseFail(JSON.stringify(file))
  assert.equal(issues[0]?.path, 'version')
  assert.match(issues[0]?.message ?? '', /更新版本的编辑器/)
})

test('草稿：v1 已不再支持 → 提示重建（不做迁移）', () => {
  const file = fileOf(serializeDraft(validDraft(), { now: NOW }))
  file.version = 1
  const issues = parseFail(JSON.stringify(file))
  assert.equal(issues[0]?.path, 'version')
  assert.match(issues[0]?.message ?? '', /已不再支持/)
})

test('草稿：不认识的旧版本 → 拒绝', () => {
  const file = fileOf(serializeDraft(validDraft(), { now: NOW }))
  file.version = 0
  const issues = parseFail(JSON.stringify(file))
  assert.match(issues[0]?.message ?? '', /不认识的草稿版本/)
})

// ── 容错与补默认 ────────────────────────────────────────

test('草稿：带 BOM 也能读（防御手改过的文件）', () => {
  const text = serializeDraft(validDraft(), { now: NOW })
  assert.ok(parseDraft(`\uFEFF${text}`).ok)
})

test('草稿：缺 policy / 缺 meta 的可选字段 → 补默认值', () => {
  const draft = parseOk(
    JSON.stringify({
      version: 2,
      contract: 'draft',
      meta: { examId: 'exam-1' },
      sections: [],
    }),
  )

  assert.equal(draft.meta.title, '')
  assert.equal(draft.meta.durationMin, 120)
  assert.equal(draft.meta.defaultLanguage, 'c')
  assert.deepEqual(draft.policy, { ...newDraft().policy, languages: ['c'] })
  assert.deepEqual(draft.sections, [])
  assert.equal(draft.delivery, undefined)
})

test('草稿：新卷默认政策与契约缺省一致 —— diff 是 detail（色块定位差异）', () => {
  // 契约/试卷格式.md §5 的缺省是 detail；编辑器新卷曾经默认 verdict，
  // 于是老师要用例色块时还得自己想起来去设定页打开（2026-11-22 手测踩到）。
  assert.equal(newDraft().policy.diff, 'detail')
})

test('草稿：未知字段忽略，再保存时不写回去', () => {
  const file = fileOf(serializeDraft(validDraft(), { now: NOW }))
  file.extra = 1
  ;(file.meta as Record<string, unknown>).extra = 2
  const sections = file.sections as Array<Record<string, unknown>>
  sections[0]!.extra = 3
  const questions = sections[0]!.questions as Array<Record<string, unknown>>
  const subs = questions[0]!.subs as Array<Record<string, unknown>>
  const spec = subs[0]!.spec as Record<string, unknown>
  spec.extra = 4

  const draft = parseOk(JSON.stringify(file))
  const again = fileOf(serializeDraft(draft, { now: NOW }))
  assert.equal('extra' in again, false)
  assert.equal('extra' in (again.meta as Record<string, unknown>), false)
  const againSections = again.sections as Array<Record<string, unknown>>
  assert.equal('extra' in (againSections[0] ?? {}), false)
})

// ── 旧数据归一 ──────────────────────────────────────────

test('草稿：单选却存了多个正确答案 → 打开时只留第一个', () => {
  const file = fileOf(serializeDraft(validDraft(), { now: NOW }))
  const sections = file.sections as Array<Record<string, unknown>>
  const questions = sections[0]!.questions as Array<Record<string, unknown>>
  const subs = questions[0]!.subs as Array<Record<string, unknown>>
  const key = subs[0]!.key as Record<string, unknown>
  key.correct = [0, 1, 2]

  const draft = parseOk(JSON.stringify(file))
  const sub = draft.sections[0]?.questions[0]?.subs[0]
  assert.deepEqual(sub?.key, { kind: 'choice', correct: [0] })
})

test('草稿：多选保留全部正确答案（归一只针对单选）', () => {
  const file = fileOf(serializeDraft(validDraft(), { now: NOW }))
  const sections = file.sections as Array<Record<string, unknown>>
  const questions = sections[0]!.questions as Array<Record<string, unknown>>
  const subs = questions[0]!.subs as Array<Record<string, unknown>>
  ;(subs[0]!.spec as Record<string, unknown>).multiple = true
  ;(subs[0]!.key as Record<string, unknown>).correct = [0, 1]

  const draft = parseOk(JSON.stringify(file))
  const sub = draft.sections[0]?.questions[0]?.subs[0]
  assert.deepEqual(sub?.key, { kind: 'choice', correct: [0, 1] })
})

test('草稿：用例的 expect 读写一致（no-crash）', () => {
  const file = fileOf(serializeDraft(validDraft(), { now: NOW }))
  const sections = file.sections as Array<Record<string, unknown>>
  const codeSubs = (sections[1]!.questions as Array<Record<string, unknown>>)[0]!.subs as Array<Record<string, unknown>>
  const spec = codeSubs[0]!.spec as Record<string, unknown>
  const cases = spec.cases as Array<Record<string, unknown>>
  cases[0]!.expect = 'no-crash'

  const draft = parseOk(JSON.stringify(file))
  const sub = draft.sections[1]?.questions[0]?.subs[0]
  assert.equal(sub?.spec.kind, 'code')
  if (sub?.spec.kind === 'code') {
    assert.equal(sub.spec.cases[0]?.expect, 'no-crash')
  }
})

// ── 结构错误：一次列全、指到具体位置 ─────────────────────

test('草稿：结构错一次列全，路径指到具体字段', () => {
  const issues = parseFail(
    JSON.stringify({
      version: 2,
      contract: 'draft',
      meta: { examId: 'exam-1' },
      sections: [
        {
          id: 'part-a',
          title: 'A',
          access: 'open',
          score: 0,
          questions: [
            {
              id: 'q1',
              content: [],
              subs: [{ id: 'q1-1', spec: { kind: 'weird' } }],
            },
          ],
        },
      ],
      delivery: { paperSha256: 'x' },
    }),
  )
  const paths = issues.map((issue) => issue.path)
  assert.ok(paths.includes('sections[0].questions[0].subs[0].spec.kind'), paths.join(', '))
  assert.ok(paths.includes('delivery.answerSha256'))
  assert.ok(paths.includes('delivery.dir'))
  assert.ok(paths.includes('delivery.at'))
})

test('草稿：答案类型与作答定义不一致 → 拒绝', () => {
  const issues = parseFail(
    JSON.stringify({
      version: 2,
      contract: 'draft',
      meta: { examId: 'exam-1' },
      sections: [
        {
          id: 'part-a',
          title: 'A',
          access: 'open',
          score: 0,
          questions: [
            {
              id: 'q1',
              content: [],
              subs: [
                {
                  id: 'q1-1',
                  spec: { kind: 'choice', multiple: false, options: ['a', 'b'] },
                  key: { kind: 'blank', blanks: [{ answer: 'x' }] },
                },
              ],
            },
          ],
        },
      ],
    }),
  )
  assert.ok(issues.some((issue) => issue.path === 'sections[0].questions[0].subs[0].key'))
})

test('草稿：编程小问带 key → 拒绝（答案在用例里）', () => {
  const issues = parseFail(
    JSON.stringify({
      version: 2,
      contract: 'draft',
      meta: { examId: 'exam-1' },
      sections: [
        {
          id: 'part-a',
          title: 'A',
          access: 'open',
          score: 0,
          questions: [
            {
              id: 'q1',
              content: [],
              subs: [
                {
                  id: 'q1-1',
                  spec: { kind: 'code', language: 'c', entryFile: 'main.c', files: [], cases: [] },
                  key: { kind: 'choice', correct: [] },
                },
              ],
            },
          ],
        },
      ],
    }),
  )
  assert.ok(issues.some((issue) => issue.path === 'sections[0].questions[0].subs[0].key'))
})

test('草稿：缺 sections / 缺 examId → 拒绝', () => {
  const issues = parseFail(JSON.stringify({ version: 2, contract: 'draft', meta: {} }))
  const paths = issues.map((issue) => issue.path)
  assert.ok(paths.includes('meta.examId'))
  assert.ok(paths.includes('sections'))
})
