/**
 * 判题器 Electron 主进程：窗口、文件对话框、起判题 worker、落盘、导出、重跑。
 *
 * 产品逻辑（怎么判）在 `grade.ts` / `worker.ts` / `grader-core`；这里只做
 * "把两份文件拿进来、把结果送到页面、把页面上的改分写回盘"。
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, type OpenDialogOptions, type OpenDialogReturnValue } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync } from 'node:fs'
import { mkdir, readdir, rm, stat, unlink } from 'node:fs/promises'
import { cpus } from 'node:os'
import { dirname, join } from 'node:path'
import { unzipSync } from 'fflate'
import {
  applyWindowState,
  DEFAULT_WINDOW_STATE,
  enableUiaBridge,
  focusWindow,
  loadWindowState,
  registerUpdateHost,
  removeAppMenu,
  saveWindowState,
  secureWebPreferences,
  takeSingleInstance,
} from '@hust-exam/desktop-kit'
import { computeTotal, countProgressUnits, exportBlockers, round2 } from '@hust-exam/grader-core'
import { initSandbox, sandboxSpec, sandboxState, type SandboxState } from '@hust-exam/runner-core'
import type {
  AnswerFile,
  AnswerValue,
  ResultsFile,
  RosterEntry,
  StudentResult,
  SubmissionPackage,
} from '@hust-exam/shared'
import { loadInputsChecked, type LoadedBatch, type LoadedInputs } from './batch.ts'
import { exportResults } from './export.ts'
import { runPreflight } from './preflight.ts'
import { gradingCounts } from './counts.ts'
import { createPauseFallback } from './pause.ts'
import {
  CHANNELS,
  type AdoptPathsResult,
  type AppInfo,
  type ExportRequest,
  type ExportResult,
  type FilePick,
  type GradeProgress,
  type GradeState,
  type PairResult,
  type PairSummary,
  type PreflightResult,
  type RecordDeleteResult,
  type RecordListResult,
  type RerunRequest,
  type RerunResponse,
  type RunSummary,
  type SaveResult,
  type SaveState,
  type ScoreRequest,
  type ScoreResult,
  type StartRequest,
  type StartResult,
  type StudentDetail,
} from './ipc.ts'
import {
  chromiumProfileDir,
  readSettings,
  resolveDataRoot,
  writeSettings,
  type DataRoot,
  type GraderSettings,
  type RecentPair,
} from './settings.ts'
import {
  assembleResults,
  batchDataDir,
  clearRun,
  deleteRecordFolder,
  isSafeBatchId,
  listRecords,
  legacyResultsPath,
  readRecord,
  readRun,
  readSource,
  recordPath,
  writeResults,
  writeRun,
  writeSource,
  type GradeRun,
} from './store.ts'
import type { RerunJob, RerunResult } from './rerun-types.ts'
import type { GradeJob, WorkerMessage } from './protocol.ts'

app.setPath('userData', chromiumProfileDir())
enableUiaBridge()

const BOOT_LOG = process.env.HUST_EXAM_GRADER_BOOT_LOG
function bootLog(message: string): void {
  if (BOOT_LOG === undefined || BOOT_LOG === '') return
  try {
    appendFileSync(BOOT_LOG, `${new Date().toISOString()} ${message}\n`, 'utf8')
  } catch {
    /* 日志失败不影响启动 */
  }
}
process.on('uncaughtException', (error) => bootLog(`uncaught: ${error.stack ?? error.message}`))
process.on('unhandledRejection', (reason) => bootLog(`rejection: ${String(reason)}`))
bootLog('module loaded')

let win: BrowserWindow | null = null
let dataRoot: DataRoot = { dir: '', fallback: false }
let settings: GraderSettings = {}
let windowStateFile = ''
/** 判题器沙箱（strict）：启动时自检一次；`host: null` 时预检拦按钮、不判题 */
let sandbox: SandboxState = { host: null, sid: null, reason: '还没自检' }

let batchPath: string | null = null
let answerPath: string | null = null
let inputs: LoadedInputs | null = null
let results: ResultsFile | null = null
let byStudent = new Map<string, StudentResult>()
let worker: ChildProcess | null = null
/** 暂停兜底只对发起暂停的那个 worker 生效；旧定时器不能杀新 worker */
const pauseFallback = createPauseFallback(() => worker)
let phase: GradeState['phase'] = 'idle'
let stateMessage: string | undefined
let gradedCount = 0
let totalCount = 0
/** 本轮进度格数（小问 + 全部判分用例）；没有进行中的一轮时 0/0 */
let doneUnits = 0
let totalUnits = 0
/** 本轮正在判的学号（学生行显示 `◐`）；结果落盘时移出，暂停/停止时清空 */
const inFlight = new Set<string>()
/** 当前进行中的一轮（暂停/异常后重开还在盘上）；null = 没有进行中的一轮 */
let run: GradeRun | null = null
let runRemaining = 0

/** 当前判题记录的落盘状态（顶栏两行状态里显示）。 */
let savedAt: string | undefined
let dirty = false
let saveError: string | undefined
let sourceError: string | undefined
/** 落盘串行化：学生结果与手动改分都可能同时触发写，排队而不是互相踩 */
let writeChain: Promise<void> = Promise.resolve()
/** source.json 单独排队：它写失败不能拖住判题结果的落盘 */
let sourceChain: Promise<void> = Promise.resolve()
/** 学生结果串行处理：先落结果、再记本轮 done，顺序不能反 */
let resultChain: Promise<void> = Promise.resolve()

/** 同一时间只允许一个重跑；取消靠 kill。 */
let rerunChild: ChildProcess | null = null
let rerunResolve: ((response: RerunResponse) => void) | null = null

if (!takeSingleInstance({ onSecond: () => focusWindow(win) })) {
  bootLog('single-instance lock failed')
  app.quit()
} else {
  bootLog('single-instance ok')
  app.whenReady().then(() => {
    bootLog('app ready')
    return bootstrap()
  })
    .catch((error: unknown) => {
      bootLog(`bootstrap failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
      console.error(`[grader] 启动失败：${error instanceof Error ? error.message : String(error)}`)
      app.quit()
    })
}

app.on('window-all-closed', () => app.quit())
app.on('before-quit', () => {
  stopWorker()
  killRerun()
})

function bootstrap(): void {
  removeAppMenu()
  dataRoot = resolveDataRoot()
  settings = readSettings(dataRoot.dir)
  windowStateFile = join(dataRoot.dir, 'window-state.json')

  registerIpc()
  createWindow()
}

/**
 * 沙箱与工具链的检查放在**预检**里，不在启动里：启动时还没选卷子、不知道要判哪些语言，
 * 那一刻去动整棵工具链的 ACL 只会把窗口拖住（`共享/沙箱.md` §6：打包时授权、启动时校验；
 * `判题流程.md` §2.1：配对后按答案用到的语言逐门检查）。预检不过就禁用批改，不降级（ADR-076）。
 */
async function ensureSandbox(): Promise<SandboxState> {
  const paths = resolveRunnerPaths()
  // probeTemp：真的在容器里往 TEMP 写个文件。`--print-sid` 在 profile 被重建时也会绿，
  // 只有实测写才知道"容器能不能编译/起程序"（2026-11-24 的坑）。
  const next = await initSandbox({ hostPath: paths.runnerHost, toolsRoot: paths.toolsRoot, probeTemp: true })
  console.log(`[grader] 沙箱 ${next.host === null ? `未启用（${next.reason}）` : next.reason}`)
  return next
}

function createWindow(): void {
  const state = loadWindowState(windowStateFile, { ...DEFAULT_WINDOW_STATE, width: 1440, height: 900 })
  win = new BrowserWindow({
    width: state.width,
    height: state.height,
    ...(state.x !== undefined ? { x: state.x } : {}),
    ...(state.y !== undefined ? { y: state.y } : {}),
    minWidth: 1280,
    minHeight: 800,
    backgroundColor: '#1e1e1e',
    show: false,
    webPreferences: secureWebPreferences({
      preload: join(__dirname, 'preload.cjs'),
      devTools: !app.isPackaged,
    }),
  })

  win.once('ready-to-show', () => {
    if (win === null) return
    applyWindowState(win, state)
    win.show()
  })
  win.on('close', (event) => {
    if (phase === 'grading' || phase === 'pausing') {
      event.preventDefault()
      if (win === null) return
      const choice = dialog.showMessageBoxSync(win, {
        type: 'question',
        buttons: ['继续批改', '暂停并关闭'],
        defaultId: 0,
        cancelId: 0,
        title: '批改还没结束',
        message: '关闭窗口会暂停这一轮批改',
        detail: '已经批改完的学生结果都在盘上；下次打开可以从「继续批改」接着跑。',
      })
      if (choice === 1) {
        if (worker !== null && worker.connected) {
          try {
            worker.send({ type: 'cancel' })
          } catch {
            /* 已经退出 */
          }
        }
        setTimeout(() => win?.destroy(), 300)
      }
      return
    }
    if (win !== null) saveWindowState(windowStateFile, win)
    stopWorker()
    killRerun()
  })
  win.on('closed', () => {
    win = null
  })

  // 不在页面上开新窗口、也不让拖放/链接把窗口导航走（拖进来的文件不是入口）
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())

  // 右键菜单：Electron 默认不给菜单，自己搭一份。
  // 判题器**不防复制**（老师要把代码/输出贴进申诉回复），所以只读区也给「复制 / 全选」。
  win.webContents.on('context-menu', (_event, params) => {
    const target = win
    if (target === null || target.isDestroyed()) return
    if (params.isEditable) {
      Menu.buildFromTemplate([
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { type: 'separator' },
        { role: 'selectAll', label: '全选' },
      ]).popup({ window: target })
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

  const devUrl = process.env.HUST_EXAM_GRADER_DEV_URL
  if (devUrl !== undefined && devUrl !== '') {
    console.log(`[grader] 加载开发服务器 ${devUrl}`)
    void win.loadURL(devUrl)
    return
  }

  const candidates = [
    join(app.getAppPath(), 'ui', 'index.html'),
    join(app.getAppPath(), '..', 'grader-ui', 'dist', 'index.html'),
  ]
  const uiPath = candidates.find((path) => existsSync(path))
  if (uiPath === undefined) {
    console.error(`[grader] 找不到页面，试过：${candidates.join(' / ')}`)
    void dialog.showMessageBox({
      type: 'error',
      message: '找不到判题器页面',
      detail: `试过这两个位置：\n${candidates.join('\n')}\n\n先跑一次 pnpm --filter @hust-exam/grader-ui build`,
    })
    return
  }
  console.log(`[grader] 加载页面 ${uiPath}`)
  void win.loadFile(uiPath)
}

function registerIpc(): void {
  // 检查更新（`发布与更新.md` §3）：四个壳共用 `desktop-kit` 的那一套通道，
  // 判题器只交出自己的产品名、安装目录、数据目录与取窗口的函数。
  // 判题器没有"考试进行中不许查"这类禁查状态（判题器入口无不可用状态），所以这里不加条件；
  // 启动时只清已经装过的旧安装包，**不联网** —— 联网只发生在人点「检查更新」之后。
  const updater = registerUpdateHost({
    product: 'grader',
    currentVersion: app.getVersion(),
    installDir: dirname(app.getPath('exe')),
    dataDir: dataRoot.dir,
    window: () => win,
    // 这壳没有 logInfo，只有启动日志 bootLog（配了 HUST_EXAM_GRADER_BOOT_LOG 才落盘）；
    // 同时打一行到控制台，开发时不必设环境变量也能看见。
    log: (line) => {
      bootLog(line)
      console.log(`[grader] ${line}`)
    },
  })
  void updater.cleanupAtStartup()

  ipcMain.handle(CHANNELS.appInfo, (): AppInfo => ({
    version: app.getVersion(),
    dataRoot: dataRoot.dir,
    fallback: dataRoot.fallback,
    settings,
    save: saveState(),
  }))

  ipcMain.handle(CHANNELS.openBatch, async (): Promise<FilePick> => {
    const picked = await pickFile('zip', settings.lastBatchDir, '选择批次包')
    if (picked === undefined) return { status: 'canceled' }
    batchPath = picked
    resetLoaded()
    settings = { ...settings, lastBatchDir: dirname(picked) }
    writeSettings(dataRoot.dir, settings)
    return filePickOf(picked)
  })

  ipcMain.handle(CHANNELS.openAnswer, async (): Promise<FilePick> => {
    const picked = await pickFile('json', settings.lastAnswerDir, '选择答案')
    if (picked === undefined) return { status: 'canceled' }
    answerPath = picked
    resetLoaded()
    settings = { ...settings, lastAnswerDir: dirname(picked) }
    writeSettings(dataRoot.dir, settings)
    return filePickOf(picked)
  })

  ipcMain.handle(CHANNELS.adoptPaths, async (_event, batchRaw: unknown, answerRaw: unknown): Promise<AdoptPathsResult> => {
    const nextBatch = typeof batchRaw === 'string' ? batchRaw : ''
    const nextAnswer = typeof answerRaw === 'string' ? answerRaw : ''
    if (nextBatch === '' || nextAnswer === '') return { ok: false, message: '路径是空的' }
    if (!existsSync(nextBatch) || !existsSync(nextAnswer)) {
      return { ok: false, message: '文件不在了，请重新选择' }
    }
    batchPath = nextBatch
    answerPath = nextAnswer
    resetLoaded()
    return { ok: true, batchPath: nextBatch, answerPath: nextAnswer }
  })

  ipcMain.handle(CHANNELS.pair, async (): Promise<PairResult> => {
    if (worker !== null) {
      return { ok: false, errors: ['批改进行中，先暂停再重新配对'], checks: [], preflight: null }
    }
    if (batchPath === null || answerPath === null) {
      return { ok: false, errors: ['先选批次包和答案'], checks: [], preflight: null }
    }
    const loaded = await loadInputsChecked(batchPath, answerPath)
    if (!loaded.ok) {
      inputs = null
      results = null
      byStudent = new Map()
      run = null
      phase = 'idle'
      gradedCount = 0
      totalCount = 0
      runRemaining = 0
      doneUnits = 0
      totalUnits = 0
      emitState()
      emitSaveState()
      return { ok: false, errors: loaded.errors, checks: loaded.checks, preflight: null }
    }

    inputs = loaded.inputs
    const { batch, answer } = inputs
    const title = batch.meta.examTitle ?? batch.meta.examId
    results = await readRecord(dataRoot.dir, batch.meta.batchId, title, batch.meta.examId)
    if (results !== null) await ensureRecordFile(results)
    byStudent = new Map(results?.students.map((item) => [item.studentId, item]) ?? [])
    run = await readRun(dataRoot.dir, batch.meta.batchId)
    if (run !== null && run.answerSha256 !== answer.sha256) {
      await clearRun(dataRoot.dir, batch.meta.batchId)
      run = null
    }
    if (run !== null && run.done.length >= run.targets.length) {
      await clearRun(dataRoot.dir, batch.meta.batchId)
      run = null
    }
    savedAt = await recordSavedAt(batch.meta.batchId, title, batch.meta.examId)
    dirty = false
    saveError = undefined
    setRunState(run, batch, answer.answer, results)

    const preflight = await preflightNow()
    await rememberSource(batch.meta.batchId, title)
    await cleanupStaleTemps(batch.meta.batchId)
    await cleanupWorkDirs(batch.meta.batchId)
    rememberRecent({
      batchPath,
      answerPath,
      title,
      at: new Date().toISOString(),
    })
    emitState()
    emitSaveState()
    return {
      ok: true,
      summary: buildSummary(batch, answer.answer, answer.sha256, loaded.checks),
      existing: results,
      preflight,
      run:
        run === null
          ? null
          : {
              ...runSummary(run, batch, answer.answer),
            },
    }
  })

  ipcMain.handle(CHANNELS.preflight, async (): Promise<PreflightResult> => preflightNow())

  ipcMain.handle(CHANNELS.records, async (): Promise<RecordListResult> => {
    try {
      return { records: await listRecords(dataRoot.dir) }
    } catch (error) {
      return { ok: false, message: errorText(error) }
    }
  })

  ipcMain.handle(CHANNELS.recordOpen, async (_event, batchIdRaw: unknown): Promise<PairResult> => {
    if (worker !== null) {
      return { ok: false, errors: ['批改进行中，先暂停再打开记录'], checks: [], preflight: null }
    }
    const batchId = typeof batchIdRaw === 'string' ? batchIdRaw : ''
    if (!isSafeBatchId(batchId)) return { ok: false, errors: ['批次号不合法'], checks: [], preflight: null }

    const source = await readSource(dataRoot.dir, batchId)
    if (source === null) {
      return { ok: false, errors: ['这份记录没有来源信息（source.json），找不到批次包与答案'], checks: [], preflight: null }
    }
    if (!existsSync(source.batchPath) || !existsSync(source.answerPath)) {
      return { ok: false, errors: ['批次包或答案已经不在原来的位置，请重新选择两份文件'], checks: [], preflight: null }
    }

    const loaded = await loadInputsChecked(source.batchPath, source.answerPath)
    if (!loaded.ok) {
      return { ok: false, errors: loaded.errors, checks: loaded.checks, preflight: null }
    }
    if (loaded.inputs.batch.meta.batchId !== batchId) {
      return { ok: false, errors: ['这份记录与批次包对不上（批次号不一致）'], checks: loaded.checks, preflight: null }
    }

    inputs = loaded.inputs
    batchPath = source.batchPath
    answerPath = source.answerPath
    const { batch, answer } = inputs
    const title = batch.meta.examTitle ?? batch.meta.examId
    results = await readRecord(dataRoot.dir, batch.meta.batchId, title, batch.meta.examId)
    if (results === null) {
      inputs = null
      batchPath = null
      answerPath = null
      return { ok: false, errors: ['记录文件读不出来'], checks: loaded.checks, preflight: null }
    }
    await ensureRecordFile(results)
    byStudent = new Map(results.students.map((item) => [item.studentId, item]))
    run = await readRun(dataRoot.dir, batch.meta.batchId)
    if (run !== null && run.answerSha256 !== answer.sha256) {
      await clearRun(dataRoot.dir, batch.meta.batchId)
      run = null
    }
    if (run !== null && run.done.length >= run.targets.length) {
      await clearRun(dataRoot.dir, batch.meta.batchId)
      run = null
    }
    savedAt = await recordSavedAt(batch.meta.batchId, title, batch.meta.examId)
    dirty = false
    saveError = undefined
    setRunState(run, batch, answer.answer, results)
    const preflight = await preflightNow()
    await rememberSource(batch.meta.batchId, title)
    await cleanupWorkDirs(batch.meta.batchId)
    emitState()
    emitSaveState()
    return {
      ok: true,
      summary: buildSummary(batch, answer.answer, answer.sha256, loaded.checks),
      existing: results,
      preflight,
      run:
        run === null
          ? null
          : {
              ...runSummary(run, batch, answer.answer),
            },
    }
  })

  ipcMain.handle(CHANNELS.recordDelete, async (_event, batchIdRaw: unknown): Promise<RecordDeleteResult> => {
    const batchId = typeof batchIdRaw === 'string' ? batchIdRaw : ''
    if (inputs !== null && inputs.batch.meta.batchId === batchId) {
      return { ok: false, message: '先回首页，再删除这一批的记录' }
    }
    try {
      await deleteRecordFolder(dataRoot.dir, batchId)
      return { ok: true }
    } catch (error) {
      return { ok: false, message: errorText(error) }
    }
  })

  ipcMain.handle(CHANNELS.studentDetail, async (_event, studentIdRaw: unknown): Promise<StudentDetail> => {
    const studentId = typeof studentIdRaw === 'string' ? studentIdRaw : ''
    if (inputs === null) throw new Error('还没有配对')
    const roster = inputs.batch.students.find((item) => item.studentId === studentId)
    if (roster === undefined) throw new Error(`名单里没有学号 ${studentId}`)
    const detail: StudentDetail = { studentId, name: roster.name, answers: {}, files: {} }
    const submissionBytes = inputs.batch.submissions.get(studentId)
    if (submissionBytes === undefined) {
      const reason = inputs.batch.submissionErrors.get(studentId)
      return { ...detail, ...(reason !== undefined ? { error: reason } : {}) }
    }
    let entries: Record<string, Uint8Array>
    try {
      entries = unzipSync(submissionBytes)
    } catch {
      return { ...detail, error: '提交包打不开' }
    }
    const raw = entries['submission.json']
    if (raw === undefined) return { ...detail, error: '包里没有 submission.json' }
    let pkg: SubmissionPackage
    try {
      pkg = JSON.parse(new TextDecoder().decode(raw)) as SubmissionPackage
    } catch {
      return { ...detail, error: 'submission.json 不是合法 JSON' }
    }
    detail.answers = pkg.answers as Record<string, AnswerValue>
    detail.submission = {
      submittedAt: pkg.submittedAt,
      reason: pkg.reason,
      ...(pkg.edition !== undefined ? { edition: pkg.edition } : {}),
      ...(pkg.debugOverride !== undefined ? { debugOverride: pkg.debugOverride } : {}),
      ...(pkg.client !== undefined ? { client: pkg.client } : {}),
      ...(pkg.events !== undefined ? { events: pkg.events } : {}),
    }
    for (const [entry, bytes] of Object.entries(entries)) {
      const match = /^files\/([^/]+)\/(.+)$/.exec(entry)
      if (match === null) continue
      const subId = match[1]
      const path = match[2]
      if (subId === undefined || path === undefined) continue
      const list = detail.files[subId] ?? {}
      list[path] = new TextDecoder().decode(bytes)
      detail.files[subId] = list
    }
    return detail
  })

  ipcMain.handle(CHANNELS.loadResults, async (): Promise<ResultsFile | null> => {
    if (results !== null) return results
    if (inputs === null) return null
    const title = inputs.batch.meta.examTitle ?? inputs.batch.meta.examId
    results = await readRecord(dataRoot.dir, inputs.batch.meta.batchId, title, inputs.batch.meta.examId)
    return results
  })

  ipcMain.handle(CHANNELS.start, async (_event, requestRaw: unknown): Promise<StartResult> => {
    if (inputs === null) return { status: 'failed', message: '还没有配对' }
    if (worker !== null) return { status: 'failed', message: '已经在批改了' }
    // 旧 worker 已退出、暂停兜底定时器可能还在；起新 worker 前先清掉
    pauseFallback.clear()
    const request = (requestRaw ?? {}) as StartRequest
    const { batch, answer } = inputs
    const preflight = await preflightNow()
    if (!preflight.ok) {
      return { status: 'failed', message: preflight.issues.map((item) => item.message).join('；') }
    }

    const sandboxForRun = sandboxSpec()
    if (sandboxForRun === undefined) {
      return { status: 'failed', message: `判题器沙箱未就绪：${sandboxState().reason}` }
    }

    if (results === null) {
      results = assembleResults({
        batch,
        answer: answer.answer,
        byStudent,
        answerSha256: answer.sha256,
        machine: cpus().length > 0 ? process.env.COMPUTERNAME : undefined,
      })
      const saved = await persist()
      if (saved.status === 'failed') return { status: 'failed', message: saved.message }
    }

    // 答案换了，上一轮作废；本轮从头来。
    if (run !== null && run.answerSha256 !== answer.sha256) {
      await clearRun(dataRoot.dir, batch.meta.batchId)
      run = null
    }

    let targets: string[]
    if (request.studentIds !== undefined) {
      const wanted = [...new Set(request.studentIds)]
      const unknown = wanted.filter((id) => !batch.students.some((item) => item.studentId === id))
      if (unknown.length > 0) {
        return { status: 'failed', message: `名单里没有这些学号：${unknown.join('、')}` }
      }
      if (run !== null) {
        await clearRun(dataRoot.dir, batch.meta.batchId)
        run = null
      }
      targets = wanted
      if (targets.length === 0) return { status: 'failed', message: '没有要批改的学生' }
      run = newRun(answer.sha256, targets)
      try {
        await writeRun(dataRoot.dir, batch.meta.batchId, run)
      } catch (error) {
        run = null
        return { status: 'failed', message: `写本轮进度失败：${errorText(error)}` }
      }
    } else if (run !== null) {
      targets = run.targets.filter((id) => !run!.done.includes(id))
      if (targets.length === 0) {
        await clearRun(dataRoot.dir, batch.meta.batchId)
        run = null
        phase = 'done'
        runRemaining = 0
        gradedCount = results.studentCount
        totalCount = results.studentCount
        doneUnits = totalUnits
        emitState()
        return { status: 'failed', message: '这一轮已经批改完了' }
      }
    } else {
      const pending = results.students.filter((item) => item.status === 'pending').map((item) => item.studentId)
      targets = pending.length > 0 ? pending : batch.students.map((item) => item.studentId)
      if (targets.length === 0) return { status: 'failed', message: '没有要批改的学生' }
      run = newRun(answer.sha256, targets)
      try {
        await writeRun(dataRoot.dir, batch.meta.batchId, run)
      } catch (error) {
        return { status: 'failed', message: `写本轮进度失败：${errorText(error)}` }
      }
    }

    // 上一轮中断留下的工作区先清掉；没 worker 在跑，删它是安全的。
    if (run === null) return { status: 'failed', message: '本轮进度不可用' }
    const units = runUnitTotals(run, batch, answer.answer)
    doneUnits = units.doneUnits
    totalUnits = units.totalUnits
    inFlight.clear()
    await cleanupWorkDirs(batch.meta.batchId)
    const dataDir = batchDataDir(dataRoot.dir, batch.meta.batchId)
    const workRoot = join(dataDir, 'tmp')
    await mkdir(workRoot, { recursive: true })
    const paths = resolveRunnerPaths()
    const concurrency = Math.max(1, Math.min(4, cpus().length))

    const job: GradeJob = {
      batchPath: batchPath ?? '',
      answerPath: answerPath ?? '',
      workRoot,
      ...paths,
      concurrency,
      studentIds: targets,
      sandbox: sandboxForRun,
      baselineUnits: doneUnits,
      totalUnits,
    }

    const child = spawn(process.execPath, [join(__dirname, 'grade-worker.mjs')], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    })
    worker = child
    phase = 'grading'
    stateMessage = undefined
    gradedCount = run.done.length
    totalCount = run.targets.length
    runRemaining = totalCount - gradedCount
    emitState()

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => console.log(`[grader-worker] ${chunk.trimEnd()}`))
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => console.error(`[grader-worker] ${chunk.trimEnd()}`))

    child.on('message', (message: WorkerMessage) => handleWorkerMessage(child, message))
    child.on('error', (error) => {
      if (worker !== child) return
      phase = 'error'
      stateMessage = `判题进程出错：${errorText(error)}`
      emitState()
    })

    child.on('exit', (code) => {
      if (worker !== child) return
      // 这个 worker 已经退出，它的暂停兜底不再有意义
      pauseFallback.clear()
      worker = null
      if (phase === 'grading' || phase === 'pausing') {
        phase = code === 0 ? 'paused' : 'error'
        if (phase === 'error') stateMessage = `判题进程退出（${String(code)}）`
        emitState()
      }
    })

    child.send({ type: 'start', job })
    return {
      status: 'started',
      gradedCount,
      totalCount,
      runRemaining,
      runPending: targets,
      doneUnits,
      totalUnits,
    }
  })

  ipcMain.handle(CHANNELS.stop, (): void => {
    if (worker === null) {
      pauseFallback.clear()
      return
    }
    const stopping = worker
    phase = 'pausing'
    emitState()
    try {
      if (stopping.connected) stopping.send({ type: 'cancel' })
    } catch {
      /* 已经退出 */
    }
    // 先让 worker 自己收（cancel 里会给 runner 3 秒）；5 秒后才强杀。
    // 只杀「发起暂停时的那个 worker」：暂停后 5 秒内点继续会起新 worker。
    pauseFallback.arm(stopping, () => {
      if (worker !== stopping) return
      worker.kill()
      worker = null
      phase = 'paused'
      gradedCount = run?.done.length ?? gradedCount
      totalCount = run?.targets.length ?? totalCount
      runRemaining = run === null ? 0 : run.targets.length - run.done.length
      emitState()
    })
  })

  ipcMain.handle(CHANNELS.score, async (_event, requestRaw: unknown): Promise<ScoreResult> => {
    if (phase === 'grading' || phase === 'pausing' || (run !== null && phase !== 'done')) {
      return { ok: false, message: '这一轮还没批改完，不能改分' }
    }
    const request = requestRaw as ScoreRequest
    if (results === null) return { ok: false, message: '还没有判题记录' }
    const student = results.students.find((item) => item.studentId === request.studentId)
    if (student === undefined) return { ok: false, message: '找不到这个学生' }
    if (student.status === 'pending') return { ok: false, message: '还没判，不能改分' }
    const value = Number(request.value)
    if (!Number.isFinite(value)) return { ok: false, message: '分数不是数字' }
    const rounded = round2(value)

    if (request.target === 'total') {
      if (rounded < 0 || rounded > results.maxTotal) return { ok: false, message: `总分需在 0–${results.maxTotal}` }
      student.manualTotal = rounded
      student.total = computeTotal(student.subs, rounded)
      // 交卷损坏的学生：老师手动给分 = 已处理，导出不再拦它。
      if (student.status === 'error') student.resolved = true
    } else {
      const sub = student.subs.find((item) => item.subId === request.target)
      if (sub === undefined) return { ok: false, message: '找不到这个小问' }
      if (rounded < 0 || rounded > sub.max) return { ok: false, message: `小问分需在 0–${sub.max}` }
      sub.score = rounded
      sub.manual = true
      delete student.manualTotal
      student.total = computeTotal(student.subs)
    }

    byStudent.set(student.studentId, student)
    dirty = true
    await persist()
    if (results === null) return { ok: false, message: '保存判题记录失败' }
    return { ok: true, results }
  })

  ipcMain.handle(CHANNELS.save, async (): Promise<SaveResult> => {
    if (inputs === null || results === null) return { status: 'failed', message: '还没有判题记录' }
    return persist()
  })

  ipcMain.handle(CHANNELS.exportResults, async (_event, requestRaw: unknown): Promise<ExportResult> => {
    if (results === null) return { status: 'failed', message: '还没有判题记录' }
    const blockers = currentExportBlockers()
    if (blockers.length > 0) return { status: 'failed', message: blockers.join('；') }
    if (dirty) {
      const saved = await persist()
      if (saved.status === 'failed') return { status: 'failed', message: saved.message }
    }

    const request = (requestRaw ?? {}) as ExportRequest
    const format = request.format === 'csv' ? 'csv' : 'xlsx'
    const picked = await showOpenDialog({
      title: '选择导出目录',
      defaultPath: settings.exportDir ?? dirname(batchPath ?? dataRoot.dir),
      properties: ['openDirectory', 'createDirectory'],
    })
    if (picked.canceled || picked.filePaths[0] === undefined) return { status: 'canceled' }
    const outDir = picked.filePaths[0]
    settings = { ...settings, exportDir: outDir }
    writeSettings(dataRoot.dir, settings)
    try {
      const path = await exportResults(results, outDir, format)
      return { status: 'exported', path, at: new Date().toISOString() }
    } catch (error) {
      return { status: 'failed', message: errorText(error) }
    }
  })

  ipcMain.handle(CHANNELS.rerun, async (_event, requestRaw: unknown): Promise<RerunResponse> => {
    if (inputs === null) return { status: 'failed', message: '还没有配对' }
    if (phase === 'grading' || phase === 'pausing' || (run !== null && phase !== 'done')) {
      return { status: 'failed', message: '这一轮还没批改完，不能重跑' }
    }
    if (rerunChild !== null) return { status: 'failed', message: '已经在重跑了' }

    const request = requestRaw as RerunRequest
    if (typeof request?.studentId !== 'string' || typeof request?.subId !== 'string') {
      return { status: 'failed', message: '参数不完整' }
    }
    const key = inputs.answer.answer.subs[request.subId]
    if (key === undefined || key.kind !== 'code') return { status: 'failed', message: '这不是一道编程题' }

    const sandboxForRun = sandboxSpec()
    if (sandboxForRun === undefined) {
      return { status: 'failed', message: `判题器沙箱未就绪：${sandboxState().reason}` }
    }

    const paths = resolveRunnerPaths()
    const job: RerunJob = {
      batchPath: batchPath ?? '',
      answerPath: answerPath ?? '',
      workRoot: join(batchDataDir(dataRoot.dir, inputs.batch.meta.batchId), 'rerun'),
      ...paths,
      studentId: request.studentId,
      subId: request.subId,
      ...(request.caseName !== undefined ? { caseName: request.caseName } : {}),
      sandbox: sandboxForRun,
    }

    return new Promise<RerunResponse>((resolvePromise) => {
      let settled = false
      const finish = (response: RerunResponse): void => {
        if (settled) return
        settled = true
        rerunResolve = null
        rerunChild = null
        resolvePromise(response)
      }
      rerunResolve = finish

      const child = spawn(process.execPath, [join(__dirname, 'rerun-worker.mjs')], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
      })
      rerunChild = child
      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stderr?.on('data', (chunk: string) => console.error(`[grader-rerun] ${chunk.trimEnd()}`))

      child.on('message', (message: { type?: string; result?: RerunResult; message?: string }) => {
        if (message.type === 'done' && message.result !== undefined) finish(message.result)
        else if (message.type === 'fatal') finish({ status: 'failed', message: message.message ?? '重跑失败' })
      })
      child.on('error', (error) => finish({ status: 'failed', message: errorText(error) }))
      child.on('exit', (code) => {
        if (settled) return
        finish({ status: 'failed', message: `重跑进程退出（${String(code)}）` })
      })

      child.send({ type: 'start', job })
      setTimeout(() => {
        if (settled) return
        child.kill()
        finish({ status: 'failed', message: '重跑超时（120 秒）' })
      }, 120_000).unref()
    })
  })

  ipcMain.handle(CHANNELS.rerunCancel, (): void => {
    const child = rerunChild
    if (child === null) return
    child.kill()
    const resolvePromise = rerunResolve
    rerunChild = null
    rerunResolve = null
    resolvePromise?.({ status: 'cancelled' })
  })

  ipcMain.handle(CHANNELS.reset, (): void => {
    stopWorker()
    killRerun()
    batchPath = null
    answerPath = null
    resetLoaded()
    clearRecordState()
    phase = 'idle'
    gradedCount = 0
    totalCount = 0
    runRemaining = 0
    doneUnits = 0
    totalUnits = 0
    inFlight.clear()
    emitState()
    emitSaveState()
  })
}

function buildSummary(
  batch: LoadedBatch,
  answer: AnswerFile,
  answerSha256: string,
  checks: PairSummary['checks'],
): PairSummary {
  const maxTotal = round2(Object.values(answer.subs).reduce((sum, key) => sum + key.max, 0))
  const students: RosterEntry[] = batch.students.map((item) => ({ studentId: item.studentId, name: item.name }))
  return {
    batchId: batch.meta.batchId,
    examId: batch.meta.examId,
    ...(batch.meta.examTitle !== undefined ? { examTitle: batch.meta.examTitle } : {}),
    studentCount: batch.students.length,
    maxTotal,
    paperSha256: batch.meta.paperSha256,
    answerSha256,
    paper: batch.paper,
    students,
    checks,
  }
}

function currentRecordPath(): string | null {
  if (inputs === null) return null
  const { batch } = inputs
  return recordPath(dataRoot.dir, batch.meta.batchId, batch.meta.examTitle ?? batch.meta.examId, batch.meta.examId)
}

async function recordSavedAt(batchId: string, title: string, fallback: string): Promise<string | undefined> {
  const next = await stat(recordPath(dataRoot.dir, batchId, title, fallback)).catch(() => null)
  if (next !== null) return next.mtime.toISOString()
  const legacy = await stat(legacyResultsPath(dataRoot.dir, batchId)).catch(() => null)
  return legacy?.mtime.toISOString()
}

function saveState(): SaveState {
  // 还没有判题记录时不要显示路径：那时文件根本不存在
  const path = results === null ? null : currentRecordPath()
  return {
    ...(path !== null ? { path } : {}),
    ...(savedAt !== undefined && results !== null ? { savedAt } : {}),
    dirty,
    ...(saveError !== undefined ? { error: saveError } : {}),
    ...(sourceError !== undefined ? { sourceError } : {}),
  }
}

function emitSaveState(): void {
  send(CHANNELS.saveState, saveState())
}

/** 串行落盘；每次都在队列执行时重新拼结果，保证写进去的是最新内存状态。 */
function queuePersist(): Promise<void> {
  writeChain = writeChain
    .then(async () => {
      if (inputs === null) return
      const path = currentRecordPath()
      if (path === null) return
      const next = assembleResults({
        batch: inputs.batch,
        answer: inputs.answer.answer,
        byStudent,
        answerSha256: inputs.answer.sha256,
        machine: process.env.COMPUTERNAME,
      })
      await writeResults(path, next)
      // 老记录叫 results.json：新名字写成功之后把旧文件清掉，不留下两份
      const legacy = legacyResultsPath(dataRoot.dir, next.batchId)
      if (existsSync(legacy)) await unlink(legacy).catch(() => undefined)
      results = next
      savedAt = new Date().toISOString()
      dirty = false
      saveError = undefined
      emitSaveState()
    })
    .catch((error: unknown) => {
      saveError = errorText(error)
      dirty = true
      emitSaveState()
    })
  return writeChain
}

async function persist(): Promise<SaveResult> {
  if (inputs === null || results === null) return { status: 'failed', message: '还没有判题记录' }
  await queuePersist()
  const path = currentRecordPath()
  if (saveError !== undefined || path === null) {
    return { status: 'failed', message: saveError ?? '记录路径不可用' }
  }
  return { status: 'saved', path, savedAt: savedAt ?? new Date().toISOString() }
}

/** 老的 `results.json` 就地升级成带标题的新名字；升级失败不影响打开。 */
async function ensureRecordFile(current: ResultsFile): Promise<void> {
  const path = currentRecordPath()
  if (path === null) return
  try {
    if (!existsSync(path)) await writeResults(path, current)
    const legacy = legacyResultsPath(dataRoot.dir, current.batchId)
    if (existsSync(legacy)) await unlink(legacy).catch(() => undefined)
  } catch (error) {
    bootLog(`ensure record failed: ${errorText(error)}`)
  }
}

function currentExportBlockers(): string[] {
  const unresolvedErrorCount =
    results?.students.filter((item) => item.status === 'error' && item.resolved !== true).length ?? 0
  return exportBlockers({
    paired: inputs !== null,
    phase,
    studentCount: results?.studentCount ?? 0,
    pendingCount: results?.pendingCount ?? 0,
    unresolvedErrorCount,
    runRemaining,
    dirty,
  })
}

async function rememberSource(batchId: string, title: string): Promise<void> {
  if (batchPath === null || answerPath === null) return
  const source = { batchPath, answerPath, title, at: new Date().toISOString() }
  sourceChain = sourceChain.then(async () => {
    let lastError: unknown
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await writeSource(dataRoot.dir, batchId, source)
        sourceError = undefined
        emitSaveState()
        return
      } catch (error) {
        lastError = error
        await new Promise((resolve) => setTimeout(resolve, 120))
      }
    }
    sourceError = `来源信息写入失败：${errorText(lastError)}`
    bootLog(`write source failed: ${errorText(lastError)}`)
    emitSaveState()
  })
  await sourceChain
}

/** 上一次写被打断时可能留下 `.tmp-*`；配对时清一次。 */
async function cleanupStaleTemps(batchId: string): Promise<void> {
  const dir = batchDataDir(dataRoot.dir, batchId)
  try {
    const names = await readdir(dir)
    for (const name of names) {
      if (!name.includes('.tmp-')) continue
      await unlink(join(dir, name)).catch(() => undefined)
    }
  } catch {
    /* 目录还不存在 */
  }
}

function resetLoaded(): void {
  inputs = null
  results = null
  byStudent = new Map()
  run = null
  runRemaining = 0
  doneUnits = 0
  totalUnits = 0
  phase = 'idle'
  stateMessage = undefined
}

function clearRecordState(): void {
  savedAt = undefined
  dirty = false
  saveError = undefined
  sourceError = undefined
}

function newRun(answerSha256: string, targets: string[]): GradeRun {
  return {
    id: randomUUID(),
    answerSha256,
    startedAt: new Date().toISOString(),
    targets: [...targets],
    done: [],
  }
}

function setRunState(
  next: GradeRun | null,
  batch: LoadedBatch,
  answer: AnswerFile,
  existing: ResultsFile | null,
): void {
  run = next
  stateMessage = undefined
  if (run !== null) {
    gradedCount = run.done.length
    totalCount = run.targets.length
    runRemaining = totalCount - gradedCount
    const units = runUnitTotals(run, batch, answer)
    doneUnits = units.doneUnits
    totalUnits = units.totalUnits
    phase = runRemaining > 0 ? 'paused' : 'done'
    return
  }
  phase = existing === null ? 'idle' : existing.pendingCount > 0 ? 'paused' : 'done'
  gradedCount = existing?.gradedCount ?? 0
  totalCount = batch.students.length
  runRemaining = phase === 'paused' ? (existing?.pendingCount ?? 0) : 0
  doneUnits = 0
  totalUnits = 0
}

/** 本轮格数：只算有提交的学生（缺考 / 校验不过的提交不占格）。 */
function runUnitTotals(
  next: GradeRun,
  batch: LoadedBatch,
  answer: AnswerFile,
): { doneUnits: number; totalUnits: number } {
  const perStudent = countProgressUnits(batch.paper, answer)
  const submitted = (ids: string[]): number => ids.filter((id) => batch.submissions.has(id)).length
  return {
    doneUnits: perStudent.units * submitted(next.done),
    totalUnits: perStudent.units * submitted(next.targets),
  }
}

function runSummary(next: GradeRun, batch: LoadedBatch, answer: AnswerFile): RunSummary {
  return {
    done: next.done.length,
    total: next.targets.length,
    pending: next.targets.filter((id) => !next.done.includes(id)),
    ...runUnitTotals(next, batch, answer),
  }
}

async function preflightNow(): Promise<PreflightResult> {
  if (inputs === null) {
    return { ok: false, issues: [{ code: 'no-input', message: '还没有配对' }], languages: [] }
  }
  try {
    // 沙箱/工具链在这里自检：此时已经知道答案用哪几门语言（判题流程 §2.1）。
    sandbox = await ensureSandbox()
    return await runPreflight({
      answer: inputs.answer.answer,
      paths: resolveRunnerPaths(),
      dataRoot: dataRoot.dir,
      batchId: inputs.batch.meta.batchId,
      sandbox,
    })
  } catch (error) {
    return {
      ok: false,
      issues: [{ code: 'preflight', message: `环境预检失败：${errorText(error)}` }],
      languages: [],
    }
  }
}

/** 上一次判题被打断时留下的临时工作区；开始/打开时清掉。 */
async function cleanupWorkDirs(batchId: string): Promise<void> {
  const dir = batchDataDir(dataRoot.dir, batchId)
  for (const name of ['tmp', 'rerun']) {
    await rm(join(dir, name), { recursive: true, force: true }).catch((error: unknown) => {
      bootLog(`cleanup ${name} failed: ${errorText(error)}`)
    })
  }
}

function handleWorkerMessage(child: ChildProcess, message: WorkerMessage): void {
  if (message.type === 'progress') {
    // `x` 取本轮 `done`（真的是"已落盘"），不要把它和 worker 的本轮增量相加——那会算成 6/4。
    const counts = gradingCounts({
      runDone: run === null ? null : run.done.length,
      runTargets: run === null ? null : run.targets.length,
      messageGraded: message.gradedCount,
      messageTotal: message.totalCount,
    })
    gradedCount = counts.gradedCount
    totalCount = counts.totalCount
    runRemaining = counts.runRemaining
    doneUnits = message.doneUnits
    totalUnits = message.totalUnits
    inFlight.add(message.studentId)
    emitProgress({ ...message, gradedCount, totalCount })
    emitState()
    return
  }

  if (message.type === 'student') {
    resultChain = resultChain
      .then(() => onStudentResult(child, message.result))
      .catch((error: unknown) => {
        bootLog(`handle student failed: ${errorText(error)}`)
        saveError = errorText(error)
        emitSaveState()
      })
    return
  }

  if (message.type === 'fatal') {
    resultChain = resultChain
      .then(async () => {
        if (worker !== child) return
        phase = 'error'
        stateMessage = message.message
        gradedCount = run?.done.length ?? gradedCount
        totalCount = run?.targets.length ?? totalCount
        runRemaining = run === null ? 0 : run.targets.length - run.done.length
        emitState()
        stopWorker()
      })
      .catch(() => undefined)
    return
  }

  if (message.type === 'cancelled') {
    resultChain = resultChain
      .then(async () => {
        if (worker !== child) return
        phase = 'paused'
        gradedCount = run?.done.length ?? gradedCount
        totalCount = run?.targets.length ?? totalCount
        runRemaining = run === null ? 0 : run.targets.length - run.done.length
        emitState()
        stopWorker()
      })
      .catch(() => undefined)
    return
  }

  if (message.type === 'done') {
    resultChain = resultChain
      .then(async () => {
        if (worker !== child) return
        await persist()
        if (run !== null && run.done.length >= run.targets.length) {
          await clearRun(dataRoot.dir, inputs!.batch.meta.batchId)
          run = null
          phase = 'done'
          gradedCount = results?.studentCount ?? gradedCount
          totalCount = results?.studentCount ?? totalCount
          runRemaining = 0
          doneUnits = totalUnits
        } else if (run !== null) {
          phase = 'paused'
          stateMessage = `本轮还有 ${run.targets.length - run.done.length} 人没批改完`
          runRemaining = run.targets.length - run.done.length
        } else {
          phase = 'done'
          runRemaining = 0
        }
        emitState()
        emitSaveState()
        stopWorker()
      })
      .catch((error: unknown) => {
        bootLog(`finish run failed: ${errorText(error)}`)
        phase = 'paused'
        stateMessage = '本轮结果落盘失败，先保存再继续'
        emitState()
        stopWorker()
      })
  }
}

async function onStudentResult(child: ChildProcess, result: StudentResult): Promise<void> {
  if (worker !== child || inputs === null) return
  // 重判是整份替换：不再 merge 旧的手动分/留痕。
  byStudent.set(result.studentId, result)
  inFlight.delete(result.studentId)
  dirty = true
  const saved = await persist()
  if (saved.status === 'failed') {
    emitState()
    emitSaveState()
    return
  }
  if (run !== null) {
    if (!run.done.includes(result.studentId)) run.done.push(result.studentId)
    try {
      await writeRun(dataRoot.dir, inputs.batch.meta.batchId, run)
    } catch (error) {
      // 结果已经落盘；本轮进度没记上，续批时这个学生会重判一次（安全）。
      bootLog(`write run failed: ${errorText(error)}`)
    }
    gradedCount = run.done.length
    totalCount = run.targets.length
    runRemaining = Math.max(0, totalCount - gradedCount)
  }
  emitState()
  emitSaveState()
  send(CHANNELS.student, result)
}

function stopWorker(): void {
  // 停了就没有"正在判"的人；学生行不该留 ◐
  inFlight.clear()
  if (worker === null) return
  const child = worker
  worker = null
  try {
    if (child.connected) child.send({ type: 'cancel' })
  } catch {
    /* 已经退出 */
  }
  setTimeout(() => {
    if (!child.killed) child.kill()
  }, 1000).unref()
}

function killRerun(): void {
  const child = rerunChild
  if (child === null) return
  rerunChild = null
  const resolvePromise = rerunResolve
  rerunResolve = null
  child.kill()
  resolvePromise?.({ status: 'cancelled' })
}

function emitState(): void {
  const runPending = run === null ? [] : run.targets.filter((id) => !run!.done.includes(id))
  const state: GradeState = {
    phase,
    gradedCount,
    totalCount,
    runRemaining,
    runPending,
    inFlight: [...inFlight],
    doneUnits,
    totalUnits,
    ...(stateMessage !== undefined ? { message: stateMessage } : {}),
  }
  send(CHANNELS.state, state)
}

function emitProgress(progress: GradeProgress): void {
  send(CHANNELS.progress, progress)
}

function send(channel: string, payload: unknown): void {
  if (win !== null && !win.isDestroyed()) win.webContents.send(channel, payload)
}

function rememberRecent(pair: RecentPair): void {
  const recent = [pair, ...(settings.recent ?? []).filter((item) => item.batchPath !== pair.batchPath)].slice(0, 10)
  settings = { ...settings, recent }
  writeSettings(dataRoot.dir, settings)
}

function resolveRunnerPaths(): {
  toolsRoot: string
  languagesDir: string
  runtimeDir: string
  installRoot: string
  runnerHost: string
} {
  const toolsRoot = process.env.HUST_EXAM_TOOLS ?? join(process.resourcesPath, 'tools')
  const runnerCore = process.env.HUST_EXAM_GRADER_RUNNER_CORE ?? join(process.resourcesPath, 'runner-core')
  const runnerHost =
    process.env.HUST_EXAM_RUNNER_HOST ??
    (app.isPackaged
      ? join(process.resourcesPath, 'runner-host.exe')
      : join(app.getAppPath(), 'resources', 'runner-host.exe'))
  return {
    toolsRoot,
    languagesDir: join(runnerCore, 'languages'),
    runtimeDir: join(runnerCore, 'runtime'),
    installRoot: join(toolsRoot, '..'),
    runnerHost,
  }
}

async function pickFile(ext: 'zip' | 'json', defaultDir: string | undefined, title: string): Promise<string | undefined> {
  const picked = await showOpenDialog({
    title,
    ...(defaultDir !== undefined ? { defaultPath: defaultDir } : {}),
    filters: [ext === 'zip' ? { name: '批次包', extensions: ['zip'] } : { name: '答案', extensions: ['json'] }],
    properties: ['openFile'],
  })
  if (picked.canceled) return undefined
  return picked.filePaths[0]
}

function showOpenDialog(options: OpenDialogOptions): Promise<OpenDialogReturnValue> {
  return win === null ? dialog.showOpenDialog(options) : dialog.showOpenDialog(win, options)
}

async function filePickOf(path: string): Promise<FilePick> {
  try {
    const info = await stat(path)
    return { status: 'loaded', path, name: path.split(/[\\/]/).pop() ?? path, size: info.size }
  } catch (error) {
    return { status: 'failed', message: errorText(error) }
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
