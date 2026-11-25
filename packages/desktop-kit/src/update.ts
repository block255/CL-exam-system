/**
 * 检查更新 / 下载 / 清理 —— **纯逻辑**，不碰 Electron。
 *
 * 四个壳（客户端 / 管理端 / 编辑器 / 判题器）共用这一份；壳那边只做三件事：
 * 把安装目录与数据目录传进来、把进度转成 IPC 事件、把结果交给渲染进程画对话框。
 *
 * 规矩（`发布与更新.md` §3/§4）：
 * - **只在人点「检查更新」时联网**；超时 5 秒，失败不自动重试；
 * - 版本严格大于才提示；
 * - 下载先写 `.part`，sha256 对得上才改名；不自动运行安装器；
 * - 清理只针对**下载物**（setup 覆盖同一目录，不存在新旧版本并存）。
 */
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** 清单基址：**改这里就是改全部**（不给使用者配置项）。 */
export const UPDATE_BASE = 'https://raw.githubusercontent.com/block255/CL-exam-system-release/main/'

/** 请求超时（`发布与更新.md` §3：5 秒）。 */
export const UPDATE_TIMEOUT_MS = 5000

export type ProductId = 'client' | 'admin' | 'editor' | 'grader'

/** 清单里的产品名 → 安装包里的英文名（服务端对外叫 Server，内部代号 admin）。 */
const PACKAGE_NAME: Record<ProductId, string> = {
  client: 'Client',
  admin: 'Server',
  editor: 'Editor',
  grader: 'Grader',
}

export interface UpdateManifest {
  product: string
  version: string
  url: string
  sha256: string
  notes?: string
  publishedAt?: string
}

export type CheckError = 'timeout' | 'network' | 'bad-json' | 'bad-manifest' | 'wrong-product'

export type CheckResult =
  | { kind: 'latest'; current: string }
  | { kind: 'available'; current: string; manifest: UpdateManifest }
  | { kind: 'error'; reason: CheckError }

export interface ReadyInfo {
  product: string
  version: string
  path: string
  sha256: string
  downloadedAt: string
}

export type DownloadFailure = 'cancelled' | 'network' | 'sha-mismatch' | 'write'

export type DownloadResult =
  | { ok: true; path: string; bytes: number }
  | { ok: false; reason: DownloadFailure; message?: string }

/** 三段数字；不是这个形状就是 null（不猜、不"宽容解析"）。 */
export function parseVersion(text: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text.trim())
  if (match === null) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/** -1 / 0 / 1；任何一个不是三段数字就抛错（调用方给的是自己写的版本号，不该脏）。 */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (left === null) throw new Error(`版本号不合法：${a}`)
  if (right === null) throw new Error(`版本号不合法：${b}`)
  for (let i = 0; i < 3; i++) {
    if (left[i]! > right[i]!) return 1
    if (left[i]! < right[i]!) return -1
  }
  return 0
}

export function installerFileName(product: ProductId, version: string): string {
  return `CL-Exam-System-${PACKAGE_NAME[product]}-Setup-${version}.exe`
}

export function updatesUrl(product: ProductId, base: string = UPDATE_BASE): string {
  return `${base.endsWith('/') ? base : `${base}/`}${product}.json`
}

/** 安装目录能写就用它下面的 `updates\`，否则落到程序数据目录。 */
export function pickUpdatesDir(installDir: string, fallbackDataDir: string, isWritable: (dir: string) => boolean): string {
  return join(isWritable(installDir) ? installDir : fallbackDataDir, 'updates')
}

function isManifest(value: unknown): value is UpdateManifest {
  if (value === null || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return (
    typeof item['product'] === 'string' &&
    typeof item['version'] === 'string' &&
    parseVersion(item['version']) !== null &&
    typeof item['url'] === 'string' &&
    /^https?:\/\//.test(item['url']) &&
    typeof item['sha256'] === 'string' &&
    /^[0-9a-f]{64}$/i.test(item['sha256']) &&
    (item['notes'] === undefined || typeof item['notes'] === 'string') &&
    (item['publishedAt'] === undefined || typeof item['publishedAt'] === 'string')
  )
}

/** 取清单。**一次请求、一个超时，不重试**；失败原因直接给界面用。 */
export async function fetchManifest(opts: {
  product: ProductId
  url?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<{ ok: true; manifest: UpdateManifest } | { ok: false; reason: CheckError }> {
  const url = opts.url ?? updatesUrl(opts.product)
  const fetchFn = opts.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? UPDATE_TIMEOUT_MS)
  try {
    const response = await fetchFn(url, { signal: controller.signal, headers: { 'cache-control': 'no-cache' } })
    if (!response.ok) return { ok: false, reason: 'network' }
    const text = await response.text()
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return { ok: false, reason: 'bad-json' }
    }
    if (!isManifest(parsed)) return { ok: false, reason: 'bad-manifest' }
    if (parsed.product !== opts.product) return { ok: false, reason: 'wrong-product' }
    return { ok: true, manifest: parsed }
  } catch {
    // abort（超时）与网络错误在这里分不开，用 signal 判断
    return { ok: false, reason: controller.signal.aborted ? 'timeout' : 'network' }
  } finally {
    clearTimeout(timer)
  }
}

/** 查一次：只有严格大于才返回 available。 */
export async function checkForUpdate(opts: {
  product: ProductId
  currentVersion: string
  base?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<CheckResult> {
  const got = await fetchManifest({
    product: opts.product,
    ...(opts.base === undefined ? {} : { url: updatesUrl(opts.product, opts.base) }),
    ...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
    ...(opts.fetchImpl === undefined ? {} : { fetchImpl: opts.fetchImpl }),
  })
  if (!got.ok) return { kind: 'error', reason: got.reason }
  if (compareVersions(got.manifest.version, opts.currentVersion) > 0) {
    return { kind: 'available', current: opts.currentVersion, manifest: got.manifest }
  }
  return { kind: 'latest', current: opts.currentVersion }
}

async function readReadyFile(dir: string): Promise<ReadyInfo | null> {
  try {
    const text = await readFile(join(dir, 'ready.json'), 'utf8')
    const parsed: unknown = JSON.parse(text)
    if (parsed === null || typeof parsed !== 'object') return null
    const item = parsed as Record<string, unknown>
    if (typeof item['version'] !== 'string' || typeof item['path'] !== 'string' || parseVersion(item['version']) === null) {
      return null
    }
    return {
      product: String(item['product'] ?? ''),
      version: item['version'],
      path: item['path'],
      sha256: String(item['sha256'] ?? ''),
      downloadedAt: String(item['downloadedAt'] ?? ''),
    }
  } catch {
    return null
  }
}

export async function readReady(dir: string): Promise<ReadyInfo | null> {
  return readReadyFile(dir)
}

export async function writeReady(dir: string, info: ReadyInfo): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'ready.json'), `${JSON.stringify(info, null, 2)}\n`, 'utf8')
}

export async function clearReady(dir: string): Promise<void> {
  try {
    await unlink(join(dir, 'ready.json'))
  } catch {
    // 没有就算了
  }
}

/**
 * 下载安装包：先写 `.part`，边写边算 sha256；对得上才改名。
 * 取消/校验失败都把 `.part` 删掉，**不留半截文件**。
 */
export async function downloadInstaller(opts: {
  url: string
  dir: string
  fileName: string
  sha256: string
  onProgress?: (done: number, total: number) => void
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}): Promise<DownloadResult> {
  if (opts.signal?.aborted === true) return { ok: false, reason: 'cancelled' }
  await mkdir(opts.dir, { recursive: true })
  const target = join(opts.dir, opts.fileName)
  const part = `${target}.part`
  const fetchFn = opts.fetchImpl ?? fetch
  // 包一层函数：直接写 `opts.signal?.aborted === true` 会被 TS 按前面的提前 return 窄化成 false
  const signalAborted = (): boolean => opts.signal?.aborted === true

  let response: Response
  try {
    response = await fetchFn(opts.url, { signal: opts.signal })
  } catch {
    return { ok: false, reason: signalAborted() ? 'cancelled' : 'network' }
  }
  if (!response.ok || response.body === null) return { ok: false, reason: 'network' }

  const total = Number(response.headers.get('content-length') ?? 0) || 0
  const hash = createHash('sha256')
  const out = createWriteStream(part)
  let done = 0
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      if (signalAborted()) throw new Error('cancelled')
      const buffer = Buffer.from(chunk)
      hash.update(buffer)
      done += buffer.length
      if (!out.write(buffer)) {
        await new Promise<void>((resolve) => out.once('drain', () => resolve()))
      }
      opts.onProgress?.(done, total)
    }
    await new Promise<void>((resolve, reject) => {
      out.end(() => resolve())
      out.once('error', reject)
    })
  } catch (error) {
    out.destroy()
    await rm(part, { force: true }).catch(() => undefined)
    const cancelled = signalAborted() || (error as Error).message === 'cancelled'
    return { ok: false, reason: cancelled ? 'cancelled' : 'write', message: (error as Error).message }
  }

  const digest = hash.digest('hex')
  if (digest.toLowerCase() !== opts.sha256.toLowerCase()) {
    await rm(part, { force: true }).catch(() => undefined)
    return { ok: false, reason: 'sha-mismatch' }
  }
  await rename(part, target)
  return { ok: true, path: target, bytes: done }
}

const SETUP_NAME = /^CL-Exam-System-(Client|Server|Editor|Grader)-Setup-(\d+\.\d+\.\d+)\.exe$/

/**
 * 清理"下载物"：删掉**本产品**、版本 **≤ currentVersion** 的安装包，清掉版本对不上的 `ready.json`。
 * 只由调用方在**默认 `updates\` 目录**上调用；同目录里别的产品的文件不动。
 */
export async function cleanupDownloads(
  dir: string,
  opts: { product: ProductId; currentVersion: string; strict?: boolean },
): Promise<{ removed: string[]; readyCleared: boolean }> {
  const removed: string[] = []
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return { removed, readyCleared: false }
  }
  for (const name of entries) {
    const match = SETUP_NAME.exec(name)
    if (match === null) continue
    // 只清本产品的安装包：同目录里若有别的产品的文件，不动
    if (match[1] !== PACKAGE_NAME[opts.product]) continue
    let order: number
    try {
      order = compareVersions(match[2]!, opts.currentVersion)
    } catch {
      continue
    }
    // strict 用于"刚下载成功"那一刻：只删比它更旧的，别把刚下到的这个删掉
    if (opts.strict === true ? order >= 0 : order > 0) continue
    try {
      await unlink(join(dir, name))
      removed.push(name)
    } catch {
      // 被占用/没权限：静默跳过
    }
  }
  // `ready.json` 只在"已经装上（= 当前版本）或更旧"时清；**比当前版本新的是待安装**，留着
  const ready = await readReadyFile(dir)
  let readyCleared = false
  if (ready !== null && compareVersions(ready.version, opts.currentVersion) <= 0) {
    await clearReady(dir)
    readyCleared = true
  }
  return { removed, readyCleared }
}
