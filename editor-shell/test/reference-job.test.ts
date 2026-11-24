/**
 * 参考解执行的核心测试：真的调 MinGW 编译、真的跑用例。
 *
 * 不 mock runner-core —— 这条链的价值就在"编译参数 / 时限 / 输出归一化与判题器同一份"，
 * mock 掉就等于没测。缺 `tools\mingw` 时显式 skip（不是假装绿）。
 *
 * 跑：`pnpm --filter @hust-exam/editor-shell test`
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runReferenceJob } from '../src/reference-job.ts'
import type { ReferenceFile, ReferenceJob } from '../src/reference-protocol.ts'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const GCC = join(REPO, 'tools', 'mingw', 'bin', 'gcc.exe')
const SKIP = existsSync(GCC) ? false : `缺少工具链 ${GCC}（先跑 scripts\\fetch_tools.ps1）`
/**
 * 临时工作区必须留在**仓库内**：工作区里的 gcc 带受限令牌，写不了工作区外
 * （`Cannot create temporary file … Permission denied`）。与 `TEMP` 指向哪无关。
 */
const WORK_TMP = join(REPO, '_cache', 'tmp')

async function withWorkDir(fn: (dir: string) => Promise<void>): Promise<void> {
  await mkdir(WORK_TMP, { recursive: true })
  const dir = await mkdtemp(join(WORK_TMP, 'editor-ref-'))
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

function jobOf(
  dir: string,
  files: ReferenceFile[],
  cases: Array<{ index: number; stdin: string }>,
  extra: Partial<ReferenceJob> = {},
): ReferenceJob {
  return {
    language: 'c',
    entryFile: 'main.c',
    files,
    cases,
    timeoutMs: 1000,
    memoryLimitMb: 512,
    workRoot: dir,
    toolsRoot: join(REPO, 'tools'),
    languagesDir: join(REPO, 'packages', 'runner-core', 'languages'),
    runtimeDir: join(REPO, 'packages', 'runner-core', 'runtime'),
    installRoot: REPO,
    ...extra,
  }
}

const ADD_PROGRAM = [
  '#include <stdio.h>',
  '#include "add.h"',
  'int main(void) {',
  '    int a, b;',
  '    if (scanf("%d %d", &a, &b) != 2) return 1;',
  '    printf("%d\\n", add(a, b));',
  '    return 0;',
  '}',
  '',
].join('\n')

test('参考解：多文件编译一次，逐条跑并归一化输出', { skip: SKIP }, async () => {
  await withWorkDir(async (dir) => {
    const files: ReferenceFile[] = [
      { path: 'main.c', content: ADD_PROGRAM },
      { path: 'add.h', content: 'int add(int a, int b);\n' },
      { path: 'add.c', content: '#include "add.h"\nint add(int a, int b) { return a + b; }\n' },
    ]
    const outcome = await runReferenceJob(
      jobOf(dir, files, [
        { index: 0, stdin: '1 2\n' },
        { index: 1, stdin: '10 20\n' },
      ]),
      dir,
    )

    assert.equal(outcome.ok, true, outcome.message ?? '参考解任务失败')
    assert.equal(outcome.results.length, 2)
    assert.deepEqual(
      outcome.results.map((item) => [item.index, item.ok, item.stdout]),
      [
        [0, true, '3'],
        [1, true, '30'],
      ],
      '归一化后不带行尾换行（判题比对用的就是这一份）',
    )
  })
})

test('参考解：编译失败 → 一条用例都不跑，诊断带文件与行号', { skip: SKIP }, async () => {
  await withWorkDir(async (dir) => {
    const outcome = await runReferenceJob(
      jobOf(dir, [{ path: 'main.c', content: 'int main(void) { return 1 + }\n' }], [{ index: 0, stdin: '' }]),
      dir,
    )

    assert.equal(outcome.ok, false)
    assert.equal(outcome.results.length, 0)
    assert.ok(outcome.diagnostics.length > 0, '要有结构化诊断')
    const first = outcome.diagnostics[0]
    assert.equal(first?.file, 'main.c')
    assert.equal(first?.line, 1)
    assert.equal(first?.severity, 'error')
  })
})

test('参考解：一条超时不该拖死整批，后面的继续跑', { skip: SKIP }, async () => {
  await withWorkDir(async (dir) => {
    const program = [
      '#include <stdio.h>',
      'int main(void) {',
      '    char s[16];',
      '    if (scanf("%15s", s) != 1) return 0;',
      '    if (s[0] == \'l\') { for (;;) {} }',
      '    printf("ok\\n");',
      '    return 0;',
      '}',
      '',
    ].join('\n')

    const outcome = await runReferenceJob(
      jobOf(
        dir,
        [{ path: 'main.c', content: program }],
        [
          { index: 0, stdin: 'loop\n' },
          { index: 1, stdin: 'go\n' },
        ],
        { timeoutMs: 300 },
      ),
      dir,
    )

    assert.equal(outcome.ok, true, '任务本身不失败')
    const [slow, fast] = outcome.results
    assert.equal(slow?.ok, false)
    assert.match(slow?.message ?? '', /运行超时/)
    assert.equal(fast?.ok, true)
    assert.equal(fast?.stdout, 'ok')
  })
})

test('参考解：非零退出算失败；输出为空算成功且存空串', { skip: SKIP }, async () => {
  await withWorkDir(async (dir) => {
    const program = [
      '#include <stdio.h>',
      '#include <string.h>',
      'int main(void) {',
      '    char s[16];',
      '    if (scanf("%15s", s) != 1) return 0;',
      '    if (strcmp(s, "bad") == 0) return 3;',
      '    return 0;',
      '}',
      '',
    ].join('\n')

    const outcome = await runReferenceJob(
      jobOf(
        dir,
        [{ path: 'main.c', content: program }],
        [
          { index: 0, stdin: 'bad\n' },
          { index: 1, stdin: 'good\n' },
        ],
      ),
      dir,
    )

    assert.equal(outcome.ok, true)
    const [bad, empty] = outcome.results
    assert.equal(bad?.ok, false)
    assert.equal(bad?.exitCode, 3)
    assert.match(bad?.message ?? '', /退出码 3/)
    assert.equal(empty?.ok, true)
    assert.equal(empty?.stdout, '')
  })
})
