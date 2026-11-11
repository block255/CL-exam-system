/** 顶栏：试卷标题 · 学号姓名 · 剩余时间 · 保存状态 · 手动保存 · 快捷键 · 交卷 */
export interface TopBarProps {
  title: string
  studentId: string
  studentName: string
  remainingSec: number
  showSaved: boolean
  onSave: () => void
  onShortcuts: () => void
  onFinish: () => void
}

function formatRemaining(totalSec: number): string {
  const s = Math.max(0, totalSec)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`
}

export default function TopBar({
  title,
  studentId,
  studentName,
  remainingSec,
  showSaved,
  onSave,
  onShortcuts,
  onFinish,
}: TopBarProps) {
  const urgent = remainingSec <= 5 * 60
  return (
    <header className="wb-top">
      <div className="wb-top-title">{title}</div>
      <div className="wb-top-student">
        {studentId} {studentName}
      </div>
      <div className="wb-top-right">
        <span className={`wb-clock${urgent ? ' is-urgent' : ''}`}>剩余 {formatRemaining(remainingSec)}</span>
        <span className={`wb-saved${showSaved ? ' is-on' : ''}`}>✓ 已保存</span>
        <button type="button" className="wb-save" onClick={onSave} title="立即保存当前作答（自动保存仍然生效）">
          保存
        </button>
        <button type="button" className="wb-keys-btn" onClick={onShortcuts} title="键盘快捷键（F1）">
          ⌨ 快捷键
        </button>
        <button type="button" className="wb-finish" onClick={onFinish}>
          交卷
        </button>
      </div>
    </header>
  )
}
