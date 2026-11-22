/**
 * 右键菜单 / 小下拉（左栏、题目卡、新建题型都用它）。
 *
 * 位置用 `clientX/clientY`；菜单用 `position: fixed`，靠近右/下边缘时往回收一点。
 */
export interface MenuEntry {
  label: string
  danger?: boolean
  disabled?: boolean
  title?: string
  onSelect: () => void
}

export function ContextMenu({
  x,
  y,
  entries,
  onClose,
}: {
  x: number
  y: number
  entries: MenuEntry[]
  onClose: () => void
}): React.JSX.Element {
  const left = Math.max(4, Math.min(x, window.innerWidth - 180))
  const top = Math.max(4, Math.min(y, window.innerHeight - entries.length * 32 - 16))
  return (
    <>
      <div className="menu-overlay" onClick={onClose} onContextMenu={(event) => { event.preventDefault(); onClose() }} />
      <div className="context-menu" style={{ left, top }} onContextMenu={(event) => event.preventDefault()}>
        {entries.map((entry, index) => (
          <button
            key={`${entry.label}-${index}`}
            type="button"
            className={entry.danger === true ? 'danger' : undefined}
            disabled={entry.disabled === true}
            title={entry.title ?? ''}
            onClick={() => {
              onClose()
              entry.onSelect()
            }}
          >
            {entry.label}
          </button>
        ))}
      </div>
    </>
  )
}
