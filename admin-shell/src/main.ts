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
import { app, BrowserWindow, dialog, ipcMain, Menu, type OpenDialogOptions } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  applyWindowState,
  createLogger,
  focusWindow,
  loadWindowState,
  resolveHomeDir,
  saveWindowState,
  secureWebPreferences,
  takeSingleInstance,
} from '@hust-exam/desktop-kit'
import {
  buildStudents,
  fillPasswordWithId,
  importRosterFile,
  type RosterImport,
  type RosterRole,
} from '@hust-exam/roster-import'
import type { AdminState, AdminStudentRow } from '@hust-exam/shared'
import { ExamServer } from './backend'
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

const HOME = resolveHomeDir({ name: 'hust-exam-admin', explicit: process.env.HUST_EXAM_ADMIN_HOME })
const WINDOW_STATE_PATH = join(HOME, 'window.json')
const SESSION_PATH = join(HOME, 'session.json')

const logger = createLogger({ homeDir: HOME, mainFile: 'shell.log', childFile: 'server.log' })
const bootLog = (line: string): void => logger.boot(line)
const shellLog = (line: string): void => logger.info('shell', line)

bootLog('① main.cjs 已加载')

/** 壳里唯一的一份状态：页面只渲染它，动作都走 invoke 改它 */
interface ShellState {
  dataRoot: string | null
  paper: PaperBrief | null
  roster: RosterImport | null
}

const state: ShellState = { dataRoot: null, paper: null, roster: null }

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

function loadSession(): void {
  try {
    const raw = JSON.parse(readFileSync(SESSION_PATH, 'utf8')) as { dataRoot?: unknown }
    if (typeof raw.dataRoot === 'string' && raw.dataRoot !== '') state.dataRoot = raw.dataRoot
  } catch {
    // 第一次打开没有这个文件
  }
}

function saveSession(): void {
  try {
    writeFileSync(SESSION_PATH, JSON.stringify({ dataRoot: state.dataRoot }), 'utf8')
  } catch {
    // 记不住上次的目录不算故障
  }
}

/** 当前数据根的管理口令；没有目录 / 还没生成 → 空串（调用方按"没有口令"处理）*/
async function currentAdminToken(): Promise<string> {
  if (state.dataRoot === null) return ''
  return (await readAdminToken(state.dataRoot)) ?? ''
}

// ── 快照：页面要的一切 ──────────────────────────────────

async function snapshot(): Promise<unknown> {
  const run = state.dataRoot === null ? null : await readRun(state.dataRoot)
  const ledger = state.dataRoot === null ? null : await probeLedger(state.dataRoot)
  const token = state.dataRoot === null ? null : await readAdminToken(state.dataRoot)
  const probe = await server.probe(token ?? '')
  return {
    version: app.getVersion(),
    dataRoot: state.dataRoot,
    dataRootBase: dataRootBase(),
    paper: state.paper,
    roster: state.roster,
    run,
    ledger,
    server: {
      up: probe.up,
      owned: server.owned,
      // 有服务但管理接口不通 = 口令对不上；`remoteDataRoot` 与 `dataRoot` 不同 = 不是这个场次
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
  installMenu()
  loadSession()
  registerIpc()
  createWindow()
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

    const run = state.dataRoot === null ? null : await readRun(state.dataRoot)
    const status = run?.status ?? 'ready'

    // 已结束：服务停掉就行，批次包与导出随时能再打
    if (status === 'ended') {
      const options: Electron.MessageBoxOptions = {
        type: 'question',
        buttons: ['停服务并关闭', '取消'],
        defaultId: 0,
        cancelId: 1,
        title: '考试已结束',
        message: '考试已结束，关闭管理端会停掉考试服务',
        detail: '批次包与导出不会丢：重新打开管理端、选同一个数据根，就能再打一次。',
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
    const picked = await openOne(['json'])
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
    const picked = await openOne(['xlsx', 'csv', 'json'])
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

  ipcMain.handle('admin:pickDataRoot', async () => {
    const picked = await dialog.showOpenDialog({
      title: '选择这场考试的数据目录（一场考试一个目录）',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: state.dataRoot ?? undefined,
    })
    const dir = picked.filePaths[0]
    if (picked.canceled || dir === undefined) return { ok: false, error: '没有选择目录' }
    state.dataRoot = dir
    saveSession()
    shellLog(`[shell] 数据根 ${dir}`)
    return { ok: true, data: await snapshot() }
  })

  ipcMain.handle('admin:setRoles', async (_event, roles: RosterRole[]) => {
    if (state.roster === null) return { ok: false, error: '还没选名单' }
    const built = buildStudents({
      rows: state.roster.rows,
      roles,
      firstRowNumber: state.roster.firstRowNumber,
    })
    state.roster = { ...state.roster, roles, students: built.students, errors: built.errors }
    return { ok: true, data: state.roster }
  })

  ipcMain.handle('admin:fillPasswordWithId', async () => {
    if (state.roster === null) return { ok: false, error: '还没选名单' }
    const filled = fillPasswordWithId(state.roster.rows, state.roster.roles)
    const built = buildStudents({
      rows: filled.rows,
      roles: filled.roles,
      firstRowNumber: state.roster.firstRowNumber,
    })
    state.roster = {
      ...state.roster,
      rows: filled.rows,
      roles: filled.roles,
      students: built.students,
      errors: built.errors,
    }
    shellLog('[shell] 用学号作为密码（老师点的）')
    return { ok: true, data: state.roster }
  })

  ipcMain.handle('admin:confirmRoster', async () => {
    if (state.dataRoot === null) return { ok: false, error: '先选数据目录' }
    if (state.roster === null) return { ok: false, error: '还没选名单' }
    if (state.roster.errors.length > 0) return { ok: false, error: '名单还有错误，先改好' }
    try {
      const path = await writeRoster(state.dataRoot, state.roster.students)
      shellLog(`[shell] 名单已落盘 ${path}（${state.roster.students.length} 人）`)
      return { ok: true, data: await snapshot() }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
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

  ipcMain.handle('admin:resetDataRoot', async () => {
    if (state.dataRoot === null) return { ok: false, error: '先选数据目录' }
    const removed = await resetDataRoot(state.dataRoot)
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
 * 「准备开始考试」：五步，任一步失败就退回 idle、不留半成品（`管理端.md` §6.1）。
 */
async function prepare(startAt: string, endAt: string): Promise<void> {
  if (state.paper === null) throw new Error('先选试卷')
  if (state.roster === null) throw new Error('先选名单')
  if (state.roster.errors.length > 0) throw new Error('名单还有错误')

  // **新场次由程序自己建目录**：老师不该理解"数据目录"这个概念。
  // 只有"接上一场已经存在的考试"才走 pickDataRoot（那时 state.dataRoot 已经有值）。
  let dataRoot = state.dataRoot
  if (dataRoot === null) {
    dataRoot = await createSessionDir(dataRootBase(), state.paper.examId, new Date())
    state.dataRoot = dataRoot
    saveSession()
    shellLog(`[shell] 新场次目录 ${dataRoot}`)
  }

  await assertPristine(dataRoot)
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
  const run = defaultRun(state.paper.examId, state.paper.title, paperFile, 'students.json', state.paper.durationMin)
  await writeRun(dataRoot, {
    ...run,
    startAt: new Date(Date.parse(startAt)).toISOString(),
    endAt: new Date(Date.parse(endAt)).toISOString(),
  })
  shellLog(`[shell] 场次文件已写：${dataRoot}`)

  // ③ 起服务：已经有同一个场次的服务就接上，别人的（另一个数据根/口令不对）就报错不接管
  const repo = await repoRoot()
  const token = await ensureAdminToken(dataRoot)
  const ensured = await server.ensure({ repo, dataRoot, token })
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
 * 优先级：`config.json` 的 `dataRootBase` → 壳自己的 `data\`。
 * 老师不需要知道它——「关于」弹窗里能看到实际路径。
 */
function dataRootBase(): string {
  try {
    const raw = JSON.parse(readFileSync(join(app.getAppPath(), 'config.json'), 'utf8')) as { dataRootBase?: unknown }
    if (typeof raw.dataRootBase === 'string' && raw.dataRootBase !== '') return raw.dataRootBase
  } catch {
    // 落到下面
  }
  return join(HOME, 'data')
}

/** 仓库根：从 `config.json` 读（打包脚本写）*/
async function repoRoot(): Promise<string> {
  try {
    const raw = JSON.parse(readFileSync(join(app.getAppPath(), 'config.json'), 'utf8')) as { repo?: unknown }
    const repo = typeof raw.repo === 'string' ? raw.repo : ''
    if (repo !== '') return repo
  } catch {
    // 落到下面
  }
  // 开发期：admin-shell 的上一级就是仓库根
  return join(app.getAppPath(), '..')
}

async function openOne(extensions: string[]): Promise<string | null> {
  const options: OpenDialogOptions = {
    title: '选择文件',
    properties: ['openFile'],
    filters: [{ name: extensions.map((e) => e.toUpperCase()).join(' / '), extensions }],
  }
  const picked = await dialog.showOpenDialog(options)
  const file = picked.filePaths[0]
  return picked.canceled || file === undefined ? null : file
}

/**
 * **不要菜单栏**。
 *
 * 客户端早就这么干了（`Menu.setApplicationMenu(null)`）：View 里带着 Reload 与
 * Toggle Developer Tools，管理端虽然不给学生用，但"点了会重载面板"本身就是考场上的噪音；
 * 排查靠日志，不靠这个入口。
 */
function installMenu(): void {
  Menu.setApplicationMenu(null)
}

