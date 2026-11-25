/** 状态栏：语言 · 光标位置 · 公告角标 · 保存状态 */
import SaveBadge, { type SaveState } from './SaveBadge'
export interface StatusBarProps {
  language: string
  line: number
  column: number
  saveState: SaveState
  hasEditor: boolean
  /** 只在语言智能不可用时给一句话；正常不占位置 */
  lsp?: string
  /** 公告被收起了：这里留一个「公告 ●」角标，点一下展开（公告是老师发的，学生不能丢） */
  noticeCollapsed?: boolean
  onNotice?: () => void
}

export default function StatusBar({
  language,
  line,
  column,
  saveState,
  hasEditor,
  lsp,
  noticeCollapsed = false,
  onNotice,
}: StatusBarProps) {
  return (
    <footer className="wb-status">
      {hasEditor ? (
        <>
          <span className="wb-status-lang">{language.toUpperCase()}</span>
          <span>
            行 {line} · 列 {column}
          </span>
        </>
      ) : (
        <span className="wb-status-dim">客观题</span>
      )}
      {noticeCollapsed && (
        <button type="button" className="wb-notice-badge" onClick={onNotice} title="展开公告">
          公告 <span className="wb-notice-badge-dot">●</span>
        </button>
      )}
      {lsp !== undefined && <span className="wb-status-dim">{lsp}</span>}
      <span className={`wb-status-saved${saveState === 'saved' ? ' is-on' : ''}`}>✓ 已保存</span>
    </footer>
  )
}
