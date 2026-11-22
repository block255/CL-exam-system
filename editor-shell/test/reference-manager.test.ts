/**
 * 主进程侧的参考解任务：进程、协议（`process.send`）、结果与进度。
 *
 * 走真实的 `reference-worker.ts`（Node 直接跑 TS），不 mock 子进程——这条测试要防的
 * 就是"协议对不上、worker 起不来"这类只在进程边界上出现的问题。
 *
 * 跑：`pnpm --filter @hust-exam/editor-shell test`
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  addQuestion,
  addSub,
  newDraft,
  updateSub,
  type PaperDraft,
} from '@hust-exam/editor-core'
import { ReferenceManager, buildReferenceJob, resolveReferencePaths } from '../src/reference-manager.ts'
import type { ReferenceProgress } from '../src/ipc.ts'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const GCC = join(REPO, 'tools', 'mingw', 'bin', 'gcc.exe')
const SKIP = existsSync(GCC) ? false : `缺少工具链 ${GCC}（先跑 scripts\\fetch_tools.ps1）`
/** 见 reference-job.test.ts：工作区里的 gcc 写不了工作区外，临时目录留在 `_cache\tmp` */
const WORK_TMP = join(REPO, '_cache', 'tmp')

async function tempDir(): Promise<string> {
  await mkdir(WORK_TMP, { recursive: true })
  return mkdtemp(join(WORK_TMP, 'editor-ref-manager-'))
}

const PROGRAM = [
  '#include <stdio.h>',
  'int main(void) {',
  '    int a, b;',
  '    if (scanf("%d %d", &a, &b) != 2) return 1;',
  '    printf("%d\\n", a + b);',
  '    return 0;',
  '}',
  '',
].join('\n')

function draftWithReference(): PaperDraft {
  let draft = newDraft({ title: '参考解测试' })
  draft = addQuestion(draft, 'part-b')
  draft = addSub(draft, 'q1', 'code')
  return updateSub(draft, 'q1-1', (sub) => {
    if (sub.spec.kind !== 'code') return sub
    const file = { path: 'main.c', content: PROGRAM, role: 'editable' as const }
    return {
      ...sub,
      spec: {
        ...sub.spec,
        entryFile: 'main.c',
        files: [file],
        cases: [{ name: '加一加', stdin: '3 4\n', visible: true }],
        reference: { files: [{ ...file }], entryFile: 'main.c' },
      },
    }
  })
}

test('路径解析：环境变量优先，打包态落在 resources 下', () => {
  const dev = resolveReferencePaths(
    { HUST_EXAM_TOOLS: 'D:\\repo\\tools', HUST_EXAM_EDITOR_RUNNER_CORE: 'D:\\repo\\packages\\runner-core' },
    'C:\\app\\resources',
  )
  assert.equal(dev.toolsRoot, 'D:\\repo\\tools')
  assert.equal(dev.languagesDir, join('D:\\repo\\packages\\runner-core', 'languages'))
  assert.equal(dev.runtimeDir, join('D:\\repo\\packages\\runner-core', 'runtime'))

  const packed = resolveReferencePaths({}, 'C:\\app\\resources')
  assert.equal(packed.toolsRoot, join('C:\\app\\resources', 'tools'))
  assert.equal(packed.languagesDir, join('C:\\app\\resources', 'runner-core', 'languages'))
  assert.equal(packed.runtimeDir, join('C:\\app\\resources', 'runner-core', 'runtime'))
})

test('参考解任务：起 worker、收结果与进度、清临时目录', { skip: SKIP }, async () => {
  const dir = await tempDir()
  const progress: ReferenceProgress[] = []
  const manager = new ReferenceManager({
    dataRoot: dir,
    resourcesPath: join(dir, 'resources'),
    execPath: process.execPath,
    workerPath: join(REPO, 'editor-shell', 'src', 'reference-worker.ts'),
    env: {
      ...process.env,
      HUST_EXAM_TOOLS: join(REPO, 'tools'),
      HUST_EXAM_EDITOR_RUNNER_CORE: join(REPO, 'packages', 'runner-core'),
    },
    emit: (event) => progress.push(event),
  })

  try {
    const result = await manager.run({ draft: draftWithReference(), subId: 'q1-1' })
    assert.equal(result.status, 'generated', result.status === 'failed' ? result.message : result.status)
    if (result.status !== 'generated') return

    assert.equal(result.results.length, 1)
    assert.equal(result.results[0]?.ok, true, result.results[0]?.message ?? '参考解没跑通过')
    assert.equal(result.results[0]?.stdout, '7')

    assert.ok(progress.some((item) => item.phase === 'compiling'), '要报编译开始')
    assert.ok(
      progress.some((item) => item.phase === 'case' && item.ok && item.done === 1 && item.total === 1),
      '要报逐条进度',
    )
    // 任务结束后临时工作区要清干净（父目录可以留着，里面不该有 job-*）
    const leftovers = await readdir(join(dir, 'reference')).catch(() => [] as string[])
    assert.deepEqual(leftovers, [], 'job 目录应被删掉')
  } finally {
    manager.dispose()
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

/** 题目入口 main.c、参考解入口 solution.c —— 两个名字不一样（2026-11-22 真机踩过的坑） */
function draftWithOtherReferenceEntry(): PaperDraft {
  let draft = newDraft({ title: '入口不同' })
  draft = addQuestion(draft, 'part-b')
  draft = addSub(draft, 'q1', 'code')
  return updateSub(draft, 'q1-1', (sub) => {
    if (sub.spec.kind !== 'code') return sub
    return {
      ...sub,
      spec: {
        ...sub.spec,
        entryFile: 'main.c',
        files: [{ path: 'main.c', content: 'int main(void) { return 0; }\n', role: 'readonly' }],
        cases: [{ name: '加一加', stdin: '3 4\n', visible: true }],
        reference: {
          entryFile: 'solution.c',
          files: [{ path: 'solution.c', content: PROGRAM, role: 'editable' }],
        },
      },
    }
  })
}

test('参考解任务：编译的是**参考解自己的入口**，不是题目主文件', () => {
  const built = buildReferenceJob(
    { draft: draftWithOtherReferenceEntry(), subId: 'q1-1' },
    { toolsRoot: 'T', languagesDir: 'L', runtimeDir: 'R', installRoot: 'I' },
    'W',
  )
  assert.ok('job' in built, 'error' in built ? built.error : '构建失败')
  if (!('job' in built)) return
  assert.equal(built.job.entryFile, 'solution.c')
  assert.equal(built.job.timeoutMs, 10_000, '没填判题时限时按 10 秒（2026-11-22 从 1 秒改的）')
  assert.deepEqual(
    built.job.files.map((file) => file.path),
    ['solution.c'],
  )
})

test('参考解任务：入口不同也能真编译跑通（真 MinGW）', { skip: SKIP }, async () => {
  const dir = await tempDir()
  const manager = new ReferenceManager({
    dataRoot: dir,
    resourcesPath: join(dir, 'resources'),
    execPath: process.execPath,
    workerPath: join(REPO, 'editor-shell', 'src', 'reference-worker.ts'),
    env: {
      ...process.env,
      HUST_EXAM_TOOLS: join(REPO, 'tools'),
      HUST_EXAM_EDITOR_RUNNER_CORE: join(REPO, 'packages', 'runner-core'),
    },
    emit: () => undefined,
  })

  try {
    const result = await manager.run({ draft: draftWithOtherReferenceEntry(), subId: 'q1-1' })
    assert.equal(result.status, 'generated', result.status === 'failed' ? result.message : result.status)
    if (result.status !== 'generated') return
    assert.equal(result.results[0]?.ok, true, result.results[0]?.message ?? '参考解没跑通')
    assert.equal(result.results[0]?.stdout, '7')
  } finally {
    manager.dispose()
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('参考解任务：没有参考解时直接拒绝，不起进程', async () => {  const dir = await tempDir()
  const manager = new ReferenceManager({
    dataRoot: dir,
    resourcesPath: join(dir, 'resources'),
    execPath: process.execPath,
    workerPath: join(REPO, 'editor-shell', 'src', 'reference-worker.ts'),
    emit: () => undefined,
  })

  try {
    const draft = newDraft({ title: '没参考解' })
    const withoutSub = await manager.run({ draft, subId: 'q1-1' })
    assert.equal(withoutSub.status, 'failed')

    let withSub = addQuestion(draft, 'part-b')
    withSub = addSub(withSub, 'q1', 'code')
    const noReference = await manager.run({ draft: withSub, subId: 'q1-1' })
    assert.equal(noReference.status, 'failed')
    if (noReference.status === 'failed') assert.match(noReference.message, /参考解/)
  } finally {
    manager.dispose()
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})
