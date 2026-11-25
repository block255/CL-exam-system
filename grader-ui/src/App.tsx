import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import {
  compareStdout,
  type AnswerValue,
  type CaseResult,
  type CodeDetail,
  type ContentBlock,
  type DiffSegment,
  type Paper,
  type Question,
  type ResultsFile,
  type Section,
  type StudentResult,
  type SubQuestion,
  type SubResult,
} from '@hust-exam/shared'
import { UpdateDialog } from '@hust-exam/exam-ui'
import { blankMark, choiceMark, choiceTone, diagnosticRow, exportBlockers } from '@hust-exam/grader-core'
import { FitBlock } from './FitBlock'
import { MonacoView } from './MonacoView'
import { StudentMenu } from './StudentMenu'
import { markersFor } from './diagnostics'
import { gradingFooterText } from './footer'
import { resolveShortcut } from './keys'
import { studentStatusText, studentSymbol } from './students'
import {
  graderApi,
  type AppInfo,
  type AdoptPathsResult,
  type FilePick,
  type GradeProgress,
  type GradeState,
  type PairCheck,
  type PairResult,
  type PairSummary,
  type PreflightResult,
  type RecordEntry,
  type RerunCase,
  type RerunResult,
  type SaveState,
  type StudentDetail,
} from './bridge'

type Screen = 'home' | 'grade'
type Filter = 'all' | 'graded' | 'pending' | 'missing' | 'error' | 'edited'

type Dialog =
  | { kind: 'score'; student: StudentResult; subId: string; current: number; max: number }
  | { kind: 'total'; student: StudentResult; autoTotal: number; sum: number; max: number }
  | { kind: 'audit'; detail: StudentDetail }
  | { kind: 'export' }
  | { kind: 'blockers'; issues: string[] }
  | { kind: 'regrade'; count: number }
  | { kind: 'regrade-one'; student: StudentResult }
  | { kind: 'delete-record'; entry: RecordEntry }
  | { kind: 'leave' }

interface RerunState {
  studentId: string
  subId: string
  label: string
  caseName?: string
  status: 'loading' | 'ok' | 'failed'
  result?: RerunResult
  message?: string
  selected?: string
}

interface ExportedInfo {
  dir: string
  file: string
  at: string
}

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'graded', label: '已判' },
  { id: 'pending', label: '未判' },
  { id: 'missing', label: '缺考' },
  { id: 'error', label: '交卷损坏' },
  { id: 'edited', label: '改过' },
]

const fmt = (value: number): string => value.toFixed(2)

function kindText(kind: SubQuestion['answer']['kind']): string {
  return kind === 'choice' ? '选择题' : kind === 'blank' ? '填空题' : '编程题'
}

function verdictText(verdict: string): string {
  const map: Record<string, string> = {
    correct: '满分',
    partial: '部分',
    wrong: '错误',
    unanswered: '未作答',
    'compile-error': '编译错',
    error: '出错',
  }
  return map[verdict] ?? verdict
}

function flattenSections(paper: Paper | undefined): Array<{ section: Section; question: Question; index: number }> {
  if (paper === undefined) return []
  const out: Array<{ section: Section; question: Question; index: number }> = []
  let index = 0
  for (const section of paper.sections) {
    for (const question of section.questions) {
      out.push({ section, question, index })
      index += 1
    }
  }
  return out
}

function questionScore(student: StudentResult | undefined, question: Question): number {
  if (student === undefined) return 0
  return question.subs.reduce((sum, sub) => sum + (student.subs.find((item) => item.subId === sub.id)?.score ?? 0), 0)
}

function questionMax(question: Question): number {
  return question.subs.reduce((sum, sub) => sum + sub.score, 0)
}

/** 选择题下标 → 选项字母（`[1,3]` → `B, D`；空集合显示 `—`）。 */
function letters(indices: number[]): string {
  return indices.map((index) => String.fromCharCode(65 + index)).join(', ') || '—'
}

/** 差异分段：期望侧缺的标绿、实际侧多的标红；其余原样。 */
function renderSegments(segments: DiffSegment[]): JSX.Element[] {
  return segments.map((segment, index) =>
    segment.kind === 'same' ? (
      <span key={index}>{segment.text}</span>
    ) : (
      <span key={index} className={segment.kind === 'missing' ? 'diff-miss' : 'diff-extra'}>
        {segment.text}
      </span>
    ),
  )
}

function contentOf(blocks: ContentBlock[]): JSX.Element {
  return (
    <div className="content">
      {blocks.map((block, index) => {
        if (block.kind === 'text') return <p key={index}>{block.md}</p>
        if (block.kind === 'code') {
          return (
            <pre className="content-code" key={index}>
              {block.source}
            </pre>
          )
        }
        return (
          <div className="content-image" key={index}>
            [图片 {block.alt ?? block.assetId}]
          </div>
        )
      })}
    </div>
  )
}

function answerOf(detail: StudentDetail | null, subId: string): AnswerValue | undefined {
  return detail?.answers[subId]
}

function pendingStudent(entry: { studentId: string; name: string }): StudentResult {
  return { studentId: entry.studentId, name: entry.name, status: 'pending', autoTotal: 0, total: 0, subs: [] }
}

function formatClock(iso: string | undefined): string {
  if (iso === undefined) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function formatDateTime(iso: string): string {
  if (iso === '') return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

function dirName(path: string): string {
  const index = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return index < 0 ? path : path.slice(0, index)
}

export default function App(): JSX.Element {
  const api = graderApi()
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [screen, setScreen] = useState<Screen>('home')
  const [batchPick, setBatchPick] = useState<FilePick | null>(null)
  const [answerPick, setAnswerPick] = useState<FilePick | null>(null)
  const [pair, setPair] = useState<PairResult | null>(null)
  const [preflight, setPreflight] = useState<PreflightResult | null>(null)
  const [results, setResults] = useState<ResultsFile | null>(null)
  const [gradeState, setGradeState] = useState<GradeState>({
    phase: 'idle',
    gradedCount: 0,
    totalCount: 0,
    runRemaining: 0,
    runPending: [],
    inFlight: [],
    doneUnits: 0,
    totalUnits: 0,
  })
  const [progress, setProgress] = useState<GradeProgress | null>(null)
  const [selectedStudent, setSelectedStudent] = useState<string | null>(null)
  const [detail, setDetail] = useState<StudentDetail | null>(null)
  const [selectedQuestion, setSelectedQuestion] = useState<string | null>(null)
  const [sectionFilter, setSectionFilter] = useState<string>('all')
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [dialog, setDialog] = useState<Dialog | null>(null)
  /** 检查更新对话框开着：入口只有首页版本行一处（`检查更新界面.md` §1.3），不跟改卷页混 */
  const [updateOpen, setUpdateOpen] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [codeTab, setCodeTab] = useState<Record<string, string>>({})
  const [saveState, setSaveState] = useState<SaveState>({ dirty: false })
  const [exported, setExported] = useState<ExportedInfo | null>(null)
  const [records, setRecords] = useState<RecordEntry[]>([])
  const [recordsError, setRecordsError] = useState<string | null>(null)
  const [rerun, setRerun] = useState<RerunState | null>(null)
  const [studentMenu, setStudentMenu] = useState<{ studentId: string; x: number; y: number } | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)

  const summary: PairSummary | null = pair?.ok === true ? pair.summary : null
  const paper = summary?.paper
  const flat = useMemo(() => flattenSections(paper), [paper])
  const sections = paper?.sections ?? []
  const questionEntries = useMemo(
    () => (sectionFilter === 'all' ? flat : flat.filter((entry) => entry.section.id === sectionFilter)),
    [flat, sectionFilter],
  )
  const question = questionEntries.find((entry) => entry.question.id === selectedQuestion)?.question ?? questionEntries[0]?.question
  const studentRows = useMemo<StudentResult[]>(
    () => results?.students ?? (summary !== null ? summary.students.map(pendingStudent) : []),
    [results, summary],
  )
  const student = studentRows.find((item) => item.studentId === selectedStudent) ?? null
  const menuStudent =
    studentMenu === null ? null : (studentRows.find((item) => item.studentId === studentMenu.studentId) ?? null)
  const visibleStudents = useMemo(() => {
    return studentRows.filter((item) => {
      const matchesFilter =
        filter === 'all' ||
        (filter === 'graded' && item.status === 'graded') ||
        (filter === 'pending' && item.status === 'pending') ||
        (filter === 'missing' && item.status === 'missing') ||
        (filter === 'error' && item.status === 'error') ||
        (filter === 'edited' &&
          (item.manualTotal !== undefined || item.subs.some((sub) => sub.manual === true)))
      const keyword = search.trim()
      const matchesSearch = keyword === '' || item.studentId.includes(keyword) || item.name.includes(keyword)
      return matchesFilter && matchesSearch
    })
  }, [studentRows, filter, search])

  /** ↑/↓：在当前筛选 + 搜索的结果里换学生（规格 §5.1）。 */
  const moveStudent = useCallback(
    (delta: number): void => {
      if (visibleStudents.length === 0) return
      const index = visibleStudents.findIndex((item) => item.studentId === selectedStudent)
      const next = index < 0 ? 0 : Math.min(visibleStudents.length - 1, Math.max(0, index + delta))
      const target = visibleStudents[next]
      if (target !== undefined && target.studentId !== selectedStudent) setSelectedStudent(target.studentId)
    },
    [visibleStudents, selectedStudent],
  )

  const blockers = useMemo(
    () =>
      exportBlockers({
        paired: summary !== null,
        phase: gradeState.phase,
        studentCount: results?.studentCount ?? summary?.studentCount ?? 0,
        pendingCount: results?.pendingCount ?? summary?.studentCount ?? 0,
        unresolvedErrorCount:
          results?.students.filter((item) => item.status === 'error' && item.resolved !== true).length ?? 0,
        runRemaining: gradeState.runRemaining,
        dirty: saveState.dirty,
      }),
    [summary, gradeState, results, saveState.dirty],
  )

  const saveLine = useMemo(() => {
    if (saveState.error !== undefined) return `保存失败：${saveState.error}`
    if (saveState.path === undefined) return '还没有判题记录'
    const clock = formatClock(saveState.savedAt)
    return `${saveState.dirty ? '有改动未保存' : '已保存'} · ${saveState.path}${clock === '' ? '' : ` · ${clock}`}`
  }, [saveState])

  const exportLine =
    exported === null
      ? '还没导出过'
      : `已导出 · ${exported.dir} · ${exported.file} · ${formatClock(exported.at)}`

  const refreshRecords = useCallback(async (): Promise<void> => {
    if (api === null) return
    const next = await api.records()
    if ('ok' in next && next.ok === false) {
      setRecordsError(next.message)
      return
    }
    if ('records' in next) {
      setRecords(next.records)
      setRecordsError(null)
    }
  }, [api])

  useEffect(() => {
    if (api === null) return
    void api.appInfo().then((info) => {
      setAppInfo(info)
      setSaveState(info.save)
    })
    const offState = api.onState((next) => {
      setGradeState(next)
      if (next.phase === 'done' || next.phase === 'paused' || next.phase === 'error') setProgress(null)
    })
    const offStudent = api.onStudent(() => {
      void api.loadResults().then((next) => {
        if (next !== null) setResults(next)
      })
    })
    const offProgress = api.onProgress(setProgress)
    const offSave = api.onSaveState(setSaveState)
    return () => {
      offState()
      offStudent()
      offProgress()
      offSave()
    }
  }, [api])

  useEffect(() => {
    if (screen === 'home') void refreshRecords()
  }, [screen, refreshRecords])

  useEffect(() => {
    if (selectedStudent === null || api === null) return
    void api.studentDetail(selectedStudent).then(setDetail).catch(() => setDetail(null))
  }, [selectedStudent, api])

  useEffect(() => {
    if (studentRows.length === 0) {
      setSelectedStudent(null)
      return
    }
    if (selectedStudent === null || !studentRows.some((item) => item.studentId === selectedStudent)) {
      setSelectedStudent(studentRows[0]?.studentId ?? null)
    }
  }, [studentRows, selectedStudent])

  useEffect(() => {
    if (question !== undefined && question.id !== selectedQuestion) setSelectedQuestion(question.id)
  }, [question, selectedQuestion])

  useEffect(() => {
    if (toast === null) return
    const timer = window.setTimeout(() => setToast(null), 3200)
    return () => window.clearTimeout(timer)
  }, [toast])

  const applyPair = useCallback((next: PairResult): void => {
    setPair(next)
    if (!next.ok) {
      setResults(null)
      setPreflight(next.preflight)
      return
    }
    setResults(next.existing)
    setPreflight(next.preflight)
    const rows = next.existing?.students ?? next.summary.students.map(pendingStudent)
    setSelectedStudent(rows[0]?.studentId ?? null)
    setSelectedQuestion(flattenSections(next.summary.paper)[0]?.question.id ?? null)
    setSectionFilter('all')
    setFilter('all')
    setSearch('')
    setExported(null)
    setProgress(null)
    if (next.run !== null) {
      setGradeState({
        phase: 'paused',
        gradedCount: next.run.done,
        totalCount: next.run.total,
        runRemaining: next.run.total - next.run.done,
        runPending: next.run.pending,
        inFlight: [],
        doneUnits: next.run.doneUnits,
        totalUnits: next.run.totalUnits,
      })
      return
    }
    const phase = next.existing === null ? 'idle' : next.existing.pendingCount > 0 ? 'paused' : 'done'
    setGradeState({
      phase,
      gradedCount: next.existing?.gradedCount ?? 0,
      totalCount: next.summary.studentCount,
      runRemaining: phase === 'paused' ? (next.existing?.pendingCount ?? 0) : 0,
      runPending: [],
      inFlight: [],
      doneUnits: 0,
      totalUnits: 0,
    })
  }, [])

  const doPair = useCallback(async (): Promise<void> => {
    if (api === null) return
    applyPair(await api.pair())
    void refreshRecords()
  }, [api, applyPair, refreshRecords])

  useEffect(() => {
    if (batchPick?.status === 'loaded' && answerPick?.status === 'loaded') void doPair()
  }, [batchPick, answerPick, doPair])

  async function pickBatch(): Promise<void> {
    if (api === null) return
    const picked = await api.openBatch()
    setBatchPick(picked)
    if (picked.status === 'loaded') {
      setPair(null)
      setResults(null)
      setScreen('home')
    }
  }

  async function pickAnswer(): Promise<void> {
    if (api === null) return
    const picked = await api.openAnswer()
    setAnswerPick(picked)
    if (picked.status === 'loaded') {
      setPair(null)
      setResults(null)
      setScreen('home')
    }
  }

  async function adopt(recent: { batchPath: string; answerPath: string; title: string }): Promise<void> {
    if (api === null) return
    const adopted: AdoptPathsResult = await api.adoptPaths(recent.batchPath, recent.answerPath)
    if (adopted.ok) {
      setBatchPick({ status: 'loaded', path: adopted.batchPath, name: recent.title, size: 0 })
      setAnswerPick({ status: 'loaded', path: adopted.answerPath, name: recent.title, size: 0 })
      await doPair()
    } else {
      setToast(adopted.message)
    }
  }

  async function openRecord(entry: RecordEntry): Promise<void> {
    if (api === null) return
    const next = await api.recordOpen(entry.batchId)
    if (!next.ok) {
      setToast(next.errors.join('；'))
      return
    }
    setBatchPick({ status: 'loaded', path: '', name: entry.title, size: 0 })
    setAnswerPick({ status: 'loaded', path: '', name: entry.title, size: 0 })
    applyPair(next)
    setScreen('grade')
    void refreshRecords()
  }

  async function confirmDeleteRecord(entry: RecordEntry): Promise<void> {
    if (api === null) return
    const result = await api.recordDelete(entry.batchId)
    setDialog(null)
    if (!result.ok) {
      setToast(result.message)
      return
    }
    setToast(`已删除「${entry.title}」的判题记录`)
    void refreshRecords()
  }

  const doLeave = useCallback(async (): Promise<void> => {
    if (api === null) return
    await api.reset()
    setScreen('home')
    setPair(null)
    setResults(null)
    setBatchPick(null)
    setAnswerPick(null)
    setSelectedStudent(null)
    setSelectedQuestion(null)
    setDetail(null)
    setProgress(null)
    setPreflight(null)
    setGradeState({
      phase: 'idle',
      gradedCount: 0,
      totalCount: 0,
      runRemaining: 0,
      runPending: [],
      inFlight: [],
      doneUnits: 0,
      totalUnits: 0,
    })
    setExported(null)
    setToast(null)
    void refreshRecords()
  }, [api, refreshRecords])

  function backHome(): void {
    if (gradeState.phase === 'grading' || gradeState.phase === 'pausing') {
      setToast('先暂停批改，再回首页')
      return
    }
    if (saveState.dirty) {
      setDialog({ kind: 'leave' })
      return
    }
    void doLeave()
  }

  const saveNow = useCallback(async (): Promise<void> => {
    if (api === null) return
    const saved = await api.save()
    if (saved.status === 'failed') {
      setToast(saved.message)
      return
    }
    setSaveState({ path: saved.path, savedAt: saved.savedAt, dirty: false })
    setToast('已保存')
  }, [api])

  // 键盘快捷键（规格 §5.1）：只接管这五个键，其余一律放行。
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      const target = event.target instanceof HTMLElement ? event.target : null
      const action = resolveShortcut({
        screen,
        dialogOpen: dialog !== null,
        rerunOpen: rerun !== null,
        inMonaco: target !== null && target.closest('.monaco-editor') !== null,
        ctrlKey: event.ctrlKey || event.metaKey,
        key: event.key,
      })
      if (action === 'save') {
        event.preventDefault()
        if (results !== null) void saveNow()
        return
      }
      if (action === 'search') {
        event.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
        return
      }
      if (action === 'close-dialog') {
        event.preventDefault()
        if (rerun !== null) setRerun(null)
        else setDialog(null)
        return
      }
      if (action === 'confirm-dialog') {
        // 永远是「我们点主按钮」这一条路：先 preventDefault，避免焦点在背景按钮上时原生激活再点一次
        event.preventDefault()
        const primary = document.querySelector<HTMLButtonElement>('.dialog .dialog-actions button.primary')
        if (primary !== null && !primary.disabled) primary.click()
        return
      }
      if (action === 'prev-student' || action === 'next-student') {
        event.preventDefault()
        moveStudent(action === 'prev-student' ? -1 : 1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [screen, dialog, rerun, results, saveNow, moveStudent])

  async function start(request: { studentIds?: string[] } = {}): Promise<void> {
    if (api === null) return
    let started: Awaited<ReturnType<typeof api.start>>
    try {
      started = await api.start(request)
    } catch (error) {
      setToast(`开始批改失败：${error instanceof Error ? error.message : String(error)}`)
      return
    }
    if (started.status === 'failed') {
      setToast(started.message)
      return
    }
    setGradeState({
      phase: 'grading',
      gradedCount: started.gradedCount,
      totalCount: started.totalCount,
      runRemaining: started.runRemaining,
      runPending: started.runPending,
      inFlight: [],
      doneUnits: started.doneUnits,
      totalUnits: started.totalUnits,
    })
  }

  async function checkPreflight(): Promise<void> {
    if (api === null) return
    setPreflight(await api.preflight())
  }

  function primaryAction(): void {
    if (gradeState.phase === 'grading') {
      void stop()
      return
    }
    if (gradeState.phase === 'pausing') return
    if (gradeState.phase === 'done') {
      setDialog({ kind: 'regrade', count: results?.studentCount ?? summary?.studentCount ?? 0 })
      return
    }
    void start()
  }

  function primaryLabel(): string {
    if (gradeState.phase === 'grading') return '暂停批改'
    if (gradeState.phase === 'pausing') return '暂停中…'
    if (gradeState.phase === 'paused' || gradeState.phase === 'error') return '继续批改'
    return '全部自动批改'
  }

  function primaryDisabled(): boolean {
    if (gradeState.phase === 'pausing') return true
    if (gradeState.phase === 'grading') return false
    return preflight !== null && !preflight.ok
  }

  async function stop(): Promise<void> {
    if (api === null) return
    await api.stop()
  }

  async function applyScore(value: number): Promise<void> {
    if (api === null || dialog === null || (dialog.kind !== 'score' && dialog.kind !== 'total')) return
    const target = dialog.kind === 'score' ? dialog.subId : 'total'
    const result = await api.score({ studentId: dialog.student.studentId, target, value })
    if (result.ok) {
      setResults(result.results)
      setDialog(null)
    } else {
      setToast(result.message)
    }
  }

  async function doExport(format: 'xlsx' | 'csv'): Promise<void> {
    if (api === null) return
    const result = await api.exportResults({ format })
    if (result.status === 'exported') {
      setExported({ dir: dirName(result.path), file: baseName(result.path), at: result.at })
      setDialog(null)
      setToast(`已导出：${result.path}`)
    } else if (result.status === 'failed') {
      setToast(result.message)
    }
  }

  function openExport(): void {
    if (blockers.length > 0) {
      setDialog({ kind: 'blockers', issues: blockers })
      return
    }
    setDialog({ kind: 'export' })
  }

  async function rerunSub(sub: SubQuestion, caseName?: string): Promise<void> {
    if (api === null || student === null) return
    const label = caseName === undefined ? `重跑本题 · ${sub.id}` : `重跑用例 · ${caseName}`
    setRerun({
      studentId: student.studentId,
      subId: sub.id,
      label,
      ...(caseName !== undefined ? { caseName } : {}),
      status: 'loading',
    })
    const response = await api.rerun({
      studentId: student.studentId,
      subId: sub.id,
      ...(caseName !== undefined ? { caseName } : {}),
    })
    if (response.status === 'cancelled') {
      setRerun(null)
      return
    }
    if (response.status === 'failed') {
      setRerun((current) => (current === null ? current : { ...current, status: 'failed', message: response.message }))
      return
    }
    setRerun((current) =>
      current === null
        ? current
        : {
            ...current,
            status: 'ok',
            result: response,
            selected: response.cases[0]?.name,
          },
    )
  }

  async function cancelRerun(): Promise<void> {
    if (api === null) return
    await api.rerunCancel()
    setRerun(null)
  }

  if (api === null) {
    return <div className="empty-app">请从桌面程序里打开判题器（浏览器里没有文件与判题能力）。</div>
  }

  if (screen === 'home') {
    return (
      <div className="app home-page">
        <header className="home-head">
          <div>
            <h1>HUST 判题器</h1>
            {/* 版本行同时是「检查更新」的唯一入口（`发布与更新.md` §3）：判题器的状态不影响它，
                点一下才联网；改卷页顶栏是判题动作，不放更新按钮（`检查更新界面.md` §1.3）。 */}
            <span className="home-version">
              版本 {appInfo?.version ?? '—'}
              {' · '}
              <button type="button" className="link" onClick={() => setUpdateOpen(true)}>
                检查更新
              </button>
            </span>
          </div>
        </header>

        <div className="open-cards">
          <FileCard label="批次包" hint="选择服务端打好的 .zip" pick={batchPick} onPick={() => void pickBatch()} />
          <FileCard label="答案" hint="选择编辑器导出的 .json" pick={answerPick} onPick={() => void pickAnswer()} />
        </div>

        {pair !== null && !pair.ok ? (
          <div className="pair-errors">
            {pair.checks.length > 0 ? <PairChecks checks={pair.checks} /> : null}
            {pair.errors.map((error, index) => (
              <div key={index}>✗ {error}</div>
            ))}
          </div>
        ) : null}

        {summary !== null ? (
          <div className="pair-box">
            <div className="pair-summary">
              <div>✓ 配对通过：{summary.examTitle ?? summary.examId}</div>
              <PairChecks checks={summary.checks} />
              <div className="muted">
                {summary.studentCount} 人 · 满分 {fmt(summary.maxTotal)} · 批次 {summary.batchId}
              </div>
            </div>
            <button className="primary big" onClick={() => setScreen('grade')}>
              进入改卷
            </button>
          </div>
        ) : (
          <div className="muted pair-hint">两份都选好后自动校验</div>
        )}

        <PreflightBanner result={preflight} onRetry={() => void checkPreflight()} />

        <section className="records">
          <div className="section-head">
            <div className="section-title">
              <h2>判题记录</h2>
              <span className="muted records-root" title={appInfo?.dataRoot ?? ''}>
                {appInfo?.dataRoot ?? ''}
              </span>
            </div>
            <button className="ghost" onClick={() => void refreshRecords()}>
              刷新
            </button>
          </div>
          {recordsError !== null ? <div className="pair-errors">✗ {recordsError}</div> : null}
          {records.length === 0 ? (
            <div className="muted pad">还没有判题记录</div>
          ) : (
            records.map((entry) => (
              <div className="record-row" key={entry.batchId}>
                <div className="record-main">
                  <div className="record-title">
                    <strong>{entry.broken ? '（记录损坏）' : entry.title}</strong>
                    {entry.broken ? <span className="badge warn">读不出来</span> : null}
                    {!entry.broken && !entry.sourceOk ? <span className="badge warn">来源文件不在了</span> : null}
                  </div>
                  <div className="muted">
                    {formatDateTime(entry.savedAt)} · {entry.studentCount} 人 · 已判 {entry.gradedCount} · 待判{' '}
                    {entry.pendingCount} · {formatBytes(entry.bytes)}
                  </div>
                  <div className="muted record-path" title={entry.recordPath}>
                    {entry.recordName}
                  </div>
                </div>
                <div className="record-actions">
                  <button disabled={entry.broken} onClick={() => void openRecord(entry)}>
                    打开
                  </button>
                  <button className="danger-ghost" onClick={() => setDialog({ kind: 'delete-record', entry })}>
                    删除
                  </button>
                </div>
              </div>
            ))
          )}
        </section>

        <RecentList recent={appInfo?.settings.recent ?? []} onPick={adopt} />
        {toast !== null ? (
          <div className="toast" onClick={() => setToast(null)}>
            {toast}
          </div>
        ) : null}
        {dialog !== null ? (
          <DialogHost
            dialog={dialog}
            onClose={() => setDialog(null)}
            onScore={(value) => void applyScore(value)}
            onExport={(format) => void doExport(format)}
            onRegrade={() => {
              setDialog(null)
              void start()
            }}
            onRegradeOne={(student) => {
              setDialog(null)
              void start({ studentIds: [student.studentId] })
            }}
            onDeleteRecord={(entry) => void confirmDeleteRecord(entry)}
            onLeave={() => {
              setDialog(null)
              void doLeave()
            }}
          />
        ) : null}
        {updateOpen ? <UpdateDialog bridge={api.update} onClose={() => setUpdateOpen(false)} /> : null}
      </div>
    )
  }

  const barVisible =
    gradeState.totalUnits > 0 &&
    (gradeState.phase === 'grading' ||
      gradeState.phase === 'pausing' ||
      gradeState.phase === 'paused' ||
      gradeState.phase === 'error' ||
      gradeState.phase === 'done')
  const barPercent =
    gradeState.phase === 'done'
      ? 100
      : gradeState.totalUnits > 0
        ? Math.min(100, Math.floor((gradeState.doneUnits / gradeState.totalUnits) * 100))
        : 0
  const percentText = barVisible ? `${barPercent}%` : ''

  let footerText: string
  if (gradeState.phase === 'grading') {
    footerText = gradingFooterText({
      gradedCount: gradeState.gradedCount,
      totalCount: gradeState.totalCount,
      progress,
    })
  } else if (gradeState.phase === 'pausing') {
    footerText = '正在暂停…'
  } else if (gradeState.phase === 'paused') {
    footerText = `已暂停 · 学生 ${gradeState.gradedCount}/${gradeState.totalCount}${
      gradeState.runRemaining > 0 ? ` · 还剩 ${gradeState.runRemaining} 人` : ''
    }`
  } else if (gradeState.phase === 'done') {
    footerText = `已批完 ${results?.gradedCount ?? 0}/${results?.studentCount ?? 0}`
  } else if (gradeState.phase === 'error') {
    footerText = `判题环境异常：${gradeState.message ?? ''}${
      gradeState.runRemaining > 0 ? ` · 还剩 ${gradeState.runRemaining} 人` : ''
    }`
  } else {
    footerText = `已配对 · ${summary?.studentCount ?? 0} 人 · 满分 ${fmt(summary?.maxTotal ?? 0)}`
  }

  return (
    <div className="app grade-page">
      <header className="topbar">
        <button className="ghost back" onClick={backHome} title="回首页">
          ← 首页
        </button>
        <div className="top-title">
          <strong>{summary?.examTitle ?? summary?.examId ?? '判题器'}</strong>
          <span className="muted">
            {summary?.batchId ?? ''} · {summary?.studentCount ?? 0} 人
          </span>
        </div>
        <div className="top-status">
          <span className={saveState.error !== undefined ? 'status-line is-error' : saveState.dirty ? 'status-line is-warn' : 'status-line'} title={saveLine}>
            {saveLine}
          </span>
          <span className="status-line" title={exportLine}>
            {exportLine}
          </span>
          {saveState.sourceError !== undefined ? (
            <span className="status-line is-warn" title={saveState.sourceError}>
              来源信息写入失败
            </span>
          ) : null}
        </div>
        <div className="top-actions">
          <button
            className={gradeState.phase === 'grading' ? 'danger' : 'primary'}
            disabled={primaryDisabled()}
            onClick={primaryAction}
            title={preflight !== null && !preflight.ok ? '判题环境预检未通过' : undefined}
          >
            {primaryLabel()}
          </button>
          <button disabled={results === null} onClick={() => void saveNow()}>
            保存
          </button>
          {blockers.length > 0 ? (
            <button className="badge warn" onClick={() => setDialog({ kind: 'blockers', issues: blockers })}>
              还差 {blockers.length} 项
            </button>
          ) : (
            <span className="badge ok">可导出</span>
          )}
          <button disabled={blockers.length > 0} onClick={openExport}>
            导出成绩
          </button>
        </div>
      </header>

      <PreflightBanner result={preflight} onRetry={() => void checkPreflight()} />

      <div className="workspace">
        <aside className="students">
          <input
            ref={searchRef}
            className="search"
            value={search}
            placeholder="🔍 学号 / 姓名"
            onChange={(event) => setSearch(event.target.value)}
          />
          <div className="filters">
            {FILTERS.map((item) => (
              <button
                key={item.id}
                className={filter === item.id ? 'chip active' : 'chip'}
                onClick={() => setFilter(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="student-list">
            {visibleStudents.map((item) => {
              const inFlight = gradeState.inFlight.includes(item.studentId)
              // 「待重改」只在**停下的一轮**里成立（界面规格 §4.4）；批改中这些人马上就会重判，不该标
              const pendingRegrade =
                (gradeState.phase === 'paused' || gradeState.phase === 'error') &&
                gradeState.runPending.includes(item.studentId)
              return (
                <button
                  key={item.studentId}
                  className={item.studentId === selectedStudent ? 'student-row active' : 'student-row'}
                  onClick={() => setSelectedStudent(item.studentId)}
                  onContextMenu={(event) => {
                    if (results === null) return
                    event.preventDefault()
                    setSelectedStudent(item.studentId)
                    setStudentMenu({ studentId: item.studentId, x: event.clientX, y: event.clientY })
                  }}
                >
                  <span className={`status ${item.status}`}>{studentSymbol(item.status, inFlight)}</span>
                  <span className="sid">{item.studentId}</span>
                  <span className="sname">{item.name}</span>
                  <span className="stotal">
                    {item.status === 'graded' ? fmt(item.total) : studentStatusText(item.status, inFlight)}
                  </span>
                  {pendingRegrade ? (
                    <span className="edited" title="这是上一轮的结果，本轮还没重改">
                      ⟳
                    </span>
                  ) : null}
                  {item.manualTotal !== undefined || item.subs.some((sub) => sub.manual === true) ? (
                    <span className="edited" title="有手动分">
                      ✎
                    </span>
                  ) : null}
                </button>
              )
            })}
            {visibleStudents.length === 0 ? <div className="muted pad">没有符合条件的学生</div> : null}
          </div>
        </aside>

        <main className="answer">
          {student === null ? (
            <div className="muted pad">左边选一个学生</div>
          ) : (
            <>
              <div className="student-head">
                <div>
                  <strong>{student.studentId}</strong> {student.name}
                  <span className={`status ${student.status}`}>
                    {' '}
                    {studentSymbol(student.status, gradeState.inFlight.includes(student.studentId))}{' '}
                    {studentStatusText(student.status, gradeState.inFlight.includes(student.studentId))}
                  </span>
                  {gradeState.runPending.includes(student.studentId) &&
                  (gradeState.phase === 'paused' || gradeState.phase === 'error') ? (
                    <span className="badge warn" title="这是上一轮的结果，本轮还没重改">
                      待重改
                    </span>
                  ) : null}
                  {student.status === 'error' && student.resolved === true ? (
                    <span className="badge ok">已处理</span>
                  ) : null}
                </div>
                <div className="head-right">
                  <span className="total">总分 {fmt(student.total)}</span>
                  {student.manualTotal !== undefined ? (
                    <span className="muted">
                      手动 {fmt(student.manualTotal)} · 子级和{' '}
                      {fmt(student.subs.reduce((sum, sub) => sum + sub.score, 0))}
                    </span>
                  ) : null}
                  <button
                    disabled={
                      student.status === 'pending' ||
                      results === null ||
                      gradeState.phase === 'grading' ||
                      gradeState.phase === 'pausing' ||
                      gradeState.runRemaining > 0
                    }
                    onClick={() =>
                      setDialog({
                        kind: 'total',
                        student,
                        autoTotal: student.autoTotal,
                        sum: student.subs.reduce((sum, sub) => sum + sub.score, 0),
                        max: results?.maxTotal ?? 0,
                      })
                    }
                  >
                    改总分
                  </button>
                  <button disabled={detail === null} onClick={() => detail !== null && setDialog({ kind: 'audit', detail })}>
                    提交信息
                  </button>
                </div>
              </div>

              {student.status === 'graded' ? (
                <>
                  <div className="question-bar">
                    <select
                      className="section-select"
                      value={sectionFilter}
                      onChange={(event) => {
                        const next = event.target.value
                        setSectionFilter(next)
                        const candidates = next === 'all' ? flat : flat.filter((entry) => entry.section.id === next)
                        if (!candidates.some((entry) => entry.question.id === selectedQuestion)) {
                          setSelectedQuestion(candidates[0]?.question.id ?? null)
                        }
                      }}
                    >
                      <option value="all">阶段：全部</option>
                      {sections.map((section, index) => (
                        <option key={section.id} value={section.id}>
                          {section.title || `阶段 ${index + 1}`}
                        </option>
                      ))}
                    </select>
                    <div className="question-strip">
                      {questionEntries.map((entry) => (
                        <button
                          key={entry.question.id}
                          className={entry.question.id === question?.id ? 'qchip active' : 'qchip'}
                          onClick={() => setSelectedQuestion(entry.question.id)}
                        >
                          {entry.question.id} {fmt(questionScore(student, entry.question))}/
                          {fmt(questionMax(entry.question))}
                        </button>
                      ))}
                    </div>
                  </div>

                  {question === undefined ? (
                    <div className="muted pad">这道题没有内容</div>
                  ) : (
                    <div className="answer-scroll">
                      <h2>{question.title ?? question.id}</h2>
                      {contentOf(question.content)}
                      {question.subs.map((sub, index) => (
                        <SubAnswer
                          key={sub.id}
                          sub={sub}
                          index={index}
                          detail={detail}
                          result={student.subs.find((item) => item.subId === sub.id)}
                          codeTab={codeTab[sub.id]}
                          onCodeTab={(path) => setCodeTab((prev) => ({ ...prev, [sub.id]: path }))}
                        />
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <div className="mutedpad">
                  {student.status === 'missing'
                    ? '缺考：没有收到提交'
                    : student.status === 'error'
                      ? student.error ?? '交卷文件损坏'
                      : '还没判'}
                </div>
              )}
            </>
          )}
        </main>

        <aside className="results">
          <div className="results-scroll">
            {student === null ? (
              <div className="muted pad">左边选一个学生，再选一道题</div>
            ) : student.status === 'missing' ? (
              <div className="result-card muted">缺考，没有作答</div>
            ) : student.status === 'pending' ? (
              <div className="result-card muted">还没判</div>
            ) : student.status === 'error' && student.subs.length === 0 ? (
              <div className="result-card">
                <div className="result-head">
                  <span className="verdict error">交卷损坏</span>
                </div>
                <div className="result-body muted">{student.error ?? '交卷文件损坏'}</div>
              </div>
            ) : question === undefined ? (
              <div className="muted pad">左边选一个学生，再选一道题</div>
            ) : (
              question.subs.map((sub) => (
                <SubResultCard
                  key={sub.id}
                  sub={sub}
                  student={student}
                  busy={
                    gradeState.phase === 'grading' ||
                    gradeState.phase === 'pausing' ||
                    gradeState.runRemaining > 0
                  }
                  rerunBusy={rerun?.status === 'loading'}
                  onScore={() => {
                    const result = student.subs.find((item) => item.subId === sub.id)
                    if (result === undefined) return
                    setDialog({ kind: 'score', student, subId: sub.id, current: result.score, max: result.max })
                  }}
                  onRerun={(caseName) => void rerunSub(sub, caseName)}
                />
              ))
            )}
          </div>
        </aside>
      </div>

      <footer className="bottombar">
        {barVisible ? <div className="bottombar-fill" style={{ width: `${barPercent}%` }} /> : null}
        <span className="bottombar-text">{footerText}</span>
        {percentText === '' ? null : <span className="bottombar-pct">{percentText}</span>}
      </footer>

      {studentMenu !== null && menuStudent !== null ? (
        <StudentMenu
          student={menuStudent}
          phase={gradeState.phase}
          x={studentMenu.x}
          y={studentMenu.y}
          onClose={() => setStudentMenu(null)}
          onRegrade={() => {
            setStudentMenu(null)
            setDialog({ kind: 'regrade-one', student: menuStudent })
          }}
          onManualTotal={() => {
            setStudentMenu(null)
            setDialog({
              kind: 'total',
              student: menuStudent,
              autoTotal: menuStudent.autoTotal,
              sum: menuStudent.subs.reduce((total, sub) => total + sub.score, 0),
              max: results?.maxTotal ?? 0,
            })
          }}
        />
      ) : null}

      {dialog !== null ? (
        <DialogHost
          dialog={dialog}
          onClose={() => setDialog(null)}
          onScore={(value) => void applyScore(value)}
          onExport={(format) => void doExport(format)}
          onRegrade={() => {
            setDialog(null)
            void start()
          }}
          onRegradeOne={(student) => {
            setDialog(null)
            void start({ studentIds: [student.studentId] })
          }}
          onDeleteRecord={(entry) => void confirmDeleteRecord(entry)}
          onLeave={() => {
            setDialog(null)
            void doLeave()
          }}
        />
      ) : null}
      {rerun !== null ? (
        <RerunDialog
          state={rerun}
          onSelect={(name) => setRerun((current) => (current === null ? current : { ...current, selected: name }))}
          onCancel={() => void cancelRerun()}
          onClose={() => setRerun(null)}
        />
      ) : null}
      {toast !== null ? (
        <div className="toast" onClick={() => setToast(null)}>
          {toast}
        </div>
      ) : null}
    </div>
  )
}

function PairChecks(props: { checks: PairCheck[] }): JSX.Element {
  return (
    <div className="pair-checks">
      {props.checks.map((check) => (
        <div key={check.id} className={check.ok ? 'pair-check ok' : 'pair-check bad'}>
          <span>{check.ok ? '✓' : '✗'}</span>
          <span>{check.label}</span>
          {check.detail !== undefined ? <span className="muted">{check.detail}</span> : null}
        </div>
      ))}
    </div>
  )
}

function PreflightBanner(props: { result: PreflightResult | null; onRetry: () => void }): JSX.Element | null {
  if (props.result === null || props.result.ok) return null
  return (
    <div className="preflight-banner">
      <div className="preflight-title">判题环境未就绪，批改按钮已禁用：</div>
      {props.result.issues.map((issue) => (
        <div key={issue.code} className="preflight-issue">
          ✗ {issue.message}
        </div>
      ))}
      <button className="ghost" onClick={props.onRetry}>
        重新检查
      </button>
    </div>
  )
}

function FileCard(props: { label: string; hint: string; pick: FilePick | null; onPick: () => void }): JSX.Element {
  const loaded = props.pick?.status === 'loaded' ? props.pick : null
  return (
    <div className="file-card">
      <div className="file-card-head">{props.label}</div>
      {loaded !== null ? (
        <>
          <div className="file-name">{loaded.name}</div>
          <div className="muted">{loaded.path}</div>
        </>
      ) : (
        <div className="muted">{props.hint}</div>
      )}
      <button onClick={props.onPick}>{loaded === null ? '选择文件…' : '换一份…'}</button>
    </div>
  )
}

function RecentList(props: {
  recent: Array<{ batchPath: string; answerPath: string; title: string; at: string }>
  onPick: (item: { batchPath: string; answerPath: string; title: string }) => Promise<void>
}): JSX.Element {
  if (props.recent.length === 0) return <div className="recent muted">最近打开：暂无</div>
  return (
    <div className="recent">
      <div className="muted">最近打开</div>
      {props.recent.map((item) => (
        <button key={item.batchPath} className="recent-row" onClick={() => void props.onPick(item)}>
          <span>{item.title}</span>
          <span className="muted">{item.batchPath.split(/[\\/]/).pop()}</span>
        </button>
      ))}
    </div>
  )
}

function SubAnswer(props: {
  sub: SubQuestion
  index: number
  detail: StudentDetail | null
  result: SubResult | undefined
  codeTab: string | undefined
  onCodeTab: (path: string) => void
}): JSX.Element {
  const { sub, detail, result } = props
  const value = answerOf(detail, sub.id)
  const max = result?.max ?? sub.score
  return (
    <section className="sub-answer">
      <h3>
        ({props.index + 1}) {kindText(sub.answer.kind)} · {result === undefined ? '—' : fmt(result.score)} / {fmt(max)}
        {result?.verdict === 'unanswered' ? <span className="muted">未作答</span> : null}
      </h3>
      {sub.prompt !== undefined ? <p className="muted">{sub.prompt}</p> : null}
      {sub.answer.kind === 'choice' ? (
        <div className="choices">
          {sub.answer.options.map((option, index) => {
            const chosen = value?.kind === 'choice' && value.value.includes(index)
            const mark = choiceMark(result, index)
            const classes = ['choice', chosen ? 'chosen' : '', mark === 'none' ? '' : mark].filter(Boolean).join(' ')
            return (
              <div key={index} className={classes}>
                <span className="mark">{chosen ? '●' : '○'}</span>
                <span>
                  {String.fromCharCode(65 + index)}. {option}
                </span>
              </div>
            )
          })}
        </div>
      ) : null}
      {sub.answer.kind === 'blank' ? (
        <div className="blanks">
          {Array.from({ length: sub.answer.blanks }, (_, index) => {
            const text = value?.kind === 'blank' ? value.value[index] ?? '' : ''
            const mark = blankMark(result, index)
            const classes = ['blank-value', text === '' ? 'muted' : '', mark === 'none' ? '' : mark]
              .filter(Boolean)
              .join(' ')
            return (
              <div className="blank" key={index}>
                <span className="muted">空 {index + 1}</span>
                <span className={classes}>{text === '' ? '（未填）' : text}</span>
              </div>
            )
          })}
        </div>
      ) : null}
      {sub.answer.kind === 'code' ? (
        <CodeAnswer
          sub={sub}
          detail={detail}
          result={result}
          active={props.codeTab}
          onTab={props.onCodeTab}
        />
      ) : null}
    </section>
  )
}

function CodeAnswer(props: {
  sub: SubQuestion
  detail: StudentDetail | null
  result: SubResult | undefined
  active: string | undefined
  onTab: (path: string) => void
}): JSX.Element {
  const files = props.detail?.files[props.sub.id] ?? {}
  const paths = Object.keys(files)
  const active = props.active !== undefined && props.active in files ? props.active : paths[0]
  const content = active !== undefined ? files[active] ?? '' : ''
  const language = props.sub.answer.kind === 'code' ? props.sub.answer.language : 'c'
  // 诊断只画当前文件、且要有行号；没有行号的（链接器报错那种）只在右栏列表里出现
  const diagnostics =
    props.result?.kind === 'code' && props.result.detail !== undefined && 'compile' in props.result.detail
      ? props.result.detail.compile.diagnostics ?? []
      : []
  const markers = markersFor(diagnostics, active ?? null)
  const height = Math.min(560, Math.max(200, content.split(/\r?\n/).length * 19 + 18))
  return (
    <div className="code-answer">
      <div className="tabs">
        {paths.map((path) => (
          <button key={path} className={path === active ? 'tab active' : 'tab'} onClick={() => props.onTab(path)}>
            {path}
          </button>
        ))}
        {paths.length === 0 ? <span className="muted">（没有交代码文件）</span> : null}
      </div>
      {active !== undefined ? (
        <MonacoView value={content} language={language} height={height} markers={markers} />
      ) : null}
    </div>
  )
}

/** 编译行：有诊断时可点开，最多列 20 条（记录里就存这么多）。 */
function CompileLine({ compile }: { compile: CodeDetail['compile'] }): JSX.Element {
  const [open, setOpen] = useState(false)
  const items = compile.diagnostics ?? []
  const expandable = compile.diagnosticCount > 0
  return (
    <div className="compile">
      <button
        type="button"
        className={expandable ? 'compile-toggle' : 'compile-toggle plain'}
        disabled={!expandable}
        onClick={() => setOpen((value) => !value)}
        title={expandable ? '展开 / 收起编译诊断' : undefined}
      >
        编译 {compile.ok ? '✓' : '✗'} {compile.durationMs} ms · {compile.diagnosticCount} 条诊断
        {expandable ? <span className="compile-caret">{open ? '▾' : '▸'}</span> : null}
      </button>
      {open ? (
        <div className="compile-list">
          {items.length === 0 ? <div className="muted">这条记录没有诊断明细</div> : null}
          {items.map((item, index) => {
            const row = diagnosticRow(item)
            return (
              <div className={`compile-row ${row.severity}`} key={index}>
                <span className="compile-where">{row.where}</span>
                <span className="compile-label">{row.label}</span>
                <span>{item.message}</span>
              </div>
            )
          })}
          {compile.diagnosticCount > items.length && items.length > 0 ? (
            <div className="muted">
              共 {compile.diagnosticCount} 条，这里显示 {items.length} 条；要看全部用「重跑本题」
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/** 一条不过的用例：期望 / 实际各一块，标签独占一行，长输出缩字号 + 滚动。 */
function CaseDetail({ item }: { item: CaseResult }): JSX.Element {
  const expected = item.expectedPreview
  const actual = item.actualPreview
  // 超时/崩溃的实际输出是半截的，做差异只会误导；只对 fail 标色块。
  // `actualPreview` 缺失 = 实际输出是空串（判题器不存空字段），按空的参与差异。
  const diff =
    item.verdict === 'fail' && expected !== undefined ? compareStdout(expected, actual ?? '') : null
  // 空的要写明白，否则空串在块里看起来像"没渲染出来"
  const expectedText = expected === undefined || expected === '' ? '（空）' : expected
  const actualText = actual === undefined || actual === '' ? '（无输出）' : actual
  return (
    <div className="case-detail">
      <div className="case-detail-block">
        <span className="case-detail-label">期望</span>
        <FitBlock className="case-block" text={expectedText}>
          {diff !== null && expected !== undefined ? renderSegments(diff.expected) : expectedText}
        </FitBlock>
      </div>
      <div className="case-detail-block">
        <span className="case-detail-label">实际</span>
        <FitBlock className="case-block" text={actualText}>
          {diff !== null && actual !== undefined ? renderSegments(diff.actual) : actualText}
        </FitBlock>
      </div>
      {item.label !== undefined ? <span className="muted">{item.label}</span> : null}
    </div>
  )
}

function SubResultCard(props: {
  sub: SubQuestion
  student: StudentResult
  busy: boolean
  rerunBusy: boolean
  onScore: () => void
  onRerun: (caseName?: string) => void
}): JSX.Element {  const result: SubResult | undefined = props.student.subs.find((item) => item.subId === props.sub.id)
  if (result === undefined) {
    return (
      <div className="result-card">
        <div className="result-head">
          <strong>{props.sub.id}</strong> <span className="muted">{kindText(props.sub.answer.kind)}</span>
          <span className="muted">还没有结果</span>
        </div>
      </div>
    )
  }
  const code = result.kind === 'code' && result.detail !== undefined && 'cases' in result.detail ? result.detail : null
  return (
    <div className="result-card">
      <div className="result-head">
        <strong>{result.subId}</strong>
        <span className="muted">{kindText(result.kind)}</span>
        <span className={`verdict ${result.verdict}`}>{verdictText(result.verdict)}</span>
        <span className="score">
          {fmt(result.score)} / {fmt(result.max)}
        </span>
        {result.manual === true ? (
          <span className="edited" title="手动分">
            ✎
          </span>
        ) : null}
        {code !== null ? (
          <button disabled={props.busy || props.rerunBusy} onClick={() => props.onRerun()} title="重编译这道题，跑全部用例；不写成绩">
            重跑本题
          </button>
        ) : null}
        <button disabled={props.busy || props.student.status === 'pending'} onClick={props.onScore}>
          改分
        </button>
      </div>
      {result.kind === 'choice' && result.detail !== undefined && 'chosen' in result.detail ? (
        <div className="result-body choice-summary">
          <div className={`choice-line ${choiceTone(result)}`}>学生选 [{letters(result.detail.chosen)}]</div>
          <div className="choice-line right">正确 [{letters(result.detail.correct)}]</div>
        </div>
      ) : null}
      {result.kind === 'blank' && result.detail !== undefined && 'blanks' in result.detail ? (
        <div className="result-body">
          {result.detail.blanks.map((slot, index) => (
            <div className={slot.ok ? 'blank-line ok' : 'blank-line bad'} key={index}>
              <span>空 {index + 1}</span>
              <span>{slot.value === '' ? '（未填）' : slot.value}</span>
              <span className="muted">答案 {slot.answer}</span>
              <span>
                {slot.ok ? '✓' : '✗'} {fmt(slot.score)}/{fmt(slot.max)}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {code !== null ? (
        <div className="result-body">
          <CompileLine compile={code.compile} />
          <div className="cases">
            {code.cases.map((item) => (
              <div className="case" key={item.name}>
                <div className="case-line">
                  <span className={`case-verdict ${item.verdict}`}>{item.verdict}</span>
                  <span>{item.name}</span>
                  <span className="muted">
                    {fmt(item.score)}/{fmt(item.max)}
                  </span>
                  <span className="muted">{item.durationMs} ms</span>
                  <button
                    className="case-rerun"
                    disabled={props.busy || props.rerunBusy}
                    onClick={() => props.onRerun(item.name)}
                    title="重跑这一条；不写成绩"
                  >
                    重跑
                  </button>
                </div>
                {item.verdict !== 'pass' ? <CaseDetail item={item} /> : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function DialogHost(props: {
  dialog: Dialog
  onClose: () => void
  onScore: (value: number) => void
  onExport: (format: 'xlsx' | 'csv') => void
  onRegrade: () => void
  onRegradeOne: (student: StudentResult) => void
  onDeleteRecord: (entry: RecordEntry) => void
  onLeave: () => void
}): JSX.Element {
  const { dialog } = props
  if (dialog.kind === 'score') {
    return (
      <ScoreDialog
        title={`改小问分 · ${dialog.student.studentId} ${dialog.student.name} · ${dialog.subId}`}
        label="机器分"
        hint={`0 ≤ 分 ≤ ${fmt(dialog.max)}`}
        initial={dialog.current}
        max={dialog.max}
        onClose={props.onClose}
        onConfirm={props.onScore}
      />
    )
  }
  if (dialog.kind === 'total') {
    return (
      <TotalDialog
        student={dialog.student}
        autoTotal={dialog.autoTotal}
        sum={dialog.sum}
        max={dialog.max}
        onClose={props.onClose}
        onConfirm={props.onScore}
      />
    )
  }
  if (dialog.kind === 'export') {
    return (
      <div className="dialog-backdrop" onClick={props.onClose}>
        <div className="dialog" onClick={(event) => event.stopPropagation()}>
          <h2>导出成绩</h2>
          <div className="dialog-actions">
            <button className="primary" onClick={() => props.onExport('xlsx')}>
              xlsx
            </button>
            <button onClick={() => props.onExport('csv')}>csv</button>
            <button onClick={props.onClose}>取消</button>
          </div>
        </div>
      </div>
    )
  }
  if (dialog.kind === 'blockers') {
    return (
      <div className="dialog-backdrop" onClick={props.onClose}>
        <div className="dialog" onClick={(event) => event.stopPropagation()}>
          <h2>还差 {dialog.issues.length} 项</h2>
          <ul className="issue-list">
            {dialog.issues.map((issue, index) => (
              <li key={index}>{issue}</li>
            ))}
          </ul>
          <div className="dialog-actions">
            <button className="primary" onClick={props.onClose}>
              知道了
            </button>
          </div>
        </div>
      </div>
    )
  }
  if (dialog.kind === 'regrade') {
    return (
      <div className="dialog-backdrop" onClick={props.onClose}>
        <div className="dialog" onClick={(event) => event.stopPropagation()}>
          <h2>全部自动批改</h2>
          <p>会重新跑全部 {dialog.count} 人。</p>
          <p className="muted">会覆盖这一轮的所有手动分、手动总分与手动标记；每个学生按最新机器结果重算。</p>
          <div className="dialog-actions">
            <button onClick={props.onClose}>取消</button>
            <button className="primary" onClick={props.onRegrade}>
              确认重改
            </button>
          </div>
        </div>
      </div>
    )
  }
  if (dialog.kind === 'regrade-one') {
    return (
      <div className="dialog-backdrop" onClick={props.onClose}>
        <div className="dialog" onClick={(event) => event.stopPropagation()}>
          <h2>重新批改这个学生</h2>
          <p>
            只重跑 {dialog.student.studentId} {dialog.student.name}。
          </p>
          <p className="muted">会覆盖他的机器分、手动小问分、手动总分与手动标记；其他人不动。</p>
          <div className="dialog-actions">
            <button onClick={props.onClose}>取消</button>
            <button className="primary" onClick={() => props.onRegradeOne(dialog.student)}>
              确认重改
            </button>
          </div>
        </div>
      </div>
    )
  }
  if (dialog.kind === 'delete-record') {
    return (
      <div className="dialog-backdrop" onClick={props.onClose}>
        <div className="dialog" onClick={(event) => event.stopPropagation()}>
          <h2>删除判题记录</h2>
          <p>删除「{dialog.entry.title}」的整批记录（记录、来源、临时文件）。</p>
          <p className="muted">批次包和答案原件不会被删。</p>
          <div className="dialog-actions">
            <button onClick={props.onClose}>取消</button>
            <button className="danger" onClick={() => props.onDeleteRecord(dialog.entry)}>
              删除
            </button>
          </div>
        </div>
      </div>
    )
  }
  if (dialog.kind === 'leave') {
    return (
      <div className="dialog-backdrop" onClick={props.onClose}>
        <div className="dialog" onClick={(event) => event.stopPropagation()}>
          <h2>还有改动没保存</h2>
          <p>回首页会丢掉这次还没写进记录文件的改动。继续？</p>
          <div className="dialog-actions">
            <button onClick={props.onClose}>取消</button>
            <button className="primary" onClick={props.onLeave}>
              回首页
            </button>
          </div>
        </div>
      </div>
    )
  }
  return <AuditDialog detail={dialog.detail} onClose={props.onClose} />
}

function ScoreDialog(props: {
  title: string
  label: string
  hint: string
  initial: number
  max: number
  onClose: () => void
  onConfirm: (value: number) => void
}): JSX.Element {
  const [value, setValue] = useState(fmt(props.initial))
  const parsed = Number(value)
  const valid = value.trim() !== '' && Number.isFinite(parsed) && parsed >= 0 && parsed <= props.max
  return (
    <div className="dialog-backdrop" onClick={props.onClose}>
      <div className="dialog" onClick={(event) => event.stopPropagation()}>
        <h2>{props.title}</h2>
        <div className="field">
          <span>{props.label}</span>
          <span>{fmt(props.initial)}</span>
        </div>
        <label className="field">
          <span>改为</span>
          <input value={value} onChange={(event) => setValue(event.target.value)} autoFocus />
        </label>
        <div className="muted">{props.hint}，最多两位小数</div>
        <div className="dialog-actions">
          <button onClick={props.onClose}>取消</button>
          <button className="primary" disabled={!valid} onClick={() => props.onConfirm(parsed)}>
            确定
          </button>
        </div>
      </div>
    </div>
  )
}

function TotalDialog(props: {
  student: StudentResult
  autoTotal: number
  sum: number
  max: number
  onClose: () => void
  onConfirm: (value: number) => void
}): JSX.Element {
  const [value, setValue] = useState(fmt(props.student.manualTotal ?? props.student.total))
  const parsed = Number(value)
  const valid = value.trim() !== '' && Number.isFinite(parsed) && parsed >= 0 && parsed <= props.max
  const mismatch = valid && Math.abs(parsed - props.sum) > 0.005
  const final = mismatch ? Math.max(parsed, props.sum) : parsed
  return (
    <div className="dialog-backdrop" onClick={props.onClose}>
      <div className="dialog" onClick={(event) => event.stopPropagation()}>
        <h2>
          改总分 · {props.student.studentId} {props.student.name}
        </h2>
        <div className="field">
          <span>机器总分</span>
          <span>{fmt(props.autoTotal)}</span>
        </div>
        <div className="field">
          <span>子级求和</span>
          <span>{fmt(props.sum)}</span>
        </div>
        <label className="field">
          <span>改为</span>
          <input value={value} onChange={(event) => setValue(event.target.value)} autoFocus />
        </label>
        {mismatch ? (
          <div className="warn">
            ⚠ 与子级和不符（{fmt(parsed)} ≠ {fmt(props.sum)}）：最终分取 max(手动 {fmt(parsed)}, 子级和{' '}
            {fmt(props.sum)}) = {fmt(final)}
          </div>
        ) : null}
        <div className="muted">0 ≤ 总分 ≤ {fmt(props.max)}，最多两位小数</div>
        <div className="dialog-actions">
          <button onClick={props.onClose}>取消</button>
          <button className="primary" disabled={!valid} onClick={() => props.onConfirm(parsed)}>
            {mismatch ? '按此确定' : '确定'}
          </button>
        </div>
      </div>
    </div>
  )
}

function AuditDialog(props: { detail: StudentDetail; onClose: () => void }): JSX.Element {
  const submission = props.detail.submission
  return (
    <div className="dialog-backdrop" onClick={props.onClose}>
      <div className="dialog" onClick={(event) => event.stopPropagation()}>
        <h2>
          提交信息 · {props.detail.studentId} {props.detail.name}
        </h2>
        {submission === undefined ? (
          <p>{props.detail.error ?? '没有提交'}</p>
        ) : (
          <>
            <div className="field">
              <span>交卷</span>
              <span>
                {formatDateTime(submission.submittedAt)} · {submission.reason === 'timeup' ? '到点自动' : '手动'}
              </span>
            </div>
            <div className="field">
              <span>客户端</span>
              <span>
                {submission.client?.version ?? '—'} · {submission.client?.platform ?? '—'}
              </span>
            </div>
            <div className="field">
              <span>版本</span>
              <span>
                {submission.edition ?? 'release'}
                {submission.debugOverride !== undefined ? ` · 覆盖 ${JSON.stringify(submission.debugOverride)}` : ''}
              </span>
            </div>
            <div className="field">
              <span>审计事件</span>
              <span>{submission.events?.length ?? 0} 条</span>
            </div>
            <div className="audit-events">
              {(submission.events ?? []).slice(0, 20).map((event, index) => (
                <div key={index} className="muted">
                  {formatDateTime(event.t)} · {event.type}
                  {event.questionId !== undefined ? ` · ${event.questionId}` : ''}
                </div>
              ))}
            </div>
          </>
        )}
        <div className="dialog-actions">
          <button onClick={props.onClose}>关闭</button>
        </div>
      </div>
    </div>
  )
}

function RerunDialog(props: {
  state: RerunState
  onSelect: (name: string) => void
  onCancel: () => void
  onClose: () => void
}): JSX.Element {
  const { state } = props
  const result = state.result
  const selected = result?.cases.find((item) => item.name === state.selected) ?? result?.cases[0]
  return (
    <div className="dialog-backdrop" onClick={state.status === 'loading' ? undefined : props.onClose}>
      <div className="dialog wide" onClick={(event) => event.stopPropagation()}>
        <h2>{state.label}</h2>
        {state.status === 'loading' ? (
          <>
            <p className="muted">正在重跑（编译 + 跑用例）…</p>
            <div className="dialog-actions">
              <button onClick={props.onCancel}>取消</button>
            </div>
          </>
        ) : state.status === 'failed' ? (
          <>
            <p className="pair-errors">{state.message ?? '重跑失败'}</p>
            <div className="dialog-actions">
              <button className="primary" onClick={props.onClose}>
                关闭
              </button>
            </div>
          </>
        ) : result === undefined ? (
          <p className="muted">没有结果</p>
        ) : (
          <>
            <div className="muted">
              编译 {result.compile.ok ? '✓' : '✗'} {result.compile.durationMs} ms ·{' '}
              {result.compile.diagnostics.length} 条诊断
            </div>
            {result.compile.diagnostics.length > 0 ? (
              <pre className="rerun-pre">{result.compile.diagnostics.join('\n')}</pre>
            ) : null}
            {result.cases.length === 0 ? (
              <p className="muted">编译没过，没有跑用例。</p>
            ) : (
              <>
                <div className="rerun-tabs">
                  {result.cases.map((item) => (
                    <button
                      key={item.name}
                      className={item.name === selected?.name ? 'chip active' : 'chip'}
                      onClick={() => props.onSelect(item.name)}
                    >
                      {item.name} · {item.verdict}
                    </button>
                  ))}
                </div>
                {selected !== undefined ? <RerunDetail item={selected} /> : null}
              </>
            )}
            <p className="muted">这次重跑只用来复核，不写成绩。</p>
            <div className="dialog-actions">
              <button className="primary" onClick={props.onClose}>
                关闭
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function RerunDetail({ item }: { item: RerunCase }): JSX.Element {
  return (
    <div className="rerun-detail">
      <div className="muted">
        {item.durationMs} ms · 退出码 {item.exitCode ?? '—'} · {item.stopReason}
        {item.label !== undefined ? ` · ${item.label}` : ''}
      </div>
      <div className="rerun-block">
        <span className="muted">输入</span>
        <pre className="rerun-pre">{item.input === '' ? '（无输入）' : item.input}</pre>
      </div>
      <div className="rerun-block">
        <span className="muted">期望</span>
        <pre className="rerun-pre">{item.expected === '' ? '（空）' : item.expected}</pre>
      </div>
      <div className="rerun-block">
        <span className="muted">实际</span>
        <pre className="rerun-pre">{item.actual === '' ? '（无输出）' : item.actual}</pre>
      </div>
    </div>
  )
}
