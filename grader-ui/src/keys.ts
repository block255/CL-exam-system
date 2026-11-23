/**
 * 键盘快捷键的路由（纯函数，不碰 DOM）。
 *
 * 规格：`notes/design/判题器/界面规格.md` §5.1。判题器没有可写的代码编辑器，
 * 所以只接管下表这几个键，其余一律留给系统 / 浏览器 / Monaco 默认。
 */

export type ShortcutAction =
  | 'save'
  | 'prev-student'
  | 'next-student'
  | 'search'
  | 'close-dialog'
  | 'confirm-dialog'
  | 'none'

export interface ShortcutContext {
  screen: 'home' | 'grade'
  /** 有弹窗（改分 / 导出 / 还差 N 项 …） */
  dialogOpen: boolean
  /** 有重跑面板 */
  rerunOpen: boolean
  /** 焦点在 Monaco 里 */
  inMonaco: boolean
  ctrlKey: boolean
  key: string
}

export function resolveShortcut(context: ShortcutContext): ShortcutAction {
  const key = context.key

  if (context.ctrlKey && (key === 's' || key === 'S')) {
    return context.screen === 'grade' ? 'save' : 'none'
  }

  if (context.ctrlKey && (key === 'f' || key === 'F')) {
    // Monaco 里是它自己的查找；弹窗打开时别把焦点抢到背后的搜索框
    if (context.inMonaco || context.dialogOpen || context.rerunOpen) return 'none'
    return context.screen === 'grade' ? 'search' : 'none'
  }

  if (key === 'Escape') {
    if (context.dialogOpen || context.rerunOpen) return 'close-dialog'
    // 没弹窗时交给 Monaco / 浏览器（关查找框、退出多光标…）
    return 'none'
  }

  if (key === 'Enter') {
    // 弹窗里的 Enter 一律由我们点主按钮并 preventDefault：
    // 否则焦点若还在背景那个按钮上，原生激活会把弹窗关了又开。
    if (!context.dialogOpen || context.inMonaco) return 'none'
    return 'confirm-dialog'
  }

  if (key === 'ArrowUp' || key === 'ArrowDown') {
    if (context.screen !== 'grade' || context.inMonaco || context.dialogOpen || context.rerunOpen) return 'none'
    return key === 'ArrowUp' ? 'prev-student' : 'next-student'
  }

  return 'none'
}
