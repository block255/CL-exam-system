/**
 * 管理端页面。
 *
 * 现在只有**场次页**（`idle` / `ready`）：选数据目录 / 选试卷 / 选名单（含解析结果）/ 设时间 /
 * 准备开始考试 / 撤销发布 / 强制开始。监考页（`running` / `ended`）下一批做。
 *
 * 状态全在壳里（主进程），这里只**渲染快照 + 发动作**——不做第二份真相。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { bridge, isShell, type Bridge, type RosterRole, type RosterView, type Snapshot } from './bridge'

/** 状态点四色（管理端界面 §1）：灰未就绪 / 蓝已发布 / 绿已开考 / 黄已结束 */
const STATUS: Record<string, { text: string; tone: string }> = {
  idle: { text: '未就绪', tone: 'idle' },
  ready: { text: '已发布', tone: 'ready' },
  running: { text: '已开考', tone: 'running' },
  ended: { text: '已结束', tone: 'ended' },
}

const ROLE_TEXT: Record<RosterRole, string> = {
  ignore: '忽略',
  studentId: '学号',
  name: '姓名',
  password: '密码',
}

function clockOf(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return '--:--'
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** `datetime-local` 要的 `YYYY-MM-DDTHH:mm` */
function toLocalInput(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return ''
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export default function App(): React.ReactElement {
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<{ kind: 'error' | 'info'; text: string } | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [startAt, setStartAt] = useState('')
  const [minutes, setMinutes] = useState('20')
  const [about, setAbout] = useState(false)
  /** 页内确认框。**绝不用 window.confirm**——壳里窗口不在前台时它会被吞掉（踩过）*/
  const [confirmAsk, setConfirmAsk] = useState<{ text: string; danger: boolean; ok: () => void } | null>(null)

  const refresh = useCallback(async () => {
    if (bridge === undefined) return
    const next = await api.refresh()
    setSnap(next)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // 时间输入框不能空着：有 run.json 就对齐它，没有就给「现在 + 10 分钟、20 分钟」
  useEffect(() => {
    if (startAt !== '') return
    const run = snap?.run
    if (run !== null && run !== undefined) {
      setStartAt(toLocalInput(run.startAt))
      const diff = Math.round((Date.parse(run.endAt) - Date.parse(run.startAt)) / 60_000)
      if (Number.isFinite(diff) && diff > 0) setMinutes(String(diff))
      return
    }
    const start = new Date(Date.now() + 10 * 60_000)
    start.setSeconds(0, 0)
    setStartAt(toLocalInput(start.toISOString()))
  }, [snap, startAt])

  const act = useCallback(async <T,>(run: () => Promise<{ ok: true; data: T } | { ok: false; error: string }>) => {
    setBusy(true)
    try {
      const result = await run()
      if (!result.ok) {
        setToast({ kind: 'error', text: result.error })
        return null
      }
      setToast(null)
      return result.data
    } finally {
      setBusy(false)
    }
  }, [])

  if (!isShell || bridge === undefined) {
    return (
      <div className="pg-center">
        <div className="card narrow">
          <h1 className="brand">HUST 考试系统 · 管理端</h1>
          <p className="hint">
            这个页面要在**管理端窗口**里打开。直接拿浏览器看是看不到的——管理接口的口令在窗口里，
            不对外。
          </p>
          <p className="hint muted">先跑一次打包脚本，或者用 scripts\console\dev-admin.cmd 起开发窗口。</p>
        </div>
      </div>
    )
  }

  // 过了上面那道门，bridge 一定在；收窄成局部常量，闭包里才不会丢类型
  const api = bridge as Bridge

  const status = snap?.run?.status ?? (snap?.server.up === true ? 'ready' : 'idle')
  const tone = STATUS[status] ?? STATUS['idle']!
  const roster = snap?.roster ?? null
  const ledger = snap?.ledger ?? null

  return (
    <div className="app">
      <header className="topbar">
        <span className="title">HUST 考试系统 · 管理端</span>
        <span className={`dot dot-${tone.tone}`}>●</span>
        <span className="statusText">{tone.text}</span>
        <span className="spacer" />
        <button type="button" className="ghost" onClick={() => setAbout(true)}>
          关于
        </button>
      </header>

      <main className="content">
        <section className="row">
          <span className="label">场次</span>
          <span className="value mono">{snap?.paper?.examId ?? snap?.run?.examId ?? '—'}</span>
          <span className="spacer" />
          <span className="label">数据根</span>
          <span className="value mono small grow">{snap?.dataRoot ?? '尚未选择'}</span>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const result = await api.pickDataRoot()
                if (result.ok) setSnap(result.data)
                return result
              })
            }
          >
            选择目录…
          </button>
        </section>

        <section className="row">
          <span className="label">试卷</span>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const result = await api.pickPaper()
                if (result.ok) await refresh()
                return result
              })
            }
          >
            选择文件…
          </button>
          <span className="value mono small">{snap?.paper?.fileName ?? '尚未选择'}</span>
        </section>

        {snap?.paper !== null && snap?.paper !== undefined && (
          <section className="row indent">
            <div className="paperCard">
              <div className="paperTitle">{snap.paper.title}</div>
              <div className="paperMeta">
                {snap.paper.sectionCount} 个部分 · {snap.paper.questionCount} 题 · 满分 {snap.paper.maxTotal}
              </div>
              <div className="paperMeta mono">sha256 {snap.paper.sha256.slice(0, 12)}…</div>
            </div>
          </section>
        )}

        <section className="row">
          <span className="label">名单</span>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const result = await api.pickRoster()
                if (result.ok) {
                  setExpanded(true)
                  await refresh()
                }
                return result
              })
            }
          >
            选择文件…
          </button>
          {roster === null ? (
            <span className="value small">尚未选择（.xlsx / .csv / .json）</span>
          ) : (
            <>
              <span className={`value small ${roster.errors.length > 0 ? 'bad' : 'ok'}`}>
                {roster.file} · {roster.students.length} 人
                {roster.errors.length > 0 ? ` · ${roster.errors.length} 个问题` : ' · 学号/姓名/密码 ✓'}
              </span>
              <button type="button" className="ghost" onClick={() => setExpanded((v) => !v)}>
                {expanded ? '收起解析结果 ▴' : '展开解析结果 ▾'}
              </button>
            </>
          )}
        </section>

        {expanded && roster !== null && (
          <RosterPanel
            roster={roster}
            busy={busy}
            onRoles={(roles) =>
              void act(async () => {
                const result = await api.setRoles(roles)
                if (result.ok) await refresh()
                return result
              })
            }
            onFillPassword={() =>
              void act(async () => {
                const result = await api.fillPasswordWithId()
                if (result.ok) await refresh()
                return result
              })
            }
            onConfirm={() =>
              void act(async () => {
                const result = await api.confirmRoster()
                if (result.ok) {
                  setSnap(result.data)
                  setExpanded(false)
                  setToast({ kind: 'info', text: '名单已写入数据根' })
                }
                return result
              })
            }
          />
        )}

        <section className="row">
          <span className="label">时间</span>
          <span className="small">开始</span>
          <input
            type="datetime-local"
            value={startAt}
            disabled={status !== 'idle' || busy}
            onChange={(e) => setStartAt(e.target.value)}
          />
          <span className="small">时长</span>
          <input
            type="number"
            min="1"
            max="600"
            className="narrow"
            value={minutes}
            disabled={status !== 'idle' || busy}
            onChange={(e) => setMinutes(e.target.value)}
          />
          <span className="small">分钟</span>
          <span className="spacer" />
          <span className="small muted">
            结束 {endOf(startAt, minutes) === '' ? '—' : clockOf(endOf(startAt, minutes))}
          </span>
        </section>

        <section className="row">
          <span className="label">自检</span>
          <Checks snap={snap} />
        </section>

        <section className="row actions">
          <span className="spacer" />
          {snap?.server.up === true && (
            <span className="serverNote">
              服务在跑{snap.server.owned ? '（本面板拉起）' : '（不是本面板拉起的，已接上）'}
            </span>
          )}
          {status === 'ready' && (
            <>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const result = await api.unpublish()
                    await refresh()
                    return result.ok ? { ok: true as const, data: result.data } : result
                  })
                }
              >
                撤销发布
              </button>
              <button
                type="button"
                className="btn danger"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const result = await api.admin('/admin/start')
                    await refresh()
                    return result.ok
                      ? { ok: true as const, data: { detail: '已强制开始' } }
                      : { ok: false as const, error: result.error ?? '失败' }
                  })
                }
              >
                强制开始考试
              </button>
            </>
          )}
          {status === 'idle' && (
            <button
              type="button"
              className="btn primary"
              disabled={busy || !readyToPrepare(snap, startAt, minutes)}
              onClick={() =>
                void act(async () => {
                  const end = endOf(startAt, minutes)
                  const result = await api.prepare(new Date(startAt).toISOString(), end)
                  if (result.ok) setSnap(result.data)
                  return result.ok ? { ok: true as const, data: result.data } : result
                })
              }
            >
              {busy ? '正在启动服务…' : '准备开始考试'}
            </button>
          )}
        </section>

        {ledger !== null && !ledger.empty && (
          <section className="row warnbar">
            这个数据目录里已经有上一场的账本（{ledger.receipts} 个回执、{ledger.batches} 个批次包）。
            换个空目录，或
            <button
              type="button"
              className="linkBtn"
              disabled={busy}
              onClick={() =>
                setConfirmAsk({
                  danger: true,
                  text: '清空并重建会删掉这个目录里本程序产生的全部文件（含提交与批次包）。这一步不可撤销。',
                  ok: () => {
                    void act(async () => {
                      const result = await api.resetDataRoot()
                      await refresh()
                      return result.ok ? { ok: true as const, data: result.data } : result
                    })
                  },
                })
              }
            >
              清空并重建
            </button>
            。
          </section>
        )}

        {status === 'running' && (
          <section className="row note">已开考。监考页（名单状态、公告、收卷）下一批做。</section>
        )}
        {status === 'ended' && <section className="row note">已结束。账本与批次包下一批做。</section>}
      </main>

      {toast !== null && <div className={`toast toast-${toast.kind}`}>{toast.text}</div>}

      {confirmAsk !== null && (
        <div className="modalMask" onClick={() => setConfirmAsk(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>清空并重建？</h2>
            <p className="hint">{confirmAsk.text}</p>
            <div className="modalFoot">
              <button type="button" className="btn" onClick={() => setConfirmAsk(null)}>
                取消
              </button>
              <button
                type="button" className={confirmAsk.danger ? 'btn danger' : 'btn primary'}
                onClick={() => {
                  const action = confirmAsk.ok
                  setConfirmAsk(null)
                  action()
                }}
              >
                清空并重建
              </button>
            </div>
          </div>
        </div>
      )}

      {about && (
        <div className="modalMask" onClick={() => setAbout(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>关于</h2>
            <dl className="facts">
              <dt>版本</dt>
              <dd>{snap?.version ?? '—'}</dd>
              <dt>服务端口</dt>
              <dd className="mono">8080（学生）/ 8081（管理，只本机）</dd>
              <dt>数据根</dt>
              <dd className="mono small">{snap?.dataRoot ?? '尚未选择'}</dd>
            </dl>
            <p className="hint muted">
              没有设置页：端口 / 上传上限 / 错峰这些都不是现场该改的，改了学生机地址要跟着改。
            </p>
            <div className="modalFoot">
              <button type="button" className="btn" onClick={() => setAbout(false)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function endOf(startAt: string, minutes: string): string {
  const start = Date.parse(startAt)
  const min = Number(minutes)
  if (Number.isNaN(start) || !Number.isFinite(min) || min <= 0) return ''
  return new Date(start + min * 60_000).toISOString()
}

function readyToPrepare(snap: Snapshot | null, startAt: string, minutes: string): boolean {
  if (snap === null) return false
  if (snap.dataRoot === null || snap.paper === null || snap.roster === null) return false
  if (snap.roster.errors.length > 0) return false
  if (snap.ledger !== null && !snap.ledger.empty) return false
  if (startAt === '' || endOf(startAt, minutes) === '') return false
  return true
}

function Checks({ snap }: { snap: Snapshot | null }): React.ReactElement {
  const items: { ok: boolean; text: string }[] = useMemo(() => {
    const out: { ok: boolean; text: string }[] = []
    out.push({ ok: snap?.dataRoot !== null && snap?.dataRoot !== undefined, text: '数据目录' })
    out.push({ ok: snap?.paper !== null && snap?.paper !== undefined, text: '试卷' })
    out.push({
      ok: snap?.roster !== null && snap?.roster !== undefined && (snap?.roster.errors.length ?? 1) === 0,
      text: '名单',
    })
    out.push({ ok: snap?.ledger !== null && snap?.ledger !== undefined ? snap.ledger.empty : false, text: '账本为空' })
    return out
  }, [snap])

  return (
    <span className="checks">
      {items.map((item) => (
        <span key={item.text} className={item.ok ? 'checkOk' : 'checkBad'}>
          {item.ok ? '✓' : '✗'} {item.text}
        </span>
      ))}
    </span>
  )
}

function RosterPanel({
  roster,
  busy,
  onRoles,
  onFillPassword,
  onConfirm,
}: {
  roster: RosterView
  busy: boolean
  onRoles: (roles: RosterRole[]) => void
  onFillPassword: () => void
  onConfirm: () => void
}): React.ReactElement {
  const missingPassword = !roster.roles.includes('password')
  const preview = roster.rows.slice(0, 60)
  const cols = roster.headers.length

  return (
    <section className="panel">
      <div className="panelHead">
        <span>
          {roster.format === 'xlsx' ? `工作表「${roster.sheet ?? '—'}」` : roster.format.toUpperCase()}
          {roster.encoding === 'gb18030' ? ' · GB18030' : ''}
          {' · '}
          {roster.headerRow >= 0 ? `第 ${roster.headerRow + 1} 行是表头` : '没识别到表头'}
          {' · '}
          {roster.rows.length} 行数据
        </span>
        <span className="spacer" />
        {missingPassword && (
          <button type="button" className="btn" disabled={busy} onClick={onFillPassword}>
            用学号作为密码
          </button>
        )}
        <button type="button" className="btn primary" disabled={busy || roster.errors.length > 0} onClick={onConfirm}>
          确定
        </button>
      </div>

      <div className="colRoles">
        {roster.headers.map((name, col) => (
          <label key={col} className="colRole">
            <span className="mono">{name}</span>
            <select
              value={roster.roles[col] ?? 'ignore'}
              disabled={busy}
              onChange={(e) => {
                const next: RosterRole[] = [...roster.roles]
                next[col] = e.target.value as RosterRole
                onRoles(next)
              }}
            >
              <option value="ignore">{ROLE_TEXT.ignore}</option>
              <option value="studentId">{ROLE_TEXT.studentId}</option>
              <option value="name">{ROLE_TEXT.name}</option>
              <option value="password">{ROLE_TEXT.password}</option>
            </select>
          </label>
        ))}
      </div>

      <div className="tableWrap">
        <table className="grid">
          <thead>
            <tr>
              {roster.headers.map((name, col) => (
                <th key={col}>{name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {preview.map((row, i) => (
              <tr key={i}>
                {Array.from({ length: cols }, (_, col) => (
                  <td key={col}>{row[col] ?? ''}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {roster.rows.length > preview.length && (
        <div className="hint muted small">只显示前 {preview.length} 行，共 {roster.rows.length} 行</div>
      )}

      {roster.errors.length > 0 && (
        <ul className="errList">
          {roster.errors.slice(0, 12).map((text, i) => (
            <li key={i}>{text}</li>
          ))}
          {roster.errors.length > 12 && <li>…还有 {roster.errors.length - 12} 条</li>}
        </ul>
      )}
      {roster.warnings.length > 0 && (
        <ul className="warnList">
          {roster.warnings.map((text, i) => (
            <li key={i}>{text}</li>
          ))}
        </ul>
      )}
    </section>
  )
}
