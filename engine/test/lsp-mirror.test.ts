/**
 * 镜像工作区：`compile_flags.txt` 的口径 + 铺盘 + 清场。
 *
 * 这一层的判据不是"文件写了"，而是**口径与编译命令一致**：
 * 少一条 `-Wno-error=implicit-function-declaration`，语言服务就会在"gcc 能编过"的
 * 代码上飘红，学生改了反而多此一举。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  configureRunnerCore,
  getPack,
  loadBuiltinPacks,
  type QuestionPaths,
} from '@hust-exam/runner-core'
import { compileFlags, disposeMirror, prepareMirror } from '../src/lsp/mirror.ts'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
configureRunnerCore({ toolsRoot: join(REPO, 'tools'), dataRoot: join(REPO, '_cache', 'test-lsp'), installRoot: REPO })
loadBuiltinPacks()

async function tempPaths(): Promise<QuestionPaths> {
  await mkdir(join(REPO, '_cache'), { recursive: true })
  const dir = await mkdtemp(join(REPO, '_cache', 'lsp-mirror-'))
  return {
    sessionDir: dir,
    workspaceDir: join(dir, 'workspace'),
    buildDir: join(dir, 'build'),
    lspDir: join(dir, 'lsp'),
  }
}

test('三份内置包都有 lsp 段，且 C/C++ 声明了参数文件名', () => {
  for (const id of ['c', 'cpp', 'python']) {
    const pack = getPack(id)
    assert.ok(pack !== undefined, `${id} 包要能加载`)
    assert.ok(pack.lsp !== undefined, `${id} 包要有 lsp 段`)
  }
  assert.equal(getPack('c')?.lsp?.flagsFile, 'compile_flags.txt')
  assert.equal(getPack('python')?.lsp?.runtime, 'node')
})

test('参数文件的口径与编译命令一致：-fcommon 与两条 -Wno-error 都得在', () => {
  const pack = getPack('c')!
  const flags = compileFlags(pack, 'C:\\mirror', 'C:\\mirror\\stdio-unbuffered.h')
  assert.ok(flags.includes('-std=c11'))
  assert.ok(flags.includes('-Wall'))
  assert.ok(flags.includes('-O0'))
  assert.ok(flags.includes('-fcommon'))
  assert.ok(flags.includes('-Wno-error=implicit-function-declaration'))
  assert.ok(flags.includes('-Wno-error=int-conversion'))
  assert.ok(flags.includes('-IC:\\mirror'), '要能把同题的 util.h 解析出来')
  assert.ok(flags.includes('-include') && flags.includes('C:\\mirror\\stdio-unbuffered.h'), 'prelude 必须一起注入')
})

test('参数文件里不许出现占位符、编译器本体和终端配色参数', () => {
  const flags = compileFlags(getPack('c')!, 'C:\\mirror')
  for (const flag of flags) {
    assert.ok(!flag.includes('{'), `不该有占位符：${flag}`)
    assert.ok(!flag.endsWith('gcc.exe'), `不该带编译器本体：${flag}`)
  }
  assert.ok(!flags.includes('-fdiagnostics-color=never'))
})

test('铺镜像：学生文件 + prelude + compile_flags.txt 都在，且 -I 指向镜像自己', async () => {
  const paths = await tempPaths()
  const result = await prepareMirror(getPack('c')!, paths, [
    { path: 'main.c', content: 'int main(void) { return 0; }\n' },
    { path: 'sub/util.h', content: 'int add(int a, int b);\n' },
  ])
  assert.equal(result.flagsFile, 'compile_flags.txt')
  assert.equal(await readFile(join(paths.lspDir, 'main.c'), 'utf8'), 'int main(void) { return 0; }\n')
  assert.ok(existsSync(join(paths.lspDir, 'sub', 'util.h')))
  assert.ok(existsSync(join(paths.lspDir, 'stdio-unbuffered.h')), 'prelude 要复制进镜像，不能指到 build/')

  const flags = (await readFile(join(paths.lspDir, 'compile_flags.txt'), 'utf8')).split('\n').filter(Boolean)
  assert.ok(flags.includes(`-I${resolve(paths.lspDir)}`))
  assert.ok(flags.includes(resolve(join(paths.lspDir, 'stdio-unbuffered.h'))))

  await disposeMirror(paths)
})

test('铺镜像：解释型语言不写参数文件，只给 pyright 一个 basic 档', async () => {
  const paths = await tempPaths()
  const result = await prepareMirror(getPack('python')!, paths, [{ path: 'main.py', content: 'print(1)\n' }])
  assert.equal(result.flagsFile, undefined)
  assert.ok(!existsSync(join(paths.lspDir, 'compile_flags.txt')))
  const config = JSON.parse(await readFile(join(paths.lspDir, 'pyrightconfig.json'), 'utf8')) as { typeCheckingMode?: string }
  assert.equal(config.typeCheckingMode, 'basic')
  await disposeMirror(paths)
})

test('再铺一次：旧文件要清干净（上一题的残留不能留着）', async () => {
  const paths = await tempPaths()
  await prepareMirror(getPack('c')!, paths, [{ path: 'old.c', content: 'int a;' }])
  await prepareMirror(getPack('c')!, paths, [{ path: 'new.c', content: 'int b;' }])
  assert.equal(existsSync(join(paths.lspDir, 'old.c')), false)
  assert.ok(existsSync(join(paths.lspDir, 'new.c')))
  await disposeMirror(paths)
})

test('清场：整个镜像目录消失（交卷清场也会删，这里管中途切题）', async () => {
  const paths = await tempPaths()
  await prepareMirror(getPack('c')!, paths, [{ path: 'main.c', content: '' }])
  await disposeMirror(paths)
  await assert.rejects(stat(paths.lspDir))
  await rm(paths.sessionDir, { recursive: true, force: true })
})
