/**
 * 输出比对的 7 组实测（2026-11-11 手工验过，这里落成守卫）：
 * 归一化口径 = 每行行末空格/Tab 忽略、末尾空行忽略；行首空格仍算差异。
 *
 * 函数原本在 `app/src/engine/compare.ts`；2026-11-23 搬进 `packages/shared`
 * （判题器的复核界面要用同一份），这 7 条断言就是搬家时的行为守卫。
 */
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { compareStdout, type DiffSegment } from '../src/index.ts'

function segment(segments: DiffSegment[], kind: DiffSegment['kind'], text: string): void {
  assert.ok(
    segments.some((seg) => seg.kind === kind && seg.text === text),
    `期望有一段 ${kind} 文本 ${JSON.stringify(text)}，实际 ${JSON.stringify(segments)}`,
  )
}

test('行末空格与末尾空行不影响判定', () => {
  assert.equal(compareStdout('3\n', '3   \n\n').same, true)
})

test('中间行行末空格不影响判定', () => {
  assert.equal(compareStdout('3  \n5\n', '3\n5\n').same, true)
})

test('行首空格算差异（实际侧多出两个空格）', () => {
  const diff = compareStdout('3\n5', '3\n  5')
  assert.equal(diff.same, false)
  segment(diff.actual, 'extra', '  ')
})

test('数字不同：期望缺 3、实际多 0', () => {
  const diff = compareStdout('3\n', '0\n')
  assert.equal(diff.same, false)
  segment(diff.expected, 'missing', '3')
  segment(diff.actual, 'extra', '0')
})

test('行内多一个空格', () => {
  const diff = compareStdout('3 5\n', '3  5\n')
  assert.equal(diff.same, false)
  segment(diff.actual, 'extra', ' ')
})

test('实际少一行：期望侧标出缺的那行', () => {
  const diff = compareStdout('a\nb\n', 'a\n')
  assert.equal(diff.same, false)
  segment(diff.expected, 'missing', 'b')
})

test('行末 Tab 不影响判定', () => {
  assert.equal(compareStdout('a\t\n', 'a\n').same, true)
})
