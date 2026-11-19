/**
 * 「编译细节」两档在终端里唯一的差别：失败那行的说法。
 *
 * 改前这里是写死的一句"✗ 编译失败 · N 个编译问题"——`diagnostics: none` 时连条数都给了，
 * 和规格（只告成败）不一致。这条测试是那个口径的守卫。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildFailLine } from '../src/engine/build-line.ts'

test('all：给出问题条数', () => {
  assert.equal(buildFailLine('all', 3), '✗ 编译失败 · 3 个编译问题\n')
})

test('none：只说失败，不给条数也不给原文', () => {
  const line = buildFailLine('none', 3)
  assert.equal(line, '✗ 编译失败（详情按策略隐藏）\n')
  assert.equal(line.includes('3'), false, '连"几个问题"都不该露')
})
