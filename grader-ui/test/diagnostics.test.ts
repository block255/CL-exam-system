/**
 * 中栏波浪线的守卫（界面规格 §3.4）。
 *
 * 编译期错误（`文件:行:列: error: …`）本来就该画在对应行上——这条不是缺陷；
 * 链接期/驱动类诊断没有行号，**只进右栏**。这组测试盯的是别把后者"摆"到第 1 行去。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BuildDiagnostic } from '@hust-exam/shared'
import { markersFor } from '../src/diagnostics.ts'

function diag(file: string, line: number, message = 'x'): BuildDiagnostic {
  return { file, line, column: 0, severity: 'error', message }
}

test('只画当前打开的文件', () => {
  const markers = markersFor([diag('main.c', 3), diag('util.c', 2)], 'main.c')
  assert.deepEqual(
    markers.map((item) => [item.file, item.line]),
    [['main.c', 3]],
  )
})

test('链接器/驱动类诊断没有行号 → 一条都不画', () => {
  // parseDiagnostics 的兜底形态：认不出「文件:行:」，file 为空、line 为 0
  const markers = markersFor([diag('', 0, "undefined reference to 'count_upper'")], 'main.c')
  assert.deepEqual(markers, [])
})

test('有文件名但没有行号（line 0）也不画，不拿第 1 行顶替', () => {
  const markers = markersFor([diag('main.c', 0)], 'main.c')
  assert.deepEqual(markers, [])
})

test('没有打开任何文件时一条都不画', () => {
  assert.deepEqual(markersFor([diag('main.c', 3)], null), [])
  assert.deepEqual(markersFor([diag('main.c', 3)], ''), [])
})

test('同一文件的警告与提示照画（严重度只影响颜色，不影响位置）', () => {
  const markers = markersFor(
    [
      { file: 'main.c', line: 5, column: 2, severity: 'warning', message: 'w' },
      { file: 'main.c', line: 6, column: 0, severity: 'note', message: 'n' },
    ],
    'main.c',
  )
  assert.equal(markers.length, 2)
})
