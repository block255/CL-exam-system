/**
 * gdb 的环境守卫（2026-11-20 的根因）。
 *
 * 现场：容器里点「调试」，界面显示"调试中"、程序却根本不在，断点永远不高亮。
 * 根因：gdb 的环境里 PATH 没有随包工具链的 `bin`，被调试程序加载不到
 * `libstdc++-6.dll` / `libgcc_s_seh-1.dll` / `libwinpthread-1.dll`，
 * 起来就退；gdb 因此没有"停在 main"，后面的 setBreakpoints / continue 全部落空。
 *
 * 这条守卫钉的就是"PATH 必须有工具链 bin，并且原有 PATH 不能被吞掉"。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { gdbEnv } from '../src/dap/adapters.ts'

test('gdbEnv：工具链 bin 排在 PATH 最前面', () => {
  const env = gdbEnv('C:/tools/mingw', { PATH: 'C:/Windows/system32' })
  const first = (env.PATH ?? '').split(';')[0]
  assert.equal(first?.replace(/\\/g, '/'), 'C:/tools/mingw/bin')
})

test('gdbEnv：原来的 PATH 要保留（不能只剩工具链）', () => {
  const env = gdbEnv('C:/tools/mingw', { PATH: 'C:/Windows/system32' })
  assert.equal((env.PATH ?? '').includes('C:/Windows/system32'), true)
})

test('gdbEnv：没有 PATH 时也不能拼出 undefined', () => {
  const env = gdbEnv('C:/tools/mingw', {})
  assert.equal((env.PATH ?? '').includes('undefined'), false)
  assert.equal(env.PYTHONHOME, 'C:/tools/mingw')
})

test('gdbEnv：不改调用方传进来的环境对象', () => {
  const base = { PATH: 'C:/Windows/system32' }
  gdbEnv('C:/tools/mingw', base)
  assert.equal(base.PATH, 'C:/Windows/system32')
})
