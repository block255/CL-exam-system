/**
 * 分数按钮：显示**算出来的数**，点开才能手动设分 / 恢复自动。
 *
 * 界面上不出现"自动"两个字（2026-11-22 定的）：看到的就是这个位置现在的分。
 */
import { useState } from 'react'
import { NumberField } from './NumberField'

export interface ScoreButtonProps {
  /** 当前生效的分（算出来的） */
  value: number
  /** 手动写的分；undefined = 自动 */
  manual?: number
  onManual: (score: number | undefined) => void
  title?: string
}

export function ScoreButton({ value, manual, onManual, title }: ScoreButtonProps): React.JSX.Element {
  const [open, setOpen] = useState(false)

  return (
    <span className="score-control">
      <button
        type="button"
        className={`score-button${manual !== undefined ? ' is-manual' : ''}`}
        title={title ?? '点开可以手动设分'}
        onClick={() => setOpen((current) => !current)}
      >
        {value} 分
        <span className="caret">▾</span>
      </button>
      {open ? (
        <>
          <div className="score-popover-overlay" onClick={() => setOpen(false)} />
          <div className="score-popover">
            <label className="field">
              <span>手动分</span>
              <NumberField
                value={manual}
                min={0}
                allowEmpty
                placeholder={String(value)}
                onChange={(next) => onManual(next)}
              />
            </label>
            <button
              type="button"
              className="ghost"
              disabled={manual === undefined}
              onClick={() => {
                onManual(undefined)
                setOpen(false)
              }}
            >
              恢复自动
            </button>
          </div>
        </>
      ) : null}
    </span>
  )
}
