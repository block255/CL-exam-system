/**
 * 屏 A · 场次页（`idle` / `ready`）。
 *
 * `idle` 时**服务还没起**：这一屏读的是壳主进程给的快照（选卷/名单/看自检），
 * 按了「准备开始考试」、探活通过之后，同一个页面改看 `/admin/*` 的数据。
 */
import { useEffect, useMemo, useState } from 'react'
import type { ActionResult, Bridge, RosterRole, RosterView, Snapshot } from './bridge'
import { clockOf, toLocalInput } from './format'

const ROLE_TEXT: Record<RosterRole, string> = {
  ignore: '忽略',
  studentId: '学号',
  name: '姓名',
  password: '密码',
}

export interface SessionProps {
  snap: Snapshot
  busy: boolean
  api: Bridge
  act: <T>(run: () => Promise<ActionResult<T>>) => Promise<T | null>
  ask: (text: string, ok: () => void) => void
  setSnap: (snap: Snapshot) => void
  refresh: () => Promise<void>
}

export default function SessionPage(props: SessionProps): React.ReactElement {
  const { snap, busy, api, act, ask, setSnap, refresh } = props
  const [expanded, setExpanded] = useState(false)
  const [startAt, setStartAt] = useState('')
  const [minutes, setMinutes] = useState('20')

  // 时间输入框不能空着：有 run.json 就对齐它；没有就给「现在 + 10 分钟」，
  // 时长取**卷里的默认时长**（`paper.durationMin`，出卷时定的），卷还没选才退回 20。
  useEffect(() => {
    if (startAt !== '') return
    const run = snap.run
    if (run !== null) {
      setStartAt(toLocalInput(run.startAt))
      const diff = Math.round((Date.parse(run.endAt) - Date.parse(run.startAt)) / 60_000)
      if (Number.isFinite(diff) && diff > 0) setMinutes(String(diff))
      return
    }
    if (snap.paper !== null) setMinutes(String(snap.paper.durationMin))
    const start = new Date(Date.now() + 10 * 60_000)
    start.setSeconds(0, 0)
    setStartAt(toLocalInput(start.toISOString()))
  }, [snap.run, snap.paper, startAt])

  const roster = snap.roster
  const ledger = snap.ledger
  const status = snap.run?.status ?? (snap.server.up ? 'ready' : 'idle')
  const frozen = status !== 'idle'

  return (
    <>
      <section className="row">
        <span className="label">场次</span>
        <span className="value mono">{snap.paper?.examId ?? snap.run?.examId ?? '—'}</span>
        {snap.dataRoot === null && <span className="hintInline">新场次：按「准备开始考试」后自动建目录</span>}
        <span className="spacer" />
        <button
          type="button"
          className="ghost"
          disabled={busy}
          title="只有要接着用一场已经存在的考试（比如昨天考完那一场）时才需要"
          onClick={() =>
            void act(async () => {
              const result = await api.pickDataRoot()
              if (result.ok) setSnap(result.data)
              return result
            })
          }
        >
          接上一个已有场次…
        </button>
      </section>

      {snap.dataRoot !== null && (
        <section className="row">
          <span className="label">数据目录</span>
          <span className="value mono small grow">{snap.dataRoot}</span>
          <button
            type="button"
            className="ghost"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const result = await api.pickDataRoot()
                if (result.ok) setSnap(result.data)
                return result
              })
            }
          >
            换一个…
          </button>
        </section>
      )}

      <section className="row">
        <span className="label">试卷</span>
        <button
          type="button"
          className="btn"
          disabled={busy || frozen}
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
        <span className="value mono small">{snap.paper?.fileName ?? '尚未选择'}</span>
      </section>

      {snap.paper !== null && (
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
          disabled={busy || frozen}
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
          disabled={frozen || busy}
          onChange={(e) => setStartAt(e.target.value)}
        />
        <span className="small">时长</span>
        <input
          type="number"
          min="1"
          max="600"
          className="narrow"
          value={minutes}
          disabled={frozen || busy}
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
        {snap.server.up && (
          <span className="serverNote">
            服务在跑{snap.server.owned ? '（本面板拉起）' : '（不是本面板拉起的）'}
          </span>
        )}
        {snap.server.up && !snap.server.adminOk && (
          <span className="serverWarn">
            8080 上有个服务在跑，但管理口令对不上 —— 多半是开发控制台起的。先去控制台停掉它再发布。
          </span>
        )}
        {snap.server.up && snap.server.adminOk && snap.server.remoteDataRoot !== snap.dataRoot && (
          <span className="serverWarn">
            8080 上那个服务用的是另一个数据根（{snap.server.remoteDataRoot ?? '未知'}），不是本面板这个。
            要接上它就「选目录」选同一个目录。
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
                  return result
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
                ask('现在就把开考时刻改成此刻，已登录的学生会立即翻页；结束时刻不变。', () => {
                  void act(async () => {
                    const result = await api.admin('/admin/start')
                    await refresh()
                    return result.ok
                      ? { ok: true as const, data: { done: true } }
                      : { ok: false as const, error: result.error ?? '失败' }
                  })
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
                return result
              })
            }
          >
            {busy ? '正在启动服务…' : '准备开始考试'}
          </button>
        )}
      </section>

      {ledger !== null && !ledger.empty && (
        <section className="row warnbar">
          这个数据目录里已经有上一场的账本（{ledger.receipts} 个回执、{ledger.batches} 个批次包）。 换个空目录，或
          <button
            type="button"
            className="linkBtn"
            disabled={busy}
            onClick={() =>
              ask('清空并重建会删掉这个目录里本程序产生的全部文件（含提交与批次包）。这一步不可撤销。', () => {
                void act(async () => {
                  const result = await api.resetDataRoot()
                  await refresh()
                  return result
                })
              })
            }
          >
            清空并重建
          </button>
          。
        </section>
      )}

      {status === 'ended' && <section className="row note">这一场已结束，看「收卷」那一屏。</section>}
    </>
  )
}

function endOf(startAt: string, minutes: string): string {
  const start = Date.parse(startAt)
  const min = Number(minutes)
  if (Number.isNaN(start) || !Number.isFinite(min) || min <= 0) return ''
  return new Date(start + min * 60_000).toISOString()
}

function readyToPrepare(snap: Snapshot, startAt: string, minutes: string): boolean {
  if (snap.dataRoot === null || snap.paper === null || snap.roster === null) return false
  if (snap.roster.errors.length > 0) return false
  if (snap.ledger !== null && !snap.ledger.empty) return false
  if (startAt === '' || endOf(startAt, minutes) === '') return false
  return true
}

function Checks({ snap }: { snap: Snapshot }): React.ReactElement {
  const items = useMemo(() => {
    const list = [
      { ok: snap.paper !== null, text: '试卷' },
      { ok: snap.roster !== null && snap.roster.errors.length === 0, text: '名单' },
    ]
    // 「账本为空」只有沿用已有目录时才有意义：新场次的目录是刚建的，一定是空的
    if (snap.dataRoot !== null) list.push({ ok: snap.ledger !== null && snap.ledger.empty, text: '账本为空' })
    return list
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
        <div className="hint muted small">
          只显示前 {preview.length} 行，共 {roster.rows.length} 行
        </div>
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
