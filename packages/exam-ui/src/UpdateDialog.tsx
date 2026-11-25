/**
 * 检查更新对话框 —— 四个程序共用。
 *
 * 规矩（`发布与更新.md` §3、`检查更新界面.md`）：
 *  - 点入口才联网；打开就先弹「检查中」，结果在**同一个对话框里**换状态；
 *  - 检查中可以取消；下载中只认「取消」按钮（点遮罩/按 Esc 不响应，免得误关丢进度）；
 *  - 不显示 sha256（校验在后台做，不通过才说）；不自动运行安装器。
 *
 * 这里只画界面与状态机；网络与文件都在主进程（`desktop-kit` 的 `update.ts` / `update-host.ts`）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { UpdateCheckReply, UpdateDownloadReply, UpdateProgress } from '@hust-exam/shared'

export interface UpdateBridge {
  check: () => Promise<UpdateCheckReply>
  download: () => Promise<UpdateDownloadReply>
  cancel: () => Promise<void>
  openDir: () => Promise<void>
  onProgress: (listener: (progress: UpdateProgress) => void) => () => void
}

type Phase = 'checking' | 'latest' | 'available' | 'error' | 'downloading' | 'done' | 'failed'

const S = {
  mask: {
    position: 'fixed',
    inset: 0,
    background: 'rgba(0,0,0,.45)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 50,
  },
  card: {
    width: 520,
    maxWidth: 'calc(100vw - 48px)',
    background: 'var(--bg-2, #252526)',
    color: 'var(--fg, #d4d4d4)',
    border: '1px solid var(--border, #3c3c3c)',
    borderRadius: 8,
    boxShadow: '0 12px 40px rgba(0,0,0,.45)',
    padding: '18px 20px 14px',
    fontSize: 13,
  },
  title: { margin: '0 0 12px', fontSize: 15, fontWeight: 600 },
  row: { display: 'flex', gap: 8, margin: '6px 0', alignItems: 'baseline' },
  label: { color: 'var(--fg-dim, #9d9d9d)', width: 64, flex: '0 0 64px' },
  mono: { fontFamily: 'Consolas, "Cascadia Mono", monospace', wordBreak: 'break-all' },
  bar: { height: 8, background: 'var(--bg-3, #2d2d30)', borderRadius: 4, overflow: 'hidden', margin: '10px 0 6px' },
  fill: { height: '100%', background: 'var(--accent, #0e639c)' },
  dim: { color: 'var(--fg-dim, #9d9d9d)' },
  foot: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 },
  btn: {
    padding: '6px 14px',
    borderRadius: 4,
    border: '1px solid var(--border, #3c3c3c)',
    background: 'var(--bg-3, #2d2d30)',
    color: 'inherit',
    cursor: 'pointer',
  },
  primary: { background: 'var(--accent, #0e639c)', borderColor: 'var(--accent, #0e639c)', color: '#fff' },
} as const

function messageOf(reason: Extract<UpdateCheckReply, { kind: 'error' }>['reason']): string {
  switch (reason) {
    case 'timeout':
      return '连接超时（5 秒）。考试不依赖这个，可以稍后再试。'
    case 'network':
      return '连不上更新服务器。检查一下这台机器能不能上网，稍后再试。'
    case 'bad-json':
    case 'bad-manifest':
    case 'wrong-product':
      return '更新清单读不出来（发布那边的问题）。可以稍后再试。'
  }
}

function downloadMessage(reason: Extract<UpdateDownloadReply, { ok: false }>['reason']): string {
  switch (reason) {
    case 'sha-mismatch':
      return '文件校验不通过（可能是网络丢包）。已删除这次下载的文件。'
    case 'network':
      return '下载中断了。检查网络后再试一次。'
    case 'write':
      return '写不进下载目录。看看磁盘是不是满了，或者程序目录有没有写权限。'
    case 'cancelled':
      return '已取消。'
  }
}

export function UpdateDialog({ bridge, onClose }: { bridge: UpdateBridge; onClose: () => void }): React.JSX.Element {
  const [phase, setPhase] = useState<Phase>('checking')
  const [check, setCheck] = useState<UpdateCheckReply | null>(null)
  const [progress, setProgress] = useState<UpdateProgress>({ done: 0, total: 0 })
  const [path, setPath] = useState('')
  const [reason, setReason] = useState('')
  const alive = useRef(true)

  const runCheck = useCallback(async (): Promise<void> => {
    setPhase('checking')
    setCheck(null)
    const got = await bridge.check()
    if (!alive.current) return
    setCheck(got)
    setPhase(got.kind === 'error' ? 'error' : got.kind)
    if (got.kind === 'error') setReason(messageOf(got.reason))
  }, [bridge])

  useEffect(() => {
    alive.current = true
    void runCheck()
    return () => {
      alive.current = false
    }
  }, [runCheck])

  useEffect(() => bridge.onProgress((next) => setProgress(next)), [bridge])

  const startDownload = useCallback(async (): Promise<void> => {
    setPhase('downloading')
    setProgress({ done: 0, total: 0 })
    const got = await bridge.download()
    if (!alive.current) return
    if (got.ok) {
      setPath(got.path)
      setPhase('done')
    } else if (got.reason === 'cancelled') {
      onClose()
    } else {
      setReason(downloadMessage(got.reason))
      setPhase('failed')
    }
  }, [bridge, onClose])

  const cancelDownload = useCallback(async (): Promise<void> => {
    await bridge.cancel()
    onClose()
  }, [bridge, onClose])

  const maskClick = (): void => {
    // 下载中只认「取消」按钮：误点遮罩不该丢进度
    if (phase !== 'downloading') onClose()
  }

  const percent = progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0
  const mb = (bytes: number): string => (bytes / 1024 / 1024).toFixed(1)
  // 下载目录只有一个（<安装目录>\updates\），所以四个结果态共用同一个入口
  const openDirBtn = (
    <button type="button" style={S.btn} onClick={() => void bridge.openDir()}>
      打开下载目录
    </button>
  )

  return (
    <div style={S.mask} onMouseDown={maskClick}>
      <div style={S.card} onMouseDown={(event) => event.stopPropagation()}>
        {phase === 'checking' && (
          <>
            <h2 style={S.title}>检查更新</h2>
            <p style={S.dim}>正在连接更新服务器…</p>
            <div style={S.foot}>
              <button type="button" style={S.btn} onClick={onClose}>
                取消
              </button>
            </div>
          </>
        )}

        {phase === 'latest' && check?.kind === 'latest' && (
          <>
            <h2 style={S.title}>检查更新</h2>
            <p>当前 {check.current} 已是最新版本。</p>
            <div style={S.foot}>{openDirBtn}
              <button type="button" style={S.btn} onClick={onClose}>
                关闭
              </button>
            </div>
          </>
        )}

        {phase === 'available' && check?.kind === 'available' && (
          <>
            <h2 style={S.title}>检查更新</h2>
            <p style={{ margin: '0 0 10px' }}>
              当前 {check.current} ，最新 <strong>{check.version}</strong>
            </p>
            {check.notes !== undefined && check.notes !== '' && (
              <div style={{ ...S.row, alignItems: 'flex-start' }}>
                <span style={S.label}>更新说明</span>
                <span style={{ whiteSpace: 'pre-wrap' }}>{check.notes}</span>
              </div>
            )}
            <div style={S.row}>
              <span style={S.label}>安装包</span>
              <span style={S.mono}>{check.file}</span>
            </div>
            <p style={{ ...S.dim, margin: '10px 0 0' }}>下载到 &lt;安装目录&gt;\updates\</p>
            <div style={S.foot}>{openDirBtn}
              <button type="button" style={S.btn} onClick={onClose}>
                稍后
              </button>
              <button type="button" style={{ ...S.btn, ...S.primary }} onClick={() => void startDownload()}>
                下载
              </button>
            </div>
          </>
        )}

        {phase === 'downloading' && (
          <>
            <h2 style={S.title}>正在下载</h2>
            <p style={{ margin: 0 }}>
              {percent}%{progress.total > 0 ? ` · ${mb(progress.done)} / ${mb(progress.total)} MB` : ''}
            </p>
            <div style={S.bar}>
              <div style={{ ...S.fill, width: `${percent}%` }} />
            </div>
            <div style={S.foot}>{openDirBtn}
              <button type="button" style={S.btn} onClick={() => void cancelDownload()}>
                取消
              </button>
            </div>
          </>
        )}

        {phase === 'done' && (
          <>
            <h2 style={S.title}>下载完成</h2>
            <p style={{ ...S.mono, margin: '0 0 10px' }}>{path}</p>
            <p style={{ margin: 0 }}>双击它按向导安装；安装器会先关闭本程序（先优雅退出，3 秒不退就强制结束）。</p>
            <p style={{ ...S.dim, margin: '6px 0 0' }}>装好之后，这里的旧安装包会在下次启动时清掉。</p>
            <div style={S.foot}>{openDirBtn}
              <button type="button" style={{ ...S.btn, ...S.primary }} onClick={onClose}>
                关闭
              </button>
            </div>
          </>
        )}

        {(phase === 'error' || phase === 'failed') && (
          <>
            <h2 style={S.title}>{phase === 'error' ? '检查更新失败' : '下载失败'}</h2>
            <p>{reason}</p>
            <div style={S.foot}>{openDirBtn}
              <button
                type="button"
                style={S.btn}
                onClick={() => {
                  if (phase === 'error') void runCheck()
                  else void startDownload()
                }}
              >
                重试
              </button>
              <button type="button" style={S.btn} onClick={onClose}>
                关闭
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
