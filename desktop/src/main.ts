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
import { app, BrowserWindow, ipcMain } from 'electron'
import { hostname } from 'node:os'
import { join } from 'node:path'
import {
  applyWindowState,
  DEFAULT_WINDOW_STATE,
  enableUiaBridge,
  focusWindow,
  registerUpdateHost,
  removeAppMenu,
  resolveHomeDir,
  secureWebPreferences,
  takeSingleInstance,
} from '@hust-exam/desktop-kit'
import { EngineSupervisor, type EngineStatus } from './engine-supervisor'
import { EDITION, IS_DEBUG } from './edition'
import { bootLog, initLogs, logEngine, logInfo } from './log'
import { resolvePaths } from './paths'
import { decideSandbox } from './sandbox'
import { readServerConfig } from './server-config'
import { discoverServers } from './discovery'

/**
 * 启动第一行就落盘。
 *
 * 为什么需要：壳如果连窗口都没开就退了（双击没反应、任务管理器里也没进程），
 * 常规日志一行都不会有 —— 而 WER 也不会记，事后什么都查不到。
 * boot 日志写在壳自己的目录下；写不进去时 `desktop-kit` 会退到 `%TEMP%`。
 */
const HOME = resolveHomeDir({
  // debug 版用**自己的壳目录**：profile、日志、窗口状态都不与正常版共用，
  // 否则两个版本交替启动时 Chromium profile 会互相踩（ADR-040）
  name: IS_DEBUG ? 'hust-exam-client-debug' : 'hust-exam-client',
  explicit: process.env.HUST_EXAM_CLIENT_HOME,
})
const logs = initLogs(HOME)

bootLog('① main.cjs 已加载')

const paths = resolvePaths(HOME)
// 学生机该连哪台：装机时写进 client.json（或环境变量）。没配也正常——靠局域发现
const serverConfig = readServerConfig(paths)
const ENGINE_PORT = Number(process.env.HUST_EXAM_ENGINE_PORT ?? 5731)

// 沙箱判定必须在 app ready 之前做完（要能 appendSwitch）
const sandbox = decideSandbox()

// 同样必须在 ready 之前：让 Chromium 强制构建无障碍树。只有 ready 之后的
// `setAccessibilitySupportEnabled(true)` 不够 —— 外部 UIA 仍然读不到控件。
enableUiaBridge()

bootLog(
  `② 路径解析完成 版本=${EDITION} dev=${String(paths.dev)} 沙箱=${sandbox.enabled ? 'on' : '降级'}（${sandbox.reason}） userData=${paths.userData}`,
)

// 越早越好：Chromium 的 profile 位置一旦定下就改不了
app.setPath('userData', paths.userData)
bootLog('③ userData 已设置')

let win: BrowserWindow | null = null
let supervisor: EngineSupervisor | null = null
let lastStatus: EngineStatus = { state: 'starting', port: ENGINE_PORT }
/** 全屏锁定开着。由界面按会话阶段驱动（`app/src/session/lock.ts`），壳只照办 */
let locked = false
/** 正在退出：只有它能放行 close，否则锁定会把自己拦在门外 */
let quitting = false

if (!takeSingleInstance({ log: bootLog, onSecond: () => focusWindow(win) })) {
  // 已有一个实例：直接退出，由那个实例把窗口提到前面
  app.quit()
} else {
  void app.whenReady().then(bootstrap)
}

async function bootstrap(): Promise<void> {
  bootLog('④ app ready')
  // 打开 Chromium 的无障碍树。两个用处：
  //  1. 机器可读：排查时能用 UIA 看到界面上的文字（否则盲操作只有截图）
  //  2. 无障碍：真有阅读器需求时不用再改
  // 必须在 app ready 之后调（提前调会抛 "can only be called after app is ready"）。
  app.setAccessibilitySupportEnabled(true)

  // 干掉 Electron 默认菜单（File / Edit / View / Window）。
  // 那不是美观问题：View 里带着 Reload 和 Toggle Developer Tools —— 考试机上学生能开
  // 开发者工具改 DOM、能重载把状态机打回首页。没有菜单就没有这些入口。
  removeAppMenu()

  logInfo('app', `版本 ${app.getVersion()}（${EDITION} 版，dev=${String(paths.dev)}）`)
  logInfo('app', `沙箱 ${sandbox.enabled ? '开' : '关（已降级）'}：${sandbox.reason}`)
  logInfo('app', `前端 ${paths.webIndex}`)
  logInfo('app', `工具链 ${paths.toolsRoot}`)
  logInfo('app', `数据 ${paths.dataRoot}`)
  logInfo('app', `日志 ${logs.main} / ${logs.engine}`)
  logInfo(
    'server',
    serverConfig.url === ''
      ? '服务器地址：未配置（靠局域发现）'
      : `服务器地址：${serverConfig.url}（来自 ${serverConfig.source}${serverConfig.path === null ? '' : `：${serverConfig.path}`}）`,
  )

  ipcMain.handle('engine:status', () => lastStatus)
  // 局域发现：渲染进程是沙箱，UDP 只能在主进程发（契约 §11.1）
  ipcMain.handle('server:discover', (_event, timeoutMs: unknown) => {
    const timeout = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) ? Math.min(Math.max(timeoutMs, 200), 5_000) : undefined
    return discoverServers(timeout)
  })
  // 全屏锁定：界面按阶段决定锁不锁，壳只照办（规格见 notes/design/客户端/全屏锁定.md）
  ipcMain.on('lock:set', (_event, value: unknown) => applyLock(value === true))

  // 检查更新（`发布与更新.md` §3）：只有 release 版有——debug 版没有安装器，
  // 下载到的是分发版安装器，只会让人绕进去。
  if (!IS_DEBUG) {
    const updater = registerUpdateHost({
      product: 'client',
      currentVersion: app.getVersion(),
      installDir: paths.installDir,
      dataDir: paths.dataRoot,
      window: () => win,
      log: (line) => logInfo('update', line),
    })
    void updater.cleanupAtStartup()
  }

  createWindow()

  supervisor = new EngineSupervisor({
    entry: paths.engineEntry,
    toolsRoot: paths.toolsRoot,
    runnerHost: paths.runnerHost,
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

/**
 * 进入 / 退出全屏锁定。
 *
 * 顺序不能反：**进入时先置顶再全屏，退出时先退全屏再撤置顶** —— 反过来做，
 * 切换动画那几百毫秒里窗口既不是全屏、又还压在别人上面。
 *
 * 只做窗口这一层（全屏 / 置顶 / 拒绝关闭）。卷面门控（`gate`）在界面里，两者互不依赖。
 */
function applyLock(next: boolean): void {
  if (next === locked) return
  locked = next
  if (win === null || win.isDestroyed()) return
  if (next) {
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setFullScreen(true)
    logInfo('lock', '进入全屏锁定：全屏 + 置顶 + 拒绝关闭')
    return
  }
  win.setFullScreen(false)
  win.setAlwaysOnTop(false)
  // 解锁后窗口必须在学生眼前：他交完卷要找得到它才能关。
  // 从全屏退回来时窗口偶尔会留在最小化/不可见状态（前台已被别的程序拿走时见过一次）。
  if (win.isMinimized()) win.restore()
  win.show()
  logInfo('lock', '解除全屏锁定')
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#1e1e1e',
    show: false,
    webPreferences: secureWebPreferences({
      preload: join(__dirname, 'preload.cjs'),
      // 考试机上不许开 DevTools（菜单已经没了，但 Ctrl+Shift+I / F12 走的是这条路）
      devTools: false,
      // 桥里需要的几个静态值，走启动参数最省事（同步、无需 IPC 往返）
      additionalArguments: [
        `--hust-log-dir=${paths.logDir}`,
        `--hust-version=${app.getVersion()}`,
        `--hust-sandbox=${sandbox.enabled ? '1' : '0'}`,
        // 主机名：管理端监考页靠它显示"哪一台机器"。渲染进程自己拿不到
        `--hust-machine=${hostname()}`,
        // 装机时写的地址：空串 = 没配，界面只靠局域发现
        `--hust-server-url=${serverConfig.url}`,
        `--hust-server-name=${serverConfig.name}`,
      ],
    }),
  })

  // 先 restore 再 show：从最小化的上下文（控制台、计划任务）启动时窗口会继承最小化，
  // 而最小化窗口会被 Chromium 节流——页面定时器停走，倒计时和心跳一起卡住（考试中很致命）
  win.once('ready-to-show', () => {
    if (win !== null) applyWindowState(win, DEFAULT_WINDOW_STATE)
  })

  // 页面加载完再补发一次当前状态：否则"壳已经 ready、页面才加载"时界面会停在启动中
  win.webContents.on('did-finish-load', () => {
    if (win !== null && !win.isDestroyed()) win.webContents.send('engine:status', lastStatus)
  })

  win.on('closed', () => {
    win = null
  })

  // 锁定期间不许关窗：点 X 与 Alt+F4 都走这里。`quitting` 是唯一的放行条件——
  // 没有它，`app.quit()` 会被我们自己拦下，程序再也退不出去。
  win.on('close', (event) => {
    if (!locked || quitting) return
    event.preventDefault()
    logInfo('lock', '锁定期间点了关闭，已拦下')
    if (win !== null && !win.isDestroyed()) win.webContents.send('lock:close-blocked')
  })

  // 切屏记录：只在锁定期间上报。学生切走去哪儿不重要，重要的是"切过几次"，
  // 所以只记时刻、不记时长，界面上什么都不显示（规格 §3.3）。
  // 壳这边留一行日志：验的时候只能从日志看它到底有没有触发。
  win.on('blur', () => {
    if (!locked) return
    logInfo('lock', '切屏（窗口失焦）')
    if (win !== null && !win.isDestroyed()) win.webContents.send('lock:focus-lost')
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
  // 先撤锁：不撤的话 close 会被拦下，`app.quit()` 永远退不出去
  quitting = true
  supervisor?.stop()
})
