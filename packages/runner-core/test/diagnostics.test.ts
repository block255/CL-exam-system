/**
 * 编译诊断解析：**任何一次"编译失败"都至少要给出一条原因**。
 *
 * 2026-11-17 的真事：学生看到「✗ 编译失败 · 0 个编译问题」，因为链接期的输出
 * （`ld.exe: …: undefined reference to …` / `collect2.exe: error: …`）没有「文件:行:」前缀，
 * 一条都匹配不上。这个测试就是挡这个的。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseDiagnostics } from '../src/build.ts'

const WS = 'D:/exam/workspace/q3'

test('编译期错误：文件:行:列 全部解析出来', () => {
  const stderr = [
    "main.c: In function 'main':",
    "main.c:3:6: error: array size missing in 'a'",
    '    3 | char a[];',
    "main.c:4:9: warning: format '%s' expects argument of type 'char *', but argument 2 has type 'char (*)[1]'",
  ].join('\n')

  const out = parseDiagnostics(stderr, WS)
  assert.equal(out.length, 2)
  assert.equal(out[0]?.file, 'main.c')
  assert.equal(out[0]?.line, 3)
  assert.equal(out[0]?.column, 6)
  assert.equal(out[0]?.severity, 'error')
  assert.equal(out[1]?.severity, 'warning')
})

test('链接期错误：认不出行号也要留一条原文，不能是 0 条', () => {
  const stderr = [
    "C:/mingw/bin/../ld.exe: /tmp/ccABC.o:link.c:(.text+0xe): undefined reference to `foo'",
    'collect2.exe: error: ld returned 1 exit status',
  ].join('\n')

  const out = parseDiagnostics(stderr, WS)
  assert.equal(out.length, 1)
  assert.equal(out[0]?.file, '')
  assert.equal(out[0]?.line, 0)
  assert.equal(out[0]?.severity, 'error')
  assert.match(out[0]?.message ?? '', /undefined reference/)
})

test('找不到源文件 / 输出目录不可写：同样要留一条', () => {
  const out = parseDiagnostics(
    'cc1.exe: fatal error: missing.c: No such file or directory\ncompilation terminated.',
    WS,
  )
  assert.equal(out.length, 1)
  assert.equal(out[0]?.severity, 'error')
  assert.match(out[0]?.message ?? '', /missing\.c/)
})

test('完全没有输出时不造假诊断（编译超时就是空 stderr）', () => {
  assert.deepEqual(parseDiagnostics('', WS), [])
  assert.deepEqual(parseDiagnostics('  \n\n   \n', WS), [])
})

test('gcc 本地化成中文也能认', () => {
  const out = parseDiagnostics('main.c:3:6: 错误：数组大小缺失', WS)
  assert.equal(out.length, 1)
  assert.equal(out[0]?.file, 'main.c')
  assert.equal(out[0]?.line, 3)
  assert.equal(out[0]?.severity, 'error')
})

test('绝对路径的编译错误：转成工作区相对路径', () => {
  const out = parseDiagnostics(`${WS}/main.c:12:5: error: expected ';'`, WS)
  assert.equal(out.length, 1)
  assert.equal(out[0]?.file, 'main.c')
  assert.equal(out[0]?.line, 12)
})
