/** 终端视图：输出流 + 输入行（自定义运行的唯一出口） */
import { useEffect, useRef, useState } from 'react'
import type { ExitInfo } from '@hust-exam/shared'
import type { RunPhase, TerminalLine } from '../engine/useRun'

export interface TerminalViewProps {
  lines: TerminalLine[]
  phase: RunPhase
  exitInfo: ExitInfo | null
  onStdin: (text: string) => void
  onEof: () => void
  onStop: () => void
}

export default function TerminalView({ lines, phase, exitInfo, onStdin, onEof, onStop }: TerminalViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [draft, setDraft] = useState('')
  const [history, setHistory] = useState<string[]>([])
  const [historyIndex, setHistoryIndex] = useState(-1)

  // 贴着底部时才自动跟随；用户往回翻就别抢他的滚动位置
  useEffect(() => {
    const host = scrollRef.current
    if (!host) return
    const nearBottom = host.scrollHeight - host.scrollTop - host.clientHeight < 48
    if (nearBottom) host.scrollTop = host.scrollHeight
  }, [lines])

  const running = phase === 'running'

  const submit = () => {
    const text = draft
    if (text === '') return
    onStdin(text)
    setHistory((prev) => [...prev, text])
    setHistoryIndex(-1)
    setDraft('')
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      submit()
      return
    }
    if (e.key === 'ArrowUp') {
      if (history.length === 0) return
      e.preventDefault()
      const next = historyIndex < 0 ? history.length - 1 : Math.max(0, historyIndex - 1)
      setHistoryIndex(next)
      setDraft(history[next] ?? '')
      return
    }
    if (e.key === 'ArrowDown') {
      if (historyIndex < 0) return
      e.preventDefault()
      const next = historyIndex + 1
      if (next >= history.length) {
        setHistoryIndex(-1)
        setDraft('')
      } else {
        setHistoryIndex(next)
        setDraft(history[next] ?? '')
      }
    }
  }

  return (
    <div className="wb-term">
      <div className="wb-term-scroll" ref={scrollRef}>
        {lines.length === 0 && (
          <div className="wb-term-empty">
            按 <kbd>Ctrl+Alt+N</kbd> 或点「运行测试（自定义）」开始；程序运行时可在这里输入 stdin。
          </div>
        )}
        {lines.map((line) => (
          <span key={line.id} className={`wb-term-${line.kind}`}>
            {line.text}
          </span>
        ))}
      </div>

      <div className="wb-term-input">
        <span className="wb-term-prompt">&gt;</span>
        <input
          className="wb-term-field"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          disabled={!running}
          spellCheck={false}
          placeholder={running ? '输入一行后回车送到程序 stdin' : '程序未运行（按 Ctrl+Alt+N 开始）'}
        />
        <button type="button" className="wb-ghost" onClick={onEof} disabled={!running} title="关闭 stdin，让程序读到文件结束">
          发送 EOF
        </button>
        <button type="button" className="wb-ghost wb-danger" onClick={onStop} disabled={phase === 'idle'}>
          停止
        </button>
        {exitInfo !== null && phase === 'idle' && <span className="wb-term-status">{exitInfo.label}</span>}
      </div>
    </div>
  )
}
