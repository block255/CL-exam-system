/**
 * 数字输入：本地文本态，允许清空。
 *
 * 受控 `type=number` 直接绑数字时，删到空会被 `Number('') === 0` 吞掉再夹回下限，
 * 于是"0 删不掉、空数改不动"（2026-11-22 手测发现，三处都是这个病）。
 * 这里改成本地文本：空就是空，失焦才归一化；数字合法就立刻上报。
 */
import { useEffect, useRef, useState } from 'react'

export interface NumberFieldProps {
  value: number | undefined
  onChange: (next: number | undefined) => void
  min?: number
  max?: number
  /** 允许清空 = 未设置（onChange 收到 undefined）；否则失焦时回到原值 */
  allowEmpty?: boolean
  placeholder?: string
  className?: string
  title?: string
}

function clamp(value: number, min: number | undefined, max: number | undefined): number {
  let out = Math.round(value)
  if (min !== undefined) out = Math.max(min, out)
  if (max !== undefined) out = Math.min(max, out)
  return out
}

export function NumberField({
  value,
  onChange,
  min,
  max,
  allowEmpty = false,
  placeholder,
  className,
  title,
}: NumberFieldProps): React.JSX.Element {
  const [text, setText] = useState(value === undefined ? '' : String(value))
  const focused = useRef(false)

  // 外部改了值（或换了题目）而输入框没在编辑：跟着更新
  useEffect(() => {
    if (focused.current) return
    setText(value === undefined ? '' : String(value))
  }, [value])

  const commit = (raw: string): void => {
    const trimmed = raw.trim()
    if (trimmed === '') {
      if (allowEmpty) onChange(undefined)
      return
    }
    if (!/^\d+$/.test(trimmed)) return
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed)) return
    // 输入过程中不夹下限（否则删成 1 位就跳），只挡上限
    const next = max !== undefined ? Math.min(max, parsed) : parsed
    if (next !== value) onChange(next)
  }

  return (
    <input
      type="text"
      inputMode="numeric"
      className={className}
      value={text}
      placeholder={placeholder}
      title={title}
      onFocus={() => {
        focused.current = true
      }}
      onChange={(event) => {
        setText(event.target.value)
        commit(event.target.value)
      }}
      onBlur={() => {
        focused.current = false
        const trimmed = text.trim()
        if (trimmed === '') {
          if (allowEmpty) {
            setText('')
            return
          }
          setText(value === undefined ? '' : String(value))
          return
        }
        const normalized = clamp(Number(trimmed), min, max)
        onChange(normalized)
        setText(String(normalized))
      }}
    />
  )
}
