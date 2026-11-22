/**
 * 右栏：两个页签——学生视角 / 完整输入输出。
 *
 * 学生视角用 `exam-ui` 渲染（和客户端同一份组件）；完整输入输出把当前选中的用例放大，
 * 长输出按内容自动缩字号（编辑仍然在右栏里进行）。
 */
import type { DraftQuestion, DraftSub, PaperDraft } from '@hust-exam/editor-core'
import { CasePane } from './CasePane'
import { PreviewBody } from './Preview'

export type RightTab = 'preview' | 'case'

export interface RightPanelProps {
  draft: PaperDraft
  /** null = 当前没选中题目（设定页 / 阶段页） */
  questionId: string | null
  tab: RightTab
  onTab: (tab: RightTab) => void
  caseIndex: number
  onCaseIndex: (index: number) => void
  onChange: (draft: PaperDraft) => void
}

function findQuestion(draft: PaperDraft, id: string): DraftQuestion | undefined {
  for (const section of draft.sections) {
    const found = section.questions.find((question) => question.id === id)
    if (found !== undefined) return found
  }
  return undefined
}

export function RightPanel({
  draft,
  questionId,
  tab,
  onTab,
  caseIndex,
  onCaseIndex,
  onChange,
}: RightPanelProps): React.JSX.Element {
  const question = questionId === null ? undefined : findQuestion(draft, questionId)
  const codeSub: DraftSub | undefined = question?.subs.find((sub) => sub.spec.kind === 'code')

  return (
    <aside className="right">
      <div className="right-head">
        <div className="right-tabs">
          <button type="button" className={tab === 'preview' ? 'active' : ''} onClick={() => onTab('preview')}>
            学生视角
          </button>
          <button type="button" className={tab === 'case' ? 'active' : ''} onClick={() => onTab('case')}>
            完整输入/输出
          </button>
        </div>
        <span className="muted">{tab === 'preview' ? '只读' : '可编辑'}</span>
      </div>

      {questionId === null ? (
        <div className="empty-hint">先选一道题，右边才有学生视角。</div>
      ) : tab === 'preview' ? (
        <PreviewBody draft={draft} questionId={questionId} />
      ) : codeSub !== undefined ? (
        <CasePane draft={draft} sub={codeSub} caseIndex={caseIndex} onCaseIndex={onCaseIndex} onChange={onChange} />
      ) : (
        <div className="empty-hint">这道题没有编程小问，没有输入/输出可看。</div>
      )}
    </aside>
  )
}
