/**
 * 应用内的确认 / 输入对话框。
 *
 * 不用 `window.confirm`：Electron 里那个框是白色系统样式（标题还是进程名），
 * 跟整页深色放一起很突兀（2026-11-22 用户手测提出）。
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'

export interface ConfirmOptions {
  title: string
  message?: string
  confirmText?: string
  cancelText?: string
  danger?: boolean
}

export interface PromptOptions {
  title: string
  message?: string
  defaultValue?: string
  confirmText?: string
}

interface DialogApi {
  confirm(options: ConfirmOptions): Promise<boolean>
  prompt(options: PromptOptions): Promise<string | null>
}

const DialogContext = createContext<DialogApi | null>(null)

export function useDialogs(): DialogApi {
  const api = useContext(DialogContext)
  if (api === null) throw new Error('useDialogs 必须在 DialogProvider 里使用')
  return api
}

type Request =
  | { kind: 'confirm'; options: ConfirmOptions; resolve: (value: boolean) => void }
  | { kind: 'prompt'; options: PromptOptions; resolve: (value: string | null) => void }

export function DialogProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [request, setRequest] = useState<Request | null>(null)

  const confirm = useCallback(
    (options: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        setRequest({ kind: 'confirm', options, resolve })
      }),
    [],
  )

  const prompt = useCallback(
    (options: PromptOptions) =>
      new Promise<string | null>((resolve) => {
        setRequest({ kind: 'prompt', options, resolve })
      }),
    [],
  )

  const close = (value: boolean): void => {
    if (request === null) return
    if (request.kind === 'confirm') request.resolve(value)
    else request.resolve(null)
    setRequest(null)
  }

  return (
    <DialogContext.Provider value={{ confirm, prompt }}>
      {children}
      {request !== null ? (
        <DialogLayer
          request={request}
          onCancel={() => close(false)}
          onConfirm={(text) => {
            if (request.kind === 'confirm') request.resolve(true)
            else request.resolve(text ?? null)
            setRequest(null)
          }}
        />
      ) : null}
    </DialogContext.Provider>
  )
}

function DialogLayer({
  request,
  onCancel,
  onConfirm,
}: {
  request: Request
  onCancel: () => void
  onConfirm: (text: string | null) => void
}): React.JSX.Element {
  const [text, setText] = useState(request.kind === 'prompt' ? (request.options.defaultValue ?? '') : '')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (request.kind === 'prompt') inputRef.current?.focus()
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCancel()
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        onConfirm(request.kind === 'prompt' ? text : null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [request, text, onCancel, onConfirm])

  const options = request.options
  const confirmText = options.confirmText ?? '确定'
  const cancelText = request.kind === 'confirm' ? (request.options.cancelText ?? '取消') : '取消'

  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <div className="modal dialog" onMouseDown={(event) => event.stopPropagation()}>
        <h2>{options.title}</h2>
        {options.message !== undefined && options.message !== '' ? <p className="muted">{options.message}</p> : null}
        {request.kind === 'prompt' ? (
          <input
            id="dialog-input"
            ref={inputRef}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => event.stopPropagation()}
          />
        ) : null}
        <div className="dialog-actions">
          <button type="button" onClick={onCancel}>
            {cancelText}
          </button>
          <button
            className={request.kind === 'confirm' && request.options.danger === true ? 'danger' : 'primary'}
            type="button"
            onClick={() => onConfirm(request.kind === 'prompt' ? text : null)}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  )
}
