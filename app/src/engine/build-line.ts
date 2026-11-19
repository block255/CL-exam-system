/**
 * 编译失败时终端里那一行说什么 —— **`diagnostics` 两档的唯一切换点**。
 *
 * 抽成纯函数是为了能测：这条消息是"编译细节"开关唯一会漏到终端里的东西
 * （原文与标记分别走「编译问题」页签和 markers，另外两处各自有判断）。
 *
 * 规格见 `notes/design/客户端/功能与策略.md` §6.2。
 */

export type DiagnosticsMode = 'all' | 'none'

/**
 * @param mode    `all` = 原文 + 标记 + 条数；`none` = 只告成败，连条数都不给
 * @param problems 编译器报了几个问题（`all` 才用得上）
 */
export function buildFailLine(mode: DiagnosticsMode, problems: number): string {
  return mode === 'none' ? '✗ 编译失败（详情按策略隐藏）\n' : `✗ 编译失败 · ${problems} 个编译问题\n`
}
