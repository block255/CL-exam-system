/**
 * 判题器 Electron 主进程：窗口、文件对话框、起判题 worker、落盘、导出、重跑。
 *
 * 产品逻辑（怎么判）在 `grade.ts` / `worker.ts` / `grader-core`；这里只做
 * "把两份文件拿进来、把结果送到页面、把页面上的改分写回盘"。
 */
import { app, BrowserWindow, dialog, ipcMain, type OpenDialogOptions, type OpenDialogReturnValue } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync } from 'node:fs'
import { mkdir, readdir, stat, unlink } from 'node:fs/promises'
import { cpus } from 'node:os'
import { dirname, join } from 'node:path'
import { unzipSync } from 'fflate'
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
import { computeTotal, exportBlockers, mergeRegraded, round2 } from '@hust-exam/grader-core'
import type {
  AnswerFile,
  AnswerValue,
  ResultsFile,
  RosterEntry,
  StudentResult,
  SubmissionPackage,
} from '@hust-exam/shared'
import { loadInputs, type LoadedBatch, type LoadedInputs } from './batch.ts'
import { exportResults } from './export.ts'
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
  type RecordDeleteResult,
  type RecordListResult,
  type RerunRequest,
  type RerunResponse,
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
  deleteRecordFolder,
  isSafeBatchId,
  listRecords,
  legacyResultsPath,
  progressPath,
  readProgress,
  readRecord,
  readSource,
  recordPath,
  writeProgress,
  writeResults,
  writeSource,
  type GradeProgress as ProgressMap,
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

let batchPath: string | null = null
let answerPath: string | null = null
let inputs: LoadedInputs | null = null
let results: ResultsFile | null = null
let byStudent = new Map<string, StudentResult>()
let worker: ChildProcess | null = null
let phase: GradeState['phase'] = 'idle'
let stateMessage: string | undefined
let gradedCount = 0
let totalCount = 0

/** 当前判题记录的落盘状态（顶栏两行状态里显示）。 */
let savedAt: string | undefined
let dirty = false
let saveError: string | undefined
/** 落盘串行化：学生结果与手动改分都可能同时触发写，排队而不是互相踩 */
let writeChain: Promise<void> = Promise.resolve()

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

async function bootstrap(): Promise<void> {
  removeAppMenu()
  dataRoot = resolveDataRoot()
  settings = readSettings(dataRoot.dir)
  windowStateFile = join(dataRoot.dir, 'window-state.json')

  registerIpc()
  createWindow()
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
  win.on('close', () => {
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
    if (batchPath === null || answerPath === null) {
      return { ok: false, errors: ['先选批次包和答案'] }
    }
    try {
      inputs = await loadInputs(batchPath, answerPath)
    } catch (error) {
      inputs = null
      results = null
      byStudent = new Map()
      phase = 'idle'
      emitSaveState()
      return { ok: false, errors: [errorText(error)] }
    }

    const { batch, answer } = inputs
    const title = batch.meta.examTitle ?? batch.meta.examId
    results = await readRecord(dataRoot.dir, batch.meta.batchId, title, batch.meta.examId)
    if (results !== null) await ensureRecordFile(results)
    byStudent = new Map(results?.students.map((item) => [item.studentId, item]) ?? [])
    gradedCount = results?.gradedCount ?? 0
    totalCount = batch.students.length
    phase = results === null ? 'idle' : results.pendingCount > 0 ? 'cancelled' : 'done'
    savedAt = await recordSavedAt(batch.meta.batchId, title, batch.meta.examId)
    dirty = false
    saveError = undefined

    await rememberSource(batch.meta.batchId, title)
    await cleanupStaleTemps(batch.meta.batchId)
    rememberRecent({
      batchPath,
      answerPath,
      title,
      at: new Date().toISOString(),
    })
    emitSaveState()
    return { ok: true, summary: buildSummary(batch, answer.answer, answer.sha256), existing: results }
  })

  ipcMain.handle(CHANNELS.records, async (): Promise<RecordListResult> => {
    try {
      return { records: await listRecords(dataRoot.dir) }
    } catch (error) {
      return { ok: false, message: errorText(error) }
    }
  })

  ipcMain.handle(CHANNELS.recordOpen, async (_event, batchIdRaw: unknown): Promise<PairResult> => {
    const batchId = typeof batchIdRaw === 'string' ? batchIdRaw : ''
    if (!isSafeBatchId(batchId)) return { ok: false, errors: ['批次号不合法'] }

    const source = await readSource(dataRoot.dir, batchId)
    if (source === null) {
      return { ok: false, errors: ['这份记录没有来源信息（source.json），找不到批次包与答案'] }
    }
    if (!existsSync(source.batchPath) || !existsSync(source.answerPath)) {
      return { ok: false, errors: ['批次包或答案已经不在原来的位置，请重新选择两份文件'] }
    }

    let loaded: LoadedInputs
    try {
      loaded = await loadInputs(source.batchPath, source.answerPath)
    } catch (error) {
      return { ok: false, errors: [errorText(error)] }
    }
    if (loaded.batch.meta.batchId !== batchId) {
      return { ok: false, errors: ['这份记录与批次包对不上（批次号不一致）'] }
    }

    inputs = loaded
    batchPath = source.batchPath
    answerPath = source.answerPath
    const { batch, answer } = loaded
    const title = batch.meta.examTitle ?? batch.meta.examId
    results = await readRecord(dataRoot.dir, batch.meta.batchId, title, batch.meta.examId)
    if (results === null) {
      inputs = null
      batchPath = null
      answerPath = null
      return { ok: false, errors: ['记录文件读不出来'] }
    }
    await ensureRecordFile(results)
    byStudent = new Map(results.students.map((item) => [item.studentId, item]))
    phase = results.pendingCount > 0 ? 'cancelled' : 'done'
    gradedCount = results.gradedCount
    totalCount = batch.students.length
    savedAt = await recordSavedAt(batch.meta.batchId, title, batch.meta.examId)
    dirty = false
    saveError = undefined
    await rememberSource(batch.meta.batchId, title)
    emitSaveState()
    return { ok: true, summary: buildSummary(batch, answer.answer, answer.sha256), existing: results }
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
    if (worker !== null) return { status: 'failed', message: '已经在判了' }
    const request = (requestRaw ?? {}) as StartRequest
    const { batch, answer } = inputs
    if (results === null) {
      results = assembleResults({
        batch,
        answer: answer.answer,
        byStudent,
        answerSha256: answer.sha256,
        machine: cpus().length > 0 ? process.env.COMPUTERNAME : undefined,
      })
      await persist()
    }
    const studentIds =
      request.studentIds ??
      results.students.filter((item) => item.status === 'pending').map((item) => item.studentId)
    if (studentIds.length === 0) return { status: 'failed', message: '没有要判的学生' }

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
      studentIds,
      ...(process.env.HUST_EXAM_RUNNER_HOST !== undefined && process.env.HUST_EXAM_RUNNER_HOST !== ''
        ? { sandbox: { host: process.env.HUST_EXAM_RUNNER_HOST, maxProcs: 4 } }
        : {}),
    }

    const child = spawn(process.execPath, [join(__dirname, 'grade-worker.mjs')], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    })
    worker = child
    phase = 'grading'
    stateMessage = undefined
    // 重判也要从 0 起算：这是"本轮"的进度，不是上一轮留下的数
    gradedCount = 0
    totalCount = studentIds.length
    emitState()

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => console.log(`[grader-worker] ${chunk.trimEnd()}`))
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => console.error(`[grader-worker] ${chunk.trimEnd()}`))

    child.on('message', (message: WorkerMessage) => {
      if (message.type === 'progress') {
        gradedCount = message.gradedCount
        totalCount = message.totalCount
        emitProgress(message)
        return
      }
      if (message.type === 'student') {
        // 重判时人工改过的小问分要保留（手动总分清除）；合并后再落盘
        const merged = mergeRegraded(byStudent.get(message.result.studentId), message.result)
        byStudent.set(message.result.studentId, merged)
        if (inputs !== null) void persistProgress(inputs.batch, merged.studentId)
        dirty = true
        void persist().then(() => {
          emitState()
          send(CHANNELS.student, merged)
        })
        return
      }
      if (message.type === 'fatal') {
        phase = 'error'
        stateMessage = message.message
        emitState()
        stopWorker()
        return
      }
      if (message.type === 'cancelled') {
        phase = 'cancelled'
        emitState()
        stopWorker()
        return
      }
      if (message.type === 'done') {
        void persist().then(() => {
          phase = 'done'
          gradedCount = results?.gradedCount ?? gradedCount
          emitState()
          stopWorker()
        })
      }
    })

    child.on('exit', (code) => {
      if (worker !== child) return
      worker = null
      if (phase === 'grading' || phase === 'stopping') {
        phase = code === 0 ? 'done' : 'error'
        if (phase === 'error') stateMessage = `判题进程退出（${String(code)}）`
        emitState()
      }
    })

    child.send({ type: 'start', job })
    return { status: 'started' }
  })

  ipcMain.handle(CHANNELS.stop, (): void => {
    if (worker === null) return
    phase = 'stopping'
    emitState()
    try {
      worker.send({ type: 'cancel' })
    } catch {
      /* 已经退出 */
    }
    setTimeout(() => {
      if (worker !== null) {
        worker.kill()
        worker = null
        phase = 'cancelled'
        emitState()
      }
    }, 5000).unref()
  })

  ipcMain.handle(CHANNELS.score, async (_event, requestRaw: unknown): Promise<ScoreResult> => {
    if (phase === 'grading' || phase === 'stopping') return { ok: false, message: '判题进行中不能改分' }
    const request = requestRaw as ScoreRequest
    if (results === null) return { ok: false, message: '还没有判题记录' }
    const student = results.students.find((item) => item.studentId === request.studentId)
    if (student === undefined) return { ok: false, message: '找不到这个学生' }
    if (student.status === 'pending') return { ok: false, message: '还没判，不能改分' }
    const value = Number(request.value)
    if (!Number.isFinite(value)) return { ok: false, message: '分数不是数字' }
    const rounded = round2(value)
    const at = new Date().toISOString()

    if (request.target === 'total') {
      if (rounded < 0 || rounded > results.maxTotal) return { ok: false, message: `总分需在 0–${results.maxTotal}` }
      const from = student.total
      student.manualTotal = rounded
      student.total = computeTotal(student.subs, rounded)
      student.edits = [...(student.edits ?? []), { target: 'total', from, to: rounded, at }]
    } else {
      const sub = student.subs.find((item) => item.subId === request.target)
      if (sub === undefined) return { ok: false, message: '找不到这个小问' }
      if (rounded < 0 || rounded > sub.max) return { ok: false, message: `小问分需在 0–${sub.max}` }
      const from = sub.score
      sub.score = rounded
      delete student.manualTotal
      student.total = computeTotal(student.subs)
      student.edits = [...(student.edits ?? []), { target: sub.subId, from, to: rounded, at }]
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
    if (phase === 'grading' || phase === 'stopping') return { status: 'failed', message: '判题进行中不能重跑' }
    if (rerunChild !== null) return { status: 'failed', message: '已经在重跑了' }

    const request = requestRaw as RerunRequest
    if (typeof request?.studentId !== 'string' || typeof request?.subId !== 'string') {
      return { status: 'failed', message: '参数不完整' }
    }
    const key = inputs.answer.answer.subs[request.subId]
    if (key === undefined || key.kind !== 'code') return { status: 'failed', message: '这不是一道编程题' }

    const paths = resolveRunnerPaths()
    const job: RerunJob = {
      batchPath: batchPath ?? '',
      answerPath: answerPath ?? '',
      workRoot: join(batchDataDir(dataRoot.dir, inputs.batch.meta.batchId), 'rerun'),
      ...paths,
      studentId: request.studentId,
      subId: request.subId,
      ...(request.caseName !== undefined ? { caseName: request.caseName } : {}),
      ...(process.env.HUST_EXAM_RUNNER_HOST !== undefined && process.env.HUST_EXAM_RUNNER_HOST !== ''
        ? { sandbox: { host: process.env.HUST_EXAM_RUNNER_HOST, maxProcs: 2 } }
        : {}),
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
    emitState()
    emitSaveState()
  })
}

function buildSummary(batch: LoadedBatch, answer: AnswerFile, answerSha256: string): PairSummary {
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
  return exportBlockers({
    paired: inputs !== null,
    phase,
    studentCount: results?.studentCount ?? 0,
    gradedCount: results?.gradedCount ?? 0,
    pendingCount: results?.pendingCount ?? (inputs?.batch.students.length ?? 0),
    dirty,
  })
}

async function rememberSource(batchId: string, title: string): Promise<void> {
  if (batchPath === null || answerPath === null) return
  try {
    await writeSource(dataRoot.dir, batchId, {
      batchPath,
      answerPath,
      title,
      at: new Date().toISOString(),
    })
  } catch (error) {
    bootLog(`write source failed: ${errorText(error)}`)
  }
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
  phase = 'idle'
  stateMessage = undefined
}

function clearRecordState(): void {
  savedAt = undefined
  dirty = false
  saveError = undefined
}

async function persistProgress(batch: LoadedBatch, studentId: string): Promise<void> {
  if (inputs === null) return
  const bytes = batch.submissions.get(studentId)
  if (bytes === undefined) return
  const path = progressPath(dataRoot.dir, batch.meta.batchId)
  const existing = await readProgress(path)
  const next: ProgressMap = { ...existing, [studentId]: sha256(bytes) }
  await writeProgress(path, next)
}

function stopWorker(): void {
  if (worker === null) return
  const child = worker
  worker = null
  try {
    child.send({ type: 'cancel' })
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
  const state: GradeState = {
    phase,
    gradedCount,
    totalCount,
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

function resolveRunnerPaths(): { toolsRoot: string; languagesDir: string; runtimeDir: string; installRoot: string } {
  const toolsRoot = process.env.HUST_EXAM_TOOLS ?? join(process.resourcesPath, 'tools')
  const runnerCore = process.env.HUST_EXAM_GRADER_RUNNER_CORE ?? join(process.resourcesPath, 'runner-core')
  return {
    toolsRoot,
    languagesDir: join(runnerCore, 'languages'),
    runtimeDir: join(runnerCore, 'runtime'),
    installRoot: join(toolsRoot, '..'),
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

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
