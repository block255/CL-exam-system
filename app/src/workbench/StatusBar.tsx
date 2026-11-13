/** 状态栏：语言 · 光标位置 · 保存状态 */
import SaveBadge, { type SaveState } from './SaveBadge'
export interface StatusBarProps {
  language: string
  line: number
  column: number
  saveState: SaveState
  hasEditor: boolean
}

export default function StatusBar({ language, line, column, saveState, hasEditor }: StatusBarProps) {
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
      <span className={`wb-status-saved${saveState === 'saved' ? ' is-on' : ''}`}>✓ 已保存</span>
    </footer>
  )
}
