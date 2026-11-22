import { useState } from 'react'
import {
  addQuestionOfType,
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
import { ContextMenu, type MenuEntry } from './ContextMenu'
import { useDialogs } from './Dialogs'
import { KIND_LABEL, kindOf } from './QuestionEditor'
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

interface TypeMenuState {
  x: number
  y: number
  sectionId: string
}

const TYPE_LABEL: Record<'choice' | 'blank' | 'code', string> = {
  choice: '选',
  blank: '填',
  code: '编',
}

export interface LeftTreeProps {
  draft: PaperDraft
  scores: Scores
  selection: Selection
  onSelect: (selection: Selection) => void
  onChange: (draft: PaperDraft) => void
  onToast: (message: string) => void
}

export function LeftTree({
  draft,
  scores,
  selection,
  onSelect,
  onChange,
  onToast,
}: LeftTreeProps): React.JSX.Element {
  const dialogs = useDialogs()
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [typeMenu, setTypeMenu] = useState<TypeMenuState | null>(null)

  const openMenu = (event: React.MouseEvent, kind: 'section' | 'question', id: string): void => {
    event.preventDefault()
    event.stopPropagation()
    setMenu({ x: event.clientX, y: event.clientY, kind, id })
  }

  const menuSection = menu?.kind === 'section' ? draft.sections.find((section) => section.id === menu.id) : undefined
  const menuSectionIndex = menuSection !== undefined ? draft.sections.indexOf(menuSection) : -1
  const menuQuestion = menu?.kind === 'question' ? findQuestion(draft, menu.id)?.question : undefined

  const addQuestion = (sectionId: string, kind: 'choice' | 'blank' | 'code'): void => {
    const next = addQuestionOfType(draft, sectionId, kind)
    onChange(next)
    const section = next.sections.find((item) => item.id === sectionId)
    const id = section?.questions.at(-1)?.id
    if (id !== undefined) onSelect({ kind: 'question', id })
    onToast(`已新建${KIND_LABEL[kind]}`)
  }

  const sectionEntries = (): MenuEntry[] => {
    if (menuSection === undefined) return []
    return [
      {
        label: '重命名',
        onSelect: () => {
          void (async () => {
            const name = await dialogs.prompt({ title: '阶段名', defaultValue: menuSection.title })
            if (name !== null) {
              onChange(updateSection(draft, menuSection.id, (section) => ({ ...section, title: name })))
            }
          })()
        },
      },
      {
        label: '新建题目',
        onSelect: () => setTypeMenu({ x: menu?.x ?? 0, y: menu?.y ?? 0, sectionId: menuSection.id }),
      },
      {
        label: '上移',
        disabled: menuSectionIndex === 0,
        onSelect: () => onChange(moveSection(draft, menuSection.id, -1)),
      },
      {
        label: '下移',
        disabled: menuSectionIndex === draft.sections.length - 1,
        onSelect: () => onChange(moveSection(draft, menuSection.id, 1)),
      },
      ...(draft.policy.gate && menuSectionIndex > 0
        ? [
            {
              label: menuSection.access === 'gate' ? '删除阶段门' : '添加阶段门',
              onSelect: () => {
                onChange(
                  updateSection(draft, menuSection.id, (section) => ({
                    ...section,
                    access: section.access === 'gate' ? 'open' : 'gate',
                  })),
                )
                onToast(menuSection.access === 'gate' ? '已删除阶段门' : '已添加阶段门')
              },
            },
          ]
        : []),
      {
        label: '删除阶段',
        danger: true,
        disabled: draft.sections.length <= 1,
        onSelect: () => {
          void (async () => {
            const ok = await dialogs.confirm({
              title: `删除「${menuSection.title.trim() === '' ? '这个阶段' : menuSection.title}」？`,
              message: '这一阶段里的题会一起删掉。',
              confirmText: '删除',
              danger: true,
            })
            if (!ok) return
            onChange(removeSection(draft, menuSection.id))
            if (selection.kind === 'section' && selection.id === menuSection.id) onSelect({ kind: 'settings' })
          })()
        },
      },
    ]
  }

  const questionEntries = (): MenuEntry[] => {
    if (menuQuestion === undefined) return []
    const section = draft.sections.find((item) => item.questions.some((question) => question.id === menuQuestion.id))
    const index = section?.questions.findIndex((question) => question.id === menuQuestion.id) ?? -1
    return [
      {
        label: '重命名',
        onSelect: () => {
          void (async () => {
            const name = await dialogs.prompt({ title: '题目名', defaultValue: menuQuestion.title ?? '' })
            if (name !== null) {
              onChange(updateQuestion(draft, menuQuestion.id, (question) => ({ ...question, title: name })))
            }
          })()
        },
      },
      {
        label: '上移',
        disabled: index <= 0,
        onSelect: () => onChange(moveQuestion(draft, menuQuestion.id, -1)),
      },
      {
        label: '下移',
        disabled: index < 0 || section === undefined || index >= section.questions.length - 1,
        onSelect: () => onChange(moveQuestion(draft, menuQuestion.id, 1)),
      },
      {
        label: '删除题目',
        danger: true,
        onSelect: () => {
          void (async () => {
            const ok = await dialogs.confirm({
              title: `删除「${menuQuestion.title?.trim() ? menuQuestion.title : '这一题'}」？`,
              message: '题面、答案和用例都会一起删掉。',
              confirmText: '删除',
              danger: true,
            })
            if (!ok) return
            onChange(removeQuestion(draft, menuQuestion.id))
            if (selection.kind === 'question' && selection.id === menuQuestion.id) onSelect({ kind: 'settings' })
          })()
        },
      },
    ]
  }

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
              <span className="tree-title">{section.title.trim() === '' ? `阶段 ${si + 1}` : section.title}</span>
              {draft.policy.gate && section.access === 'gate' ? <span className="tag gate">阶段门</span> : null}
              <span className="tree-score">{scores.sections[section.id] ?? section.score} 分</span>
            </button>

            <div className="tree-questions">
              {section.questions.map((question) => {
                const kind = kindOf(question)
                return (
                  <button
                    key={question.id}
                    type="button"
                    className={`tree-item question-item${selection.kind === 'question' && selection.id === question.id ? ' active' : ''}`}
                    onClick={() => onSelect({ kind: 'question', id: question.id })}
                    onContextMenu={(event) => openMenu(event, 'question', question.id)}
                  >
                    <span className="tree-num">{questionNumber(draft, question.id)}.</span>
                    {question.title !== undefined && question.title.trim() !== '' ? (
                      <span className="tree-title">{question.title}</span>
                    ) : (
                      <span className="tree-title" />
                    )}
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
        <ContextMenu
          x={menu.x}
          y={menu.y}
          entries={menu.kind === 'section' ? sectionEntries() : questionEntries()}
          onClose={() => setMenu(null)}
        />
      ) : null}

      {typeMenu !== null ? (
        <ContextMenu
          x={typeMenu.x}
          y={typeMenu.y}
          entries={[
            { label: '选择题', onSelect: () => addQuestion(typeMenu.sectionId, 'choice') },
            { label: '填空题', onSelect: () => addQuestion(typeMenu.sectionId, 'blank') },
            { label: '编程题', onSelect: () => addQuestion(typeMenu.sectionId, 'code') },
          ]}
          onClose={() => setTypeMenu(null)}
        />
      ) : null}
    </aside>
  )
}

function findQuestion(draft: PaperDraft, id: string): { question: DraftQuestion } | null {
  for (const section of draft.sections) {
    const question = section.questions.find((item) => item.id === id)
    if (question !== undefined) return { question }
  }
  return null
}
