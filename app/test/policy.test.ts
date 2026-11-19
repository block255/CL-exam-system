/**
 * 策略开关：合并 + 收敛 + 编辑联动。
 *
 * 覆盖三件事，都是纯函数（面板、编辑器、求值三处共用同一份，别各写一遍）：
 *  1. 三层合并 内置默认 < 试卷 < 题目 < 本地覆盖
 *  2. **求值时只往"关"收敛**（B 关 ⇒ 依赖它的 A 不生效）
 *  3. **编辑时双向联动**（开 A 连带开 B、关 B 连带关 A）
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_POLICY,
  normalizePolicy,
  POLICY_FIELDS,
  POLICY_LABELS,
  policyFieldOn,
  whyOff,
  withPolicyField,
  type ExamPolicy,
} from '@hust-exam/shared'
import { policyOf } from '../src/policy/policy.ts'
import type { Paper } from '@hust-exam/shared'

const base = (): ExamPolicy => ({ ...DEFAULT_POLICY })

/** 造一份最小试卷（只用到 policy 与 sections） */
function paperWith(policy: Partial<ExamPolicy>): Paper {
  return {
    schema: 2,
    contract: 'paper',
    examId: 'e1',
    title: 't',
    durationMin: 60,
    policy,
    sections: [],
  }
}

// ── 求值：只往"关"收敛 ─────────────────────────────────

test('关掉编译：run / test / debug / drawer 全不生效，诊断降成 none', () => {
  const out = normalizePolicy({
    ...base(),
    compile: false,
    run: true,
    test: true,
    debug: true,
    drawer: true,
    diagnostics: 'all',
  })
  assert.equal(out.run, false)
  assert.equal(out.test, false)
  assert.equal(out.debug, false)
  assert.equal(out.drawer, false)
  assert.equal(out.diagnostics, 'none')
})

test('test 依赖 run：run 关掉时 test 跟着关', () => {
  const out = normalizePolicy({ ...base(), run: false, test: true })
  assert.equal(out.test, false)
})

test('diff 依赖 test：没有预设可比时降到 verdict', () => {
  const out = normalizePolicy({ ...base(), test: false, diff: 'detail' })
  assert.equal(out.diff, 'verdict')
})

test('completion 依赖 hint：hint 关掉时只剩不补全', () => {
  const out = normalizePolicy({ ...base(), hint: false, completion: true })
  assert.equal(out.completion, false)
})

test('归一化幂等：跑两遍结果一样', () => {
  const once = normalizePolicy({ ...base(), compile: false, run: true, diff: 'detail' })
  assert.deepEqual(normalizePolicy(once), once)
})

test('求值绝不"自动打开"：手写卷里 compile=false + diagnostics=all，不能把编译打开', () => {
  const view = policyOf(paperWith({ compile: false, diagnostics: 'all' }), null)
  assert.equal(view.policy.compile, false, '老师明确关掉的编译不许被残留默认值打开')
  assert.equal(view.policy.diagnostics, 'none')
})

// ── 编辑：双向联动 ──────────────────────────────────────

test('打开 test 会连带打开 run 与 compile（整条链）', () => {
  const start = normalizePolicy({ ...base(), compile: false })
  const out = withPolicyField(start, 'test', true)
  assert.equal(out.test, true)
  assert.equal(out.run, true)
  assert.equal(out.compile, true)
})

test('关掉 compile 会连带关掉 run / test / debug / drawer', () => {
  const out = withPolicyField(base(), 'compile', false)
  assert.equal(out.run, false)
  assert.equal(out.test, false)
  assert.equal(out.debug, false)
  assert.equal(out.drawer, false)
})

test('打开 completion 会连带打开 hint', () => {
  const out = withPolicyField({ ...base(), hint: false }, 'completion', true)
  assert.equal(out.hint, true)
  assert.equal(out.completion, true)
})

test('打开 drawer 会连带打开 compile', () => {
  const out = withPolicyField(normalizePolicy({ ...base(), compile: false }), 'drawer', true)
  assert.equal(out.compile, true)
  assert.equal(out.drawer, true)
})

test('policyFieldOn：枚举按"更细那一档"算开', () => {
  assert.equal(policyFieldOn({ ...base(), diagnostics: 'all' }, 'diagnostics'), true)
  assert.equal(policyFieldOn({ ...base(), diagnostics: 'none' }, 'diagnostics'), false)
  assert.equal(policyFieldOn({ ...base(), diff: 'detail' }, 'diff'), true)
  assert.equal(policyFieldOn({ ...base(), diff: 'verdict' }, 'diff'), false)
  assert.equal(policyFieldOn({ ...base(), languages: [] }, 'languages'), false)
})

// ── 合并与来源层 ────────────────────────────────────────

test('题目级压过试卷级，来源层如实记录', () => {
  const paper = { ...paperWith({ paste: false, hint: true }), sections: [] }
  const question = {
    id: 'q1',
    editor: 'on' as const,
    content: [],
    subs: [],
    policy: { paste: true },
  }
  const view = policyOf(paper, question)
  assert.equal(view.policy.paste, true, '题目级赢')
  assert.equal(view.sources.paste, '题目')
  assert.equal(view.sources.hint, '试卷')
  assert.equal(view.sources.compile, '默认')
})

test('本地覆盖压过一切（debug 版用）', () => {
  const view = policyOf(paperWith({ hint: false }), null, { hint: true })
  assert.equal(view.policy.hint, true)
  assert.equal(view.sources.hint, '本地')
})

// ── 不生效归因（调试面板要说人话）──────────────────────

test('whyOff：completion 因 hint 关闭而不生效', () => {
  const p = normalizePolicy({ ...base(), hint: false })
  assert.equal(whyOff(p, 'completion'), 'hint')
})

test('whyOff：整条链都关时归因到最近的那个上游', () => {
  const p = normalizePolicy({ ...base(), compile: false })
  assert.equal(p.test, false, '前提：compile 关掉时 test 跟着关')
  assert.equal(whyOff(p, 'diff'), 'test', '最近关着的是 test，不是 compile')
})

test('whyOff：全开时没有原因', () => {
  const p = { ...base(), hint: true, completion: true, debug: true, drawer: true }
  for (const field of POLICY_FIELDS) {
    assert.equal(whyOff(p, field), null, `${field} 全开时不该给出原因`)
  }
})

test('whyOff：自己关掉不算"不生效"，原因只指上游', () => {
  const p = normalizePolicy({ ...base(), paste: false })
  assert.equal(whyOff(p, 'paste'), null)
})

// ── 人话名完备性 ────────────────────────────────────────

test('12 个策略字段都有人话名，且没有多余的键', () => {
  assert.deepEqual(Object.keys(POLICY_LABELS).sort(), [...POLICY_FIELDS].sort())
  for (const field of POLICY_FIELDS) {
    const label = POLICY_LABELS[field]
    assert.ok(label.trim().length > 0, `${field} 的名字不能为空`)
    assert.notEqual(label, field, `${field} 不能直接拿英文名当人话名`)
  }
})
