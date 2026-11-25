/**
 * 检查更新的**主进程接线**：把 `update.ts` 的纯逻辑接到 IPC 上，四个壳共用。
 *
 * 壳那边只做三件事：传 `product` / 安装目录 / 数据目录 / 取窗口的函数，然后 `registerUpdateHost()`。
 * 渲染进程只拿到"给别人看的结果"（版本号、说明、进度、路径），拿不到 url / sha256 / 目录。
 */
import { BrowserWindow, ipcMain, net, shell } from 'electron'
import { accessSync, constants, mkdirSync } from 'node:fs'
import {
  checkForUpdate,
  cleanupDownloads,
  downloadInstaller,
  installerFileName,
  pickUpdatesDir,
  writeReady,
  type ProductId,
  type UpdateManifest,
} from './update.ts'

/** 四个壳共用同一组通道名（preload 里照抄）。 */
export const UPDATE_CHANNELS = {
  check: 'update:check',
  download: 'update:download',
  cancel: 'update:cancel',
  openDir: 'update:open-dir',
  progress: 'update:progress',
} as const

export type UpdateCheckReply =
  | { kind: 'latest'; current: string }
  | { kind: 'available'; current: string; version: string; file: string; notes?: string }
  | { kind: 'error'; reason: 'timeout' | 'network' | 'bad-json' | 'bad-manifest' | 'wrong-product' }

export type UpdateDownloadReply =
  | { ok: true; path: string }
  | { ok: false; reason: 'cancelled' | 'network' | 'sha-mismatch' | 'write' }

export interface UpdateHostOptions {
  product: ProductId
  /** 程序自己的版本（各壳从 `app.getVersion()` 拿）。 */
  currentVersion: string
  /** 安装目录：`<安装目录>\updates\` 的首选位置。 */
  installDir: string
  /** 安装目录不可写时的回落位置（各壳的数据根）。 */
  dataDir: string
  window: () => BrowserWindow | null
  log?: (line: string) => void
}

/**
 * 走 Chromium 的网络栈：认 Windows 证书库与系统代理。
 *
 * 为什么不用全局 etch（undici）：它只认 Node 内置 CA。这台开发机的 github 被 S302
 * 劫持到本机代理，根证书只装在 Windows 库里 → 全局 fetch 直接 UNABLE_TO_VERIFY_LEAF_SIGNATURE；
 * 企业代理、自签 CA 也是同一类问题。
 */
const chromiumFetch = net.fetch.bind(net) as unknown as typeof fetch

function canWrite(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true })
    accessSync(dir, constants.W_OK)
    return true
  } catch {
    return false
  }
}

export interface UpdateHost {
  /** 启动时调一次：清掉已装过的下载物（失败静默）。 */
  cleanupAtStartup: () => Promise<void>
  dir: string
}

export function registerUpdateHost(opts: UpdateHostOptions): UpdateHost {
  const dir = pickUpdatesDir(opts.installDir, opts.dataDir, canWrite)
  const log = opts.log ?? ((): void => undefined)
  let pending: UpdateManifest | null = null
  let abort: AbortController | null = null

  ipcMain.handle(UPDATE_CHANNELS.check, async (): Promise<UpdateCheckReply> => {
    pending = null
    const got = await checkForUpdate({
      product: opts.product,
      currentVersion: opts.currentVersion,
      fetchImpl: chromiumFetch,
    })
    if (got.kind === 'available') {
      pending = got.manifest
      log(`检查更新：发现 ${got.manifest.version}`)
      return {
        kind: 'available',
        current: got.current,
        version: got.manifest.version,
        file: installerFileName(opts.product, got.manifest.version),
        ...(got.manifest.notes === undefined ? {} : { notes: got.manifest.notes }),
      }
    }
    if (got.kind === 'latest') {
      log('检查更新：已是最新')
      return { kind: 'latest', current: got.current }
    }
    log(`检查更新失败：${got.reason}`)
    return { kind: 'error', reason: got.reason }
  })

  ipcMain.handle(UPDATE_CHANNELS.download, async (): Promise<UpdateDownloadReply> => {
    if (pending === null) return { ok: false, reason: 'network' }
    const manifest = pending
    abort = new AbortController()
    const fileName = installerFileName(opts.product, manifest.version)
    const result = await downloadInstaller({
      url: manifest.url,
      dir,
      fileName,
      sha256: manifest.sha256,
      signal: abort.signal,
      fetchImpl: chromiumFetch,
      onProgress: (done, total) => {
        opts.window()?.webContents.send(UPDATE_CHANNELS.progress, { done, total })
      },
    })
    abort = null
    if (!result.ok) {
      log(`下载失败：${result.reason}${result.message === undefined ? '' : `（${result.message}）`}`)
      return { ok: false, reason: result.reason }
    }
    await writeReady(dir, {
      product: opts.product,
      version: manifest.version,
      path: result.path,
      sha256: manifest.sha256,
      downloadedAt: new Date().toISOString(),
    })
    log(`下载完成：${result.path}（${Math.round(result.bytes / 1024 / 1024)} MB）`)
    // 下载成功就顺手清掉同目录里更旧的安装包（`发布与更新.md` §4）：
    // strict 保证只删"比刚下到的这个更旧"的，不会把刚下到的删掉。
    const swept = await cleanupDownloads(dir, {
      product: opts.product,
      currentVersion: manifest.version,
      strict: true,
    })
    if (swept.removed.length > 0) log(`清掉更旧的安装包：${swept.removed.join('、')}`)
    return { ok: true, path: result.path }
  })

  ipcMain.handle(UPDATE_CHANNELS.cancel, (): void => {
    abort?.abort()
  })

  ipcMain.handle(UPDATE_CHANNELS.openDir, (): void => {
    void shell.openPath(dir)
  })

  return {
    dir,
    cleanupAtStartup: async (): Promise<void> => {
      try {
        const got = await cleanupDownloads(dir, { product: opts.product, currentVersion: opts.currentVersion })
        if (got.removed.length > 0) log(`清理旧安装包：${got.removed.join('、')}`)
        if (got.readyCleared) log('清理过期的 ready.json')
      } catch (error) {
        log(`清理旧安装包失败（忽略）：${(error as Error).message}`)
      }
    },
  }
}
