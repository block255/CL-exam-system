/**
 * 只读文本块：按**最长行**自动缩字号（12 px → 最低 10 px），放不下就滚动。
 *
 * 做法照 `editor-ui/src/CasePane.tsx` 的 `AutoTextarea`（canvas 量最长行 + ResizeObserver），
 * 只保留"看"的部分：不可编辑、不撑满高度，高度超过上限就纵向滚动。
 * 期望 / 实际用它，标签就不会跟内容抢第一行的宽度（界面规格 §3.4）。
 */
import { useLayoutEffect, useRef, useState, type JSX, type ReactNode } from 'react'

const BASE_FONT = 12
const MIN_FONT = 10
const FONT_STACK = '"Cascadia Code", Consolas, monospace'

export interface FitBlockProps {
  /** 用来量字号的那份纯文本（可能是色块分段拼出来的，所以单独给） */
  text: string
  className?: string
  children?: ReactNode
}

export function FitBlock({ text, className, children }: FitBlockProps): JSX.Element {
  const ref = useRef<HTMLPreElement | null>(null)
  const [fontSize, setFontSize] = useState(BASE_FONT)

  useLayoutEffect(() => {
    const element = ref.current
    if (element === null) return

    const fit = (): void => {
      const style = window.getComputedStyle(element)
      const paddingX = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight)
      const width = element.clientWidth - paddingX
      if (width <= 0) return
      const context = document.createElement('canvas').getContext('2d')
      if (context === null) return
      context.font = `${BASE_FONT}px ${FONT_STACK}`
      const lines = text === '' ? [''] : text.split('\n')
      let longest = 1
      for (const line of lines) longest = Math.max(longest, context.measureText(line).width)
      const scale = Math.min(1, width / longest)
      const next = Math.max(MIN_FONT, Math.round(BASE_FONT * scale * 10) / 10)
      setFontSize((current) => (current === next ? current : next))
    }

    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => observer.disconnect()
  }, [text])

  return (
    <pre ref={ref} className={className} style={{ fontSize }}>
      {children ?? text}
    </pre>
  )
}
