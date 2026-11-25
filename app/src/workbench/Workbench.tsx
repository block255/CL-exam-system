/** 工作台：顶栏 / 左栏 / 题面 / 编辑器 / 底部面板 / 状态栏 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ExamPolicy, Paper, Question, SourceFile, Student } from '@hust-exam/shared'
import { answerViewOf, codeSubOf, isQuestionAnswered, questionUsesEditor, useExam, type ExamState } from '../state/exam'
import { remainingSec } from '../session/clock'
import { registerFlush } from '../session/flush'
import { loadQuestion, saveQuestion, snapshotOf } from '../session/persist'
import SaveBadge, { type SaveState } from './SaveBadge'
import { useRun, type RunRequest } from '../engine/useRun'
import { useDebug } from '../debug/useDebug'
import { useLsp } from '../lsp/useLsp'
import { setLspNavigator } from '../lsp/navigate'
import { setLspPolicy } from '../lsp/registry'
import { recordAudit } from '../audit/audit'
import { loadGateProgress, saveGateProgress } from '../gate/progress'
import { firstQuestionOf, isLockedQuestion, pendingGate, sectionsLockedBy, type GateStop } from '../gate/route'
import { navigate } from '../gate/view'
import { PolicyContext, policyOf } from '../policy/policy'
import GatePage from './GatePage'
import DebugPanel from './DebugPanel'
import BottomPanel from './BottomPanel'
import EditorPane, { type EditorApi, type FileMode } from './EditorPane'
import LeftPanel, { type LeftView } from './LeftPanel'
import { QuestionView } from '@hust-exam/exam-ui'
import ShortcutsModal from './ShortcutsModal'
import StatusBar from './StatusBar'
import TopBar from './TopBar'

/** 状态栏高度、顶栏高度：算面板比例时要用 */
const STATUS_H = 24
const TOP_H = 44
const PANEL_MIN = 100
/** 底部面板默认占编辑器列高的比例（用户 2026-11-11 定） */
const DEFAULT_PANEL_RATIO = 0.382

export interface WorkbenchProps {
  paper: Paper
  student: Student
  /** 场次的结束时刻（ISO 8601）：剩余时间按它算，**不读卷**（卷里没有时间轴） */
  endAt: string
  /** 服务端时刻 = 本地时刻 + offsetMs（倒计时与开考判断都用它） */
  offsetMs: number
  /** 顶部那一条提示：公告（老师发的）或交卷失败（本机的） */
  notice: string | null
  /**
   * 提示的语义：`info` = 公告（蓝、可收起）｜`error` = 交卷失败（红、不可收起）。
   * 两者共用同一条占位，同时存在时由上层让错误优先。
   */
  noticeTone?: 'info' | 'error'
  /** 服务端要求立刻交卷（提前收卷）；每次下发一个新时刻，用来去重 */
  forceSubmitAt?: string | null
  /** 交给会话层去打包与上传；考试页不自己发请求 */
  onSubmit: (state: ExamState, reason: 'manual' | 'timeup') => void
  /**
   * 本地策略覆盖（**只有 debug 版会传**）：压在试卷级与题目级之上，
   * 由 `App` 的调试面板改（ADR-040）。分发版里永远是 `undefined`。
   */
  policyOverride?: Partial<ExamPolicy>
  /** 把"当前是哪一题"报给上层：调试面板要按它算题目级来源层 */
  onCurrentQuestion?: (question: Question | null) => void
}

export default function Workbench({
  paper,
  student,
  endAt,
  offsetMs,
  notice,
  noticeTone = 'info',
  forceSubmitAt = null,
  onSubmit,
  policyOverride,
  onCurrentQuestion,
}: WorkbenchProps) {
  const exam = useExam(paper)
  const { state, current } = exam
  // 解构出稳定的回调引用：exam 对象每次渲染都是新的，直接拿它当依赖会让 effect 反复重建
  const { hydrate, markSaved, choose, fill, editFile, addFile, renameFile, deleteFile, setActiveFile } = exam

  const [ratio, setRatio] = useState(0.45)
  const [cursor, setCursor] = useState({ line: 1, column: 1 })
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [finishOpen, setFinishOpen] = useState(false)
  const [keysOpen, setKeysOpen] = useState(false)
  /** 公告横幅是否展开（收起后状态栏留一个「公告 ●」角标，随时点开） */
  const [noticeOpen, setNoticeOpen] = useState(true)
  /**
   * 新公告到达就自动展开——收起只对"当前这一条"有效，不能让学生错过下一条。
   * 用 ref 记上一条文本：同一句话重复下发（每拍心跳都带）不该反复弹开。
   */
  const lastNoticeRef = useRef<string | null>(null)
  useEffect(() => {
    if (notice === null) {
      lastNoticeRef.current = null
      return
    }
    if (lastNoticeRef.current === notice) return
    lastNoticeRef.current = notice
    setNoticeOpen(true)
  }, [notice])
  const [panelRatio, setPanelRatio] = useState(DEFAULT_PANEL_RATIO)
  const [panelCollapsed, setPanelCollapsed] = useState(false)
  const [viewportHeight, setViewportHeight] = useState(() => window.innerHeight)
  const [leftView, setLeftView] = useState<LeftView>('questions')
  const [fileMode, setFileMode] = useState<FileMode>('workspace')
  const mainRef = useRef<HTMLElement | null>(null)
  const draggingRef = useRef(false)
  const draggingPanelRef = useRef(false)
  const editorApiRef = useRef<EditorApi | null>(null)


  // 面板高度按**比例**算，窗口缩放也跟着走（写死像素时缩窗口会挤爆编辑器）
  useEffect(() => {
    const onResize = () => setViewportHeight(window.innerHeight)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const columnHeight = Math.max(240, viewportHeight - TOP_H - STATUS_H)
  const panelHeight = Math.max(PANEL_MIN, Math.round(columnHeight * panelRatio))

  const question = current?.question ?? null

  // ── 生效策略 + 门控 ──────────────────────────────────
  // 策略：内置默认 < 试卷 < 题目 < 本地调试覆盖，合并完只往"关"收敛
  const policyView = useMemo(
    () => policyOf(state.paper, question, policyOverride),
    [state.paper, question, policyOverride],
  )

  // 面板在 App 那一层（登录页也要能开），题目在这里才知道 → 主动报上去
  useEffect(() => onCurrentQuestion?.(question), [question, onCurrentQuestion])

  // 运行与调试都读生效策略（`run` 要 `diagnostics` 两档来定失败那行怎么说）
  const run = useRun({ diagnostics: policyView.policy.diagnostics })
  const dbg = useDebug({
    onOutput: (kind, text) => run.appendLog(kind, text),
    onStartFailed: (message, diagnostics) => {
      run.showDiagnostics(diagnostics)
      run.appendLog('err', `✗ 调试启动失败：${message}\n`)
      run.setTab('problems')
    },
    onPause: () => run.setTab('debug'),
  })
  const gateOn = policyView.policy.gate
  const [gateStop, setGateStop] = useState<GateStop | null>(null)
  const [lockedSections, setLockedSections] = useState<string[]>([])
  const [passedGates, setPassedGates] = useState<string[]>([])

  // 门控进度落盘在引擎那边（sessions/<examId>/progress.json）：刷新不会退回"未锁"
  useEffect(() => {
    let alive = true
    void loadGateProgress(state.paper.examId).then((progress) => {
      if (!alive) return
      setLockedSections(progress.locked)
      setPassedGates(progress.passedGates)
    })
    return () => {
      alive = false
    }
  }, [state.paper.examId])

  // 题面渲染只看这个窄视图；组件本身在 packages/exam-ui（编辑器预览用同一份）
  const answerView = useMemo(() => answerViewOf(state), [state])
  /**
   * 草稿抽屉：`policy.drawer` 开着时，原本非编程的题里那条 `submit: false` 的 code 小问
   * 就是一个**可收起的右栏编辑器**。收起 = 离开编辑器（停运行 / 调试 / 语言服务），
   * 工作区与存档保留；抽屉开合只记在内存里，按题记，不落盘。
   */
  const drawerOn = policyView.policy.drawer
  const [drawerOpenFor, setDrawerOpenFor] = useState<string | null>(null)
  const drawerOpen = question !== null && drawerOpenFor === question.id
  const drawerSub = question === null ? null : codeSubOf(question, drawerOn)
  /** 这条 code 小问是抽屉（不是真编程题）*/
  const isDrawerQuestion = drawerSub !== null && drawerSub.sub.submit === false
  /** 抽屉关着：整条小问当不存在（不渲染、不建工作区、不起语言服务）*/
  const drawerClosed = isDrawerQuestion && !drawerOpen
  // gate 页出现时没有"当前题"：右栏编辑器收起
  const hasEditor =
    gateStop === null && question !== null && !drawerClosed && questionUsesEditor(question, { drawerOn, drawerOpen })
  const codeFound = drawerClosed ? null : drawerSub
  const presets = codeFound?.answer.presets ?? []

  /** 当前打开的文件（下断点、跳转都要它） */
  const activeCodePath = codeFound === null ? undefined : state.activeFile[codeFound.sub.id]

  /** 开始调试：把内存里的文件交给引擎（引擎自己落盘再编译，和运行测试同一条前置） */
  const startDebug = useCallback(async () => {
    if (!policyView.policy.compile || !policyView.policy.debug) {
      // 按钮已经禁用了，这里挡的是 F5（快捷键不能绕过策略）
      recordAudit('policy-blocked', { questionId: question?.id, action: 'debug' })
      return
    }
    if (!question || !codeFound) return
    const files = state.codeFiles[codeFound.sub.id] ?? {}
    const started = await dbg.start({
      examId: state.paper.examId,
      questionId: question.id,
      language: codeFound.answer.language,
      entryFile: codeFound.answer.entryFile,
      files: Object.entries(files).map(([path, content]) => ({ path, content })),
      compileArgs: codeFound.answer.compileArgs,
    })
    if (started) run.setTab('debug')
    // dbg 每次渲染都是新对象，不能进依赖；这里只用它的一次性方法
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [question, codeFound, state.codeFiles, state.paper.examId, run.setTab])

  // 计时：每秒重算一次，绝不用"每秒减一"（会累积漂移）
  // 结束时刻来自**场次**（心跳会写回，老师改时间也跟得上），卷里没有时间轴（ADR-030）
  const [beat, setBeat] = useState(0)
  useEffect(() => {
    const id = window.setInterval(() => setBeat((n) => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [])
  const remaining = useMemo(() => remainingSec(endAt, offsetMs), [endAt, offsetMs, beat])

  // 切题：停掉上一个运行、收掉调试会话，清空面板内容与波浪线
  useEffect(() => {
    run.stop()
    run.reset()
    // 调试会话跟着题目走：不收掉的话适配器还攥着上一题的进程，
    // 工具条会指着上一题的文件（main.cpp:8），而界面已经在看另一道题
    void dbg.stop()
    editorApiRef.current?.setMarkers([])
    // 标签组不在这里定：由下面「标签组跟着当前文件走」统一同步
    // run.stop / run.reset / dbg.stop 都是稳定引用，这里只跟题号走
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.currentQuestionId])

  // 编译诊断 → 编辑器波浪线（`policy.diagnostics: none` 时一条都不给：三处必须同时生效）
  useEffect(() => {
    editorApiRef.current?.setMarkers(policyView.policy.diagnostics === 'none' ? [] : run.diagnostics)
  }, [run.diagnostics, policyView.policy.diagnostics])

  // ── 作答存档（真的写盘，经引擎）──────────────────────
  //
  // 内存是真相，磁盘是快照：存档失败只影响崩溃恢复，**不拦交卷**。

  /** 当前题要写盘的内容；每次渲染刷新，副作用里读它 */
  const savePayload = useRef<{ qid: string; files: SourceFile[] } | null>(null)
  /** 上次成功存盘的签名，用来跳过"内容没变"的重复写 */
  const savedSig = useRef<string>('')

  const payload = question !== null && codeFound !== null
    ? { qid: question.id, files: snapshotOf(state.codeFiles[codeFound.sub.id] ?? {}, codeFound.answer.files) }
    : null
  savePayload.current = payload

  const flushSave = useCallback(async (): Promise<boolean> => {
    const current = savePayload.current
    if (current === null) return true
    const sig = `${current.qid}\u0000${JSON.stringify(current.files)}`
    if (sig === savedSig.current) return true
    setSaveState('saving')
    try {
      await saveQuestion(paper.examId, current.qid, current.files)
      savedSig.current = sig
      setSaveState('saved')
      markSaved()
      return true
    } catch {
      setSaveState('failed')
      return false
    }
  }, [paper.examId, markSaved])

  // 让会话层能在"赶人"之前先存一次（被踢下线 / 学号在别处登录 → 回登录页）
  useEffect(() => registerFlush(flushSave), [flushSave])

  // 停笔 2 秒后存一次
  useEffect(() => {
    const id = window.setTimeout(() => void flushSave(), 2000)
    return () => window.clearTimeout(id)
  }, [state.codeFiles, state.currentQuestionId, flushSave])

  // 每 30 秒兜底
  useEffect(() => {
    const id = window.setInterval(() => void flushSave(), 30_000)
    return () => window.clearInterval(id)
  }, [flushSave])

  // ── 读档恢复 ──────────────────────────────────────────
  //
  // 每进一道题先看一眼磁盘上有没有这道题的存档（交卷前崩过才会有）。
  // 只在"这道题还没被编辑过"时应用，避免把学生刚敲的东西盖掉。
  const hydratedRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (question === null || codeFound === null) return
    const qid = question.id
    if (hydratedRef.current.has(qid)) return
    hydratedRef.current.add(qid)
    if (state.codeTouched[codeFound.sub.id] === true) return

    void loadQuestion(paper.examId, qid)
      .then((res) => {
        if (res.files.length === 0) return
        const restored: Record<string, string> = {}
        for (const file of res.files) restored[file.path] = file.content
        // 与题目初始内容不同 = 学生真写过，恢复后要算"已答"
        const initial = new Map((codeFound.answer.files ?? []).map((f) => [f.path, f.content]))
        const touched =
          Object.keys(restored).length !== initial.size ||
          Object.entries(restored).some(([path, content]) => initial.get(path) !== content)
        hydrate(codeFound.sub.id, restored, touched)
      })
      .catch(() => undefined)
  }, [question, codeFound, state.codeTouched, hydrate, paper.examId])

  const saveNow = useCallback(() => {
    void flushSave()
  }, [flushSave])

  /**
   * 交卷前：从编辑器读一次当前内容并合进 state。
   *
   * 这一步是纯内存操作，**没有失败路径**——它消掉"最后一个字符 vs 点击交卷"那一拍的竞态。
   * 存档顺手做一次，失败也不影响交卷（见 本地存储.md §3）。
   */
  const submitWith = useCallback(
    (reason: 'manual' | 'timeup') => {
      const live = editorApiRef.current?.getActive() ?? null
      let merged = state
      if (live !== null && codeFound !== null) {
        const subFiles = state.codeFiles[codeFound.sub.id] ?? {}
        merged = {
          ...state,
          codeFiles: { ...state.codeFiles, [codeFound.sub.id]: { ...subFiles, [live.path]: live.content } },
        }
      }
      void flushSave()
      // 交卷前必须停调试：适配器还攥着被调试进程，先收掉再打包（见 调试.md §8）
      void dbg.stop()
      onSubmit(merged, reason)
    },
    [state, codeFound, flushSave, onSubmit],
  )

  /** 切题：先把当前题存一次再跳（存的是切换前那一题） */
  const gotoWithSave = useCallback(
    (questionId: string) => {
      void flushSave()
      exam.goto(questionId)
    },
    [flushSave, exam],
  )

  /** 锁定的题：能看不能改。UI 只读 + 写入口拒写，两层都要（只拦 UI 挡不住恢复路径） */
  const lockedNow = gateOn && question !== null && isLockedQuestion(state.paper, question.id, lockedSections)

  /** 切题的**唯一入口**：先问门控，再放行（左栏所有点击都走这里） */
  const routeTo = useCallback(
    (questionId: string) => {
      // 决策交给纯函数（`gate/view.ts` 有守卫测试）：
      // 任何一次成功导航都会把 gate 页收掉——包括"点回原来那道题"（题号没变）
      const next = navigate(
        { gate: gateStop, questionId: state.currentQuestionId },
        state.paper,
        questionId,
        passedGates,
        gateOn,
      )
      setGateStop(next.gate)
      if (next.gate === null) gotoWithSave(questionId)
      else void flushSave()
    },
    [gateStop, gateOn, passedGates, state.paper, state.currentQuestionId, gotoWithSave, flushSave],
  )

  /** gate 页上「继续答题」：锁住前段、记通过、进入该段第一题 */
  const onGateContinue = useCallback(() => {
    const stop = gateStop
    if (stop === null) return
    const nextLocked = [...new Set([...lockedSections, ...sectionsLockedBy(state.paper, stop.section.id)])]
    const nextPassed = [...new Set([...passedGates, stop.section.id])]
    setLockedSections(nextLocked)
    setPassedGates(nextPassed)
    setGateStop(null)
    recordAudit('gate-locked', { questionId: stop.section.id })
    void saveGateProgress(state.paper.examId, { locked: nextLocked, passedGates: nextPassed })
    const first = firstQuestionOf(stop.section)
    if (first !== null) gotoWithSave(first)
  }, [gateStop, lockedSections, passedGates, state.paper, gotoWithSave])

  /** gate 页确认框里那句"前面还有 N 题未作答" */
  const unansweredBefore = useMemo(() => {
    if (gateStop === null) return 0
    let count = 0
    for (let index = 0; index < gateStop.index; index++) {
      for (const item of state.paper.sections[index]?.questions ?? []) {
        if (!isQuestionAnswered(state, item)) count += 1
      }
    }
    return count
  }, [gateStop, state])

  /** 左栏要标 🔒 的题：被未通过的 gate 挡住 */
  const blockedQuestions = useMemo(() => {
    const out = new Set<string>()
    if (!gateOn) return out
    for (const section of state.paper.sections) {
      for (const item of section.questions) {
        if (pendingGate(state.paper, item.id, passedGates) !== null) out.add(item.id)
      }
    }
    return out
  }, [gateOn, passedGates, state.paper])


  // 时间到：自动交卷。只触发一次，之后会话层会把这一屏整个换成交卷屏。
  const timeUpFired = useRef(false)
  useEffect(() => {
    if (remaining > 0 || timeUpFired.current) return
    timeUpFired.current = true
    submitWith('timeup')
  }, [remaining, submitWith])

  // 服务端要求提前收卷：同一个时刻只交一次（时刻变了下一次才有意义）
  const forceFired = useRef<string | null>(null)
  useEffect(() => {
    if (forceSubmitAt === null) return
    if (forceFired.current === forceSubmitAt) return
    forceFired.current = forceSubmitAt
    submitWith('timeup')
  }, [forceSubmitAt, submitWith])

  const onChoose = useCallback(
    (subId: string, value: number[]) => {
      if (lockedNow) {
        recordAudit('policy-blocked', { questionId: question?.id, action: 'answer' })
        return
      }
      choose(subId, value)
    },
    [choose, lockedNow, question],
  )
  const onFill = useCallback(
    (subId: string, index: number, value: string) => {
      if (lockedNow) {
        recordAudit('policy-blocked', { questionId: question?.id, action: 'answer' })
        return
      }
      fill(subId, index, value)
    },
    [fill, lockedNow, question],
  )
  const onEditFile = useCallback(
    (subId: string, path: string, content: string) => {
      if (lockedNow) {
        recordAudit('policy-blocked', { questionId: question?.id, action: 'answer' })
        return
      }
      editFile(subId, path, content)
    },
    [editFile, lockedNow, question],
  )

  const flatQuestions = useMemo(() => state.paper.sections.flatMap((s) => s.questions), [state.paper])
  const questionNumber = useMemo(
    () => Math.max(1, flatQuestions.findIndex((q) => q.id === state.currentQuestionId) + 1),
    [flatQuestions, state.currentQuestionId],
  )

  // ── 文件管理 ──────────────────────────────────────────

  /** 题目提供的只读文件：不能改、不能改名删除，提交时照样一起打包 */
  const readonlyPaths = useMemo(
    () => new Set((codeFound?.answer.files ?? []).filter((file) => file.role === 'readonly').map((file) => file.path)),
    [codeFound],
  )

  /**
   * 标签组跟着当前文件走：只读文件在「源文件」组，可编辑文件在「工作区」组。
   * 默认文件、删文件、跳转定义都会换当前文件；两处一旦不同步，
   * 就会出现"标签条写着 util.c、正文是 main.c"（2026-11-22 手测）。
   * 注意：这个 effect 只跟当前文件变，学生手动点组按钮浏览另一组时不会被拽回来。
   */
  useEffect(() => {
    if (codeFound === null) return
    const path = state.activeFile[codeFound.sub.id]
    setFileMode(path !== undefined && readonlyPaths.has(path) ? 'original' : 'workspace')
  }, [codeFound, readonlyPaths, state.activeFile])

  /** 标签条切换：工作区 ↔ 源文件（点一下就换，不用下拉） */
  const toggleFileMode = useCallback(() => {
    if (!codeFound) return
    const files = state.codeFiles[codeFound.sub.id] ?? {}
    const next: FileMode = fileMode === 'workspace' ? 'original' : 'workspace'
    const nextPaths = Object.keys(files).filter((path) =>
      next === 'original' ? readonlyPaths.has(path) : !readonlyPaths.has(path),
    )
    setFileMode(next)
    const first = nextPaths[0]
    if (first !== undefined) setActiveFile(codeFound.sub.id, first)
  }, [codeFound, fileMode, readonlyPaths, state.codeFiles, setActiveFile])

  /** 左栏点只读文件：切到源文件列表并在编辑器只读打开 */
  const onOpenOriginal = useCallback(
    (path: string) => {
      if (!codeFound) return
      setFileMode('original')
      setActiveFile(codeFound.sub.id, path)
    },
    [codeFound, setActiveFile],
  )

  const onCreateFile = useCallback(() => {
    if (!codeFound) return
    const files = state.codeFiles[codeFound.sub.id] ?? {}
    const entry = codeFound.answer.entryFile
    const dot = entry === undefined ? -1 : entry.lastIndexOf('.')
    const ext = dot > 0 ? (entry as string).slice(dot) : '.c'
    let name = `untitled${ext}`
    let index = 2
    while (files[name] !== undefined) {
      name = `untitled${index}${ext}`
      index += 1
    }
    addFile(codeFound.sub.id, name)
    setLeftView('files')
  }, [codeFound, state.codeFiles, addFile])

  const onRenameFile = useCallback(
    (path: string, next: string) => {
      if (!codeFound) return
      renameFile(codeFound.sub.id, path, next)
    },
    [codeFound, renameFile],
  )

  const onDeleteFile = useCallback(
    (path: string) => {
      if (!codeFound) return
      deleteFile(codeFound.sub.id, path)
    },
    [codeFound, deleteFile],
  )

  // 恢复此文件 / 重置本题
  const onRestoreFile = useCallback(() => {    if (!codeFound) return
    const path = state.activeFile[codeFound.sub.id]
    if (!path) return
    const original = codeFound.answer.files.find((f) => f.path === path)
    editFile(codeFound.sub.id, path, original?.content ?? '')
  }, [codeFound, state.activeFile, editFile])

  const onResetQuestion = useCallback(() => {
    if (!codeFound) return
    for (const f of codeFound.answer.files) {
      editFile(codeFound.sub.id, f.path, f.content)
    }
  }, [codeFound, editFile])

  // ── 运行测试 ──────────────────────────────────────────

  const buildRequest = useCallback((): RunRequest | null => {
    if (!question || !codeFound) return null
    const files = state.codeFiles[codeFound.sub.id] ?? {}
    return {
      examId: state.paper.examId,
      questionId: question.id,
      language: codeFound.answer.language,
      entryFile: codeFound.answer.entryFile,
      files: Object.entries(files).map(([path, content]) => ({ path, content })),
      compileArgs: codeFound.answer.compileArgs,
      timeLimitMs: codeFound.answer.timeLimitMs,
      // 策略只允许编译（run:false）：让引擎编完就收，不 spawn 学生程序
      compileOnly: !policyView.policy.run,
    }
  }, [question, codeFound, state.codeFiles, state.paper.examId, policyView.policy.run])

  // ── 语言智能（LSP） ───────────────────────────────────
  // 挂出一道代码题就起、切题就收。失败只在状态栏留一行（规格 §8 旁路），
  // 不影响运行、调试、存档与交卷。
  const lsp = useLsp({
    examId: question ? state.paper.examId : null,
    questionId: question?.id ?? null,
    subId: codeFound?.sub.id ?? null,
    language: codeFound?.answer.language ?? null,
    files: codeFound ? state.codeFiles[codeFound.sub.id] ?? {} : {},
    activePath: codeFound ? state.activeFile[codeFound.sub.id] : undefined,
    enabled: policyView.policy.hint,
  })

  // provider 是模块级回调，读不到 context：策略值在这里同步过去
  useEffect(() => {
    setLspPolicy(policyView.policy.hint, policyView.policy.completion)
  }, [policyView.policy.hint, policyView.policy.completion])

  // 语言智能的"跳到定义"由工作台执行：只有编辑器 API 知道怎么建模型、切标签、定位。
  // 跳到只读文件（题目下发的 util.h 之类）时要把标签条切到「源文件」那一组，
  // 否则编辑器显示的是 util.h、标签条还停在 main.c（2026-11-19 实测过这个别扭）。
  useEffect(() => {
    setLspNavigator((path, line, column) => {
      setFileMode(readonlyPaths.has(path) ? 'original' : 'workspace')
      editorApiRef.current?.goto(path, line, column)
    })
    return () => setLspNavigator(null)
  }, [readonlyPaths])

  const runCustom = useCallback(() => {
    if (!policyView.policy.compile) {
      recordAudit('policy-blocked', { questionId: question?.id, action: 'compile' })
      return
    }
    const request = buildRequest()
    if (request === null) return
    setPanelCollapsed(false)
    void run.startCustom(request)
  }, [buildRequest, run, policyView.policy.compile, question])

  const runPreset = useCallback(() => {
    if (!policyView.policy.compile || !policyView.policy.test) {
      recordAudit('policy-blocked', { questionId: question?.id, action: 'test' })
      return
    }
    const request = buildRequest()
    if (request === null || presets.length === 0) return
    setPanelCollapsed(false)
    void run.startPresets(request, presets)
  }, [buildRequest, presets, run, policyView.policy.compile, policyView.policy.test, question])

  // 快捷键：只在这里注册"编辑器之外"的键；编辑器内的交给 Monaco
  const handlersRef = useRef({ runCustom, setKeysOpen, keysOpen, setPanelCollapsed, startDebug, dbg, cursor, activeCodePath })
  handlersRef.current = { runCustom, setKeysOpen, keysOpen, setPanelCollapsed, startDebug, dbg, cursor, activeCodePath }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const current = handlersRef.current

      if (event.key === 'F1') {
        event.preventDefault()
        current.setKeysOpen(!current.keysOpen)
        return
      }
      if (event.key === 'Escape' && current.keysOpen) {
        current.setKeysOpen(false)
        return
      }
      if (event.code === 'Backquote' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        current.setPanelCollapsed((prev) => !prev)
        return
      }
      if (event.ctrlKey && event.altKey && event.code === 'KeyN') {
        event.preventDefault()
        current.runCustom()
        return
      }

      // 调试键位（沿用 VS Code 习惯；按钮是主入口，这几个给熟手）
      // **带修饰键的一律不接**：Ctrl+Shift+F10 是 debug 版的「退出全屏锁定」，
      // 不排除的话按下去会变成"单步跳过"（2026-11-19 加面板时才发现）
      const plain = !event.ctrlKey && !event.altKey && !event.metaKey
      if (event.key === 'F5' && plain) {
        event.preventDefault()
        if (event.shiftKey) void current.dbg.stop()
        else if (current.dbg.active) void current.dbg.continueRun()
        else void current.startDebug()
        return
      }
      if (event.key === 'F9' && plain && !event.shiftKey) {
        event.preventDefault()
        const path = current.activeCodePath
        if (path !== undefined) current.dbg.toggleBreakpoint(path, current.cursor.line)
        return
      }
      if (event.key === 'F10' && plain && !event.shiftKey) {
        event.preventDefault()
        void current.dbg.stepOver()
        return
      }
      if (event.key === 'F11' && plain) {
        event.preventDefault()
        if (event.shiftKey) void current.dbg.stepOut()
        else void current.dbg.stepInto()
        return
      }
    }

    // 捕获阶段：抢在 Monaco 与浏览器默认行为之前
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  // ── 拖拽 ──────────────────────────────────────────────

  const onDividerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = true
    e.currentTarget.setPointerCapture(e.pointerId)
  }, [])
  const onDividerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return
    const main = mainRef.current
    if (!main) return
    const rect = main.getBoundingClientRect()
    const next = (e.clientX - rect.left) / rect.width
    setRatio(Math.min(0.75, Math.max(0.25, next)))
  }, [])
  const onDividerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = false
    e.currentTarget.releasePointerCapture(e.pointerId)
  }, [])

  const onPanelResizeStart = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    draggingPanelRef.current = true
    e.currentTarget.setPointerCapture(e.pointerId)
  }, [])
  const onPanelResizeMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!draggingPanelRef.current) return
      const next = window.innerHeight - STATUS_H - e.clientY
      setPanelRatio(Math.min(0.7, Math.max(0.15, next / columnHeight)))
    },
    [columnHeight],
  )
  const onPanelResizeEnd = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    draggingPanelRef.current = false
    e.currentTarget.releasePointerCapture(e.pointerId)
  }, [])

  /**
   * 收起草稿抽屉 = 离开编辑器：停运行、停调试（语言服务随编辑器卸载自己收），
   * 工作区与存档保留 —— 再打开还接着写。
   */
  const closeDrawer = useCallback(() => {
    run.stop()
    void dbg.stop()
    setDrawerOpenFor(null)
  }, [run, dbg])

  // ── 交卷 ──────────────────────────────────────────────

  const unanswered = flatQuestions.filter((q) => !isQuestionAnswered(state, q)).length
  const markedCount = Object.values(state.marks).filter(Boolean).length
  /** 错误永远显示；公告可以收起（收进状态栏角标） */
  const noticeVisible = notice !== null && (noticeTone === 'error' || noticeOpen)

  return (
    <PolicyContext.Provider value={policyView}>
      <div className={`wb${noticeVisible ? ' has-notice' : ''}`}>
      {noticeVisible && (
        <div className={`wb-notice${noticeTone === 'error' ? ' is-error' : ''}`} role="status">
          {noticeTone === 'info' && <span className="wb-notice-tag">公告</span>}
          <span className="wb-notice-text">{notice}</span>
          {noticeTone === 'info' && (
            <button
              type="button"
              className="wb-notice-hide"
              onClick={() => setNoticeOpen(false)}
              title="收起公告（状态栏会留一个「公告」角标，随时可以再打开）"
            >
              收起
            </button>
          )}
        </div>
      )}

      <TopBar
        title={state.paper.title}
        studentId={student.studentId}
        studentName={student.name}
        remainingSec={remaining}
        saveState={saveState}
        onSave={saveNow}
        onShortcuts={() => setKeysOpen(true)}
        onFinish={() => setFinishOpen(true)}
      />

      <div className="wb-body">
        {question && (
          <LeftPanel
            paper={state.paper}
            state={state}
            currentQuestion={question}
            view={leftView}
            onViewChange={setLeftView}
            onGoto={routeTo}
            blocked={blockedQuestions}
            lockedSections={gateOn ? lockedSections : undefined}
            onToggleMark={exam.toggleMark}
            onActivateFile={(subId, path) => exam.setActiveFile(subId, path)}
            onCreateFile={onCreateFile}
            onOpenOriginal={onOpenOriginal}
            drawerOn={drawerOn}
            drawerOpen={drawerOpen}
          />
        )}

        <main
          ref={mainRef}
          className={`wb-main${hasEditor ? '' : ' no-editor'}`}
          style={hasEditor ? { gridTemplateColumns: `${ratio * 100}fr 6px ${(1 - ratio) * 100}fr` } : undefined}
        >
          {gateStop !== null ? (
            <GatePage
              title={gateStop.section.title}
              unansweredBefore={unansweredBefore}
              onContinue={onGateContinue}
            />
          ) : question ? (
            <>
              <QuestionView
                question={question}
                number={questionNumber}
                answers={answerView}
                readOnly={lockedNow}
                onChoose={onChoose}
                onFill={onFill}
              />
              {drawerClosed && (
                <button
                  type="button"
                  className="wb-drawer-open"
                  title="打开草稿抽屉（写代码用，内容不进交卷包）"
                  onClick={() => setDrawerOpenFor(question.id)}
                >
                  ✎ 草稿抽屉
                </button>
              )}
            </>
          ) : (
            <div className="wb-empty">没有题目</div>
          )}

          {hasEditor && question && codeFound && (
            <>
              <div
                className="wb-divider"
                role="separator"
                aria-orientation="vertical"
                onPointerDown={onDividerDown}
                onPointerMove={onDividerMove}
                onPointerUp={onDividerUp}
              />
              <EditorPane
                sub={codeFound.sub}
                answer={codeFound.answer}
                files={state.codeFiles[codeFound.sub.id] ?? {}}
                activePath={state.activeFile[codeFound.sub.id]}
                runPhase={run.phase}
                hasPresets={presets.length > 0}
                apiRef={editorApiRef}
                readonlyPaths={readonlyPaths}
                fileMode={fileMode}
                onToggleFileMode={toggleFileMode}
                onChange={(path, content) => onEditFile(codeFound.sub.id, path, content)}
                onActivateFile={(path) => exam.setActiveFile(codeFound.sub.id, path)}
                onCreateFile={onCreateFile}
                onRenameFile={onRenameFile}
                onDeleteFile={onDeleteFile}
                onOpenFileList={() => setLeftView('files')}
                onCursor={(line, column) => setCursor({ line, column })}
                onRestoreFile={onRestoreFile}
                onResetQuestion={onResetQuestion}
                onCloseDrawer={isDrawerQuestion ? closeDrawer : undefined}
                onSave={saveNow}
                onRunPreset={runPreset}
                onRunCustom={runCustom}
                onStop={run.stop}
                breakpoints={dbg.breakpoints}
                onToggleBreakpoint={dbg.toggleBreakpoint}
                currentLine={dbg.current}
                debugging={dbg.active}
                paused={dbg.phase === 'stopped'}
                onDebugStart={() => void startDebug()}
                onDebugContinue={() => void dbg.continueRun()}
                onDebugStepOver={() => void dbg.stepOver()}
                onDebugStepInto={() => void dbg.stepInto()}
                onDebugStepOut={() => void dbg.stepOut()}
                onDebugStop={() => void dbg.stop()}
          debugMessage={dbg.message}
                locked={lockedNow}
                panel={
                  <BottomPanel
                    tab={run.tab}
                    onTab={run.setTab}
                    phase={run.phase}
                    lines={run.lines}
                    cases={run.cases}
                    diagnostics={run.diagnostics}
                    exitInfo={run.exitInfo}
                    height={panelHeight}
                    collapsed={panelCollapsed}
                    onToggleCollapse={() => setPanelCollapsed((prev) => !prev)}
                    onResizeStart={onPanelResizeStart}
                    onResizeMove={onPanelResizeMove}
                    onResizeEnd={onPanelResizeEnd}
                    onStdin={run.sendStdin}
                    onEof={run.sendEof}
                    onStop={run.stop}
                    onClear={run.clearTerminal}
                    onJump={(diagnostic) => editorApiRef.current?.goto(diagnostic.file, diagnostic.line, diagnostic.column)}
        debugging={dbg.active}
        debugPanel={
          <DebugPanel
            debugging={dbg.active}
            paused={dbg.phase === 'stopped'}
            breakpoints={dbg.breakpoints}
            frames={dbg.frames}
            selectedFrameId={dbg.selectedFrameId}
            scopes={dbg.scopes}
            variables={dbg.variables}
            stdin={dbg.stdin}
            onStdin={dbg.setStdin}
            onSelectFrame={dbg.selectFrame}
            onExpand={(ref) => void dbg.expandVariable(ref)}
            onRemoveBreakpoint={dbg.removeBreakpoint}
            onGoto={(path, line) => editorApiRef.current?.goto(path, line, 1)}
          />
        }
                  />
                }
              />
            </>
          )}
        </main>
      </div>

      <StatusBar
        language={codeFound?.answer.language ?? '—'}
        line={cursor.line}
        column={cursor.column}
        saveState={saveState}
        hasEditor={hasEditor}
        lsp={lsp.status === 'unavailable' ? lsp.message ?? '语言智能不可用' : undefined}
        noticeCollapsed={notice !== null && noticeTone === 'info' && !noticeOpen}
        onNotice={() => setNoticeOpen(true)}
      />

      {keysOpen && <ShortcutsModal onClose={() => setKeysOpen(false)} />}

      {finishOpen && (
        <div className="wb-modal-mask" onClick={() => setFinishOpen(false)}>
          <div className="wb-modal" onClick={(e) => e.stopPropagation()}>
            <div className="wb-modal-title">确认交卷</div>
            <ul className="wb-modal-list">
              <li>未作答 {unanswered} 题</li>
              <li>标记待复查 {markedCount} 题</li>
            </ul>
            <p className="wb-modal-note">交卷后不可再修改，答案将上传到考试服务器。</p>
            <div className="wb-modal-actions">
              <button type="button" className="wb-ghost" onClick={() => setFinishOpen(false)}>
                返回检查
              </button>
              <button
                type="button"
                className="wb-primary"
                onClick={() => {
                  setFinishOpen(false)
                  submitWith('manual')
                }}
              >
                确认交卷
              </button>
            </div>
          </div>
        </div>
      )}
      </div>
    </PolicyContext.Provider>
  )
}
