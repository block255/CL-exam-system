/**
 * 真 clangd 冒烟：悬停、诊断、以及**口径一致**（我们 -Wno-error 保住的写法不能飘红）。
 *
 * 这三条是整条链路上唯一"只有真服务才知道"的部分：
 * clangd 认不认我们的 flags、要不要额外 --query-driver、prelude 会不会制造假错误。
 * 没有 tools/clangd 时整份跳过（不装工具链的机器上也该能跑其它测试）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { LspDiagnosticItem, SourceFile } from '@hust-exam/shared'
import { configureRunnerCore, getPack, loadBuiltinPacks, type QuestionPaths } from '@hust-exam/runner-core'
import { startLspSession, type LspSession } from '../src/lsp/server.ts'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const CLANGD = join(REPO, 'tools', 'clangd', 'bin', 'clangd.exe')

configureRunnerCore({ toolsRoot: join(REPO, 'tools'), dataRoot: join(REPO, '_cache', 'test-lsp'), installRoot: REPO })
loadBuiltinPacks()

const skip = !existsSync(CLANGD) ? '没有 tools/clangd（先跑 scripts/fetch_tools.ps1）' : false

async function tempPaths(): Promise<QuestionPaths> {
  await mkdir(join(REPO, '_cache'), { recursive: true })
  const dir = await mkdtemp(join(REPO, '_cache', 'lsp-clangd-'))
  return {
    sessionDir: dir,
    workspaceDir: join(dir, 'workspace'),
    buildDir: join(dir, 'build'),
    lspDir: join(dir, 'lsp'),
  }
}

interface Run {
  diagnostics: Map<string, LspDiagnosticItem[]>
  failures: string[]
}

/** 起一个会话跑一段，再收干净 */
async function withSession(
  files: SourceFile[],
  run: (session: LspSession, state: Run) => Promise<void>,
): Promise<void> {
  const paths = await tempPaths()
  const state: Run = { diagnostics: new Map(), failures: [] }
  const started = await startLspSession({
    pack: getPack('c')!,
    paths,
    files,
    activePath: files[0].path,
    hooks: {
      onDiagnostics: (path, list) => state.diagnostics.set(path, list),
      onFailed: (reason) => state.failures.push(reason),
    },
  })
  try {
    assert.equal(started.ok, true, started.ok ? '' : started.reason)
    if (!started.ok) return
    await run(started.session, state)
  } finally {
    if (started.ok) await started.session.stop()
    await rm(paths.sessionDir, { recursive: true, force: true })
  }
}

async function waitFor(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const startedAt = Date.now()
  while (!check()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('等待语言服务的结果超时')
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 100))
  }
}

test('真 clangd：悬停 printf 能拿到原型（说明 flags 与内置头都对）', { skip }, async () => {
  const source: SourceFile = {
    path: 'main.c',
    content: '#include <stdio.h>\n\nint main(void) {\n    printf("hi\\n");\n    return 0;\n}\n',
  }
  await withSession([source], async (session) => {
    const hover = await session.hover('main.c', { line: 4, column: 6 })
    assert.ok(hover !== undefined, '悬停不该为空')
    assert.match(hover.contents, /printf/)
  })
})

test('真 clangd：真错误当场出诊断，且路径换算成工作区相对路径', { skip }, async () => {
  const source: SourceFile = { path: 'main.c', content: 'int main(void) {\n    int x = ;\n    return x;\n}\n' }
  await withSession([source], async (session, state) => {
    await waitFor(() => (state.diagnostics.get('main.c') ?? []).some((item) => item.severity === 'error'))
    const errors = (state.diagnostics.get('main.c') ?? []).filter((item) => item.severity === 'error')
    assert.ok(errors.length > 0)
    assert.equal(errors[0].range.start.line >= 1, true, '行号必须是 1 起')
  })
})

test('口径一致：-Wno-error 保住的写法不能报成 error（否则学生改了反而多此一举）', { skip }, async () => {
  // char *p = 1; 在 GCC 14 是 -Wint-conversion **错误**，语言包里用 -Wno-error 降成警告
  const source: SourceFile = { path: 'main.c', content: 'int main(void) {\n    char *p = 1;\n    return 0;\n}\n' }
  await withSession([source], async (session, state) => {
    // 等第一次诊断到达（可能是空数组，也可能只有 warning）
    await waitFor(() => state.diagnostics.has('main.c'))
    const list = state.diagnostics.get('main.c') ?? []
    assert.equal(
      list.filter((item) => item.severity === 'error').length,
      0,
      `不该有 error：${JSON.stringify(list.map((item) => `${item.severity}:${item.message}`))}`,
    )
  })
})
