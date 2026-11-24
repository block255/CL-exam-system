/**
 * 判题编译规则（`notes/design/判题器/判题流程.md` §4.3）：
 * 编译集合只从入口按引号 `#include "..."` 推出来。
 *
 * 守三件事：
 *  1. `#include "x.c"` 的源文件不重复编译（否则 multiple definition）；
 *  2. `#include "x.h"` 的同名实现要编（否则 undefined reference）；
 *  3. 没被引到的源文件不编（"不提前声明就用"不给过）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveCompileSet } from '../src/build.ts'

const C_SOURCES = ['.c']
const CPP_SOURCES = ['.cpp', '.cc', '.cxx']

function filesOf(entries: Record<string, string>): Map<string, string> {
  return new Map(Object.entries(entries))
}

test('入口 include 源文件（贴进来写法）：只编入口', () => {
  const set = resolveCompileSet({
    entryFile: 'main.c',
    files: filesOf({
      'main.c': '#include "util.c"\nint main(void){ return conversion("1"); }',
      'util.c': '#include <stdio.h>\nint conversion(const char *s){ return 0; }',
    }),
    sourceExtensions: C_SOURCES,
  })
  assert.deepEqual(set, ['main.c'])
})

test('入口 include 头文件（独立实现写法）：入口 + 同名实现', () => {
  const set = resolveCompileSet({
    entryFile: 'main.cpp',
    files: filesOf({
      'main.cpp': '#include "util.h"\nint main(){ return count(); }',
      'util.h': '#pragma once\nint count();',
      'util.cpp': '#include "util.h"\nint count(){ return 1; }',
    }),
    sourceExtensions: CPP_SOURCES,
  })
  assert.deepEqual(set, ['main.cpp', 'util.cpp'])
})

test('传递：实现文件再 include 头文件，对应实现也跟进来', () => {
  const set = resolveCompileSet({
    entryFile: 'main.cpp',
    files: filesOf({
      'main.cpp': '#include "util.h"\nint main(){ return count(); }',
      'util.h': 'int count();',
      'util.cpp': '#include "util.h"\n#include "helper.h"\nint count(){ return help(); }',
      'helper.h': 'int help();',
      'helper.cpp': '#include "helper.h"\nint help(){ return 1; }',
    }),
    sourceExtensions: CPP_SOURCES,
  })
  assert.deepEqual(set, ['main.cpp', 'util.cpp', 'helper.cpp'])
})

test('被 include 的源文件里的头文件仍要编（那段代码属于同一个编译单元）', () => {
  const set = resolveCompileSet({
    entryFile: 'main.c',
    files: filesOf({
      'main.c': '#include "util.c"\nint main(void){ return helper(); }',
      'util.c': '#include "helper.h"\nint util(void){ return 0; }',
      'helper.h': 'int helper();',
      'helper.c': '#include "helper.h"\nint helper(){ return 1; }',
    }),
    sourceExtensions: C_SOURCES,
  })
  assert.deepEqual(set, ['main.c', 'helper.c'])
})

test('同一文件既被 include 又由头文件映射到：以被 include 为准，不重复编', () => {
  const set = resolveCompileSet({
    entryFile: 'main.c',
    files: filesOf({
      'main.c': '#include "util.h"\n#include "util.c"\nint main(void){ return util(); }',
      'util.h': 'int util();',
      'util.c': '#include "util.h"\nint util(){ return 1; }',
    }),
    sourceExtensions: C_SOURCES,
  })
  assert.deepEqual(set, ['main.c'])
})

test('没被引到的源文件不编', () => {
  const set = resolveCompileSet({
    entryFile: 'main.c',
    files: filesOf({
      'main.c': 'int main(void){ return 0; }',
      'helper.c': 'int helper(){ return 1; }',
    }),
    sourceExtensions: C_SOURCES,
  })
  assert.deepEqual(set, ['main.c'])
})

test('头文件没有同名实现：只编入口，不报错', () => {
  const set = resolveCompileSet({
    entryFile: 'main.c',
    files: filesOf({
      'main.c': '#include "util.h"\nint main(void){ return 0; }',
      'util.h': 'static int util(){ return 1; }',
    }),
    sourceExtensions: C_SOURCES,
  })
  assert.deepEqual(set, ['main.c'])
})

test('大小写不敏感（Windows 文件系统），结果里保留工作区的真实文件名', () => {
  const set = resolveCompileSet({
    entryFile: 'Main.C',
    files: filesOf({
      'Main.C': '#include "Util.H"\nint main(void){ return util(); }',
      'Util.H': 'int util();',
      'Util.C': '#include "Util.H"\nint util(){ return 1; }',
    }),
    sourceExtensions: C_SOURCES,
  })
  assert.deepEqual(set, ['Main.C', 'Util.C'])
})
