/**
 * 考试服务管理端（Electron 主进程）。
 *
 * 它做四件事：**选卷选名单**（含解析）、**拉起/接上考试服务**、**把场次发布出去**、
 * 关窗时按场次状态收尾。监考页的数据靠页面每秒调 `poll()` 拉。
 *
 * 三条与另外两个壳不同的地方（都写在 `管理端.md` 里）：
 *
 *  1. **`idle` 时服务根本没起**，所以页面必须打在壳里（`file://`），不能靠服务端发页面。
 *  2. **服务可能早就有一个在跑**（崩溃后重开面板，§8.2）：探到就**接上**，不重启、不改时间。
 *  3. **崩溃时服务不许跟着死**：子进程脱离，这里不做自动重启，只在日志里留一行。
 */
import { app, BrowserWindow, dialog, ipcMain, type OpenDialogOptions } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  applyWindowState,
  createLogger,
  focusWindow,
  loadWindowState,
  resolveHomeDir,
  saveWindowState,
  secureWebPreferences,
  removeAppMenu,
  takeSingleInstance,
} from '@hust-exam/desktop-kit'
import { importRosterFile, type RosterImport } from '@hust-exam/roster-import'
import type { AdminBatchResult, AdminState, AdminStudentRow } from '@hust-exam/shared'
import { ExamServer, type ServerLaunch } from './backend'
import {
  assertPristine,
  createSessionDir,
  clearTokens,
  copyPaperInto,
  defaultRun,
  ensureAdminToken,
  probeLedger,
  readAdminToken,
  readPaperBrief,
  readRun,
  resetDataRoot,
  writeRoster,
  writeRun,
  writeServerConfig,
  type PaperBrief,
} from './session'

const ADMIN_PORT = 8081

/**
 * 数据与设定放哪：**跟着软件目录走**——绿色目录下的 `data\`（场次）与 `profile\`
 * （session.json / window.json / logs）。老师不用知道路径，「关于」里能看到。
 *
 * 怎么认出软件目录：打包后的入口是 `<软件目录>\runtime\HUST-Exam-Admin.exe <软件目录>\app`，
 * 所以 `app.getAppPath()` = `<软件目录>\app`，上一级正是软件目录本身（`start-admin.cmd` 在那儿）。
 * 开发期（`electron .`）上一级是仓库，没有 `start-admin.cmd` → 退回用户目录，不在仓库里丢文件。
 *
 * 解压到只读位置（`Program Files`）怎么办：两个目录只要有一个建不出来就**整体**退到
 * `%LOCALAPPDATA%\hust-exam-admin\`，不留一半在软件目录、一半在用户目录。
 */
const softwareDir = dirname(app.getAppPath())
const isGreenDir = existsSync(join(softwareDir, 'start-admin.cmd'))
const usesSoftwareDir =
  isGreenDir && ensureDir(join(softwareDir, 'data')) && ensureDir(join(softwareDir, 'profile'))
const HOME = usesSoftwareDir
  ? join(softwareDir, 'profile')
  : resolveHomeDir({ name: 'hust-exam-admin', explicit: process.env.HUST_EXAM_ADMIN_HOME })
/** 新场次建在这个根下面 */
const DATA_ROOT_BASE = usesSoftwareDir ? join(softwareDir, 'data') : join(HOME, 'data')
const WINDOW_STATE_PATH = join(HOME, 'window.json')
const SESSION_PATH = join(HOME, 'session.json')

const logger = createLogger({ homeDir: HOME, mainFile: 'shell.log', childFile: 'server.log' })
const bootLog = (line: string): void => logger.boot(line)
const shellLog = (line: string): void => logger.info('shell', line)

bootLog('① main.cjs 已加载')

/** 壳里唯一的一份状态：页面只渲染它，动作都走 invoke 改它 */
interface ShellState {
  /**
   * 这个表单是从哪个目录载入的（「打开已有场次」选的，或准备时新建的）。
   *
   * **不是**"当前数据根"那种模式开关：新场次时它是 null，「准备开始考试」才建目录。
   * 启动时**不恢复**它——否则面板会替你站进昨天的场次。
   */
  sourceDir: string | null
  paper: PaperBrief | null
  roster: RosterImport | null
  /** 批次包导出到哪（场次页必填，写进 `run.json` 的 `batchDir`）*/
  batchDir: string | null
}

const state: ShellState = { sourceDir: null, paper: null, roster: null, batchDir: null }

const server = new ExamServer((line) => logger.raw(line))

/**
 * 管理口令**不在这里**：它跟数据根走（`<dataRoot>\admin-token.txt`，见 `管理端.md` §8.2）。
 *
 * 早先是壳生成一串、存进自己的 `session.json`。问题在于起服务的入口不止一个：
 * 开发控制台也会起服务，它拿不到壳的那串口令，于是"服务在跑、管理接口全 403"。
 * 现在谁先起服务谁把口令写进数据根，之后所有入口读同一份。
 */

let win: BrowserWindow | null = null
let closing = false
let busy = false

/**
 * 三个选择框**各自记着上次打开到哪**。
 *
 * 不记的话每次弹框都从系统的「下载」目录开始——老师发来的卷和名单在 U 盘或某个
 * 临时导出的文件夹里，每次都要点半天。`dataRoot` 只在「打开已有场次」时用到，
 * 但也一样记着。
 */
type PickKind = 'paper' | 'roster' | 'dir' | 'batch'
const lastDirs: Record<PickKind, string> = { paper: '', roster: '', dir: '', batch: '' }

function loadSession(): void {
  try {
    const raw = JSON.parse(readFileSync(SESSION_PATH, 'utf8')) as {
      sourceDir?: unknown
      lastDirs?: Partial<Record<PickKind, unknown>>
    }
    // **启动不恢复目录**：恢复就等于替你选了昨天的场次。只记 lastDirs
    for (const kind of ['paper', 'roster', 'dir', 'batch'] as const) {
      const value = raw.lastDirs?.[kind]
      if (typeof value === 'string' && value !== '') lastDirs[kind] = value
    }
  } catch {
    // 第一次打开没有这个文件
  }
}

function saveSession(): void {
  try {
    writeFileSync(
      SESSION_PATH,
      JSON.stringify({ lastDirs }),
      'utf8',
    )
  } catch {
    // 记不住上次的目录不算故障
  }
}

/** 记住"这次从哪个目录选的"，下次同一个选择框就开到那儿 */
function rememberDir(kind: PickKind, pickedPath: string): void {
  lastDirs[kind] = dirname(pickedPath)
  saveSession()
}

/** 当前数据根的管理口令；没有目录 / 还没生成 → 空串（调用方按"没有口令"处理）*/
async function currentAdminToken(): Promise<string> {
  if (state.sourceDir === null) return ''
  return (await readAdminToken(state.sourceDir)) ?? ''
}

// ── 快照：页面要的一切 ──────────────────────────────────

async function snapshot(): Promise<unknown> {
  const run = state.sourceDir === null ? null : await readRun(state.sourceDir)
  const ledger = state.sourceDir === null ? null : await probeLedger(state.sourceDir)
  const token = state.sourceDir === null ? null : await readAdminToken(state.sourceDir)
  const probe = await server.probe(token ?? '')
  return {
    version: app.getVersion(),
    sourceDir: state.sourceDir,
    dataRootBase: dataRootBase(),
    paper: state.paper,
    roster: state.roster,
    batchDir: state.batchDir,
    run,
    ledger,
    server: {
      up: probe.up,
      owned: server.owned,
      // 有服务但管理接口不通 = 口令对不上；`remoteDataRoot` 与 `sourceDir` 不同 = 不是这个场次
      adminOk: probe.adminUp,
      remoteDataRoot: probe.state?.server.dataRoot ?? null,
    },
  }
}

// ── 启动 ────────────────────────────────────────────────

if (!takeSingleInstance({ log: bootLog, onSecond: () => focusWindow(win) })) {
  app.quit()
} else {
  app.on('before-quit', (event) => {
    if (closing) return
    event.preventDefault()
    void requestClose()
  })
  void app.whenReady().then(bootstrap)
}

async function bootstrap(): Promise<void> {
  bootLog('② app ready')
  // 打开无障碍树：排查时能读到界面文字、静默点按钮（另外两个壳也这么做）
  app.setAccessibilitySupportEnabled(true)
  removeAppMenu()
  loadSession()
  registerIpc()
  createWindow()
  // 收卷完成后自动打一次批次包——判据在服务端（`/admin/state` 的 `collection`）
  setInterval(() => void autoBatchTick(), 3000)
}

function createWindow(): void {
  const ws = loadWindowState(WINDOW_STATE_PATH)

  win = new BrowserWindow({
    x: ws.x,
    y: ws.y,
    width: ws.width,
    height: ws.height,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#1e1e1e',
    title: 'HUST 考试系统 · 管理端',
    show: false,
    webPreferences: secureWebPreferences({
      preload: join(__dirname, 'preload.cjs'),
      // 管理端是产品：不给老师开 DevTools 的入口（排查靠日志）
      devTools: false,
    }),
  })

  win.once('ready-to-show', () => {
    if (win !== null) applyWindowState(win, ws)
  })

  win.on('close', (event) => {
    if (closing) return
    event.preventDefault()
    void requestClose()
  })

  win.on('closed', () => {
    win = null
  })

  const devUrl = process.env.HUST_EXAM_ADMIN_DEV_URL
  if (devUrl !== undefined && devUrl !== '') {
    shellLog(`加载开发服务器 ${devUrl}`)
    void win.loadURL(devUrl)
    return
  }

  // 打包后是 `<app>\ui\index.html`；开发期直接读 admin-ui 的构建产物
  const candidates = [
    join(app.getAppPath(), 'ui', 'index.html'),
    join(app.getAppPath(), '..', 'admin-ui', 'dist', 'index.html'),
  ]
  const uiPath = candidates.find((path) => existsSync(path))
  if (uiPath === undefined) {
    shellLog(`找不到页面，试过：${candidates.join(' / ')}`)
    void dialog.showMessageBox({
      type: 'error',
      message: '找不到管理端页面',
      detail: `试过这两个位置：\n${candidates.join('\n')}\n\n先跑一次 pnpm --filter @hust-exam/admin-ui build`,
    })
    return
  }
  shellLog(`加载页面 ${uiPath}`)
  void win.loadFile(uiPath)
}

// ── 关窗：按场次状态三档 ────────────────────────────────

async function requestClose(): Promise<void> {
  if (busy || closing) return
  busy = true
  try {
    const up = (await server.meta(600)) !== null
    if (!up) {
      closing = true
      exitNow()
      return
    }

    const run = state.sourceDir === null ? null : await readRun(state.sourceDir)
    const status = run?.status ?? 'ready'

    // 已结束：服务停掉就行，批次包与导出随时能再打
    if (status === 'ended') {
      // 还在收卷（有人考试中在线 / 还没过迟到余量）时说清"关掉会截断"
      const token = await currentAdminToken()
      const st = token === '' ? null : await adminCall('/admin/state')
      const data = st?.data as AdminState | null
      const collecting = data !== null && !data.collection.done
      const options: Electron.MessageBoxOptions = {
        type: 'question',
        buttons: ['停服务并关闭', '取消'],
        defaultId: 0,
        cancelId: 1,
        title: collecting ? '还在收卷' : '考试已结束',
        message: collecting ? '还有人没交完，关掉会截断他们的提交' : '考试已结束，关闭管理端会停掉考试服务',
        detail: collecting
          ? `考试中且在线 ${data?.collection.onlineInExam ?? 0} 人；` +
            `收卷完成还有 ${data?.collection.readyInSec ?? 0} 秒。\n关掉之后这些提交就交不上来了。`
          : '批次包与导出不会丢：重新打开管理端，从场次列表里选回这一场就能再打一次。',
      }
      const { response } = win === null ? await dialog.showMessageBox(options) : await dialog.showMessageBox(win, options)
      if (response !== 0) return
      closing = true
      await server.stop(await currentAdminToken())
      exitNow()
      return
    }

    // ready / running：这是**中止考试**，必须红框确认
    const warnOptions: Electron.MessageBoxOptions = {
      type: 'warning',
      buttons: ['停服务并关闭', '取消'],
      defaultId: 1,
      cancelId: 1,
      title: status === 'running' ? '关闭管理端？考试还在进行' : '关闭管理端？考试已发布但还没开考',
      message: status === 'running' ? '关闭会中止这场考试' : '关闭会撤销发布',
      detail:
        '① 让所有已登录的学生退出登录 → ② 停止考试服务 → ③ 关闭窗口。\n' +
        '学生的作答每 2 秒已存档；重新打开管理端、重新发布后可以再登录继续。',
    }
    const { response } = win === null ? await dialog.showMessageBox(warnOptions) : await dialog.showMessageBox(win, warnOptions)
    if (response !== 0) return

    closing = true
    const result = await server.stop(await currentAdminToken())
    shellLog(`[shell] 停服务：${result.detail}`)
    exitNow()
  } finally {
    busy = false
  }
}

function exitNow(): void {
  if (win !== null) saveWindowState(WINDOW_STATE_PATH, win)
  app.exit(0)
}

// ── IPC ────────────────────────────────────────────────

function registerIpc(): void {
  ipcMain.handle('admin:snapshot', async () => snapshot())
  ipcMain.handle('admin:refresh', async () => snapshot())

  ipcMain.handle('admin:pickPaper', async () => {
    const picked = await openOne(['json'], 'paper')
    if (picked === null) return { ok: false, error: '没有选择文件' }
    try {
      state.paper = await readPaperBrief(picked)
      shellLog(`[shell] 选中试卷 ${state.paper.fileName}（${state.paper.examId}）`)
      return { ok: true, data: state.paper }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  ipcMain.handle('admin:pickRoster', async () => {
    const picked = await openOne(['xlsx', 'csv', 'json'], 'roster')
    if (picked === null) return { ok: false, error: '没有选择文件' }
    try {
      state.roster = await importRosterFile(picked)
      shellLog(`[shell] 选中名单 ${state.roster.file}（${state.roster.students.length} 人）`)
      return { ok: true, data: state.roster }
    } catch (err) {
      state.roster = null
      return { ok: false, error: (err as Error).message }
    }
  })

  /**
   * 批次包导出到哪。
   *
   * 这一次**确实**要一个目录选择器：它选的是"把这个导出物放到哪"（U 盘/桌面/共享盘），
   * 不是"考试数据在哪"。选完写进 `run.json` 的 `batchDir`，收卷完成后自动打到那里。
   */
  ipcMain.handle('admin:pickBatchDir', async () => {
    const picked = await dialog.showOpenDialog({
      title: '批次包导出到哪个目录（U 盘 / 桌面都行）',
      properties: ['openDirectory', 'createDirectory'],
      ...(lastDirs.batch === '' ? {} : { defaultPath: lastDirs.batch }),
    })
    const dir = picked.filePaths[0]
    if (picked.canceled || dir === undefined) return { ok: false, error: '没有选择目录' }
    state.batchDir = dir
    lastDirs.batch = dir
    saveSession()
    shellLog(`[shell] 批次包位置 ${dir}`)
    return { ok: true, data: await snapshot() }
  })

  /**
   * 「打开已有场次」：选一个目录，**把这一场接回来**。
   *
   * 表单是唯一真相：选了目录就等于把 试卷 / 名单 / 时间 / 批次包位置 都填好；
   * `idle` / `ready` 时老师接着按「准备开始考试」或「撤销发布」。
   *
   * **服务要跟着起来**：`ready` / `running` / `ended` 的场次，页面上的东西（监考表、
   * 收卷账本、批次包）全来自 `/admin/*`。早先这里只读文件、不起服务，于是打开一场
   * 已结束的考试会停在"已结束但不显示任何数据、回到首页也点不动"的死页
   * （2026-11-16 手动测出来）。`idle` 的场次不拉服务——那种场次还没发布。
   */
  ipcMain.handle('admin:openSession', async () => {
    const picked = await dialog.showOpenDialog({
      title: '打开已有场次：选那一场的数据目录',
      properties: ['openDirectory', 'createDirectory'],
      // **从"场次们所在的父目录"打开**：上次要是打开过某一场，默认路径不能是那一场**里面**
      // （那样列表里只有 submissions / tmp，得先退一级才看得到别的场次）
      defaultPath: (() => {
        if (state.sourceDir !== null) return dirname(state.sourceDir)
        if (lastDirs.dir !== '') return lastDirs.dir
        const base = dataRootBase()
        return existsSync(base) ? base : undefined
      })(),
    })
    const dir = picked.filePaths[0]
    if (picked.canceled || dir === undefined) return { ok: false, error: '没有选择目录' }

    state.sourceDir = dir
    // 记住**父目录**：下次还在这一层挑（记场次目录本身就会进到里面去）
    lastDirs.dir = dirname(dir)
    state.paper = null
    state.roster = null
    state.batchDir = null
    autoBatchExamId = null
    const run = await readRun(dir)
    if (run !== null) {
      state.paper = await tryReadPaperBrief(join(dir, run.paperFile))
      state.roster = await tryImportRoster(join(dir, run.rosterFile))
      state.batchDir = run.batchDir ?? null

      // 已发布的场次：把服务接回来（没起就拉起，别人的就报错不接管）
      if (run.status !== 'idle') {
        try {
          const token = await ensureAdminToken(dir)
          const launch = await serverLaunch()
          const ensured = await server.ensure({ dataRoot: dir, token, launch })
          if (!ensured.ok) {
            saveSession()
            return { ok: false, error: ensured.reason }
          }
          shellLog(ensured.adopted ? `[shell] 接上已在跑的服务（${dir}）` : `[shell] 为这一场拉起服务（${dir}）`)
        } catch (err) {
          saveSession()
          return { ok: false, error: `服务起不来：${(err as Error).message}` }
        }
      }

      const rosterText = state.roster === null ? '缺' : `${state.roster.students.length} 人`
      shellLog(`[shell] 打开场次 ${dir}（${run.examId} · ${run.status}；卷 ${state.paper === null ? '缺' : '有'}，名单 ${rosterText}）`)
    } else {
      shellLog(`[shell] 打开目录 ${dir}（里面没有 run.json，按新场次填）`)
    }
    saveSession()
    return { ok: true, data: await snapshot() }
  })



  ipcMain.handle('admin:prepare', async (_event, startAt: string, endAt: string) => {
    try {
      await prepare(startAt, endAt)
      return { ok: true, data: await snapshot() }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  ipcMain.handle('admin:unpublish', async () => {
    const result = await server.stop(await currentAdminToken())
    shellLog(`[shell] 撤销发布：${result.detail}`)
    return { ok: true, data: { detail: result.detail } }
  })

  ipcMain.handle('admin:shutdownServer', async () => {
    const result = await server.stop(await currentAdminToken())
    return { ok: true, data: { detail: result.detail } }
  })

  /**
   * 收卷页的「回到首页」：**结束本场，回场次页准备下一场**。
   *
   * 不是「撤销发布」（那是 ready 时取消同一场）；这里**一个字节都不改旧场次**：
   * `run.json` 仍是 ended，`submissions\` / `batches\` 原样留着。
   * 门禁与服务端的收卷完成判据是同一条——没完成就不让停服务。
   */
  ipcMain.handle('admin:backToHome', async () => {
    if (state.sourceDir === null) return { ok: false, error: '还没有打开场次' }
    const token = await currentAdminToken()
    if (token === '') return { ok: false, error: '管理口令不在（服务没起过？）' }

    const st = await adminCall('/admin/state')
    const data = st.data as AdminState | null
    if (data === null) return { ok: false, error: st.error ?? '连不上管理接口' }
    if (data.run.status !== 'ended') return { ok: false, error: '考试还没结束' }
    if (!data.collection.done) {
      return {
        ok: false,
        error:
          data.collection.onlineInExam > 0
            ? `还有 ${data.collection.onlineInExam} 人在考试中，等他们交完`
            : `收卷还没结束，再等 ${data.collection.readyInSec ?? 0} 秒`,
      }
    }

    // 自动轮询可能还没轮到：这里补打一次，绝不留下"结束了但没包"的场次
    if (data.batch === null) {
      const packed = await adminCall('/admin/batch')
      if (!packed.ok) return { ok: false, error: `批次包没打成功：${packed.error ?? '未知原因'}` }
    }

    await server.stop(token)
    autoBatchExamId = null
    state.sourceDir = null
    state.paper = null
    state.roster = null
    state.batchDir = null
    saveSession()
    shellLog('[shell] 已结束本场，回到场次页')
    return { ok: true, data: await snapshot() }
  })

  ipcMain.handle('admin:resetDataRoot', async () => {
    if (state.sourceDir === null) return { ok: false, error: '还没有打开过场次目录' }
    const removed = await resetDataRoot(state.sourceDir)
    shellLog(`[shell] 清空并重建：删了 ${removed.length} 项`)
    return { ok: true, data: { removed } }
  })

  ipcMain.handle('admin:poll', async () => {
    const stateBody = await adminCall('/admin/state')
    const studentsBody = await adminCall('/admin/students')
    const up = (await server.meta(500)) !== null
    const adminState = stateBody.ok ? (stateBody.data as AdminState) : null
    return {
      state: adminState,
      students: studentsBody.ok ? ((studentsBody.data ?? []) as AdminStudentRow[]) : [],
      server: {
        up,
        owned: server.owned,
        adminOk: adminState !== null,
        remoteDataRoot: adminState?.server.dataRoot ?? null,
      },
    }
  })

  ipcMain.handle('admin:admin', async (_event, path: string, body?: unknown) => adminCall(path, body))
}

/** 通用管理请求：口令留在主进程 */
async function adminCall(
  path: string,
  body?: unknown,
): Promise<{ ok: boolean; status: number; data: unknown; error?: string }> {
  const isGet = !path.endsWith('/prepare') &&
    !path.endsWith('/unpublish') &&
    !path.endsWith('/start') &&
    !path.endsWith('/reschedule') &&
    !path.endsWith('/force-submit') &&
    !path.endsWith('/notice') &&
    !path.endsWith('/kick') &&
    !path.endsWith('/batch') &&
    !path.endsWith('/export')

  const token = await currentAdminToken()
  if (token === '') {
    return { ok: false, status: 0, data: null, error: '还没有管理口令（数据根里没有 admin-token.txt，先发布一次会生成）' }
  }

  try {
    const res = await fetch(`http://127.0.0.1:${ADMIN_PORT}${path}`, {
      method: isGet ? 'GET' : 'POST',
      headers: {
        'x-admin-token': token,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    })
    const text = await res.text()
    let envelope: { ok?: boolean; data?: unknown; error?: { message?: string } } = {}
    try {
      envelope = JSON.parse(text) as typeof envelope
    } catch {
      return { ok: false, status: res.status, data: null, error: `服务端返回的不是 JSON（HTTP ${res.status}）` }
    }
    if (!res.ok || envelope.ok !== true) {
      return { ok: false, status: res.status, data: null, error: envelope.error?.message ?? `HTTP ${res.status}` }
    }
    return { ok: true, status: res.status, data: envelope.data }
  } catch (err) {
    return { ok: false, status: 0, data: null, error: `连不上管理接口（${(err as Error).message}）` }
  }
}

/**
 * 收卷完成后**自动打一次**批次包。
 *
 * 判据在服务端算（`/admin/state` 的 `collection`）：已经 `ended`、过了一个迟到余量、
 * 而且没有"考试中且心跳在线"的人。这里每 3 秒问一次——够用，也不吵。
 *
 * **只自动打一次**：`batches\` 里已经有记录就记下这一场；之后想重打靠收卷页的按钮。
 * 打包位置来自 `run.json` 的 `batchDir`（场次页必填）。
 */
let autoBatchExamId: string | null = null
let autoBatchBusy = false

async function autoBatchTick(): Promise<void> {
  if (busy || closing || autoBatchBusy || state.sourceDir === null) return
  const run = await readRun(state.sourceDir)
  if (run === null || run.status !== 'ended') return
  if (autoBatchExamId === run.examId) return

  const token = await currentAdminToken()
  if (token === '') return

  autoBatchBusy = true
  try {
    const st = await adminCall('/admin/state')
    const data = st.data as AdminState | null
    if (data === null) return
    if (data.batch !== null) {
      autoBatchExamId = run.examId
      return
    }
    if (!data.collection.done) return

    const result = await adminCall('/admin/batch')
    if (!result.ok) {
      shellLog(`[shell] 自动打包失败：${result.error ?? '未知原因'}（下一轮再试）`)
      return
    }
    const info = result.data as AdminBatchResult
    autoBatchExamId = run.examId
    shellLog(`[shell] 收卷完成，批次包已导出 ${info.path}（${info.submitted} 份 / ${info.bytes} 字节）`)
  } finally {
    autoBatchBusy = false
  }
}

/**
 * 「准备开始考试」：五步，任一步失败就退回 idle、不留半成品（`管理端.md` §6.1）。
 */
async function prepare(startAt: string, endAt: string): Promise<void> {
  if (state.paper === null) throw new Error('先选试卷')
  if (state.roster === null) throw new Error('先选名单')
  if (state.roster.errors.length > 0) throw new Error('名单还有错误')
  if (state.batchDir === null || state.batchDir.trim() === '') {
    throw new Error('先选批次包导出位置')
  }

  // **新场次由程序自己建目录**：老师不该理解"数据目录"这个概念。
  // 「打开已有场次」过的目录就用它；没打开过（新场次）就现建一个。`assertPristine` 只兜底。
  let dataRoot = state.sourceDir
  if (dataRoot === null) {
    dataRoot = await createSessionDir(dataRootBase(), state.paper.examId, new Date())
    state.sourceDir = dataRoot
    saveSession()
    shellLog(`[shell] 新场次目录 ${dataRoot}`)
  }

  await assertPristine(dataRoot, state.paper.examId)
  if (Number.isNaN(Date.parse(startAt)) || Number.isNaN(Date.parse(endAt))) {
    throw new Error('开考时刻或结束时刻填得不对')
  }
  if (Date.parse(endAt) <= Date.parse(startAt)) throw new Error('结束时刻必须晚于开考时刻')

  // ① 作废上一场的 token（§6.1 第 0 步）
  await clearTokens(dataRoot)

  // ② 写初始 run.json（status: idle）+ 进程级配置 + 试卷副本 + 名单
  const paperFile = `${state.paper.examId}-paper.json`
  await copyPaperInto(dataRoot, state.paper)
  await writeServerConfig(dataRoot)
  await writeRoster(dataRoot, state.roster.students)
  const run = defaultRun(
    state.paper.examId,
    state.paper.title,
    paperFile,
    'students.json',
    state.paper.durationMin,
    state.batchDir,
  )
  await writeRun(dataRoot, {
    ...run,
    startAt: new Date(Date.parse(startAt)).toISOString(),
    endAt: new Date(Date.parse(endAt)).toISOString(),
  })
  shellLog(`[shell] 场次文件已写：${dataRoot}`)

  // ③ 起服务：已经有同一个场次的服务就接上，别人的（另一个数据根/口令不对）就报错不接管
  const token = await ensureAdminToken(dataRoot)
  const ensured = await server.ensure({ dataRoot, token, launch: await serverLaunch() })
  if (!ensured.ok) throw new Error(ensured.reason)
  if (ensured.adopted) shellLog('[shell] 接上了已经在跑的服务（没有重启它）')

  // ④ 确认它活着且真的是 idle
  const meta = await server.meta(1200)
  if (meta === null) throw new Error('服务起来了但读不到 /api/meta')
  if (meta.status !== 'idle') throw new Error(`服务状态不对（${String(meta.status)}），应该是 idle`)

  // ⑤ 发布
  const published = await adminCall('/admin/prepare')
  if (!published.ok) {
    await server.stop(token)
    throw new Error(`发布失败：${published.error ?? '未知原因'}`)
  }
  shellLog('[shell] 已发布（status: ready）')
}

/**
 * 新场次放哪个根目录下。
 *
 * `DATA_ROOT_BASE` 在文件开头定死了：绿色目录下是 `<软件目录>\data`，只读时是
 * `%LOCALAPPDATA%\hust-exam-admin\data`。**不听 `config.json`**——那是打包机的
 * 绝对路径，换台机器就成了在别人硬盘上丢垃圾。
 */
function dataRootBase(): string {
  ensureDir(DATA_ROOT_BASE)
  return DATA_ROOT_BASE
}

/** 建目录，失败返回 false（只读盘 / 没权限） */
function ensureDir(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true })
    return true
  } catch {
    return false
  }
}

/**
 * 怎么拉起考试服务。
 *
 * - **绿色目录**：用包里自带的那份 `<app>\server\server.mjs`（打包时 esbuild 打成一个文件），
 *   用 Electron 自带的 Node 跑（`ELECTRON_RUN_AS_NODE=1`）——别人的机器上既没有这个仓库，
 *   也不一定装了 Node。这就是客户端壳拉起引擎的同一套办法。
 * - **开发期**：包里没那份 → 用仓库里的 `server/src/index.ts` + PATH 上的 node。
 */
async function serverLaunch(): Promise<ServerLaunch> {
  const bundled = join(app.getAppPath(), 'server', 'server.mjs')
  if (existsSync(bundled)) {
    shellLog(`[server] 用包里自带的服务端 ${bundled}`)
    return {
      command: process.execPath,
      args: [bundled],
      cwd: dirname(bundled),
      env: { ELECTRON_RUN_AS_NODE: '1' },
    }
  }
  const repo = await repoRoot()
  const entry = join(repo, 'server', 'src', 'index.ts')
  if (!existsSync(entry)) {
    throw new Error(
      `这个管理端包里没有考试服务，开发仓库里也没找到：\n  ${entry}\n` +
        '打包时先跑 scripts\\pack_admin.ps1（它会把服务端打进 app\\server）。',
    )
  }
  shellLog(`[server] 用仓库里的服务端 ${entry}`)
  return { command: 'node', args: [entry], cwd: repo, env: {} }
}

/**
 * 仓库根：**只在开发期有意义**（从源码直接拉 `server/src/index.ts`）。
 *
 * 绿色目录里包里自带 `server\server.mjs`，`serverLaunch()` 根本走不到这里，
 * 所以不再从 `config.json` 读——那会把打包机的绝对路径一起带进别人的机器。
 */
async function repoRoot(): Promise<string> {
  return join(app.getAppPath(), '..')
}

/**
 * 从目录里读卷 / 名单，**读不出来就返回 null**。
 *
 * 「打开已有场次」是在回填表单：目录里的卷坏了、名单被删了，都不该把整个动作炸掉——
 * 让表单那一格空着，老师自己重选就是了。
 */
async function tryReadPaperBrief(path: string): Promise<PaperBrief | null> {
  try {
    return await readPaperBrief(path)
  } catch (err) {
    shellLog(`[shell] 目录里的卷读不了（${path}）：${(err as Error).message}`)
    return null
  }
}

async function tryImportRoster(path: string): Promise<RosterImport | null> {
  try {
    return await importRosterFile(path)
  } catch (err) {
    shellLog(`[shell] 目录里的名单读不了（${path}）：${(err as Error).message}`)
    return null
  }
}

async function openOne(extensions: string[], kind: 'paper' | 'roster'): Promise<string | null> {
  const options: OpenDialogOptions = {
    title: '选择文件',
    properties: ['openFile'],
    filters: [{ name: extensions.map((e) => e.toUpperCase()).join(' / '), extensions }],
    // 上次从哪儿选的，这次就开在那儿（不记的话每次都是「下载」目录）
    ...(lastDirs[kind] === '' ? {} : { defaultPath: lastDirs[kind] }),
  }
  const picked = await dialog.showOpenDialog(options)
  const file = picked.filePaths[0]
  if (picked.canceled || file === undefined) return null
  rememberDir(kind, file)
  return file
}


