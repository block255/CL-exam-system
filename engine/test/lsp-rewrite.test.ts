/**
 * 换算层：LSP 口径 ⇄ 我们的契约口径。
 *
 * 这几条都是"错了不会报错、只会悄悄不对"的地方：盘符大小写、反斜杠、
 * `..` 越界、中文列宽、悬停的三种形态。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import {
  completionKind,
  diagnosticSeverity,
  fileUri,
  fromLsp,
  fromLspRange,
  hoverMarkdown,
  relativeOf,
  toLsp,
} from '../src/lsp/rewrite.ts'

const MIRROR = join('C:', 'data', 'sessions', 'e1', 'lsp', 'q1')

test('路径：镜像内的 file:// 换成工作区相对路径，正斜杠', () => {
  const uri = fileUri(join(MIRROR, 'sub', 'util.h'))
  assert.equal(relativeOf(MIRROR, uri), 'sub/util.h')
})

test('路径：镜像外的（mingw 头文件）一律 undefined，界面不该给它们划线', () => {
  assert.equal(relativeOf(MIRROR, fileUri(join('C:', 'tools', 'mingw', 'include', 'stdio.h'))), undefined)
})

test('路径：镜像根自己不算"本题文件"', () => {
  assert.equal(relativeOf(MIRROR, fileUri(MIRROR)), undefined)
})

test('路径：`..` 逃逸要挡住（大小写不敏感是 Windows 的事，先挡前缀）', () => {
  const outside = fileUri(join(MIRROR, '..', '..', 'secrets.txt'))
  assert.equal(relativeOf(MIRROR, outside), undefined)
})

test('路径：坏 URI 不抛异常，返回 undefined', () => {
  assert.equal(relativeOf(MIRROR, 'file://%zz'), undefined)
})

test('行列：1 起 ⇄ 0 起是一对反函数', () => {
  assert.deepEqual(toLsp({ line: 5, column: 3 }), { line: 4, character: 2 })
  assert.deepEqual(fromLsp({ line: 4, character: 2 }), { line: 5, column: 3 })
})

test('行列：0 起不往下溢（LSP 不会给负数位置，但别让它出现 -1）', () => {
  assert.deepEqual(toLsp({ line: 0, column: 0 }), { line: 0, character: 0 })
})

test('范围：两端一起换算', () => {
  assert.deepEqual(
    fromLspRange({ start: { line: 0, character: 0 }, end: { line: 2, character: 4 } }),
    { start: { line: 1, column: 1 }, end: { line: 3, column: 5 } },
  )
})

test('悬停：字符串原样', () => {
  assert.equal(hoverMarkdown('int printf(const char *fmt, ...)'), 'int printf(const char *fmt, ...)')
})

test('悬停：{kind,value} 取 value', () => {
  assert.equal(hoverMarkdown({ kind: 'markdown', value: '`printf`' }), '`printf`')
})

test('悬停：{language,value} 要自己包代码围栏', () => {
  assert.equal(hoverMarkdown({ language: 'c', value: 'int x;' }), '```c\nint x;\n```')
})

test('悬停：数组用空行拼起来（clangd 常给「签名 + 文档」两条）', () => {
  const text = hoverMarkdown([{ language: 'c', value: 'int printf(...)' }, 'Defined in `stdio.h`'])
  assert.equal(text, '```c\nint printf(...)\n```\n\nDefined in `stdio.h`')
})

test('悬停：空 / 认不出的形态返回空串（调用方据此当"没有悬停"）', () => {
  assert.equal(hoverMarkdown(null), '')
  assert.equal(hoverMarkdown(undefined), '')
  assert.equal(hoverMarkdown({ odd: true }), '')
})

test('补全类型：LSP 数字 → 字符串，认不出当 text', () => {
  assert.equal(completionKind(3), 'function')
  assert.equal(completionKind(6), 'variable')
  assert.equal(completionKind(14), 'keyword')
  assert.equal(completionKind(999), 'text')
  assert.equal(completionKind(undefined), 'text')
})

test('诊断严重度：1..4 → 四档，缺省当 hint', () => {
  assert.equal(diagnosticSeverity(1), 'error')
  assert.equal(diagnosticSeverity(2), 'warning')
  assert.equal(diagnosticSeverity(3), 'info')
  assert.equal(diagnosticSeverity(4), 'hint')
  assert.equal(diagnosticSeverity(undefined), 'hint')
})
