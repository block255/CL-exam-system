/**
 * 客户端桌面壳（Electron 主进程）。
 *
 * 职责只有四件：开窗口、拉起引擎、把引擎状态告诉界面、退出时收干净。
 * **不含任何产品逻辑** —— 界面与答题都在 `app/`，编译与运行都在 `engine/`。
 *
 * 三条容易踩的坑（都是实测过的，别改回去）：
 *  1. `userData` 必须显式指到 LOCALAPPDATA。默认是 `%APPDATA%\Electron`，
 *     机房开了漫游配置会把这个目录同步到服务器（几百 MB 的 profile → 登录卡死）。
 *  2. 端口被自己的引擎占着时要**复用**，不要硬起第二个。
 *  3. 窗口先显示、引擎后启动。反过来做，引擎起不来时用户看到的就是白屏。
 */
import { app, BrowserWindow, ipcMain, Menu } from 'electron'
import { appendFileSync, mkdirSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { EngineSupervisor, type EngineStatus } from './engine-supervisor'
import { initLogs, logEngine, logInfo } from './log'
import { resolvePaths } from './paths'
import { decideSandbox } from './sandbox'

/**
 * 启动第一行就落盘。
 *
 * 为什么需要：壳如果连窗口都没开就退了（双击没反应、任务管理器里也没进程），
 * 常规日志一行都不会有 —— 而 WER 也不会记，事后什么都查不到。
 * 优先写 `userData\logs\boot.log`；那个目录还不可写时退到 `%TEMP%`。
 */
function writeBootLog(line: string): void {
  const candidates = [
    join(process.env.HUST_EXAM_CLIENT_HOME ?? join(process.env.LOCALAPPDATA ?? '', 'hust-exam-client'), 'logs'),
    join(process.env.TEMP ?? process.env.TMP ?? '', 'hust-exam-client-boot'),
  ]
  for (const dir of candidates) {
    if (dir === '') continue
    try {
      mkdirSync(dir, { recursive: true })
      appendFileSync(join(dir, 'boot.log'), `[${new Date().toISOString()}] ${line}\n`)
      return
    } catch {
      /* 换下一个位置 */
    }
  }
}

writeBootLog('① main.cjs 已加载')

const paths = resolvePaths()
const ENGINE_PORT = Number(process.env.HUST_EXAM_ENGINE_PORT ?? 5731)

// 沙箱判定必须在 app ready 之前做完（要能 appendSwitch）
const sandbox = decideSandbox()

writeBootLog(
  `② 路径解析完成 dev=${String(paths.dev)} 沙箱=${sandbox.enabled ? 'on' : '降级'}（${sandbox.reason}） userData=${paths.userData}`,
)

// 越早越好：Chromium 的 profile 位置一旦定下就改不了
app.setPath('userData', paths.userData)
writeBootLog('③ userData 已设置')

let win: BrowserWindow | null = null
let supervisor: EngineSupervisor | null = null
let lastStatus: EngineStatus = { state: 'starting', port: ENGINE_PORT }

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  // 已有一个实例：直接退出，由那个实例把窗口提到前面
  app.quit()
} else {
  app.on('second-instance', () => {
    if (win === null) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })
  void app.whenReady().then(bootstrap)
}

async function bootstrap(): Promise<void> {
  writeBootLog('④ app ready')
  // 打开 Chromium 的无障碍树。两个用处：
  //  1. 机器可读：排查时能用 UIA 看到界面上的文字（否则盲操作只有截图）
  //  2. 无障碍：真有阅读器需求时不用再改
  // 必须在 app ready 之后调（提前调会抛 "can only be called after app is ready"）。
  app.setAccessibilitySupportEnabled(true)

  // 干掉 Electron 默认菜单（File / Edit / View / Window）。
  // 那不是美观问题：View 里带着 Reload 和 Toggle Developer Tools —— 考试机上学生能开
  // 开发者工具改 DOM、能重载把状态机打回首页。没有菜单就没有这些入口。
  Menu.setApplicationMenu(null)

  const logs = initLogs(paths.logDir)
  logInfo('app', `版本 ${app.getVersion()}（dev=${String(paths.dev)}）`)
  logInfo('app', `沙箱 ${sandbox.enabled ? '开' : '关（已降级）'}：${sandbox.reason}`)
  logInfo('app', `前端 ${paths.webIndex}`)
  logInfo('app', `工具链 ${paths.toolsRoot}`)
  logInfo('app', `数据 ${paths.dataRoot}`)
  logInfo('app', `日志 ${logs.main} / ${logs.engine}`)

  ipcMain.handle('engine:status', () => lastStatus)
  createWindow()

  supervisor = new EngineSupervisor({
    entry: paths.engineEntry,
    toolsRoot: paths.toolsRoot,
    dataRoot: paths.dataRoot,
    port: ENGINE_PORT,
    onChange: (status) => {
      lastStatus = status
      logInfo('engine', status.message === undefined ? status.state : `${status.state} — ${status.message}`)
      if (win !== null && !win.isDestroyed()) win.webContents.send('engine:status', status)
    },
    log: (scope, text) => logInfo(scope, text),
    logEngine: (chunk) => logEngine(chunk),
  })

  void supervisor.start()
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#1e1e1e',
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // 考试机上不许开 DevTools（菜单已经没了，但 Ctrl+Shift+I / F12 走的是这条路）
      devTools: false,
      // 桥里需要的几个静态值，走启动参数最省事（同步、无需 IPC 往返）
      additionalArguments: [
        `--hust-log-dir=${paths.logDir}`,
        `--hust-version=${app.getVersion()}`,
        `--hust-sandbox=${sandbox.enabled ? '1' : '0'}`,
        // 主机名：管理端监考页靠它显示"哪一台机器"。渲染进程自己拿不到
        `--hust-machine=${hostname()}`,
      ],
    },
  })

  // 先 restore 再 show：从最小化的上下文（控制台、计划任务）启动时，窗口会继承最小化，
  // 而最小化窗口会被 Chromium 节流——页面定时器停走，倒计时和心跳一起卡住（考试中很致命）
  win.once('ready-to-show', () => {
    if (win === null) return
    if (win.isMinimized()) win.restore()
    win.show()
  })

  // 页面加载完再补发一次当前状态：否则"壳已经 ready、页面才加载"时界面会停在启动中
  win.webContents.on('did-finish-load', () => {
    if (win !== null && !win.isDestroyed()) win.webContents.send('engine:status', lastStatus)
  })

  win.on('closed', () => {
    win = null
  })

  const devUrl = process.env.HUST_EXAM_DEV_URL
  if (devUrl !== undefined && devUrl !== '') {
    logInfo('app', `加载开发服务器 ${devUrl}`)
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(paths.webIndex)
  }
}

app.on('window-all-closed', () => {
  app.quit()
})

// 退出前收干净：不复用的话，引擎一起结束（复用的那个不归我们管）
app.on('before-quit', () => {
  supervisor?.stop()
})
