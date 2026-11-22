import { useState } from 'react'
import {
  addQuestion,
  addSection,
  moveQuestion,
  moveSection,
  removeQuestion,
  removeSection,
  updateQuestion,
  updateSection,
  type DraftQuestion,
  type PaperDraft,
  type Scores,
} from '@hust-exam/editor-core'
import { questionNumber } from './question-number'

type Selection =
  | { kind: 'settings' }
  | { kind: 'section'; id: string }
  | { kind: 'question'; id: string }

interface MenuState {
  x: number
  y: number
  kind: 'section' | 'question'
  id: string
}

export interface LeftTreeProps {
  draft: PaperDraft
  scores: Scores
  selection: Selection
  onSelect: (selection: Selection) => void
  onChange: (draft: PaperDraft) => void
  onToast: (message: string) => void
}

function typeOf(question: DraftQuestion): 'choice' | 'blank' | 'code' | 'empty' {
  if (question.subs.some((sub) => sub.spec.kind === 'code')) return 'code'
  const first = question.subs[0]
  if (first === undefined) return 'empty'
  return first.spec.kind
}

const TYPE_LABEL: Record<ReturnType<typeof typeOf>, string> = {
  choice: '选',
  blank: '填',
  code: '编',
  empty: '空',
}

export function LeftTree({
  draft,
  scores,
  selection,
  onSelect,
  onChange,
  onToast,
}: LeftTreeProps): React.JSX.Element {
  const [menu, setMenu] = useState<MenuState | null>(null)

  const openMenu = (event: React.MouseEvent, kind: 'section' | 'question', id: string): void => {
    event.preventDefault()
    event.stopPropagation()
    setMenu({ x: event.clientX, y: event.clientY, kind, id })
  }

  const closeMenu = (): void => setMenu(null)

  const menuSection = menu?.kind === 'section' ? draft.sections.find((section) => section.id === menu.id) : undefined
  const menuSectionIndex = menuSection !== undefined ? draft.sections.indexOf(menuSection) : -1
  const menuQuestion = menu?.kind === 'question' ? findQuestion(draft, menu.id)?.question : undefined

  return (
    <aside className="left">
      <button
        type="button"
        className={`tree-item settings-item${selection.kind === 'settings' ? ' active' : ''}`}
        onClick={() => onSelect({ kind: 'settings' })}
      >
        <span className="tree-icon">⚙</span>
        <span className="tree-title">试卷设定变量</span>
      </button>

      <div className="tree-sections">
        {draft.sections.map((section, si) => (
          <div key={section.id} className="tree-group">
            <button
              type="button"
              className={`tree-item section-item${selection.kind === 'section' && selection.id === section.id ? ' active' : ''}`}
              onClick={() => onSelect({ kind: 'section', id: section.id })}
              onContextMenu={(event) => openMenu(event, 'section', section.id)}
            >
              <span className="tree-caret">▾</span>
              <span className="tree-title">{section.title.trim() === '' ? '未命名阶段' : section.title}</span>
              {draft.policy.gate && section.access === 'gate' ? <span className="tag gate">阶段门</span> : null}
              <span className="tree-score">{scores.sections[section.id] ?? section.score} 分</span>
            </button>

            <div className="tree-questions">
              {section.questions.map((question) => {
                const kind = typeOf(question)
                return (
                  <button
                    key={question.id}
                    type="button"
                    className={`tree-item question-item${selection.kind === 'question' && selection.id === question.id ? ' active' : ''}`}
                    onClick={() => onSelect({ kind: 'question', id: question.id })}
                    onContextMenu={(event) => openMenu(event, 'question', question.id)}
                  >
                    <span className="tree-num">{questionNumber(draft, question.id)}.</span>
                    <span className="tree-title">{question.title?.trim() ? question.title : '未命名'}</span>
                    <span className={`tag type-${kind}`}>{TYPE_LABEL[kind]}</span>
                    <span className="tree-score">{scores.questions[question.id] ?? 0} 分</span>
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </div>

      <button
        type="button"
        className="tree-add"
        onClick={() => {
          onChange(addSection(draft))
          onToast('已新建阶段')
        }}
      >
        ＋ 新建阶段
      </button>

      {menu !== null ? (
        <>
          <div className="menu-overlay" onClick={closeMenu} onContextMenu={(event) => { event.preventDefault(); closeMenu() }} />
          <div className="context-menu" style={{ left: menu.x, top: menu.y }}>
            {menu.kind === 'section' && menuSection !== undefined ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const name = window.prompt('阶段名', menuSection.title)
                    if (name !== null) {
                      onChange(updateSection(draft, menuSection.id, (section) => ({ ...section, title: name })))
                    }
                    closeMenu()
                  }}
                >
                  重命名
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next = addQuestion(draft, menuSection.id)
                    onChange(next)
                    const after = next.sections.find((section) => section.id === menuSection.id)
                    const id = after?.questions.at(-1)?.id
                    if (id !== undefined) onSelect({ kind: 'question', id })
                    closeMenu()
                  }}
                >
                  新建题目
                </button>
                <button type="button" disabled={menuSectionIndex === 0} onClick={() => { onChange(moveSection(draft, menuSection.id, -1)); closeMenu() }}>
                  上移
                </button>
                <button
                  type="button"
                  disabled={menuSectionIndex === draft.sections.length - 1}
                  onClick={() => { onChange(moveSection(draft, menuSection.id, 1)); closeMenu() }}
                >
                  下移
                </button>
                {draft.policy.gate && menuSectionIndex > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      const adding = menuSection.access !== 'gate'
                      onChange(updateSection(draft, menuSection.id, (section) => ({
                        ...section,
                        access: section.access === 'gate' ? 'open' : 'gate',
                      })))
                      onToast(adding ? '已添加阶段门' : '已删除阶段门')
                      closeMenu()
                    }}
                  >
                    {menuSection.access === 'gate' ? '删除阶段门' : '添加阶段门'}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="danger"
                  disabled={draft.sections.length <= 1}
                  onClick={() => {
                    if (!window.confirm(`删除阶段「${menuSection.title}」？`)) return
                    onChange(removeSection(draft, menuSection.id))
                    if (selection.kind === 'section' && selection.id === menuSection.id) onSelect({ kind: 'settings' })
                    closeMenu()
                  }}
                >
                  删除阶段
                </button>
              </>
            ) : null}

            {menu.kind === 'question' && menuQuestion !== undefined ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const name = window.prompt('题目名', menuQuestion.title ?? '')
                    if (name !== null) {
                      onChange(updateQuestion(draft, menuQuestion.id, (question) => ({ ...question, title: name })))
                    }
                    closeMenu()
                  }}
                >
                  重命名
                </button>
                <button type="button" onClick={() => { onChange(moveQuestion(draft, menuQuestion.id, -1)); closeMenu() }}>
                  上移
                </button>
                <button type="button" onClick={() => { onChange(moveQuestion(draft, menuQuestion.id, 1)); closeMenu() }}>
                  下移
                </button>
                <button
                  type="button"
                  className="danger"
                  onClick={() => {
                    if (!window.confirm(`删除题目「${menuQuestion.title ?? '未命名'}」？`)) return
                    onChange(removeQuestion(draft, menuQuestion.id))
                    if (selection.kind === 'question' && selection.id === menuQuestion.id) onSelect({ kind: 'settings' })
                    closeMenu()
                  }}
                >
                  删除题目
                </button>
              </>
            ) : null}
          </div>
        </>
      ) : null}
    </aside>
  )
}

function findQuestion(draft: PaperDraft, id: string): { question: DraftQuestion; number: number } | null {
  for (const section of draft.sections) {
    const index = section.questions.findIndex((question) => question.id === id)
    if (index >= 0) {
      const question = section.questions[index]
      if (question !== undefined) return { question, number: index + 1 }
    }
  }
  return null
}
