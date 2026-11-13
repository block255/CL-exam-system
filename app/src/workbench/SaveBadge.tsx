/**
 * 存档状态徽标。
 *
 * 反映的是**真实的写盘结果**：保存成功才显示「✓ 已保存」，
 * 失败时显示「⚠ 未存档」并且**常驻不淡出**——学生要能看见，
 * 否则本机一断电这些改动就没了。
 *
 * 注意：存档失败**不拦交卷**（交卷包从内存构建）。见 客户端/本地存储.md §3。
 */
export type SaveState = 'idle' | 'saving' | 'saved' | 'failed'

export default function SaveBadge({ state }: { state: SaveState }) {
  if (state === 'failed') {
    return (
      <span className="wb-saved is-failed" title="作答没能写到磁盘：本机崩溃会丢失未存档的改动。交卷不受影响。">
        ⚠ 未存档
      </span>
    )
  }
  if (state === 'saving') {
    return <span className="wb-saved is-on">保存中…</span>
  }
  return <span className={`wb-saved${state === 'saved' ? ' is-on' : ''}`}>✓ 已保存</span>
}
