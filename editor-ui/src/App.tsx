import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BuildDiagnostic } from '@hust-exam/shared'
import { describeExit } from '@hust-exam/shared'
import {
  addQuestionOfType,
  allQuestionsManual,
  applyCaseOutputs,
  checkDraft,
  computeScores,
  findSub,
  moveSection,
  newDraft,
  removeSection,
  rescaleChildren,
  setDefaultLanguage,
  setSectionScore,
  updateSection,
  type Issue,
  type PaperDraft,
  type Scores,
} from '@hust-exam/editor-core'
import { UpdateDialog } from '@hust-exam/exam-ui'
import {
  bridge,
  isDesktop,
  type ExportSummary,
  type SaveDraftResult,
} from './bridge'
import { SettingsForm } from './SettingsForm'
import { LeftTree } from './LeftTree'
import { QuestionEditor, KIND_LABEL } from './QuestionEditor'
import { RightPanel, type RightTab } from './RightPanel'
import { demoDraft } from './demo'
import { ContextMenu } from './ContextMenu'
import { DialogProvider, useDialogs } from './Dialogs'
import { NumberField } from './NumberField'

type Screen = 'home' | 'init' | 'editor'

type Selection =
  | { kind: 'settings' }
  | { kind: 'section'; id: string }
  | { kind: 'question'; id: string }

const LANG_KEY = 'editor.lastLanguage'
const AUTOSAVE_DELAY_MS = 2000

function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

/** 顶栏状态条用：精确到秒（同一个文件一分钟内可能存好几次） */
function formatClock(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

/** 导出结果的 `files` 是完整路径；状态条只显示文件名（目录已经单独显示了） */
function fileNameOf(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

/** 编译诊断 → 问题弹窗里的行（与导出校验共用同一个弹窗） */
function diagnosticsAsIssues(diagnostics: BuildDiagnostic[]): Issue[] {
  if (diagnostics.length === 0) return [{ path: '', message: '没有更细的诊断信息' }]
  return diagnostics.map((item) => ({
    path: item.file === '' ? (item.line > 0 ? `第 ${item.line} 行` : '（编译输出）') : `${item.file}:${item.line}`,
    message: `${item.severity === 'error' ? '错误' : item.severity === 'warning' ? '警告' : '提示'}：${item.message}`,
  }))
}

export default function App(): React.JSX.Element {
  return (
    <DialogProvider>
      <AppInner />
    </DialogProvider>
  )
}

function AppInner(): React.JSX.Element {
  const dialogs = useDialogs()
  const [screen, setScreen] = useState<Screen>('home')
  const [draft, setDraft] = useState<PaperDraft | null>(null)
  const [selection, setSelection] = useState<Selection>({ kind: 'settings' })
  /** 右栏页签：学生视角 / 完整输入输出 */
  const [rightTab, setRightTab] = useState<RightTab>('preview')
  /** 「完整输入输出」页签当前看第几条用例（越界时会夹住） */
  const [caseIndex, setCaseIndex] = useState(0)
  const [toast, setToast] = useState<string | null>(null)
  const [lastLanguage, setLastLanguage] = useState<string>(() => window.localStorage.getItem(LANG_KEY) ?? 'c')

  /** 草稿存到哪个文件；null = 还没存过 */
  const [path, setPath] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState<string | null>(null)
  /** 有没存下来的改动（壳靠它拦关窗） */
  const [dirty, setDirty] = useState(false)
  /** 打开失败 / 导出校验失败时列出来的问题 */
  const [issueDialog, setIssueDialog] = useState<{ title: string; subtitle?: string; issues: Issue[] } | null>(null)
  /** 导出完成后的结果单 */
  const [exportDone, setExportDone] = useState<{
    dir: string
    files: { paper: string; answer: string }
    summary: ExportSummary
  } | null>(null)
  const [exporting, setExporting] = useState(false)
  /** 最近一次导出到哪：顶栏常驻显示（换卷 / 新建时清空） */
  const [exported, setExported] = useState<{
    dir: string
    files: { paper?: string; answer?: string }
    at: string
  } | null>(null)
  /** 正在跑参考解的编程小问与进度；null = 没在跑 */
  const [generating, setGenerating] = useState<{ subId: string; total: number; done: number } | null>(null)
  /** 上一次生成里失败的用例（下标 → 原因） */
  const [genFailures, setGenFailures] = useState<{ subId: string; failures: Record<number, string> } | null>(null)
  /** 保存排队：自动保存与「保存并退出」可能撞在一起，排队而不是丢掉 */
  const queueRef = useRef<Promise<unknown>>(Promise.resolve())
  /** 最新草稿的引用：旧保存完成时不能把新改动误标成"已存" */
  const draftRef = useRef<PaperDraft | null>(null)
  /** 检查更新对话框开着（首页版本行那个入口打开的） */
  const [updateOpen, setUpdateOpen] = useState(false)
  /** 壳报上来的版本号；浏览器预览里没有壳，一直留在回落值上 */
  const [version, setVersion] = useState('0.1.0')

  draftRef.current = draft

  // 版本号：渲染进程拿不到 app.getVersion()，走壳已有的 `editor:app-info`
  // （`editor-shell/src/ipc.ts` 的 AppInfo.version，值就是 app.getVersion()）——
  // 不再为它单开一条通道，桥那边已经有这一条了。
  useEffect(() => {
    const api = bridge
    if (api === undefined) return
    let alive = true
    void api.appInfo().then(
      (info) => {
        if (alive) setVersion(info.version)
      },
      () => {
        /* 拿不到就显示回落值：版本行不是编辑的前提 */
      },
    )
    return () => {
      alive = false
    }
  }, [])

  // 换题时回到第一条用例（不同题的用例数不同，别停在越界下标上）
  const selectedQuestionId = selection.kind === 'question' ? selection.id : ''
  useEffect(() => {
    setCaseIndex(0)
  }, [selectedQuestionId])

  const scores = useMemo(() => (draft !== null ? computeScores(draft) : null), [draft])
  const issues = useMemo(() => (draft !== null && screen === 'editor' ? checkDraft(draft) : []), [draft, screen])

  useEffect(() => {
    if (toast === null) return
    const timer = window.setTimeout(() => setToast(null), 3200)
    return () => window.clearTimeout(timer)
  }, [toast])

  // 改草稿的唯一入口：顺手置脏
  const apply = useCallback((next: PaperDraft) => {
    setDraft(next)
    setDirty(true)
  }, [])

  const saveWith = useCallback(
    async (snapshot: PaperDraft, saveAs: boolean, knownPath: string | null): Promise<SaveDraftResult | null> => {
      const api = bridge
      if (api === undefined) return null
      const result = queueRef.current.then(async (): Promise<SaveDraftResult> => {
        return saveAs
          ? api.saveDraftAs({ draft: snapshot, path: knownPath })
          : api.saveDraft({ draft: snapshot, path: knownPath })
      })
      queueRef.current = result.then(
        () => undefined,
        () => undefined,
      )
      const outcome = await result
      if (outcome.status === 'saved') {
        setPath(outcome.path)
        setSavedAt(outcome.savedAt)
        setDraft((current) => (current === null ? current : { ...current, savedAt: outcome.savedAt }))
        // 只在"存下去的就是眼下这份内容"时才干净；期间又改过就还得提示
        if (draftRef.current === snapshot) setDirty(false)
      } else if (outcome.status === 'failed') {
        setToast(outcome.message)
      }
      return outcome
    },
    [],
  )

  const saveNow = useCallback(
    (saveAs = false): Promise<SaveDraftResult | null> => {
      if (draft === null) return Promise.resolve(null)
      return saveWith(draft, saveAs, path)
    },
    [draft, path, saveWith],
  )

  // 自动保存：停笔 2 秒；只在已经有路径时生效（第一次必须手动选位置）
  useEffect(() => {
    if (bridge === undefined || draft === null || path === null || !dirty) return
    const timer = window.setTimeout(() => {
      void saveNow()
    }, AUTOSAVE_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [draft, path, dirty, saveNow])

  // 脏标记告诉壳（关窗时用）
  useEffect(() => {
    bridge?.setDirty(dirty)
  }, [dirty])

  // 参考解生成的逐条进度；终态（结果/取消/失败）由 generateExpected 的返回值处理
  useEffect(() => {
    const api = bridge
    if (api === undefined) return
    return api.onReferenceProgress((progress) => {
      if (progress.phase !== 'case') return
      setGenerating((current) => (current === null ? current : { ...current, done: progress.done }))
    })
  }, [])

  // Ctrl+S：没路径时走另存为；Ctrl+Shift+S 总是另存为
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return
      event.preventDefault()
      if (bridge === undefined || draft === null) return
      void saveNow(path === null || event.shiftKey)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [draft, path, saveNow])

  // 关窗时壳选了「保存并退出」
  useEffect(() => {
    const api = bridge
    if (api === undefined) return
    return api.onSaveAndClose(() => {
      void (async () => {
        const result = await saveNow(path === null)
        if (result === null) {
          api.closeFailed('没有可保存的内容')
          return
        }
        if (result.status === 'saved') api.closeReady()
        else if (result.status === 'canceled') api.closeFailed(null)
        else api.closeFailed(result.message)
      })()
    })
  }, [path, saveNow])

  const openFromDisk = useCallback(async () => {
    if (bridge === undefined) return
    const proceed = dirty
      ? await dialogs.confirm({
          title: '当前草稿有没保存的改动',
          message: '打开另一份会把它们丢掉。继续？',
          confirmText: '继续打开',
        })
      : true
    if (!proceed) return
    const result = await bridge.openDraft()
    if (result.status === 'loaded') {
      setDraft(result.draft)
      setPath(result.path)
      setSavedAt(result.draft.savedAt ?? null)
      setDirty(false)
      setExported(null)
      setScreen('editor')
      setSelection({ kind: 'settings' })
      setToast('已打开')
    } else if (result.status === 'invalid') {
      setIssueDialog({ title: '打不开这份草稿', subtitle: result.path, issues: result.issues })
    }
  }, [dirty])

  const startNew = (): void => {
    setDraft(newDraft({ language: lastLanguage }))
    setPath(null)
    setSavedAt(null)
    setExported(null)
    setDirty(false)
    setScreen('init')
  }

  const loadDemo = (): void => {
    setDraft(demoDraft())
    setPath(null)
    setSavedAt(null)
    setExported(null)
    setDirty(false)
    setScreen('editor')
    setSelection({ kind: 'question', id: 'q3' })
  }

  const createPaper = (): void => {
    if (draft === null) return
    if (draft.meta.title.trim() === '') {
      setToast('先填试卷标题')
      return
    }
    setScreen('editor')
    setSelection({ kind: 'settings' })
    // 新卷还没落过盘：先当脏的，关窗时要问一句
    setDirty(true)
  }

  const backHome = (): void => {
    void (async () => {
      if (screen === 'editor' && dirty) {
        const ok = await dialogs.confirm({
          title: '回首页会离开这份草稿',
          message: '还没保存的改动会丢。继续？',
          confirmText: '回首页',
        })
        if (!ok) return
      }
      setDraft(null)
      setPath(null)
      setSavedAt(null)
      setExported(null)
      setDirty(false)
      setScreen('home')
    })()
  }

  const changeLanguage = (language: string): void => {
    setLastLanguage(language)
    window.localStorage.setItem(LANG_KEY, language)
    setDraft((current) => (current === null ? current : setDefaultLanguage(current, language)))
    if (screen === 'editor') setDirty(true)
  }

  const changeSelection = useCallback(
    (next: Selection) => {
      // 切题时顺手存一次（规格里的自动保存时机之一）
      if (dirty && path !== null) void saveNow()
      setSelection(next)
    },
    [dirty, path, saveNow],
  )

  const exportNow = useCallback(
    async (): Promise<void> => {
      const api = bridge
      if (api === undefined || draft === null || exporting) return

      if (issues.length > 0) {
        setIssueDialog({ title: `还差 ${issues.length} 项`, subtitle: '导出前要先把这些问题改完。', issues })
        return
      }

      // 导出前先存一次草稿（没有路径就先选）；存不下去就不导
      let target = path
      if (target === null) {
        const saved = await saveNow(true)
        if (saved === null || saved.status !== 'saved') return
        target = saved.path
      } else {
        const saved = await saveNow(false)
        if (saved !== null && saved.status === 'failed') return
      }

      setExporting(true)
      try {
        const result = await api.exportDraft({ draft })
        if (result.status === 'exported') {
          const next: PaperDraft = { ...draft, delivery: result.delivery }
          setDraft(next)
          await saveWith(next, false, target)
          setExportDone({ dir: result.dir, files: result.files, summary: result.summary })
          setExported({ dir: result.dir, files: result.files, at: new Date().toISOString() })
        } else if (result.status === 'failed') {
          setIssueDialog({ title: '导不了', subtitle: result.message, issues: result.issues })
        }
      } finally {
        setExporting(false)
      }
    },
    [draft, exporting, issues, path, saveNow, saveWith],
  )

  const generateExpected = useCallback(
    async (subId: string, indexes?: number[]): Promise<void> => {
      const api = bridge
      const current = draftRef.current
      if (api === undefined || current === null) return
      if (generating !== null) {
        setToast('已经在生成参考解，等它结束或先取消')
        return
      }

      const found = findSub(current, subId)
      if (found === undefined || found.sub.spec.kind !== 'code') {
        setToast('这个小问没有参考解')
        return
      }
      const spec = found.sub.spec
      const targets = indexes ?? spec.cases.map((_, index) => index)
      /** 生成期间用例被改过就丢弃结果（不按下标错位回填） */
      const signature = JSON.stringify(spec.cases.map((item) => [item.name, item.stdin]))
      const overwritten = targets.filter(
        (index) =>
          spec.cases[index]?.expect !== 'no-crash' && spec.cases[index]?.expectedStdout !== undefined,
      ).length

      setGenFailures(null)
      setGenerating({ subId, total: targets.length, done: 0 })
      try {
        const result = await api.generateReference({
          draft: current,
          subId,
          ...(indexes !== undefined ? { indexes } : {}),
        })

        if (result.status === 'failed') {
          setIssueDialog({
            title: '参考解没跑起来',
            subtitle: result.message,
            issues: diagnosticsAsIssues(result.diagnostics),
          })
          return
        }
        if (result.status === 'canceled') {
          setToast('已取消，没有写入')
          return
        }

        const latest = draftRef.current
        const after = latest === null ? undefined : findSub(latest, subId)
        const afterSignature =
          after?.sub.spec.kind === 'code'
            ? JSON.stringify(after.sub.spec.cases.map((item) => [item.name, item.stdin]))
            : undefined
        if (latest === null || afterSignature !== signature) {
          setToast('生成期间用例被改过，结果已丢弃')
          return
        }

        // 判过口径和客户端一致：崩溃 / 超时 / 内存 / 被停 / 输出超限 → 失败；
        // 普通非零退出码不影响；no-crash 用例只验"没崩"，不写期望输出。
        const written: Array<{ index: number; stdout: string }> = []
        const failures: Record<number, string> = {}
        let noCrashPassed = 0
        for (const item of result.results) {
          const exit = describeExit(item.exitCode, item.stopReason)
          const hardFail =
            exit.kind === 'crash' ||
            exit.kind === 'timeout' ||
            exit.kind === 'killed' ||
            exit.kind === 'truncated' ||
            exit.kind === 'memory'
          if (hardFail) {
            failures[item.index] = exit.label
            continue
          }
          if (spec.cases[item.index]?.expect === 'no-crash') {
            noCrashPassed += 1
            continue
          }
          written.push({ index: item.index, stdout: item.stdout })
        }
        if (written.length > 0) apply(applyCaseOutputs(latest, subId, written))
        if (Object.keys(failures).length > 0) setGenFailures({ subId, failures })

        const parts = [`已生成 ${written.length} 条`]
        if (noCrashPassed > 0) parts.push(`${noCrashPassed} 条只验了不崩溃`)
        if (overwritten > 0) parts.push(`覆盖 ${overwritten} 条`)
        if (Object.keys(failures).length > 0) parts.push(`${Object.keys(failures).length} 条失败`)
        setToast(parts.join('，'))
      } catch (error) {
        setToast(`生成失败：${error instanceof Error ? error.message : String(error)}`)
      } finally {
        setGenerating(null)
      }
    },
    [apply, generating],
  )

  const update = bridge?.update

  const overlays = (
    <>
      {/* 检查更新：只有壳里有这段桥（浏览器预览里是 undefined，入口也不显示） */}
      {updateOpen && update !== undefined ? (
        <UpdateDialog bridge={update} onClose={() => setUpdateOpen(false)} />
      ) : null}

      {issueDialog !== null ? (
        <div className="modal-backdrop">
          <div className="modal">
            <h2>{issueDialog.title}</h2>
            {issueDialog.subtitle !== undefined ? <p className="muted">{issueDialog.subtitle}</p> : null}
            <ul className="issue-list">
              {issueDialog.issues.map((issue, index) => (
                <li key={`${issue.path}-${index}`}>
                  {issue.path === '' ? '（文件）' : issue.path}：{issue.message}
                </li>
              ))}
            </ul>
            <div className="pane-actions">
              <button className="primary" type="button" onClick={() => setIssueDialog(null)}>
                知道了
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {exportDone !== null ? (
        <div className="modal-backdrop">
          <div className="modal">
            <h2>已导出</h2>
            <p className="muted">{exportDone.dir}</p>
            <ul className="issue-list">
              <li>{exportDone.files.paper}</li>
              <li>{exportDone.files.answer}</li>
              <li>
                {exportDone.summary.questionCount} 题 · 满分 {exportDone.summary.total} · 用例 {exportDone.summary.caseCount} 条
              </li>
              <li>
                试卷 {Math.round(exportDone.summary.paperBytes / 1024)} KB · 答案{' '}
                {Math.round(exportDone.summary.answerBytes / 1024)} KB
              </li>
            </ul>
            <div className="pane-actions">
              <button className="primary" type="button" onClick={() => setExportDone(null)}>
                知道了
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )

  if (screen === 'home') {
    return (
      <div className="home">
        <div className="home-card">
          <div className="home-mark">HUST 考试系统</div>
          <h1>试卷编辑器</h1>
          <div className="home-actions">
            <button className="primary" type="button" onClick={startNew}>
              新建试卷
            </button>
            <button
              type="button"
              disabled={!isDesktop}
              onClick={() => void openFromDisk()}
              title={isDesktop ? '打开一份 .examdraft.json' : '在桌面程序里才能打开文件'}
            >
              打开编辑中的试卷
            </button>
            {!isDesktop ? (
              <button type="button" onClick={loadDemo} title="不用新建，直接看三栏与示例内容">
                载入示例
              </button>
            ) : null}
          </div>
          {/* 版本行同时是检查更新的唯一入口（照客户端首页的做法：`发布与更新.md` §3）。
              浏览器预览里没有壳，只有版本，没有入口——点了也没人响应。 */}
          <p className="home-version">
            版本 {version}
            {update !== undefined ? (
              <>
                {' · '}
                <button type="button" className="link" onClick={() => setUpdateOpen(true)}>
                  检查更新
                </button>
              </>
            ) : null}
          </p>
          {!isDesktop ? <p className="hint">浏览器预览版：能编辑，但打开 / 保存要在桌面程序里用。</p> : null}
        </div>
        {overlays}
      </div>
    )
  }

  if (draft === null) return <div className="home" />

  if (screen === 'init') {
    return (
      <div className="init">
        <div className="init-head">
          <div>
            <h1>试卷设定</h1>
            <p className="muted">新建试卷先定这些；进入编辑后随时可以从左栏第一项改。</p>
          </div>
        </div>
        <SettingsForm
          draft={draft}
          mode="init"
          onChange={apply}
          onLanguage={changeLanguage}
          onCreate={createPaper}
          onCancel={() => setScreen('home')}
        />
        {toast !== null ? <div className="toast">{toast}</div> : null}
        {overlays}
      </div>
    )
  }

  const showPreview = selection.kind === 'question'
  const questionCount = draft.sections.reduce((sum, section) => sum + section.questions.length, 0)
  const caseCount = draft.sections.reduce(
    (sum, section) =>
      sum +
      section.questions.reduce(
        (inner, question) =>
          inner +
          question.subs.reduce(
            (count, sub) => count + (sub.spec.kind === 'code' ? sub.spec.cases.length : 0),
            0,
          ),
        0,
      ),
    0,
  )

  const saveState =
    !isDesktop
      ? '浏览器里不能保存'
      : path === null
        ? '还没保存过（Ctrl+S 选位置）'
        : dirty
          ? '有改动未保存'
          : savedAt !== null
            ? `已保存 ${formatTime(savedAt)}`
            : '已保存'

  // 顶栏常驻状态：保存到哪个文件、导出到哪个目录（比 toast 停得住，事后也能看一眼）
  const saveLine =
    !isDesktop
      ? '浏览器里不能保存'
      : path === null
        ? '还没保存过（Ctrl+S 选位置）'
        : `${dirty ? '有改动未保存' : '已保存'} · ${path}${savedAt !== null ? ` · ${formatClock(savedAt)}` : ''}`
  const exportFiles =
    exported === null
      ? ''
      : [exported.files.paper, exported.files.answer]
          .filter((name): name is string => name !== undefined)
          .map(fileNameOf)
          .join(' + ')
  const exportLine =
    exported === null
      ? '还没导出过（导出后这里显示目录）'
      : `已导出 · ${exported.dir}${exportFiles !== '' ? ` · ${exportFiles}` : ''} · ${formatClock(exported.at)}`

  return (
    <div className="app">
      <header className="topbar">
        <button className="ghost" type="button" onClick={backHome}>
          ← 首页
        </button>
        <div className="top-title">{draft.meta.title.trim() === '' ? '未命名试卷' : draft.meta.title}</div>
        <div className="top-status" aria-live="polite">
          <span className={`status-line${dirty ? ' is-warn' : ''}`} title={saveLine}>
            {saveLine}
          </span>
          <span className="status-line" title={exportLine}>
            {exportLine}
          </span>
        </div>
        <div className="top-actions">
          <button
            type="button"
            disabled={!isDesktop}
            onClick={() => void saveNow(path === null)}
            title={isDesktop ? '保存（Ctrl+S）' : '在桌面程序里才能保存'}
          >
            保存
          </button>
          <button
            type="button"
            disabled={!isDesktop}
            onClick={() => void saveNow(true)}
            title={isDesktop ? '另存为（Ctrl+Shift+S）' : '在桌面程序里才能保存'}
          >
            另存为
          </button>
          {issues.length === 0 ? (
            <span className="badge ok">可导出</span>
          ) : (
            <button
              type="button"
              className="badge warn"
              onClick={() =>
                setIssueDialog({ title: `还差 ${issues.length} 项`, subtitle: '导出前要先把这些问题改完。', issues })
              }
            >
              还差 {issues.length} 项
            </button>
          )}
          <button
            type="button"
            disabled={!isDesktop || exporting || generating !== null}
            onClick={() => void exportNow()}
            title={isDesktop ? '导出 paper.json + answer.json（同一份交付快照，两份一起写）' : '在桌面程序里才能导出'}
          >
            导出
          </button>
        </div>
      </header>

      <div className={`columns${showPreview ? '' : ' no-preview'}`}>
        <LeftTree
          draft={draft}
          scores={scores as Scores}
          selection={selection}
          onSelect={changeSelection}
          onChange={apply}
          onToast={setToast}
        />
        <main className="middle">
          {selection.kind === 'settings' ? (
            <SettingsForm draft={draft} mode="edit" onChange={apply} onLanguage={changeLanguage} />
          ) : selection.kind === 'section' ? (
            <SectionPane
              draft={draft}
              sectionId={selection.id}
              scores={scores as Scores}
              onChange={apply}
              onToast={setToast}
              onCreated={(id) => setSelection({ kind: 'question', id })}
            />
          ) : (
            <QuestionEditor
              key={selection.id}
              draft={draft}
              questionId={selection.id}
              scores={scores as Scores}
              selectedCase={caseIndex}
              onSelectCase={setCaseIndex}
              onChange={apply}
              onToast={setToast}
              generation={generating}
              genFailureState={genFailures}
              onGenerate={(subId, indexes) => void generateExpected(subId, indexes)}
              onCancelGenerate={() => {
                void bridge?.cancelReference()
              }}
            />
          )}
        </main>
        {showPreview ? (
          <RightPanel
            draft={draft}
            questionId={selection.kind === 'question' ? selection.id : null}
            tab={rightTab}
            onTab={setRightTab}
            caseIndex={caseIndex}
            onCaseIndex={setCaseIndex}
            onChange={apply}
          />
        ) : null}
      </div>

      <footer className="bottombar">
        <span>
          {draft.sections.length} 区段 · {questionCount} 题 · 满分 {scores?.total ?? 0} · 用例 {caseCount} 条
          {generating !== null ? ` · 参考解生成中 ${generating.done}/${generating.total}` : ''}
        </span>
        <span className="muted">{saveState}</span>
      </footer>

      {toast !== null ? <div className="toast">{toast}</div> : null}
      {overlays}
    </div>
  )
}

function SectionPane({
  draft,
  sectionId,
  scores,
  onChange,
  onToast,
  onCreated,
}: {
  draft: PaperDraft
  sectionId: string
  scores: Scores
  onChange: (draft: PaperDraft) => void
  onToast: (message: string) => void
  onCreated: (questionId: string) => void
}): React.JSX.Element {
  const dialogs = useDialogs()
  const [typeMenu, setTypeMenu] = useState<{ x: number; y: number } | null>(null)
  const index = draft.sections.findIndex((section) => section.id === sectionId)
  const section = draft.sections[index]
  if (section === undefined) return <div className="pane">区段不存在</div>
  const computed = scores.sections[section.id] ?? section.score
  const first = index === 0

  const patch = (next: Partial<typeof section>): void => {
    onChange(updateSection(draft, section.id, (current) => ({ ...current, ...next })))
  }

  const setScore = (next: number | undefined): void => {
    void (async () => {
      if (next === undefined) {
        onChange(setSectionScore(draft, section.id, 0))
        return
      }
      if (allQuestionsManual(draft, section.id)) {
        const ok = await dialogs.confirm({
          title: '下面每道题的分都是手写的',
          message: `按现在的比例，把这一阶段重算成 ${next} 分？`,
          confirmText: '按比例重算',
        })
        if (!ok) return
        onChange(rescaleChildren(draft, { kind: 'section', id: section.id }, next))
        return
      }
      onChange(setSectionScore(draft, section.id, next))
    })()
  }

  const addQuestion = (kind: 'choice' | 'blank' | 'code'): void => {
    const next = addQuestionOfType(draft, section.id, kind)
    onChange(next)
    const created = next.sections.find((item) => item.id === section.id)?.questions.at(-1)?.id
    if (created !== undefined) onCreated(created)
    onToast(`已新建${KIND_LABEL[kind]}`)
  }

  return (
    <div className="pane">
      <div className="pane-head">
        <h2>第 {index + 1} 阶段</h2>
      </div>

      <div className="form-grid">
        <label className="field">
          <span>阶段名</span>
          <input value={section.title} onChange={(event) => patch({ title: event.target.value })} />
        </label>

        <label className="field">
          <span>阶段分</span>
          <NumberField
            value={section.score}
            min={0}
            allowEmpty
            onChange={setScore}
          />
          {computed !== section.score ? (
            <small className="hint">题目都定了分，按合计 {computed} 分</small>
          ) : null}
        </label>
      </div>

      <div className="pane-actions">
        <button
          type="button"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect()
            setTypeMenu({ x: rect.left, y: rect.bottom + 4 })
          }}
        >
          ＋ 新建题目
        </button>
        <button type="button" onClick={() => onChange(moveSection(draft, section.id, -1))} disabled={first}>
          上移
        </button>
        <button
          type="button"
          onClick={() => onChange(moveSection(draft, section.id, 1))}
          disabled={index === draft.sections.length - 1}
        >
          下移
        </button>
        <button
          className="danger"
          type="button"
          disabled={draft.sections.length <= 1}
          onClick={() => {
            void (async () => {
              const ok = await dialogs.confirm({
                title: `删除「${section.title.trim() === '' ? '这个阶段' : section.title}」？`,
                message: '这一阶段里的题会一起删掉。',
                confirmText: '删除',
                danger: true,
              })
              if (!ok) return
              onChange(removeSection(draft, section.id))
              onToast('已删除阶段')
            })()
          }}
        >
          删除阶段
        </button>
      </div>

      <div className="empty-hint">
        这个阶段有 {section.questions.length} 道题。左侧题目行点一下就能编辑；右键可改名、移动、删除。
      </div>

      {typeMenu !== null ? (
        <ContextMenu
          x={typeMenu.x}
          y={typeMenu.y}
          entries={[
            { label: '选择题', onSelect: () => addQuestion('choice') },
            { label: '填空题', onSelect: () => addQuestion('blank') },
            { label: '编程题', onSelect: () => addQuestion('code') },
          ]}
          onClose={() => setTypeMenu(null)}
        />
      ) : null}
    </div>
  )
}
