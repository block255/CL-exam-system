/**
 * 定义跳转的出口。
 *
 * 为什么不用 Monaco 自带的 Location 跳转：**独立编辑器没有"打开另一个文件"的服务**。
 * 返回一个指向 `util.h` 的 Location 时，那个文件还没有 model，Monaco 既不会建也不会切，
 * 结果是"点了没反应"（2026-11-19 实测）。
 *
 * 所以跳转交给工作台自己做：`EditorApi.goto()` 会建 model、切模型、定位、同步标签页。
 * provider 只负责把"跳到哪"告诉它，然后返回 null（别让 Monaco 再试一次）。
 */
type Navigator = (path: string, line: number, column: number) => void

let navigator: Navigator | null = null

/** 工作台挂载时注册，卸载时清掉 */
export function setLspNavigator(next: Navigator | null): void {
  navigator = next
}

/** 跳过去；没有注册（比如不在工作台里）就返回 false */
export function openDefinition(path: string, line: number, column: number): boolean {
  if (navigator === null) return false
  navigator(path, line, column)
  return true
}
