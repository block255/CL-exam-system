/**
 * 试卷编辑器桌面壳（Electron 主进程）。
 *
 * 职责四件：开窗口、文件对话框、草稿读写、关窗时别把没存的改动弄丢。
 * **产品逻辑不在这里** —— 三栏界面在 `editor-ui/`，草稿模型与校验在
 * `packages/editor-core/`。规格见 `notes/design/试卷编辑器/架构.md` §2 / §4。
 *
 * 三条踩过的规矩（抄客户端壳的）：
 *  1. `userData` 必须显式指到 `%LOCALAPPDATA%`：默认是 `%APPDATA%\Electron`，机房漫游会同步 profile。
 *  2. 文件对话框**只在主进程**开；页面能写的路径只来自对话框或上次保存的路径。
 *  3. 关窗先拦一次（脏了才拦）：直接放行等于让老师丢一天的工作。
 */
import { app, BrowserWindow, dialog, ipcMain, type Event as ElectronEvent, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  applyWindowState,
  DEFAULT_WINDOW_STATE,
  enableUiaBridge,
  focusWindow,
  loadWindowState,
  removeAppMenu,
  saveWindowState,
  secureWebPreferences,
  takeSingleInstance,
} from '@hust-exam/desktop-kit'
import { parseDraft, serializeDraft, type PaperDraft } from '@hust-exam/editor-core'
import { ensureDraftExtension, suggestDraftFileName, writeTextAtomic } from './draft-file.ts'
import {
  CHANNELS,
  type AppInfo,
  type OpenDraftResult,
  type SaveDraftRequest,
  type SaveDraftResult,
} from './ipc.ts'
import {
  chromiumProfileDir,
  readSettings,
  resolveDataRoot,
  writeSettings,
  type DataRoot,
  type EditorSettings,
} from './settings.ts'

// Chromium profile 必须在 ready 之前定下来（早于任何窗口创建）
app.setPath('userData', chromiumProfileDir())

// 让外部无障碍接口（UIA）读得到界面：排查与桌面自动化都靠它（客户端壳同款）
enableUiaBridge()

let win: BrowserWindow | null = null
let dataRoot: DataRoot = { dir: '', fallback: false }
let settings: EditorSettings = {}
let windowStateFile = ''
/** 页面上有没有没存下来的改动（页面 `editor:dirty` 上报） */
let dirty = false
/** 已经决定要关了：放行 close，不再拦 */
let forceClose = false
/** 正在等页面存盘（关窗时选了「保存并退出」） */
let waitingSave = false
let waitingTimer: NodeJS.Timeout | undefined
/** 这一会话里由对话框给过 / 存过的路径；不在集合里的一律拒绝写 */
const knownPaths = new Set<string>()

if (!takeSingleInstance({ onSecond: () => focusWindow(win) })) {
  app.quit()
} else {
  void app.whenReady().then(bootstrap)
}

async function bootstrap(): Promise<void> {
  app.setAccessibilitySupportEnabled(true)
  removeAppMenu()

  dataRoot = resolveDataRoot()
  settings = readSettings(dataRoot.dir)
  windowStateFile = join(dataRoot.dir, 'window-state.json')

  registerIpc()
  createWindow()

  console.log(`[editor] 版本 ${app.getVersion()}；数据 ${dataRoot.dir}${dataRoot.fallback ? '（回落）' : ''}`)
  if (dataRoot.fallback) {
    void dialog.showMessageBox({
      type: 'info',
      message: '软件目录下建不了 data 目录',
      detail: `数据改放在：\n${dataRoot.dir}`,
    })
  }
}

// ── IPC ────────────────────────────────────────────────

function isMainWindow(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return win !== null && !win.isDestroyed() && event.sender.id === win.webContents.id
}

function requireMainWindow(event: IpcMainEvent | IpcMainInvokeEvent): void {
  if (!isMainWindow(event)) throw new Error('不是主窗口发来的请求')
}

function registerIpc(): void {
  ipcMain.handle(CHANNELS.appInfo, (event): AppInfo => {
    requireMainWindow(event)
    return { version: app.getVersion(), dataRoot: dataRoot.dir }
  })

  ipcMain.handle(CHANNELS.openDraft, async (event): Promise<OpenDraftResult> => {
    requireMainWindow(event)
    return openDraft()
  })

  ipcMain.handle(CHANNELS.saveDraft, async (event, request: unknown): Promise<SaveDraftResult> => {
    requireMainWindow(event)
    return saveDraft(request, false)
  })

  ipcMain.handle(CHANNELS.saveDraftAs, async (event, request: unknown): Promise<SaveDraftResult> => {
    requireMainWindow(event)
    return saveDraft(request, true)
  })

  ipcMain.on(CHANNELS.dirty, (event, value: unknown) => {
    if (!isMainWindow(event)) return
    dirty = value === true
  })

  ipcMain.on(CHANNELS.closeReady, () => {
    if (!waitingSave) return
    finishClose()
  })

  ipcMain.on(CHANNELS.closeFailed, (_event, message: unknown) => {
    if (!waitingSave) return
    waitingSave = false
    clearWaitingTimer()
    if (typeof message !== 'string' || win === null || win.isDestroyed()) return
    void dialog.showMessageBox(win, {
      type: 'error',
      message: '没能保存，窗口没有关闭',
      detail: message,
    })
  })
}

// ── 打开 ───────────────────────────────────────────────

async function openDraft(): Promise<OpenDraftResult> {
  if (win === null || win.isDestroyed()) return { status: 'canceled' }
  const picked = await dialog.showOpenDialog(win, {
    title: '打开编辑中的试卷',
    filters: [{ name: '试卷草稿', extensions: ['json'] }],
    properties: ['openFile'],
    ...(settings.lastDir !== undefined ? { defaultPath: settings.lastDir } : {}),
  })
  const path = picked.filePaths[0]
  if (picked.canceled || path === undefined) return { status: 'canceled' }

  rememberDir(dirname(path))

  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    return { status: 'invalid', path, issues: [{ path: '', message: `读不了这个文件：${errorText(error)}` }] }
  }

  const result = parseDraft(text)
  if (!result.ok) return { status: 'invalid', path, issues: result.issues }

  knownPaths.add(path)
  return { status: 'loaded', path, draft: result.draft }
}

// ── 保存 ───────────────────────────────────────────────

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSaveRequest(value: unknown): value is SaveDraftRequest {
  if (!isObject(value)) return false
  if (value.path !== null && typeof value.path !== 'string') return false
  return isObject(value.draft)
}

async function saveDraft(request: unknown, forceDialog: boolean): Promise<SaveDraftResult> {
  if (!isSaveRequest(request)) return { status: 'failed', message: '请求格式不对' }
  const draft = request.draft as PaperDraft

  let target = request.path
  if (forceDialog || target === null) {
    if (win === null || win.isDestroyed()) return { status: 'canceled' }
    const title = typeof draft.meta?.title === 'string' ? draft.meta.title : ''
    const picked = await dialog.showSaveDialog(win, {
      title: forceDialog ? '草稿另存为' : '保存试卷草稿',
      defaultPath: join(settings.lastDir ?? app.getPath('documents'), suggestDraftFileName(title)),
      filters: [{ name: '试卷草稿', extensions: ['json'] }],
    })
    if (picked.canceled || picked.filePath === undefined) return { status: 'canceled' }
    target = ensureDraftExtension(picked.filePath)
  } else if (!knownPaths.has(target)) {
    return { status: 'failed', message: '这个路径不是通过对话框选的，拒绝写入' }
  }

  const now = new Date()
  let text: string
  try {
    text = serializeDraft(draft, { now })
  } catch (error) {
    return { status: 'failed', message: `草稿序列化失败：${errorText(error)}` }
  }

  try {
    await writeTextAtomic(target, text)
  } catch (error) {
    return { status: 'failed', message: `写不进这个文件：${errorText(error)}` }
  }

  knownPaths.add(target)
  rememberDir(dirname(target))
  return { status: 'saved', path: target, savedAt: now.toISOString() }
}

function rememberDir(dir: string): void {
  settings = { ...settings, lastDir: dir }
  writeSettings(dataRoot.dir, settings)
}

// ── 窗口与关窗 ─────────────────────────────────────────

function createWindow(): void {
  const state = loadWindowState(windowStateFile, { ...DEFAULT_WINDOW_STATE, width: 1440, height: 900 })

  win = new BrowserWindow({
    width: state.width,
    height: state.height,
    ...(state.x !== undefined ? { x: state.x } : {}),
    ...(state.y !== undefined ? { y: state.y } : {}),
    minWidth: 1180,
    minHeight: 720,
    backgroundColor: '#1e1e1e',
    show: false,
    webPreferences: secureWebPreferences({
      preload: join(__dirname, 'preload.cjs'),
      // 老师用的工具，开发期留 DevTools 方便排查；打包后关掉（和客户端一致）
      devTools: !app.isPackaged,
    }),
  })

  win.once('ready-to-show', () => {
    if (win !== null) applyWindowState(win, state)
  })

  win.on('close', onWindowClose)

  win.on('closed', () => {
    win = null
  })

  const devUrl = process.env.HUST_EXAM_EDITOR_DEV_URL ?? process.env.HUST_EXAM_DEV_URL
  if (devUrl !== undefined && devUrl !== '') {
    console.log(`[editor] 加载开发服务器 ${devUrl}`)
    void win.loadURL(devUrl)
    return
  }

  // 打包后是 `<app>\ui\index.html`；开发期直接读 editor-ui 的构建产物
  const candidates = [
    join(app.getAppPath(), 'ui', 'index.html'),
    join(app.getAppPath(), '..', 'editor-ui', 'dist', 'index.html'),
  ]
  const uiPath = candidates.find((path) => existsSync(path))
  if (uiPath === undefined) {
    console.error(`[editor] 找不到页面，试过：${candidates.join(' / ')}`)
    void dialog.showMessageBox({
      type: 'error',
      message: '找不到试卷编辑器页面',
      detail: `试过这两个位置：\n${candidates.join('\n')}\n\n先跑一次 pnpm --filter @hust-exam/editor-ui build`,
    })
    return
  }
  console.log(`[editor] 加载页面 ${uiPath}`)
  void win.loadFile(uiPath)
}

/**
 * 关窗：脏了才拦。
 *
 * 三选一：继续编辑（默认）/ 保存并退出（让页面先存一次，存好回 close-ready）/
 * 不保存退出。页面的自动保存（停笔 2 秒）让这里多数时候根本不会弹。
 */
function onWindowClose(event: ElectronEvent): void {
  if (win === null || win.isDestroyed()) return
  saveWindowState(windowStateFile, win)
  if (forceClose) return
  event.preventDefault()
  if (waitingSave) return
  if (!dirty) {
    finishClose()
    return
  }

  if (win === null || win.isDestroyed()) return
  const choice = dialog.showMessageBoxSync(win, {
    type: 'warning',
    buttons: ['继续编辑', '保存并退出', '不保存退出'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: '还有没保存的改动',
    message: '这份试卷还有没保存的改动。',
    detail: '「保存并退出」会先存一次；还没选过路径的会弹出保存对话框。',
  })

  if (choice === 0) return
  if (choice === 2) {
    finishClose()
    return
  }

  waitingSave = true
  win.webContents.send(CHANNELS.requestSaveAndClose)
  // 页面要是崩了/卡住，别让窗口永远关不掉
  waitingTimer = setTimeout(() => {
    waitingSave = false
    if (win === null || win.isDestroyed()) return
    void dialog.showMessageBox(win, {
      type: 'warning',
      message: '页面没有响应保存请求',
      detail: '窗口先留着；你可以按 Ctrl+S 手动保存。',
    })
  }, 30_000)
}

function finishClose(): void {
  forceClose = true
  waitingSave = false
  clearWaitingTimer()
  win?.close()
}

function clearWaitingTimer(): void {
  if (waitingTimer !== undefined) {
    clearTimeout(waitingTimer)
    waitingTimer = undefined
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

app.on('window-all-closed', () => {
  app.quit()
})

// 系统退出（注销/关机）不拦：自动保存已经把能留的留下了
app.on('before-quit', () => {
  forceClose = true
})
