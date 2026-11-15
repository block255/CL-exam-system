/**
 * 开发控制台桌面壳（Electron 主进程）。
 *
 * 它只做四件事：拉起（或复用）控制台后端、开窗口、关窗时确认并收干净、出错时说出来。
 * 面板与进程监督都在 `scripts/console/` 里，这里**不含任何业务逻辑**。
 *
 * 两条硬约束（都是实测的，别改回去）：
 *  1. **必须在工作区外运行**。工作区根有 `Everyone:(CI)(DENY)(DC)`，Chromium 在初始化阶段
 *     就以 `0x80000003` 死掉，连主进程代码都跑不到（探针实测：区内无日志、区外 3.1 秒正常起落）。
 *     所以运行时和 app 目录都在 `D:\hust-exam-run\console\`，由 `scripts\pack_console.ps1` 产出。
 *  2. **关窗口是显式动作**：有程序在跑就先确认，确认后请后端自己收尾（它 taskkill 受管进程），
 *     超时才强杀。不许留后端、更不许留受管进程。
 */
import { app, BrowserWindow, dialog, Menu, type MenuItemConstructorOptions } from 'electron'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConsoleBackend, type StateView } from './backend'

const DEFAULT_PORT = 5740

const HOME = process.env.HUST_EXAM_CONSOLE_HOME ?? join(process.env.LOCALAPPDATA ?? process.env.TEMP ?? '', 'hust-exam-console')
const LOG_DIR = join(HOME, 'logs')
const WINDOW_STATE_PATH = join(HOME, 'window.json')

function writeLog(file: string, line: string): void {
  try {
    mkdirSync(LOG_DIR, { recursive: true })
    appendFileSync(join(LOG_DIR, file), `[${new Date().toISOString()}] ${line}\n`)
  } catch {
    /* 日志写不进去也不能影响启动 */
  }
}

/** 启动第一行就落盘：壳如果连窗口都没开就退了，事后只能靠这个查 */
const bootLog = (line: string): void => writeLog('boot.log', line)
const shellLog = (line: string): void => writeLog('shell.log', line)

bootLog('① main.cjs 已加载')

interface ShellConfig {
  repo: string
  consolePort: number
}

/** 配置由打包脚本写在 app 目录旁边：{ repo, consolePort } */
function loadConfig(): ShellConfig | null {
  const path = join(app.getAppPath(), 'config.json')
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { repo?: unknown; consolePort?: unknown }
    const repo = typeof raw.repo === 'string' ? raw.repo : ''
    const port = typeof raw.consolePort === 'number' ? raw.consolePort : DEFAULT_PORT
    if (repo === '') return null
    return { repo, consolePort: port }
  } catch {
    return null
  }
}

interface WindowState {
  x?: number
  y?: number
  width: number
  height: number
  maximized: boolean
}

function loadWindowState(): WindowState {
  const fallback: WindowState = { width: 1440, height: 900, maximized: false }
  try {
    const raw = JSON.parse(readFileSync(WINDOW_STATE_PATH, 'utf8')) as Partial<WindowState>
    const width = Math.max(1024, Number(raw.width) || fallback.width)
    const height = Math.max(640, Number(raw.height) || fallback.height)
    // 显示器换过之后旧坐标可能落在屏幕外，给一个粗筛
    const x = typeof raw.x === 'number' && raw.x > -3000 ? raw.x : undefined
    const y = typeof raw.y === 'number' && raw.y > -3000 ? raw.y : undefined
    return { x, y, width, height, maximized: raw.maximized === true }
  } catch {
    return fallback
  }
}

function saveWindowState(browserWindow: BrowserWindow): void {
  try {
    mkdirSync(HOME, { recursive: true })
    const bounds = browserWindow.getNormalBounds()
    writeFileSync(WINDOW_STATE_PATH, JSON.stringify({ ...bounds, maximized: browserWindow.isMaximized() }), 'utf8')
  } catch {
    /* 记不住窗口位置不算故障 */
  }
}

let win: BrowserWindow | null = null
let backend: ConsoleBackend | null = null
/** 已经在走关闭流程（挡住重复点击 ×） */
let closing = false
/** 正在弹确认框 / 收尾 */
let busy = false

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  // 已经有一个在跑：交给它把窗口提到前面
  bootLog('已有实例在跑，本次直接退出')
  app.quit()
} else {
  app.on('second-instance', () => {
    if (win === null) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })
  app.on('before-quit', (event) => {
    if (closing) return
    // 菜单里的"退出"也要走确认流程，不能绕过收尾
    event.preventDefault()
    void requestClose()
  })
  void app.whenReady().then(() => {
    bootLog('② app ready')
    // 打开 Chromium 的无障碍树：排查时能用 UIA 读到界面文字、静默点按钮（否则只能截图盲点）。
    // 客户端的壳也是这么做的（desktop/src/main.ts）。
    app.setAccessibilitySupportEnabled(true)
    installMenu()
    void bootstrap()
  })
}

async function bootstrap(): Promise<void> {
  const config = loadConfig()
  if (config === null) {
    dialog.showErrorBox(
      '控制台壳缺少配置',
      `找不到 ${join(app.getAppPath(), 'config.json')}。\n\n先跑一次打包：\npowershell -ExecutionPolicy Bypass -File scripts\\pack_console.ps1`,
    )
    app.exit(1)
    return
  }

  backend = new ConsoleBackend({
    repo: config.repo,
    port: config.consolePort,
    log: shellLog,
    onUnexpectedExit: (code) => {
      void onBackendDied(code)
    },
  })

  for (;;) {
    const failure = await backend.ensure()
    if (failure === null) break
    const { response } = await dialog.showMessageBox({
      type: 'error',
      buttons: ['重试', '退出'],
      defaultId: 0,
      cancelId: 1,
      title: '控制台后端没能启动',
      message: '控制台后端没能启动',
      detail: failure,
    })
    if (response !== 0) {
      app.exit(1)
      return
    }
  }

  shellLog(`[shell] 后端就绪 ${backend.base}（${backend.owned ? '本次拉起' : '复用已有'}）`)
  createWindow()
}

function createWindow(): void {
  if (backend === null) return
  const state = loadWindowState()

  win = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#1e1e1e',
    title: 'HUST 考试系统 · 开发控制台',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  win.once('ready-to-show', () => {
    if (win === null) return
    // 从最小化的上下文（最小化的终端、计划任务）启动时，窗口会继承"最小化"，
    // 看着就像"点了没反应" —— 这里显式还原一次
    if (win.isMinimized()) win.restore()
    win.show()
    if (state.maximized) win.maximize()
  })

  win.on('close', (event) => {
    if (closing) return
    event.preventDefault()
    void requestClose()
  })

  win.on('closed', () => {
    win = null
  })

  void win.loadURL(backend.base)
}

/** 关窗口：有程序在跑就确认，然后请后端自己收尾 */
async function requestClose(): Promise<void> {
  if (busy || closing) return
  busy = true
  try {
    const state: StateView | null = backend === null ? null : await backend.state(1500)
    const running = (state?.processes ?? []).filter((p) => p.implemented !== false && p.state !== 'stopped')

    if (running.length > 0 && win !== null) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        buttons: ['关闭控制台', '取消'],
        defaultId: 1,
        cancelId: 1,
        title: '关闭控制台',
        message: `还有 ${running.length} 个程序在运行`,
        detail: `${running.map((p) => `· ${p.name}（${p.id}）`).join('\n')}\n\n关闭后它们会一起停掉。`,
      })
      if (response !== 0) return
    }

    closing = true
    if (win !== null) saveWindowState(win)
    const cost = backend === null ? 0 : await backend.quit()
    shellLog(`[shell] 关闭完成：${cost} ms`)
    app.exit(0)
  } finally {
    busy = false
  }
}

/** 后端自己退了（不是我们停的）：说清楚，给重启的机会 */
async function onBackendDied(code: number | null): Promise<void> {
  shellLog(`[shell] 后端意外退出 code=${String(code)}`)
  if (closing || backend === null) return

  const options = {
    type: 'error' as const,
    buttons: ['重启后端', '关闭控制台'],
    defaultId: 0,
    cancelId: 1,
    title: '控制台后端已退出',
    message: `控制台后端已退出（code ${String(code)}）`,
    detail: '面板现在连不上。重启后端会重新拉起它，然后重新加载页面。',
  }
  const { response } = win === null ? await dialog.showMessageBox(options) : await dialog.showMessageBox(win, options)
  if (response !== 0) {
    closing = true
    app.exit(0)
    return
  }

  const failure = await backend.ensure()
  if (failure !== null) {
    dialog.showErrorBox('重启后端失败', failure)
    return
  }
  if (win !== null) void win.loadURL(backend.base)
}

function installMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    { label: '文件', submenu: [{ role: 'quit', label: '退出控制台' }] },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'forceReload', label: '强制重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
