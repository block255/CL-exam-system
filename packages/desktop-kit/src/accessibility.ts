/**
 * 让 Chromium **强制**构建无障碍树 —— 外部工具（UIA）才读得到界面上的按钮。
 *
 * 只在 `app ready` 之后调 `app.setAccessibilitySupportEnabled(true)` **不够**：
 * 2026-11-19 实测，管理端窗口那样开了之后 UIA 仍然只看到窗口框（扫描 14 个节点、0 个按钮），
 * 于是自动化只剩"截图 + 按坐标点鼠标"一条路 —— 而坐标点击对 Electron 窗口在这台机器上
 * 完全不生效（键盘有效、原生对话框有效，点击四次不同参数都毫无反应）。
 * 结果是界面上的每一步都得人手动点。
 *
 * 加上这个 switch 之后，同一套工具就能用 UIA 的 `Invoke` **静默**按按钮：
 * 不抢前台、不需要鼠标。代价是渲染进程会多维护一棵无障碍树（很小）。
 *
 * **必须在 `app ready` 之前** append，所以三个壳要在 main 的顶层调用它，
 * 不能等到 `whenReady()` 里面（那里再 append 已经不生效了）。
 */
import { app } from 'electron'

/** 在 `app.whenReady()` 之前调用一次。重复调用无害。 */
export function enableUiaBridge(): void {
  app.commandLine.appendSwitch('force-renderer-accessibility')
}
