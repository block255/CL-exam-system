/** 左栏：题目导航 / 文件 双视图（文件视图只在编程题出现） */
import type { Paper, Question } from '@hust-exam/shared'
import {
  codeSubOf,
  isQuestionAnswered,
  progressOf,
  questionUsesEditor,
  type ExamState,
} from '../state/exam'

export type LeftView = 'questions' | 'files'

/** 没有门控时的默认值（常量，避免每次都新建 Set 让子组件重渲染） */
const EMPTY_BLOCKED: ReadonlySet<string> = new Set<string>()
/** 没有锁定段时的默认值（同上，保持引用稳定） */
const EMPTY_LOCKED: readonly string[] = []

export interface LeftPanelProps {
  paper: Paper
  state: ExamState
  currentQuestion: Question
  /** 由工作台控制：标签条上的「文件」按钮要能把它切过去 */
  view: LeftView
  onViewChange: (view: LeftView) => void
  onGoto: (questionId: string) => void
  onToggleMark: (questionId: string) => void
  onActivateFile: (subId: string, path: string) => void
  onCreateFile: () => void
  /** 打开题目提供的只读源文件（在编辑器里只读打开） */
  onOpenOriginal: (path: string) => void
  /** 被未通过的 gate 挡住的题：标 🔒（点了会被路由到 gate 页，不是禁用） */
  blocked?: ReadonlySet<string>
  /** 已锁定的区段（gate 通过后前面的段）：只灰，不画锁——🔒 只表示 gate 本身 */
  lockedSections?: readonly string[]
  /** 草稿抽屉：`policy.drawer` 开着、且当前题的抽屉已展开，才显示"文件"那一页 */
  drawerOn?: boolean
  drawerOpen?: boolean
}

export default function LeftPanel({
  paper,
  state,
  currentQuestion,
  view,
  onViewChange,
  onGoto,
  onToggleMark,
  onActivateFile,
  onCreateFile,
  onOpenOriginal,
  blocked,
  lockedSections = EMPTY_LOCKED,
  drawerOn = false,
  drawerOpen = false,
}: LeftPanelProps) {
  const canShowFiles = questionUsesEditor(currentQuestion, { drawerOn, drawerOpen })
  const effectiveView: LeftView = canShowFiles ? view : 'questions'
  const progress = progressOf(state)

  return (
    <aside className="wb-left">
      <div className="wb-left-tabs">
        <button
          type="button"
          className={`wb-left-tab${effectiveView === 'questions' ? ' is-active' : ''}`}
          onClick={() => onViewChange('questions')}
        >
          题目
        </button>
        {canShowFiles && (
          <button
            type="button"
            className={`wb-left-tab${effectiveView === 'files' ? ' is-active' : ''}`}
            onClick={() => onViewChange('files')}
          >
            文件
          </button>
        )}
      </div>

      {effectiveView === 'questions' ? (
        <QuestionList
          paper={paper}
          state={state}
          onGoto={onGoto}
          onToggleMark={onToggleMark}
          progress={progress}
          blocked={blocked ?? EMPTY_BLOCKED}
          lockedSections={lockedSections}
        />
      ) : (
        <FileList
          question={currentQuestion}
          state={state}
          onActivateFile={onActivateFile}
          onCreateFile={onCreateFile}
          onOpenOriginal={onOpenOriginal}
        />
      )}
    </aside>
  )
}

function QuestionList({
  paper,
  state,
  onGoto,
  onToggleMark,
  progress,
  blocked,
  lockedSections,
}: {
  paper: Paper
  state: ExamState
  onGoto: (questionId: string) => void
  onToggleMark: (questionId: string) => void
  progress: { answered: number; total: number }
  blocked: ReadonlySet<string>
  lockedSections: readonly string[]
}) {
  let index = 0
  const isSectionLocked = (sectionId: string): boolean => lockedSections.includes(sectionId)
  return (
    <>
      <div className="wb-left-body">
        {paper.sections.map((section) => (
          <div key={section.id} className="wb-section">
            <div className={`wb-section-title${isSectionLocked(section.id) ? ' is-locked' : ''}`}>{section.title}</div>
            {section.questions.map((question) => {
              index += 1
              const no = index
              const answered = isQuestionAnswered(state, question)
              const marked = state.marks[question.id] === true
              const current = state.currentQuestionId === question.id
              const blockedNow = blocked.has(question.id)
              const qtitle = question.title?.trim() ?? ''
              const base = `第 ${no} 题${qtitle === '' ? '' : ` · ${qtitle}`}`
              return (
                <div
                  key={question.id}
                  className={`wb-q${current ? ' is-current' : ''}${answered ? ' is-answered' : ''}${blockedNow ? ' is-blocked' : ''}${isSectionLocked(section.id) ? ' is-locked' : ''}`}
                >
                  <button
                    type="button"
                    className="wb-q-main"
                    onClick={() => onGoto(question.id)}
                    title={
                      blockedNow
                        ? `${base} · 需先完成前面的部分`
                        : isSectionLocked(section.id)
                          ? `${base} · 已锁定（只读）`
                          : base
                    }
                  >
                    <span className="wb-q-no">{no}</span>
                    <span className={`wb-q-dot${answered ? ' is-answered' : ''}`} />
                    {blockedNow && <span className="wb-q-lock">🔒</span>}
                    {qtitle !== '' && <span className="wb-q-title">{qtitle}</span>}
                  </button>
                  <button
                    type="button"
                    className={`wb-q-flag${marked ? ' is-marked' : ''}`}
                    title={marked ? '取消标记' : '标记待复查'}
                    onClick={() => onToggleMark(question.id)}
                  >
                    ⚑
                  </button>
                </div>
              )
            })}
          </div>
        ))}
      </div>
      <div className="wb-left-foot">
        已答 {progress.answered}/{progress.total}
      </div>
    </>
  )
}

/**
 * 文件视图：**两组分开**（用户 2026-11-11 定）。
 *  - 我的文件：可编辑，点了在编辑器打开
 *  - 题目提供：只读原件，点了弹出预览（不能改，只能看/复制回工作区）
 */
function FileList({
  question,
  state,
  onActivateFile,
  onCreateFile,
  onOpenOriginal,
}: {
  question: Question
  state: ExamState
  onActivateFile: (subId: string, path: string) => void
  onCreateFile: () => void
  onOpenOriginal: (path: string) => void
}) {
  // 这个视图只在"编辑器可用"时才渲染（canShowFiles 已经按抽屉开关判过），
  // 所以这里直接把抽屉小问也认下来，否则抽屉里的文件列表会是空的。
  const found = codeSubOf(question, true)
  if (!found) return <div className="wb-left-body wb-empty">本题不需要写代码</div>

  const { sub, answer } = found
  const files = state.codeFiles[sub.id] ?? {}
  const active = state.activeFile[sub.id]
  const touched = state.codeTouched[sub.id] === true
  // 同一目录里的两堆文件：靠 role 区分，不是两份内容
  const readonlySet = new Set(answer.files.filter((file) => file.role === 'readonly').map((file) => file.path))
  const paths = Object.keys(files).filter((path) => !readonlySet.has(path))
  const originals = answer.files.filter((file) => readonlySet.has(file.path))

  return (
    <div className="wb-left-body">
      <div className="wb-section">
        <div className="wb-section-title">
          我的文件
          {touched && <span className="wb-touch-dot" title="已修改" />}
        </div>
        {paths.map((path) => (
          <button
            key={path}
            type="button"
            className={`wb-file${path === active ? ' is-active' : ''}`}
            onClick={() => onActivateFile(sub.id, path)}
          >
            {path}
          </button>
        ))}
        <button type="button" className="wb-file wb-file-new" onClick={onCreateFile} title="新建一个空白文件">
          ＋ 新建文件
        </button>
      </div>

      <div className="wb-section">
        <div className="wb-section-title">题目提供（只读）</div>
        {originals.length === 0 ? (
          <div className="wb-empty wb-empty-sm">题目未提供只读源文件</div>
        ) : (
          originals.map((file) => (
            <button
              key={file.path}
              type="button"
              className="wb-file wb-file-ro"
              onClick={() => onOpenOriginal(file.path)}
              title="在编辑器里只读打开"
            >
              <span className="wb-file-lock">🔒</span>
              {file.path}
            </button>
          ))
        )}
      </div>

      <div className="wb-section">
        <div className="wb-section-title">预设用例</div>
        {answer.presets && answer.presets.length > 0 ? (
          answer.presets.map((preset) => (
            <div key={preset.name} className="wb-asset" title={`输入：${preset.stdin}`}>
              {preset.name}
            </div>
          ))
        ) : (
          <div className="wb-empty wb-empty-sm">题目未提供预设用例</div>
        )}
      </div>
    </div>
  )
}
