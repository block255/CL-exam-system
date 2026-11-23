/**
 * 快捷键路由的守卫（规格：`notes/design/判题器/界面规格.md` §5.1）。
 *
 * 这里守的是"哪个键交给谁"：键位本身改了、或者焦点规则被改坏，
 * 手测很容易漏（尤其 Monaco 与全局键的边界）。
 */
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { resolveShortcut, type ShortcutContext } from '../src/keys.ts'

const base: ShortcutContext = {
  screen: 'grade',
  dialogOpen: false,
  rerunOpen: false,
  inMonaco: false,
  ctrlKey: false,
  key: '',
}

function run(over: Partial<ShortcutContext>): string {
  return resolveShortcut({ ...base, ...over })
}

test('Ctrl+S 只在改卷页保存', () => {
  assert.equal(run({ key: 's', ctrlKey: true }), 'save')
  assert.equal(run({ key: 'S', ctrlKey: true }), 'save')
  assert.equal(run({ key: 's', ctrlKey: true, screen: 'home' }), 'none')
  assert.equal(run({ key: 's' }), 'none', '不带 Ctrl 的 s 是普通输入')
})

test('Ctrl+F：Monaco 里交给编辑器，弹窗开着不抢焦点', () => {
  assert.equal(run({ key: 'f', ctrlKey: true }), 'search')
  assert.equal(run({ key: 'f', ctrlKey: true, inMonaco: true }), 'none')
  assert.equal(run({ key: 'f', ctrlKey: true, dialogOpen: true }), 'none')
  assert.equal(run({ key: 'f', ctrlKey: true, screen: 'home' }), 'none')
})

test('Esc 只关弹窗/重跑面板，没弹窗时不接管', () => {
  assert.equal(run({ key: 'Escape', dialogOpen: true }), 'close-dialog')
  assert.equal(run({ key: 'Escape', rerunOpen: true }), 'close-dialog')
  assert.equal(run({ key: 'Escape' }), 'none')
  assert.equal(run({ key: 'Escape', inMonaco: true }), 'none', 'Monaco 自己用 Esc 关查找框')
})

test('Enter 只在弹窗里当主按钮；Monaco 里不接管', () => {
  assert.equal(run({ key: 'Enter', dialogOpen: true }), 'confirm-dialog')
  assert.equal(run({ key: 'Enter' }), 'none')
  assert.equal(run({ key: 'Enter', dialogOpen: true, inMonaco: true }), 'none')
})

test('↑/↓ 换学生：改卷页可用，Monaco/弹窗/首页不接管', () => {
  assert.equal(run({ key: 'ArrowUp' }), 'prev-student')
  assert.equal(run({ key: 'ArrowDown' }), 'next-student')
  assert.equal(run({ key: 'ArrowDown', inMonaco: true }), 'none')
  assert.equal(run({ key: 'ArrowDown', dialogOpen: true }), 'none')
  assert.equal(run({ key: 'ArrowDown', rerunOpen: true }), 'none')
  assert.equal(run({ key: 'ArrowDown', screen: 'home' }), 'none')
})
