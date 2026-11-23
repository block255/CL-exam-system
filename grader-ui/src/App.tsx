import { useCallback, useEffect, useMemo, useState, type JSX } from 'react'
import type {
  AnswerValue,
  Paper,
  Question,
  ResultsFile,
  Section,
  StudentResult,
  SubQuestion,
  ContentBlock,
} from '@hust-exam/shared'
import {
  graderApi,
  type AdoptPathsResult,
  type AppInfo,
  type FilePick,
  type GradeProgress,
  type GradeState,
  type PairResult,
  type PairSummary,
  type StudentDetail,
} from './bridge'

type Filter = 'all' | 'graded' | 'pending' | 'missing' | 'error' | 'edited'
type Dialog =
  | { kind: 'score'; student: StudentResult; subId: string; current: number; max: number }
  | { kind: 'total'; student: StudentResult; autoTotal: number; sum: number; max: number }
  | { kind: 'audit'; detail: StudentDetail }
  | { kind: 'export' }

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'graded', label: '已判' },
  { id: 'pending', label: '未判' },
  { id: 'missing', label: '缺考' },
  { id: 'error', label: '出错' },
  { id: 'edited', label: '改过' },
]

const fmt = (value: number): string => value.toFixed(2)

function statusIcon(status: StudentResult['status']): string {
  if (status === 'graded') return '●'
  if (status === 'missing') return '○'
  if (status === 'error') return '!'
  return '…'
}

function statusText(status: StudentResult['status']): string {
  if (status === 'graded') return '已判'
  if (status === 'missing') return '缺考'
  if (status === 'error') return '出错'
  return '待判'
}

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

function subOfQuestion(question: Question, subId: string): SubQuestion | undefined {
  return question.subs.find((item) => item.id === subId)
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

export default function App(): JSX.Element {
  const api = graderApi()
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [batchPick, setBatchPick] = useState<FilePick | null>(null)
  const [answerPick, setAnswerPick] = useState<FilePick | null>(null)
  const [pair, setPair] = useState<PairResult | null>(null)
  const [results, setResults] = useState<ResultsFile | null>(null)
  const [gradeState, setGradeState] = useState<GradeState>({ phase: 'idle', gradedCount: 0, totalCount: 0 })
  const [progress, setProgress] = useState<GradeProgress | null>(null)
  const [selectedStudent, setSelectedStudent] = useState<string | null>(null)
  const [detail, setDetail] = useState<StudentDetail | null>(null)
  const [selectedQuestion, setSelectedQuestion] = useState<string | null>(null)
  const [sectionFilter, setSectionFilter] = useState<string>('all')
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [codeTab, setCodeTab] = useState<Record<string, string>>({})
  const [entered, setEntered] = useState(false)

  const summary: PairSummary | null = pair?.ok === true ? pair.summary : null
  const paper = summary?.paper
  const flat = useMemo(() => flattenSections(paper), [paper])
  const sections = paper?.sections ?? []
  const questionEntries = useMemo(
    () => (sectionFilter === 'all' ? flat : flat.filter((entry) => entry.section.id === sectionFilter)),
    [flat, sectionFilter],
  )
  const question = questionEntries.find((entry) => entry.question.id === selectedQuestion)?.question ?? questionEntries[0]?.question
  const student = results?.students.find((item) => item.studentId === selectedStudent) ?? null
  const visibleStudents = useMemo(() => {
    const list = results?.students ?? []
    return list.filter((item) => {
      const matchesFilter =
        filter === 'all' ||
        (filter === 'graded' && item.status === 'graded') ||
        (filter === 'pending' && item.status === 'pending') ||
        (filter === 'missing' && item.status === 'missing') ||
        (filter === 'error' && item.status === 'error') ||
        (filter === 'edited' && (item.edits?.length ?? 0) > 0)
      const keyword = search.trim()
      const matchesSearch = keyword === '' || item.studentId.includes(keyword) || item.name.includes(keyword)
      return matchesFilter && matchesSearch
    })
  }, [results, filter, search])

  useEffect(() => {
    if (api === null) return
    void api.appInfo().then(setAppInfo)
    const offState = api.onState((next) => {
      setGradeState(next)
      if (next.phase === 'done' || next.phase === 'cancelled' || next.phase === 'error') setProgress(null)
    })
    const offStudent = api.onStudent(() => {
      void api.loadResults().then((next) => {
        if (next !== null) setResults(next)
      })
    })
    const offProgress = api.onProgress(setProgress)
    return () => {
      offState()
      offStudent()
      offProgress()
    }
  }, [api])

  useEffect(() => {
    if (selectedStudent === null || api === null) return
    void api.studentDetail(selectedStudent).then(setDetail).catch(() => setDetail(null))
  }, [selectedStudent, api])

  useEffect(() => {
    if (results === null) return
    if (selectedStudent === null || !results.students.some((item) => item.studentId === selectedStudent)) {
      setSelectedStudent(results.students[0]?.studentId ?? null)
    }
  }, [results, selectedStudent])

  useEffect(() => {
    if (question !== undefined && question.id !== selectedQuestion) setSelectedQuestion(question.id)
  }, [question, selectedQuestion])

  const doPair = useCallback(async (): Promise<void> => {
    if (api === null) return
    const next = await api.pair()
    setPair(next)
    if (next.ok) {
      setResults(next.existing)
      setSelectedStudent(next.existing?.students[0]?.studentId ?? null)
      const first = flattenSections(next.summary.paper)[0]?.question.id ?? null
      setSelectedQuestion(first)
      setSectionFilter('all')
      setEntered(false)
      if (next.existing !== null) {
        setGradeState({
          phase: next.existing.pendingCount > 0 ? 'cancelled' : 'done',
          gradedCount: next.existing.gradedCount,
          totalCount: next.existing.studentCount,
        })
      } else {
        setGradeState({ phase: 'idle', gradedCount: 0, totalCount: next.summary.studentCount })
      }
    } else {
      setResults(null)
    }
  }, [api])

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
    }
  }

  async function pickAnswer(): Promise<void> {
    if (api === null) return
    const picked = await api.openAnswer()
    setAnswerPick(picked)
    if (picked.status === 'loaded') {
      setPair(null)
      setResults(null)
    }
  }

  async function adopt(recent: { batchPath: string; answerPath: string; title: string }): Promise<void> {
    if (api === null) return
    const adopted: AdoptPathsResult = await api.adoptPaths(recent.batchPath, recent.answerPath)
    if (accepted(adopted)) {
      setBatchPick({ status: 'loaded', path: adopted.batchPath, name: recent.title, size: 0 })
      setAnswerPick({ status: 'loaded', path: adopted.answerPath, name: recent.title, size: 0 })
      await doPair()
    } else {
      setToast(adopted.message)
    }
  }

  function accepted(result: AdoptPathsResult): result is Extract<AdoptPathsResult, { ok: true }> {
    return result.ok
  }

  async function start(): Promise<void> {
    if (api === null) return
    const all = gradeState.phase === 'done'
    const request = all && results !== null ? { studentIds: results.students.map((item) => item.studentId) } : {}
    const started = await api.start(request)
    if (started.status === 'failed') {
      setToast(started.message)
      return
    }
    setGradeState((prev) => ({ ...prev, phase: 'grading' }))
  }

  async function stop(): Promise<void> {
    if (api === null) return
    await api.stop()
  }

  async function reset(): Promise<void> {
    if (api === null) return
    await api.reset()
    setPair(null)
    setResults(null)
    setBatchPick(null)
    setAnswerPick(null)
    setDetail(null)
    setSelectedStudent(null)
    setSelectedQuestion(null)
    setGradeState({ phase: 'idle', gradedCount: 0, totalCount: 0 })
    setEntered(false)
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
      setToast(`已导出：${result.path}`)
      setDialog(null)
    } else if (result.status === 'failed') {
      setToast(result.message)
    }
  }

  if (api === null) {
    return <div className="empty-app">请从桌面程序里打开判题器（浏览器里没有文件与判题能力）。</div>
  }

  if (summary === null || !entered) {
    return (
      <div className="app open-page">
        <header className="open-head">
          <div>
            <h1>HUST 判题器</h1>
            <span className="muted">版本 {appInfo?.version ?? '—'} · 不联网</span>
          </div>
          <span className="muted">{appInfo?.dataRoot ?? ''}</span>
        </header>

        <div className="open-cards">
          <FileCard label="批次包" hint="把 .zip 拖到这里" pick={batchPick} onPick={pickBatch} />
          <FileCard label="答案" hint="把 .json 拖到这里" pick={answerPick} onPick={pickAnswer} />
        </div>

        {pair !== null && !pair.ok ? (
          <div className="pair-errors">
            {pair.errors.map((error, index) => (
              <div key={index}>✗ {error}</div>
            ))}
          </div>
        ) : null}

        {summary !== null ? (
          <div className="pair-summary">
            <div>✓ 配对通过：{summary.examTitle ?? summary.examId}</div>
            <div className="muted">
              {summary.studentCount} 人 · 满分 {fmt(summary.maxTotal)} · 批次 {summary.batchId}
            </div>
          </div>
        ) : (
          <div className="muted pair-hint">两份都选好后自动校验</div>
        )}

        <button className="primary big" disabled={summary === null} onClick={() => setEntered(true)}>
          {summary === null ? '开始改卷' : '进入改卷'}
        </button>

        <RecentList recent={appInfo?.settings.recent ?? []} onPick={adopt} />
        {toast !== null ? <div className="toast" onClick={() => setToast(null)}>{toast}</div> : null}
      </div>
    )
  }

  return (
    <div className="app grade-page">
      <header className="topbar">
        <div className="topbar-title">
          <strong>{summary.examTitle ?? summary.examId}</strong>
          <span className="muted">{summary.batchId}</span>
          <span className="muted">{results?.studentCount ?? summary.studentCount} 人</span>
        </div>
        <div className="topbar-actions">
          {gradeState.phase === 'grading' || gradeState.phase === 'stopping' ? (
            <button className="danger" onClick={() => void stop()}>停止</button>
          ) : (
            <button className="primary" onClick={() => void start()}>
              {gradeState.phase === 'done' ? '全部重判' : '开始判题'}
            </button>
          )}
          <button disabled={results === null} onClick={() => setDialog({ kind: 'export' })}>导出成绩</button>
          <button onClick={() => void reset()}>打开另一批</button>
        </div>
      </header>

      <div className="workspace">
        <aside className="students">
          <input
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
            {visibleStudents.map((item) => (
              <button
                key={item.studentId}
                className={item.studentId === selectedStudent ? 'student-row active' : 'student-row'}
                onClick={() => setSelectedStudent(item.studentId)}
              >
                <span className={`status ${item.status}`}>{statusIcon(item.status)}</span>
                <span className="sid">{item.studentId}</span>
                <span className="sname">{item.name}</span>
                <span className="stotal">{item.status === 'graded' ? fmt(item.total) : statusText(item.status)}</span>
                {(item.edits?.length ?? 0) > 0 ? <span className="edited">✎</span> : null}
              </button>
            ))}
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
                  <span className={`status ${student.status}`}> {statusIcon(student.status)} {statusText(student.status)}</span>
                </div>
                <div className="head-right">
                  <span className="total">总分 {fmt(student.total)}</span>
                  {student.manualTotal !== undefined ? (
                    <span className="muted">手动 {fmt(student.manualTotal)} · 子级和 {fmt(student.subs.reduce((sum, sub) => sum + sub.score, 0))}</span>
                  ) : null}
                  <button
                    disabled={student.status === 'pending' || results === null}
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
                  <div className="question-strip">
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
                    {questionEntries.map((entry) => (
                      <button
                        key={entry.question.id}
                        className={entry.question.id === question?.id ? 'qchip active' : 'qchip'}
                        onClick={() => setSelectedQuestion(entry.question.id)}
                      >
                        {entry.question.id} {fmt(questionScore(student, entry.question))}/{fmt(questionMax(entry.question))}
                      </button>
                    ))}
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
                          codeTab={codeTab[sub.id]}
                          onCodeTab={(path) => setCodeTab((prev) => ({ ...prev, [sub.id]: path }))}
                        />
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <div className="mutedpad">{student.status === 'missing' ? '缺考：没有收到提交' : student.status === 'error' ? student.error ?? '判题出错' : '还没判'}</div>
              )}
            </>
          )}
        </main>

        <aside className="results">
          <div className="results-scroll">
            {student === null || question === undefined ? (
              <div className="muted pad">左边选一个学生，再选一道题</div>
            ) : (
              question.subs.map((sub) => (
                <SubResultCard
                  key={sub.id}
                  sub={sub}
                  student={student}
                  onScore={() => {
                    const result = student.subs.find((item) => item.subId === sub.id)
                    if (result === undefined) return
                    setDialog({ kind: 'score', student, subId: sub.id, current: result.score, max: result.max })
                  }}
                  disabled={student.status === 'pending'}
                />
              ))
            )}
            <div className="muted right-note">题目内的小问从上到下依次列出；改分落在小问上，总分在学生抬头。</div>
          </div>
        </aside>
      </div>

      <footer className="bottombar">
        <span>
          {gradeState.phase === 'grading' || gradeState.phase === 'stopping'
            ? `进度 ${gradeState.gradedCount}/${gradeState.totalCount}${progress !== null ? ` · 正在判：${progress.studentId} ${progress.subId}` : ''}`
            : gradeState.phase === 'done'
              ? `已判 ${results?.gradedCount ?? 0}/${results?.studentCount ?? 0} · 平均 ${
                  results !== null && results.gradedCount > 0
                    ? fmt(results.students.filter((item) => item.status === 'graded').reduce((sum, item) => sum + item.total, 0) / results.gradedCount)
                    : '—'
                }`
              : gradeState.phase === 'error'
                ? `出错：${gradeState.message ?? ''}`
                : gradeState.phase === 'cancelled'
                  ? `已停止 · 已判 ${results?.gradedCount ?? 0}/${results?.studentCount ?? 0}`
                  : `已配对 · ${summary.studentCount} 人 · 满分 ${fmt(summary.maxTotal)}`}
        </span>
        <span className="muted">不联网 · v{appInfo?.version ?? '0.1.0'}</span>
      </footer>

      {dialog !== null ? (
        <DialogHost
          dialog={dialog}
          onClose={() => setDialog(null)}
          onScore={(value) => void applyScore(value)}
          onExport={(format) => void doExport(format)}
        />
      ) : null}
      {toast !== null ? <div className="toast" onClick={() => setToast(null)}>{toast}</div> : null}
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
  codeTab: string | undefined
  onCodeTab: (path: string) => void
}): JSX.Element {
  const { sub, detail } = props
  const value = answerOf(detail, sub.id)
  return (
    <section className="sub-answer">
      <h3>
        ({props.index + 1}) {kindText(sub.answer.kind)} · {sub.score.toFixed(2)} 分
      </h3>
      {sub.prompt !== undefined ? <p className="muted">{sub.prompt}</p> : null}
      {sub.answer.kind === 'choice' ? (
        <div className="choices">
          {sub.answer.options.map((option, index) => {
            const chosen = value?.kind === 'choice' && value.value.includes(index)
            return (
              <div key={index} className={chosen ? 'choice chosen' : 'choice'}>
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
            return (
              <div className="blank" key={index}>
                <span className="muted">空 {index + 1}</span>
                <span className={text === '' ? 'muted' : ''}>{text === '' ? '（未填）' : text}</span>
              </div>
            )
          })}
        </div>
      ) : null}
      {sub.answer.kind === 'code' ? (
        <CodeAnswer sub={sub} detail={detail} active={props.codeTab} onTab={props.onCodeTab} />
      ) : null}
    </section>
  )
}

function CodeAnswer(props: {
  sub: SubQuestion
  detail: StudentDetail | null
  active: string | undefined
  onTab: (path: string) => void
}): JSX.Element {
  const files = props.detail?.files[props.sub.id] ?? {}
  const paths = Object.keys(files)
  const active = props.active !== undefined && props.active in files ? props.active : paths[0]
  const content = active !== undefined ? files[active] ?? '' : ''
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
        <pre className="code">
          {content.split(/\r?\n/).map((line, index) => (
            <div key={index}>
              <span className="lineno">{index + 1}</span>
              {line}
            </div>
          ))}
        </pre>
      ) : null}
    </div>
  )
}

function SubResultCard(props: {
  sub: SubQuestion
  student: StudentResult
  onScore: () => void
  disabled: boolean
}): JSX.Element {
  const result = props.student.subs.find((item) => item.subId === props.sub.id)
  if (result === undefined) {
    return (
      <div className="result-card">
        <div className="result-head">
          <strong>{props.sub.id}</strong> <span className="muted">{kindText(props.sub.answer.kind)}</span>
          <span className="muted">待判</span>
        </div>
      </div>
    )
  }
  return (
    <div className="result-card">
      <div className="result-head">
        <strong>{result.subId}</strong>
        <span className="muted">{kindText(result.kind)}</span>
        <span className={`verdict ${result.verdict}`}>{verdictText(result.verdict)}</span>
        <span className="score">
          {fmt(result.score)} / {fmt(result.max)}
        </span>
        <button disabled={props.disabled} onClick={props.onScore}>
          改分
        </button>
      </div>
      {result.kind === 'choice' && result.detail !== undefined && 'chosen' in result.detail ? (
        <div className="result-body">
          <div>学生选 [{result.detail.chosen.join(', ') || '—'}]</div>
          <div>正确 [{result.detail.correct.join(', ')}]</div>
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
      {result.kind === 'code' && result.detail !== undefined && 'cases' in result.detail ? (
        <div className="result-body">
          <div className="muted">
            编译 {result.detail.compile.ok ? '✓' : '✗'} {result.detail.compile.durationMs} ms ·{' '}
            {result.detail.compile.diagnosticCount} 条诊断
          </div>
          <div className="cases">
            {result.detail.cases.map((item) => (
              <div className="case" key={item.name}>
                <div className="case-line">
                  <span className={`case-verdict ${item.verdict}`}>{item.verdict}</span>
                  <span>{item.name}</span>
                  <span className="muted">
                    {fmt(item.score)}/{fmt(item.max)}
                  </span>
                  <span className="muted">{item.durationMs} ms</span>
                </div>
                {item.verdict !== 'pass' ? (
                  <div className="case-preview">
                    {item.expectedPreview !== undefined ? <pre>期望：{item.expectedPreview}</pre> : null}
                    {item.actualPreview !== undefined ? <pre>实际：{item.actualPreview}</pre> : null}
                    {item.label !== undefined ? <span className="muted">{item.label}</span> : null}
                  </div>
                ) : null}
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
}): JSX.Element {
  if (props.dialog.kind === 'score') {
    return (
      <ScoreDialog
        title={`改小问分 · ${props.dialog.student.studentId} ${props.dialog.student.name} · ${props.dialog.subId}`}
        label="机器分"
        hint={`0 ≤ 分 ≤ ${fmt(props.dialog.max)}`}
        initial={props.dialog.current}
        max={props.dialog.max}
        onClose={props.onClose}
        onConfirm={props.onScore}
      />
    )
  }
  if (props.dialog.kind === 'total') {
    return (
      <TotalDialog
        student={props.dialog.student}
        autoTotal={props.dialog.autoTotal}
        sum={props.dialog.sum}
        max={props.dialog.max}
        onClose={props.onClose}
        onConfirm={props.onScore}
      />
    )
  }
  if (props.dialog.kind === 'export') {
    return (
      <div className="dialog-backdrop" onClick={props.onClose}>
        <div className="dialog" onClick={(event) => event.stopPropagation()}>
          <h2>导出成绩</h2>
          <p>还有未判的人时不能导出；缺考、出错会单独标状态。</p>
          <div className="dialog-actions">
            <button className="primary" onClick={() => props.onExport('xlsx')}>xlsx（默认）</button>
            <button onClick={() => props.onExport('csv')}>csv（UTF-8 带 BOM）</button>
            <button onClick={props.onClose}>取消</button>
          </div>
        </div>
      </div>
    )
  }
  return <AuditDialog detail={props.dialog.detail} onClose={props.onClose} />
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
  const valid = Number.isFinite(parsed) && parsed >= 0 && parsed <= props.max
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
  const valid = Number.isFinite(parsed) && parsed >= 0 && parsed <= props.max
  const mismatch = Number.isFinite(parsed) && Math.abs(parsed - props.sum) > 0.005
  const final = mismatch ? Math.max(parsed, props.sum) : parsed
  return (
    <div className="dialog-backdrop" onClick={props.onClose}>
      <div className="dialog" onClick={(event) => event.stopPropagation()}>
        <h2>改总分 · {props.student.studentId} {props.student.name}</h2>
        <div className="field"><span>机器总分</span><span>{fmt(props.autoTotal)}</span></div>
        <div className="field"><span>子级求和</span><span>{fmt(props.sum)}</span></div>
        <label className="field">
          <span>改为</span>
          <input value={value} onChange={(event) => setValue(event.target.value)} autoFocus />
        </label>
        {mismatch ? (
          <div className="warn">
            ⚠ 与子级和不符（{fmt(parsed)} ≠ {fmt(props.sum)}）：最终分取 max(手动 {fmt(parsed)}, 子级和 {fmt(props.sum)}) = {fmt(final)}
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
        <h2>提交信息 · {props.detail.studentId} {props.detail.name}</h2>
        {submission === undefined ? (
          <p>{props.detail.error ?? '没有提交'}</p>
        ) : (
          <>
            <div className="field"><span>交卷</span><span>{submission.submittedAt} · {submission.reason === 'timeup' ? '到点自动' : '手动'}</span></div>
            <div className="field"><span>客户端</span><span>{submission.client?.version ?? '—'} · {submission.client?.platform ?? '—'}</span></div>
            <div className="field"><span>版本</span><span>{submission.edition ?? 'release'}{submission.debugOverride !== undefined ? ` · 覆盖 ${JSON.stringify(submission.debugOverride)}` : ''}</span></div>
            <div className="field"><span>审计事件</span><span>{submission.events?.length ?? 0} 条</span></div>
            <div className="audit-events">
              {(submission.events ?? []).slice(0, 20).map((event, index) => (
                <div key={index} className="muted">
                  {event.t} · {event.type}
                  {event.questionId !== undefined ? ` · ${event.questionId}` : ''}
                </div>
              ))}
            </div>
          </>
        )}
        <div className="dialog-actions"><button onClick={props.onClose}>关闭</button></div>
      </div>
    </div>
  )
}
