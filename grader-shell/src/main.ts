/**
 * 判题器 Electron 主进程：窗口、文件对话框、起判题 worker、落盘、导出。
 *
 * 产品逻辑（怎么判）在 `grade.ts` / `worker.ts` / `grader-core`；这里只做
 * "把两份文件拿进来、把结果送到页面、把页面上的改分写回盘"。
 */
import { app, BrowserWindow, dialog, ipcMain, type OpenDialogOptions, type OpenDialogReturnValue } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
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
import { computeTotal, round2 } from '@hust-exam/grader-core'
import type {
  AnswerFile,
  AnswerValue,
  ResultsFile,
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
  progressPath,
  readProgress,
  readResults,
  resultsPath,
  writeProgress,
  writeResults,
  type GradeProgress as ProgressMap,
} from './store.ts'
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
  })
  win.on('closed', () => {
    win = null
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
  ipcMain.handle(CHANNELS.appInfo, (): AppInfo => ({
    version: app.getVersion(),
    dataRoot: dataRoot.dir,
    fallback: dataRoot.fallback,
    settings,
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
      return { ok: false, errors: [errorText(error)] }
    }
    const { batch, answer } = inputs
    results = await readResults(resultsPath(dataRoot.dir, batch.meta.batchId))
    byStudent = new Map(results?.students.map((item) => [item.studentId, item]) ?? [])
    gradedCount = results?.gradedCount ?? 0
    totalCount = batch.students.length
    phase = results === null ? 'idle' : results.pendingCount > 0 ? 'cancelled' : 'done'
    const maxTotal = round2(Object.values(answer.answer.subs).reduce((sum, key) => sum + key.max, 0))
    const summary: PairSummary = {
      batchId: batch.meta.batchId,
      examId: batch.meta.examId,
      ...(batch.meta.examTitle !== undefined ? { examTitle: batch.meta.examTitle } : {}),
      studentCount: batch.students.length,
      maxTotal,
      paperSha256: batch.paperSha256,
      answerSha256: answer.sha256,
      paper: batch.paper,
    }
    rememberRecent({
      batchPath,
      answerPath,
      title: batch.meta.examTitle ?? batch.meta.examId,
      at: new Date().toISOString(),
    })
    return { ok: true, summary, existing: results }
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
    results = await readResults(resultsPath(dataRoot.dir, inputs.batch.meta.batchId))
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
    gradedCount = results.gradedCount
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
        byStudent.set(message.result.studentId, message.result)
        void persistProgress(batch, message.result.studentId)
        void refreshResults(batch, answer.answer, answer.sha256).then((next) => {
          results = next
          gradedCount = next.gradedCount
          emitState()
          send(CHANNELS.student, message.result)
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
        phase = 'done'
        void refreshResults(batch, answer.answer, answer.sha256).then((next) => {
          results = next
          gradedCount = next.gradedCount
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

    const answer = inputs?.answer
    if (answer === undefined) return { ok: false, message: '还没有配对' }
    byStudent.set(student.studentId, student)
    results = assembleResults({
      batch: inputs!.batch,
      answer: answer.answer,
      byStudent,
      answerSha256: answer.sha256,
      gradedAt: new Date().toISOString(),
    })
    await writeResults(resultsPath(dataRoot.dir, results.batchId), results)
    return { ok: true, results }
  })

  ipcMain.handle(CHANNELS.exportResults, async (_event, requestRaw: unknown): Promise<ExportResult> => {
    if (results === null) return { status: 'failed', message: '还没有判题记录' }
    if (results.pendingCount > 0) return { status: 'failed', message: `还有 ${results.pendingCount} 人没判完` }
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
      return { status: 'exported', path }
    } catch (error) {
      return { status: 'failed', message: errorText(error) }
    }
  })

  ipcMain.handle(CHANNELS.reset, (): void => {
    stopWorker()
    batchPath = null
    answerPath = null
    resetLoaded()
    phase = 'idle'
    gradedCount = 0
    totalCount = 0
    emitState()
  })
}

function resetLoaded(): void {
  inputs = null
  results = null
  byStudent = new Map()
  phase = 'idle'
  stateMessage = undefined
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

async function refreshResults(
  batch: LoadedBatch,
  answer: AnswerFile,
  answerSha256: string,
): Promise<ResultsFile> {
  const next = assembleResults({
    batch,
    answer,
    byStudent,
    answerSha256,
    machine: process.env.COMPUTERNAME,
  })
  await writeResults(resultsPath(dataRoot.dir, batch.meta.batchId), next)
  return next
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
