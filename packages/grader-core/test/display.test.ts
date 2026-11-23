/**
 * 复核界面的着色语义（守卫测试）。
 *
 * 这些函数决定中栏"哪一项染绿/染红"，错了老师会照着错颜色改分——比样式错乱严重得多。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BlankSlotResult, SubResult } from '@hust-exam/shared'
import { blankMark, choiceMark, choiceTone, diagnosticRow } from '../src/index.ts'

function choiceResult(chosen: number[], correct: number[]): SubResult {
  return {
    subId: 'q1-1',
    questionId: 'q1',
    kind: 'choice',
    max: 4,
    autoScore: 0,
    score: 0,
    verdict: 'wrong',
    detail: { chosen, correct },
  }
}

function blankResult(slots: Array<{ value: string; ok: boolean }>): SubResult {
  const blanks: BlankSlotResult[] = slots.map((slot) => ({
    value: slot.value,
    answer: 'x',
    ok: slot.ok,
    score: slot.ok ? 2 : 0,
    max: 2,
  }))
  return { subId: 'q1-1', questionId: 'q1', kind: 'blank', max: 4, autoScore: 0, score: 0, verdict: 'wrong', detail: { blanks } }
}

test('选择题：选中且正确染绿，选中但错误染红，没选的不着色', () => {
  const result = choiceResult([1, 2], [1, 3])
  assert.equal(choiceMark(result, 1), 'right')
  assert.equal(choiceMark(result, 2), 'wrong')
  assert.equal(choiceMark(result, 3), 'none', '漏选（正确但学生没选）不在中栏着色')
  assert.equal(choiceMark(result, 0), 'none')
})

test('选择题：结果缺失或题型不符时不着色', () => {
  assert.equal(choiceMark(undefined, 0), 'none')
  assert.equal(choiceMark(blankResult([{ value: '1', ok: true }]), 0), 'none')
})

test('填空题：填对绿、填错红、空串不着色、越界不着色', () => {
  const result = blankResult([
    { value: '15', ok: true },
    { value: '16', ok: false },
    { value: '   ', ok: false },
  ])
  assert.equal(blankMark(result, 0), 'right')
  assert.equal(blankMark(result, 1), 'wrong')
  assert.equal(blankMark(result, 2), 'none', '只有空白 = 没填，不着色')
  assert.equal(blankMark(result, 9), 'none')
  assert.equal(blankMark(undefined, 0), 'none')
})

test('右栏"学生选"行的色调跟随 verdict', () => {
  const withVerdict = (verdict: SubResult['verdict']): SubResult => ({ ...choiceResult([0], [0]), verdict })
  assert.equal(choiceTone(withVerdict('correct')), 'right')
  assert.equal(choiceTone(withVerdict('partial')), 'partial')
  assert.equal(choiceTone(withVerdict('wrong')), 'wrong')
  assert.equal(choiceTone(withVerdict('compile-error')), 'wrong')
  assert.equal(choiceTone(withVerdict('unanswered')), 'none')
  assert.equal(choiceTone(undefined), 'none')
})

test('诊断行：有行号给 文件:行:列，没行号只给文件；严重度翻成中文', () => {
  const row = diagnosticRow({ file: 'main.c', line: 12, column: 5, severity: 'error', message: "expected ';'" })
  assert.deepEqual(row, { where: 'main.c:12:5', label: '错误', severity: 'error' })

  const noLine = diagnosticRow({ file: 'util.c', line: 0, column: 0, severity: 'warning', message: 'unused' })
  assert.equal(noLine.where, 'util.c')
  assert.equal(noLine.label, '警告')

  assert.equal(diagnosticRow({ file: '', line: 0, column: 0, severity: 'note', message: 'x' }).label, '提示')
})
