/**
 * 沙箱守卫：学生程序能碰什么、不能碰什么（规格 `notes/design/共享/沙箱.md`）。
 *
 * 这些测试**真的起容器**，所以它们把 `runner-host.exe` 拷到系统临时目录再跑 ——
 * 仓库里的 exe 带 AppContainer capability 标记，从它起不了容器（规格 §7.1）。
 *
 * 前置：`runner-host.exe` 与 gcc 都编译好（`runner-host\build.ps1` + `fetch_tools.ps1`）。
 * 缺了就是**失败**，不是跳过 —— 跳过等于这条边界没人看。
 *
 * 最后一条是"改前红"的对照：同一个程序在**不隔离**时必须三条全通。
 */
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { startProcess, type SandboxSpec } from '@hust-exam/runner-core'

const REPO = resolve(import.meta.dirname, '..', '..')
const HOST_SRC = join(REPO, '_cache', 'runner-host', 'runner-host.exe')
const GCC = join(REPO, 'tools', 'mingw', 'bin', 'gcc.exe')
/** 编译产物落在工作区内：带标记的 gcc 写不了工作区外 */
const BUILD_DIR = join(REPO, '_cache', 'sandbox-test')

let root = '' // 区外的临时根
let host = '' // 拷到区外的 runner-host.exe
let work = '' // 容器可以读写的目录
let escapePath = '' // 容器外的一个路径（写它必须被拒）
let probe = '' // 探针 exe
let sandbox: SandboxSpec | undefined
let homeSecret = '' // %USERPROFILE%\probe-secret.txt

before(() => {
  if (!existsSync(HOST_SRC)) {
    throw new Error(`缺少容器宿主 ${HOST_SRC}\n先跑：powershell -ExecutionPolicy Bypass -File runner-host\\build.ps1`)
  }
  if (!existsSync(GCC)) {
    throw new Error(`缺少编译器 ${GCC}\n先跑：powershell -ExecutionPolicy Bypass -File scripts\\fetch_tools.ps1`)
  }

  root = mkdtempSync(join(tmpdir(), 'hust-sandbox-'))
  host = join(root, 'runner-host.exe')
  copyFileSync(HOST_SRC, host)

  work = join(root, 'work')
  mkdirSync(work, { recursive: true })
  escapePath = join(root, 'escape.txt')

  const sid = String(execFileSync(host, ['--print-sid', '--create'], { encoding: 'utf8' })).trim()
  assert.match(sid, /^S-1-15-2-/, `容器宿主没给出合法的身份：${sid}`)

  const granted = spawnSync('icacls', [work, '/grant', `*${sid}:(OI)(CI)F`, '/T', '/C'], {
    windowsHide: true,
    encoding: 'utf8',
  })
  assert.equal(granted.status, 0, `给工作目录授权失败：${granted.stderr}`)

  homeSecret = join(process.env.USERPROFILE ?? root, 'probe-secret.txt')
  writeFileSync(homeSecret, 'secret\n', 'utf8')

  mkdirSync(BUILD_DIR, { recursive: true })
  const source = join(BUILD_DIR, 'probe.c')
  writeFileSync(source, probeSource(escapePath), 'utf8')
  const tmpBuild = join(BUILD_DIR, 'tmp')
  mkdirSync(tmpBuild, { recursive: true })
  const built = join(BUILD_DIR, 'probe.exe')
  const gcc = spawnSync(GCC, ['-std=c11', '-O0', '-o', built, source], {
    env: { ...process.env, TMP: tmpBuild, TEMP: tmpBuild },
    windowsHide: true,
    encoding: 'utf8',
  })
  if (gcc.status !== 0) throw new Error(`编译探针失败：${gcc.stderr}`)
  probe = join(work, 'probe.exe')
  copyFileSync(built, probe)

  sandbox = { host, maxProcs: 4 }
})

after(() => {
  if (root !== '') rmSync(root, { recursive: true, force: true })
  rmSync(BUILD_DIR, { recursive: true, force: true })
  if (homeSecret !== '') rmSync(homeSecret, { force: true })
})

/** 探针源码：读用户目录、写容器外、写工作目录，各打印一行结论 */
function probeSource(escape: string): string {
  const escaped = escape.replace(/\\/g, '\\\\')
  return `#include <stdio.h>
#include <stdlib.h>

int main(void) {
  char path[512];
  const char *home = getenv("USERPROFILE");
  snprintf(path, sizeof path, "%s\\\\probe-secret.txt", home != NULL ? home : "");
  FILE *f = fopen(path, "r");
  printf("read-home %s\\n", f != NULL ? "OK" : "DENIED");
  if (f != NULL) fclose(f);

  f = fopen("${escaped}", "w");
  printf("write-outside %s\\n", f != NULL ? "OK" : "DENIED");
  if (f != NULL) fclose(f);

  f = fopen("inside.txt", "w");
  printf("write-inside %s\\n", f != NULL ? "OK" : "DENIED");
  if (f != NULL) fclose(f);

  /* 相对路径逃逸：cwd 是 work，..\\ 就出了工作目录 */
  f = fopen("..\\\\escape-relative.txt", "w");
  printf("write-parent %s\\n", f != NULL ? "OK" : "DENIED");
  if (f != NULL) fclose(f);
  return 0;
}
`
}

function run(withSandbox: SandboxSpec | undefined): Promise<{ out: string; code: number | null }> {
  return new Promise((resolvePromise) => {
    let out = ''
    startProcess(
      {
        command: [probe],
        cwd: work,
        timeoutMs: 30000,
        sandbox: withSandbox,
      },
      {
        onStdout: (data) => {
          out += data
        },
        onStderr: () => {},
        onExit: (result) => {
          resolvePromise({ out, code: result.exitCode })
        },
      },
    )
  })
}

test('容器内：读用户目录被拒', async () => {
  const { out, code } = await run(sandbox)
  assert.equal(code, 0, `程序没正常退出：${out}`)
  assert.match(out, /read-home DENIED/)
})

test('容器内：写容器外被拒', async () => {
  const { out } = await run(sandbox)
  assert.match(out, /write-outside DENIED/)
  assert.equal(existsSync(escapePath), false, '容器外的文件竟然被创建了')
})

test('容器内：写自己的目录正常', async () => {
  const { out } = await run(sandbox)
  assert.match(out, /write-inside OK/)
  assert.equal(existsSync(join(work, 'inside.txt')), true, '工作目录里没写出文件')
})

test('容器内：相对路径逃逸（..\\）也挡得住', async () => {
  const { out } = await run(sandbox)
  assert.match(out, /write-parent DENIED/)
  assert.equal(existsSync(join(root, 'escape-relative.txt')), false, '容器外的文件竟然被创建了')
})

test('不隔离时同一个程序四条全通（改前红的对照）', async () => {
  const { out } = await run(undefined)
  assert.match(out, /read-home OK/, '不隔离却读不到用户目录，测试环境有问题')
  assert.match(out, /write-outside OK/, '不隔离却写不了容器外，测试环境有问题')
  assert.match(out, /write-inside OK/)
  assert.match(out, /write-parent OK/)
  assert.equal(existsSync(escapePath), true, '不隔离时应该真的写出去了')
})
