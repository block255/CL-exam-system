/**
 * 语言智能的接线：什么时候起、什么时候收、什么时候告诉服务端"文件变了"。
 *
 * 生命周期跟 **UI 事件**，不跟时间（规格 §6）：
 *  - 编辑器挂出一道代码题 → `lsp.start`（顺手把这一题的文件铺进镜像）
 *  - 切题 / 卸载 → `lsp.stop`
 *  - 换文件 → `lsp.focus`；打字 → 200 ms 合并后 `lsp.change`
 *
 * 失败一律安静：状态栏一行，不弹窗、不挡输入、不影响运行与调试。
 */
import { useEffect, useRef, useState } from 'react'
import type { LspStartResult } from '@hust-exam/shared'
import { Rpc } from '@hust-exam/shared'
import { engine } from '../engine/client'
import { applyLspDiagnostics, clearLspDiagnostics } from './markers'
import { setActiveLsp } from './registry'

export type LspStatus = 'off' | 'starting' | 'ready' | 'unavailable'

export interface LspInput {
  examId: string | null
  questionId: string | null
  /** 小问 id：模型 URI 里的那一段 */
  subId: string | null
  language: string | null
  /** 这一题的全部文件（path → content） */
  files: Record<string, string>
  /** 正在编辑的文件 */
  activePath: string | undefined
  /** 语言智能总开关（policy.hint）：关掉就连服务都不起 */
  enabled: boolean
}

export interface LspView {
  status: LspStatus
  /** 只在 unavailable 时有意义 */
  message: string | null
}

/** 打字合并窗口：比 clangd 的解析快，又不至于每敲一下发一条 */
const CHANGE_DEBOUNCE_MS = 200

export function useLsp(input: LspInput): LspView {
  const [view, setView] = useState<LspView>({ status: 'off', message: null })
  const [sessionId, setSessionId] = useState<string | null>(null)

  const sessionRef = useRef<string | null>(null)
  const filesRef = useRef(input.files)
  const activePathRef = useRef(input.activePath)
  /** 已经发给服务端的文本，避免 focus 之后紧跟着又重复发一遍 change */
  const sentRef = useRef(new Map<string, string>())
  filesRef.current = input.files
  activePathRef.current = input.activePath

  const { examId, questionId, subId, language, activePath } = input
  const activeContent = activePath === undefined ? undefined : input.files[activePath]

  // 起 / 收：只认"哪道题、哪门语言"，不看文件内容（不然每敲一下都重启）
  useEffect(() => {
    const stop = (): void => {
      const id = sessionRef.current
      sessionRef.current = null
      setActiveLsp(null)
      setSessionId(null)
      clearLspDiagnostics()
      sentRef.current.clear()
      if (id !== null) void engine.call(Rpc.lspStop, { sessionId: id }).catch(() => undefined)
    }

    if (!input.enabled || examId === null || questionId === null || subId === null || language === null) {
      setView({ status: 'off', message: null })
      return
    }

    let cancelled = false
    setView({ status: 'starting', message: null })
    void (async () => {
      try {
        const files = Object.entries(filesRef.current).map(([path, content]) => ({ path, content }))
        const result = await engine.call<LspStartResult>(Rpc.lspStart, {
          examId,
          questionId,
          language,
          files,
          activePath: activePathRef.current ?? files[0]?.path ?? '',
        })
        if (cancelled) {
          // 组件已经切走了：把刚起的那个收掉，别留孤儿进程
          if (result.sessionId !== '') void engine.call(Rpc.lspStop, { sessionId: result.sessionId }).catch(() => undefined)
          return
        }
        if (result.sessionId === '') {
          setView({ status: 'unavailable', message: result.unavailableReason ?? '语言智能不可用' })
          return
        }
        sessionRef.current = result.sessionId
        setSessionId(result.sessionId)
        setActiveLsp({ sessionId: result.sessionId, subId, paths: Object.keys(filesRef.current) })
        setView({ status: 'ready', message: null })
      } catch (err) {
        if (!cancelled) setView({ status: 'unavailable', message: (err as Error).message })
      }
    })()

    return () => {
      cancelled = true
      stop()
    }
  }, [examId, questionId, subId, language, input.enabled])

  // 换文件：didClose 上一个、didOpen 这个（内容一起带过去）
  useEffect(() => {
    if (sessionId === null || activePath === undefined) return
    const content = filesRef.current[activePath] ?? ''
    sentRef.current.set(activePath, content)
    void engine
      .call(Rpc.lspFocus, { sessionId, path: activePath, content })
      .catch(() => undefined)
  }, [sessionId, activePath])

  // 打字：200 ms 合并后发一次全文
  useEffect(() => {
    if (sessionId === null || activePath === undefined || activeContent === undefined) return
    if (sentRef.current.get(activePath) === activeContent) return
    const timer = window.setTimeout(() => {
      sentRef.current.set(activePath, activeContent)
      void engine.call(Rpc.lspChange, { sessionId, path: activePath, content: activeContent }).catch(() => undefined)
    }, CHANGE_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [sessionId, activePath, activeContent])

  // 订阅：诊断与"服务自己没了"
  useEffect(() => {
    const offDiagnostics = engine.onLspDiagnostics((push) => {
      if (push.sessionId !== sessionRef.current) return
      applyLspDiagnostics(push.path, push.diagnostics)
    })
    const offState = engine.onLspState((push) => {
      if (push.sessionId !== sessionRef.current) return
      if (push.state === 'failed') {
        sessionRef.current = null
        setSessionId(null)
        setActiveLsp(null)
        clearLspDiagnostics()
        sentRef.current.clear()
        setView({ status: 'unavailable', message: push.reason ?? '语言服务异常退出' })
      } else if (push.state === 'stopped') {
        setView({ status: 'off', message: null })
      }
    })
    return () => {
      offDiagnostics()
      offState()
    }
  }, [])

  return view
}
