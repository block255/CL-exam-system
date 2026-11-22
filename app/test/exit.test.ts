/**
 * 退出码的"人话"映射（`packages/shared` 的 `describeExit`）。
 *
 * 守的是 2026-11-22 那个误报：`return -1` = `0xFFFFFFFF`，旧实现按
 * "最高位为 1 一律算崩溃"处理，学生很常见的写法会被显示成"崩溃"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeExit } from '@hust-exam/shared'

test('describeExit：return -1 是普通退出码，不是崩溃', () => {
  const info = describeExit(-1, 'exit')
  assert.equal(info.kind, 'nonzero')
  assert.equal(info.label, '退出码 -1')
})

test('describeExit：已知 NTSTATUS 带人话（含负数形式的访问越界）', () => {
  assert.deepEqual(describeExit(-1073741819, 'exit'), {
    kind: 'crash',
    label: '崩溃：访问越界（0xC0000005）',
  })
  assert.deepEqual(describeExit(0xc0000094, 'exit'), {
    kind: 'crash',
    label: '崩溃：整数除零（0xC0000094）',
  })
})

test('describeExit：断点与未处理 C++ 异常也算崩溃', () => {
  assert.equal(describeExit(0x80000003, 'exit').kind, 'crash')
  assert.equal(describeExit(0xe06d7363, 'exit').kind, 'crash')
})

test('describeExit：普通非零（1 / 3）不算崩溃', () => {
  assert.deepEqual(describeExit(1, 'exit'), { kind: 'nonzero', label: '退出码 1' })
  assert.deepEqual(describeExit(3, 'exit'), { kind: 'nonzero', label: '退出码 3' })
})

test('describeExit：stopReason 优先于退出码', () => {
  assert.equal(describeExit(0, 'timeout').kind, 'timeout')
  assert.equal(describeExit(0, 'mem').kind, 'memory')
  assert.equal(describeExit(0, 'killed').kind, 'killed')
  assert.equal(describeExit(0, 'truncated').kind, 'truncated')
})

test('describeExit：拿不到退出码按异常结束', () => {
  assert.equal(describeExit(null, 'exit').kind, 'crash')
})
