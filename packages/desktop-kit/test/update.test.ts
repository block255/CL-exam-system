/**
 * 检查更新 / 下载 / 清理的守卫测试。
 *
 * 这里只测**纯逻辑**（不碰 Electron）：版本比较、清单解析与超时、sha256 校验、清理边界。
 * 四个壳的 IPC 接线在各自的 `update-service.ts`，靠手点验收。
 */
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import {
  checkForUpdate,
  cleanupDownloads,
  compareVersions,
  downloadInstaller,
  fetchManifest,
  installerFileName,
  parseVersion,
  pickUpdatesDir,
  readReady,
  clearReady,
  writeReady,
  UPDATE_BASE,
} from '../src/update.ts'

const sha256Of = (text: string): string => createHash('sha256').update(text).digest('hex')

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'hust-update-'))
}

function manifestResponse(over: Partial<Record<string, unknown>> = {}): typeof fetch {
  const body = {
    product: 'grader',
    version: '0.2.0',
    url: 'https://example.invalid/CL-Exam-System-Grader-Setup-0.2.0.exe',
    sha256: 'a'.repeat(64),
    notes: '修了什么',
    publishedAt: '2026-11-25T10:00:00+08:00',
    ...over,
  }
  return (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch
}

// ── 版本比较 ────────────────────────────────────────────────
test('compareVersions：三段数字逐段比，0.10.0 > 0.9.0', () => {
  assert.equal(compareVersions('0.2.0', '0.1.0'), 1)
  assert.equal(compareVersions('0.1.0', '0.2.0'), -1)
  assert.equal(compareVersions('0.1.0', '0.1.0'), 0)
  assert.equal(compareVersions('0.10.0', '0.9.0'), 1)
  assert.equal(compareVersions('1.0.0', '0.99.99'), 1)
})

test('parseVersion：只认三段纯数字，不认 v 前缀与预发布', () => {
  assert.deepEqual(parseVersion('0.2.0'), [0, 2, 0])
  assert.equal(parseVersion('v0.2.0'), null)
  assert.equal(parseVersion('0.2'), null)
  assert.equal(parseVersion('0.2.0-beta'), null)
  assert.equal(parseVersion(''), null)
})

test('compareVersions：非法版本直接抛错（不静默当 0）', () => {
  assert.throws(() => compareVersions('0.2', '0.1.0'))
  assert.throws(() => compareVersions('0.1.0', 'x.y.z'))
})

// ── 清单请求 ────────────────────────────────────────────────
test('fetchManifest：正常清单能解析出六个字段', async () => {
  const got = await fetchManifest({ product: 'grader', fetchImpl: manifestResponse() })
  assert.equal(got.ok, true)
  if (got.ok) {
    assert.equal(got.manifest.product, 'grader')
    assert.equal(got.manifest.version, '0.2.0')
    assert.equal(got.manifest.notes, '修了什么')
    assert.match(got.manifest.url, /Setup-0\.2\.0\.exe$/)
  }
})

test('fetchManifest：超过 5 秒算超时（不重试）', async () => {
  const hanging = ((_url: string, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
    })) as unknown as typeof fetch
  const got = await fetchManifest({ product: 'grader', timeoutMs: 20, fetchImpl: hanging })
  assert.equal(got.ok, false)
  if (!got.ok) assert.equal(got.reason, 'timeout')
})

test('fetchManifest：JSON 坏 / 字段缺 / 产品名不对，各有明确原因', async () => {
  const badJson = (async () => new Response('not json', { status: 200 })) as unknown as typeof fetch
  assert.deepEqual(await fetchManifest({ product: 'grader', fetchImpl: badJson }), { ok: false, reason: 'bad-json' })

  const missing = (async () =>
    new Response(JSON.stringify({ product: 'grader', version: '0.2.0' }), { status: 200 })) as unknown as typeof fetch
  assert.deepEqual(await fetchManifest({ product: 'grader', fetchImpl: missing }), { ok: false, reason: 'bad-manifest' })

  const wrong = manifestResponse({ product: 'client' })
  assert.deepEqual(await fetchManifest({ product: 'grader', fetchImpl: wrong }), { ok: false, reason: 'wrong-product' })
})

test('fetchManifest：HTTP 非 200 算网络失败', async () => {
  const notFound = (async () => new Response('not found', { status: 404 })) as unknown as typeof fetch
  assert.deepEqual(await fetchManifest({ product: 'grader', fetchImpl: notFound }), { ok: false, reason: 'network' })
})

// ── 检查结果 ────────────────────────────────────────────────
test('checkForUpdate：严格大于才提示；相同与更旧都是 latest', async () => {
  const newer = await checkForUpdate({ product: 'grader', currentVersion: '0.1.0', fetchImpl: manifestResponse() })
  assert.equal(newer.kind, 'available')

  const same = await checkForUpdate({
    product: 'grader',
    currentVersion: '0.2.0',
    fetchImpl: manifestResponse(),
  })
  assert.deepEqual(same, { kind: 'latest', current: '0.2.0' })

  const older = await checkForUpdate({
    product: 'grader',
    currentVersion: '0.3.0',
    fetchImpl: manifestResponse(),
  })
  assert.deepEqual(older, { kind: 'latest', current: '0.3.0' })
})

test('checkForUpdate：请求失败原样带出原因（界面据此写那句人话）', async () => {
  const got = await checkForUpdate({
    product: 'grader',
    currentVersion: '0.1.0',
    timeoutMs: 20,
    fetchImpl: ((_u: string, init?: RequestInit) =>
      new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('x'))))) as unknown as typeof fetch,
  })
  assert.equal(got.kind, 'error')
  if (got.kind === 'error') assert.equal(got.reason, 'timeout')
})

// ── 文件名与目录 ────────────────────────────────────────────
test('installerFileName：四个产品的安装包名固定', () => {
  assert.equal(installerFileName('client', '0.2.0'), 'CL-Exam-System-Client-Setup-0.2.0.exe')
  assert.equal(installerFileName('admin', '0.2.0'), 'CL-Exam-System-Server-Setup-0.2.0.exe')
  assert.equal(installerFileName('editor', '0.2.0'), 'CL-Exam-System-Editor-Setup-0.2.0.exe')
  assert.equal(installerFileName('grader', '0.2.0'), 'CL-Exam-System-Grader-Setup-0.2.0.exe')
})

test('pickUpdatesDir：安装目录不可写就落到数据目录', () => {
  assert.equal(pickUpdatesDir('D:\\app', 'C:\\data', () => true), join('D:\\app', 'updates'))
  assert.equal(pickUpdatesDir('D:\\app', 'C:\\data', () => false), join('C:\\data', 'updates'))
})

// ── 下载 ────────────────────────────────────────────────────
test('downloadInstaller：校验通过才算完成（.part 改名）', async () => {
  const dir = await tempDir()
  const body = 'setup-bytes'
  const seen: number[] = []
  const got = await downloadInstaller({
    url: 'https://example.invalid/x.exe',
    dir,
    fileName: 'CL-Exam-System-Grader-Setup-0.2.0.exe',
    sha256: sha256Of(body),
    fetchImpl: (async () => new Response(body, { status: 200 })) as unknown as typeof fetch,
    onProgress: (done) => seen.push(done),
  })
  assert.equal(got.ok, true)
  assert.deepEqual(await readdir(dir), ['CL-Exam-System-Grader-Setup-0.2.0.exe'])
  assert.ok(seen.at(-1)! > 0)
  await rm(dir, { recursive: true, force: true })
})

test('downloadInstaller：sha256 不符要删掉本次文件并报错', async () => {
  const dir = await tempDir()
  const got = await downloadInstaller({
    url: 'https://example.invalid/x.exe',
    dir,
    fileName: 'CL-Exam-System-Grader-Setup-0.2.0.exe',
    sha256: 'b'.repeat(64),
    fetchImpl: (async () => new Response('setup-bytes', { status: 200 })) as unknown as typeof fetch,
  })
  assert.equal(got.ok, false)
  if (!got.ok) assert.equal(got.reason, 'sha-mismatch')
  assert.deepEqual(await readdir(dir), [])
  await rm(dir, { recursive: true, force: true })
})

test('downloadInstaller：已取消的信号进来，一个字节都不写', async () => {
  const dir = await tempDir()
  const controller = new AbortController()
  controller.abort()
  const got = await downloadInstaller({
    url: 'https://example.invalid/x.exe',
    dir,
    fileName: 'CL-Exam-System-Grader-Setup-0.2.0.exe',
    sha256: 'a'.repeat(64),
    signal: controller.signal,
    fetchImpl: (async () => new Response('setup-bytes', { status: 200 })) as unknown as typeof fetch,
  })
  assert.equal(got.ok, false)
  if (!got.ok) assert.equal(got.reason, 'cancelled')
  assert.deepEqual(await readdir(dir), [])
  await rm(dir, { recursive: true, force: true })
})

// ── ready.json ─────────────────────────────────────────────
test('ready.json：写进去能读出来，清掉就没了', async () => {
  const dir = await tempDir()
  const info = {
    product: 'grader',
    version: '0.2.0',
    path: join(dir, 'CL-Exam-System-Grader-Setup-0.2.0.exe'),
    sha256: 'a'.repeat(64),
    downloadedAt: '2026-11-25T10:00:00+08:00',
  }
  await writeReady(dir, info)
  assert.deepEqual(await readReady(dir), info)
  await clearReady(dir)
  assert.equal(await readReady(dir), null)
  await rm(dir, { recursive: true, force: true })
})

// ── 清理 ────────────────────────────────────────────────────
test('cleanupDownloads：删 ≤ 当前版本的安装包，保留更新版本与无关文件', async () => {
  const dir = await tempDir()
  const mk = (v: string): string => join(dir, `CL-Exam-System-Grader-Setup-${v}.exe`)
  await writeFile(mk('0.1.0'), 'a')
  await writeFile(mk('0.2.0'), 'b')
  await writeFile(mk('0.3.0'), 'c')
  await writeFile(join(dir, 'CL-Exam-System-Client-Setup-0.1.0.exe'), 'd')
  await writeFile(join(dir, 'readme.txt'), 'e')

  const got = await cleanupDownloads(dir, { product: 'grader', currentVersion: '0.2.0' })
  assert.deepEqual(got.removed.sort(), ['CL-Exam-System-Grader-Setup-0.1.0.exe', 'CL-Exam-System-Grader-Setup-0.2.0.exe'])
  assert.deepEqual((await readdir(dir)).sort(), [
    'CL-Exam-System-Client-Setup-0.1.0.exe',
    'CL-Exam-System-Grader-Setup-0.3.0.exe',
    'readme.txt',
  ])
  await rm(dir, { recursive: true, force: true })
})

test('cleanupDownloads：更高版本的 ready.json 是"待安装"，不能清', async () => {
  const dir = await tempDir()
  await writeReady(dir, {
    product: 'grader',
    version: '0.3.0',
    path: join(dir, 'CL-Exam-System-Grader-Setup-0.3.0.exe'),
    sha256: 'a'.repeat(64),
    downloadedAt: '2026-11-25T10:00:00+08:00',
  })
  const got = await cleanupDownloads(dir, { product: 'grader', currentVersion: '0.2.0' })
  assert.equal(got.readyCleared, false)
  assert.equal((await readReady(dir))?.version, '0.3.0')
  await rm(dir, { recursive: true, force: true })
})

test('cleanupDownloads：ready.json 的版本 ≤ 当前版本（已装上或更旧）就清掉它', async () => {
  const dir = await tempDir()
  await writeReady(dir, {
    product: 'grader',
    version: '0.2.0',
    path: join(dir, 'CL-Exam-System-Grader-Setup-0.2.0.exe'),
    sha256: 'a'.repeat(64),
    downloadedAt: '2026-11-25T10:00:00+08:00',
  })
  const got = await cleanupDownloads(dir, { product: 'grader', currentVersion: '0.2.0' })
  assert.equal(got.readyCleared, true)
  assert.equal(await readReady(dir), null)
  await rm(dir, { recursive: true, force: true })
})

test('cleanupDownloads：目录不存在不抛错', async () => {
  const got = await cleanupDownloads(join(tmpdir(), 'hust-update-not-exist-' + Date.now()), { product: 'grader', currentVersion: '0.2.0' })
  assert.deepEqual(got, { removed: [], readyCleared: false })
})
test('cleanupDownloads(strict)：下载成功后只删更旧的，别把刚下到的删掉', async () => {
  const dir = await tempDir()
  for (const v of ['0.1.0', '0.2.1', '0.2.2']) await writeFile(join(dir, `CL-Exam-System-Grader-Setup-${v}.exe`), 'x')
  const got = await cleanupDownloads(dir, { product: 'grader', currentVersion: '0.2.2', strict: true })
  assert.deepEqual(got.removed.sort(), [
    'CL-Exam-System-Grader-Setup-0.1.0.exe',
    'CL-Exam-System-Grader-Setup-0.2.1.exe',
  ])
  assert.deepEqual(await readdir(dir), ['CL-Exam-System-Grader-Setup-0.2.2.exe'])
  await rm(dir, { recursive: true, force: true })
})