import { useEffect, useMemo, useState } from 'react'
import {
  addQuestion,
  checkDraft,
  computeScores,
  moveSection,
  newDraft,
  removeSection,
  setDefaultLanguage,
  updateSection,
  type PaperDraft,
  type Scores,
} from '@hust-exam/editor-core'
import { SettingsForm } from './SettingsForm'
import { LeftTree } from './LeftTree'
import { QuestionEditor } from './QuestionEditor'
import { Preview } from './Preview'
import { demoDraft } from './demo'

type Screen = 'home' | 'init' | 'editor'

type Selection =
  | { kind: 'settings' }
  | { kind: 'section'; id: string }
  | { kind: 'question'; id: string }

const LANG_KEY = 'editor.lastLanguage'

export default function App(): React.JSX.Element {
  const [screen, setScreen] = useState<Screen>('home')
  const [draft, setDraft] = useState<PaperDraft | null>(null)
  const [selection, setSelection] = useState<Selection>({ kind: 'settings' })
  const [toast, setToast] = useState<string | null>(null)
  const [lastLanguage, setLastLanguage] = useState<string>(() => window.localStorage.getItem(LANG_KEY) ?? 'c')

  const scores = useMemo(() => (draft !== null ? computeScores(draft) : null), [draft])
  const issues = useMemo(() => (draft !== null && screen === 'editor' ? checkDraft(draft) : []), [draft, screen])

  useEffect(() => {
    if (toast === null) return
    const timer = window.setTimeout(() => setToast(null), 2600)
    return () => window.clearTimeout(timer)
  }, [toast])

  const startNew = (): void => {
    const fresh = newDraft({ language: lastLanguage })
    setDraft(fresh)
    setScreen('init')
  }

  const loadDemo = (): void => {
    setDraft(demoDraft())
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
  }

  const backHome = (): void => {
    if (screen === 'editor' && draft !== null) {
      const ok = window.confirm('返回首页会丢掉当前草稿（还没接文件保存），继续？')
      if (!ok) return
    }
    setDraft(null)
    setScreen('home')
  }

  const changeLanguage = (language: string): void => {
    setLastLanguage(language)
    window.localStorage.setItem(LANG_KEY, language)
    setDraft((current) => (current === null ? current : setDefaultLanguage(current, language)))
  }

  if (screen === 'home') {
    return (
      <div className="home">
        <div className="home-card">
          <div className="home-mark">HUST 考试系统</div>
          <h1>试卷编辑器</h1>
          <p className="muted">出卷：题面、作答定义、用例、分数；一次导出试卷与答案。</p>
          <div className="home-actions">
            <button className="primary" type="button" onClick={startNew}>
              新建试卷
            </button>
            <button type="button" disabled title="接壳的文件对话框后再开">
              打开编辑中的试卷
            </button>
            <button type="button" onClick={loadDemo} title="不用新建，直接看三栏与示例内容">
              载入示例
            </button>
          </div>
          <p className="hint">当前是页面预览版：只在内存里编辑，保存 / 导出等壳接文件后再开。</p>
        </div>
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
          onChange={setDraft}
          onLanguage={changeLanguage}
          onCreate={createPaper}
          onCancel={() => setScreen('home')}
        />
        {toast !== null ? <div className="toast">{toast}</div> : null}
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

  return (
    <div className="app">
      <header className="topbar">
        <button className="ghost" type="button" onClick={backHome}>
          ← 首页
        </button>
        <div className="top-title">{draft.meta.title.trim() === '' ? '未命名试卷' : draft.meta.title}</div>
        <div className="top-actions">
          <button type="button" disabled title="接壳后开">
            保存
          </button>
          <span className={`badge ${issues.length === 0 ? 'ok' : 'warn'}`} title={issues.map((issue) => issue.message).join('\n')}>
            {issues.length === 0 ? '可导出' : `还差 ${issues.length} 项`}
          </span>
          <button type="button" disabled title="接壳后开">
            导出试卷
          </button>
          <button type="button" disabled title="接壳后开">
            导出答案
          </button>
        </div>
      </header>

      <div className={`columns${showPreview ? '' : ' no-preview'}`}>
        <LeftTree
          draft={draft}
          scores={scores as Scores}
          selection={selection}
          onSelect={setSelection}
          onChange={setDraft}
          onToast={setToast}
        />
        <main className="middle">
          {selection.kind === 'settings' ? (
            <SettingsForm draft={draft} mode="edit" onChange={setDraft} onLanguage={changeLanguage} />
          ) : selection.kind === 'section' ? (
            <SectionPane
              draft={draft}
              sectionId={selection.id}
              scores={scores as Scores}
              onChange={setDraft}
              onToast={setToast}
            />
          ) : (
            <QuestionEditor
              draft={draft}
              questionId={selection.id}
              scores={scores as Scores}
              onChange={setDraft}
              onToast={setToast}
            />
          )}
        </main>
        {showPreview ? <Preview draft={draft} questionId={selection.id} /> : null}
      </div>

      <footer className="bottombar">
        <span>
          {draft.sections.length} 区段 · {questionCount} 题 · 满分 {scores?.total ?? 0} · 用例 {caseCount} 条
        </span>
        <span className="muted">草稿只在内存里；保存 / 导出等壳接文件后再开</span>
      </footer>

      {toast !== null ? <div className="toast">{toast}</div> : null}
    </div>
  )
}

function SectionPane({
  draft,
  sectionId,
  scores,
  onChange,
  onToast,
}: {
  draft: PaperDraft
  sectionId: string
  scores: Scores
  onChange: (draft: PaperDraft) => void
  onToast: (message: string) => void
}): React.JSX.Element {
  const index = draft.sections.findIndex((section) => section.id === sectionId)
  const section = draft.sections[index]
  if (section === undefined) return <div className="pane">区段不存在</div>
  const computed = scores.sections[section.id] ?? section.score
  const first = index === 0

  const patch = (next: Partial<typeof section>): void => {
    onChange(updateSection(draft, section.id, (current) => ({ ...current, ...next })))
  }

  return (
    <div className="pane">
      <div className="pane-head">
        <h2>
          第 {index + 1} 阶段{" "}
          <span className="muted">{section.access === 'gate' ? '门控段' : '开放段'}</span>
        </h2>
      </div>

      <div className="form-grid">
        <label className="field">
          <span>阶段名</span>
          <input value={section.title} onChange={(event) => patch({ title: event.target.value })} />
        </label>

        <label className="field">
          <span>访问控制</span>
          <select
            value={section.access}
            disabled={first}
            onChange={(event) => patch({ access: event.target.value as 'open' | 'gate' })}
          >
            <option value="open">开放（整段随时可改）</option>
            <option value="gate">门控（进入后前面的段只读）</option>
          </select>
          {first ? <small className="hint">第一个区段不能是门控段</small> : null}
        </label>

        <label className="field">
          <span>阶段分</span>
          <input
            type="number"
            min={0}
            value={section.score}
            onChange={(event) => {
              const value = Number(event.target.value)
              if (Number.isFinite(value) && value >= 0) patch({ score: Math.round(value) })
            }}
          />
          <small className="hint">
            当前计算 {computed} 分
            {computed !== section.score ? '（题目全部定了分，导出按合计写）' : ''}
          </small>
        </label>
      </div>

      <div className="pane-actions">
        <button
          type="button"
          onClick={() => {
            onChange(addQuestion(draft, section.id))
            onToast('已新建题目')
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
            if (!window.confirm(`删除阶段「${section.title}」？`)) return
            onChange(removeSection(draft, section.id))
            onToast('已删除阶段')
          }}
        >
          删除阶段
        </button>
      </div>

      <div className="empty-hint">
        这个阶段有 {section.questions.length} 道题。左侧题目行点一下就能编辑；右键可改名、移动、删除。
      </div>
    </div>
  )
}
