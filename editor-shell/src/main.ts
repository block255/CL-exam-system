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
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  type Event as ElectronEvent,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from 'electron'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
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
import {
  build,
  BuildError,
  checkDraft,
  computeScores,
  isSameDelivery,
  parseDraft,
  serializeDraft,
  verifyDelivery,
  type BuiltFiles,
  type Delivery,
  type PaperDraft,
} from '@hust-exam/editor-core'
import {
  answerFileName,
  ensureDraftExtension,
  paperFileName,
  suggestDraftFileName,
  writeTextAtomic,
} from './draft-file.ts'
import {
  CHANNELS,
  type AppInfo,
  type ExportDraftRequest,
  type ExportKind,
  type ExportResult,
  type OpenDraftResult,
  type ReferenceResult,
  type SaveDraftRequest,
  type SaveDraftResult,
  type TextMenuChoice,
  type TextMenuRequest,
} from './ipc.ts'
import { ReferenceManager } from './reference-manager.ts'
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
/** 参考解子进程（ADR-052）；窗口没了/进程退出时一起收掉 */
let reference: ReferenceManager | null = null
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

  reference = new ReferenceManager({
    dataRoot: dataRoot.dir,
    resourcesPath: process.resourcesPath,
    execPath: process.execPath,
    workerPath: join(__dirname, 'reference-worker.mjs'),
    emit: (progress) => {
      if (win !== null && !win.isDestroyed()) win.webContents.send(CHANNELS.referenceProgress, progress)
    },
    log: (line) => console.log(`[reference] ${line}`),
  })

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

  ipcMain.handle(CHANNELS.exportDraft, async (event, request: unknown): Promise<ExportResult> => {
    requireMainWindow(event)
    return exportDraft(request)
  })

  ipcMain.handle(CHANNELS.generateReference, async (event, request: unknown): Promise<ReferenceResult> => {
    requireMainWindow(event)
    if (reference === null) return { status: 'failed', message: '参考解功能没初始化', diagnostics: [] }
    return reference.run(request)
  })

  ipcMain.handle(CHANNELS.cancelReference, (event): void => {
    requireMainWindow(event)
    reference?.cancel()
  })

  ipcMain.handle(CHANNELS.textMenu, async (event, request: unknown): Promise<TextMenuChoice> => {
    requireMainWindow(event)
    const canDig = typeof request === 'object' && request !== null && (request as TextMenuRequest).canDig === true
    const target = BrowserWindow.fromWebContents(event.sender) ?? win
    if (target === null) return null
    return showTextMenu(target, canDig)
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

// ── 导出 ───────────────────────────────────────────────

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function isExportRequest(value: unknown): value is ExportDraftRequest {
  if (!isObject(value)) return false
  if (value.kind !== 'paper' && value.kind !== 'answer' && value.kind !== 'both') return false
  return isObject(value.draft)
}

/**
 * 一份交付物：校验 → 生成 → 快照比对 → 选目录 → 写盘 → 读回自检（`产物与校验.md` §6）。
 *
 * 顺序不能反：`paperSha256` 是 **paper 文本的哈希**，所以先序列化 paper、再算哈希、
 * 再拿它生成 answer。**快照比对放在选目录之前**——不配对时不该先让老师挑目录。
 */
async function exportDraft(request: unknown): Promise<ExportResult> {
  if (!isExportRequest(request)) return { status: 'failed', message: '请求格式不对', issues: [] }
  const draft = request.draft as PaperDraft
  const kind: ExportKind = request.kind

  // 1) 校验：不过就一个文件都不写
  const issues = checkDraft(draft)
  if (issues.length > 0) {
    return { status: 'failed', message: `还差 ${issues.length} 项，改完再导`, issues }
  }

  // 2) 生成快照
  let built: BuiltFiles
  try {
    built = await build(draft, { sha256, editorVersion: app.getVersion() })
  } catch (error) {
    if (error instanceof BuildError) {
      return { status: 'failed', message: `校验没通过（${error.issues.length} 项）`, issues: error.issues }
    }
    return { status: 'failed', message: `生成失败：${errorText(error)}`, issues: [] }
  }

  // 3) 单导一份时先比对上次交付快照；不配对只给「两份一起重导」，别让人白挑目录
  const snapshot = { paperSha256: built.answer.paperSha256, answerSha256: sha256(built.answerText) }
  if (kind !== 'both' && !isSameDelivery(draft.delivery, snapshot)) {
    return { status: 'blocked', message: '上次导出的文件是旧版，两份不配对。只能「两份一起重导」。' }
  }

  // 4) 选目录（记住上次）
  if (win === null || win.isDestroyed()) return { status: 'canceled' }
  const title =
    kind === 'both' ? '选导出目录（试卷 + 答案一起）' : kind === 'paper' ? '选导出目录（试卷）' : '选导出目录（答案）'
  const picked = await dialog.showOpenDialog(win, {
    title,
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: settings.exportDir ?? app.getPath('documents'),
  })
  const dir = picked.filePaths[0]
  if (picked.canceled || dir === undefined) return { status: 'canceled' }

  const delivery: Delivery = { ...snapshot, dir, at: new Date().toISOString() }

  // 5) 写盘（失败就把已经写出去的删掉，不留半成品）
  const paperPath = join(dir, paperFileName(draft.meta.examId))
  const answerPath = join(dir, answerFileName(draft.meta.examId))
  const written: string[] = []
  try {
    if (kind !== 'answer') {
      await writeTextAtomic(paperPath, built.paperText)
      written.push(paperPath)
    }
    if (kind !== 'paper') {
      await writeTextAtomic(answerPath, built.answerText)
      written.push(answerPath)
    }
  } catch (error) {
    for (const path of written) {
      try {
        await rm(path, { force: true })
      } catch {
        /* 删不掉也不拦 */
      }
    }
    return { status: 'failed', message: `写不进文件：${errorText(error)}`, issues: [] }
  }

  // 6) 读回来双向核对：抓"序列化不稳定"与"写盘时被改动"
  let paperText = built.paperText
  let answerText = built.answerText
  try {
    if (kind !== 'answer') paperText = await readFile(paperPath, 'utf8')
    if (kind !== 'paper') answerText = await readFile(answerPath, 'utf8')
  } catch (error) {
    return { status: 'failed', message: `读回失败：${errorText(error)}`, issues: [] }
  }

  const verifyIssues = await verifyDelivery({ paperText, answerText }, { sha256 })
  if (verifyIssues.length > 0) {
    return {
      status: 'failed',
      message: '导出后自检没过：文件已保留，请把这两个文件发给开发者',
      issues: verifyIssues,
    }
  }

  // 7) 记目录与汇总
  settings = { ...settings, exportDir: dir }
  writeSettings(dataRoot.dir, settings)

  const scores = computeScores(draft)
  const questionCount = draft.sections.reduce((total, section) => total + section.questions.length, 0)
  let caseCount = 0
  for (const section of draft.sections) {
    for (const question of section.questions) {
      for (const sub of question.subs) {
        if (sub.spec.kind === 'code') caseCount += sub.spec.cases.length
      }
    }
  }

  return {
    status: 'exported',
    dir,
    files: {
      ...(kind !== 'answer' ? { paper: paperPath } : {}),
      ...(kind !== 'paper' ? { answer: answerPath } : {}),
    },
    delivery,
    summary: {
      examId: draft.meta.examId,
      questionCount,
      caseCount,
      total: scores.total,
      paperBytes: Buffer.byteLength(built.paperText, 'utf8'),
      answerBytes: Buffer.byteLength(built.answerText, 'utf8'),
    },
  }
}

/**
 * 文本框右键菜单的条目：撤销/重做 · 剪切/复制/粘贴 · 全选。
 *
 * Electron **不给默认右键菜单**，不写这段，桌面版里所有文本框右键都是空的
 * （浏览器里那些菜单是浏览器自己给的）。
 */
function editMenuItems(): MenuItemConstructorOptions[] {
  return [
    { role: 'undo', label: '撤销' },
    { role: 'redo', label: '重做' },
    { type: 'separator' },
    { role: 'cut', label: '剪切' },
    { role: 'copy', label: '复制' },
    { role: 'paste', label: '粘贴' },
    { type: 'separator' },
    { role: 'selectAll', label: '全选' },
  ]
}

/** 弹原生菜单；`canDig` 时多一项「挖空」。解析成 `'dig'` 或 `null`。 */
function showTextMenu(target: BrowserWindow, canDig: boolean): Promise<TextMenuChoice> {
  return new Promise((resolvePromise) => {
    let settled = false
    const settle = (choice: TextMenuChoice): void => {
      if (settled) return
      settled = true
      resolvePromise(choice)
    }
    const template = editMenuItems()
    if (canDig) {
      template.push({ type: 'separator' }, { label: '挖空（替换成 ____）', click: () => settle('dig') })
    }
    Menu.buildFromTemplate(template).popup({ window: target, callback: () => settle(null) })
  })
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
    reference?.dispose()
  })

  // 普通文本框的右键菜单（题干那条带「挖空」的走 IPC，页面会自己 preventDefault 掉这一路）
  win.webContents.on('context-menu', (_event, params) => {
    const target = win
    if (target === null || target.isDestroyed()) return
    if (params.isEditable) {
      void showTextMenu(target, false)
      return
    }
    if (params.selectionText.trim() !== '') {
      Menu.buildFromTemplate([
        { role: 'copy', label: '复制' },
        { type: 'separator' },
        { role: 'selectAll', label: '全选' },
      ]).popup({ window: target })
    }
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
  reference?.dispose()
})
