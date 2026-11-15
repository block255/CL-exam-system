/**
 * 三个 Electron 壳共用的**边缘**能力。
 *
 * 这里只装"跟业务判定无关"的东西：单实例、窗口、日志、路径、配置、安全基线。
 *
 * **故意不装的**（各壳自己写）：
 * - 子进程生命周期（探活地址、就绪判据、优雅停止的通道、崩溃后要不要重启，三份全不同）
 * - 关窗确认流程（确认条件各不相同：控制台看有几个程序在跑，客户端看引擎，管理端看场次状态）
 *
 * 抽早了这两个必然变成"一堆回调参数"，比各写一遍更难读——而它们恰好是唯一
 * 在真机上验过的路径，不值得拿能跑的东西去换整洁。
 */
export { focusWindow, takeSingleInstance, type SingleInstanceOptions } from './single-instance.ts'
export { createLogger, type Logger, type LoggerOptions } from './logging.ts'
export { ensureDir, logDirOf, resolveHomeDir, type HomeDirOptions } from './paths.ts'
export { configPath, isDev, readConfig } from './config.ts'
export {
  applyWindowState,
  DEFAULT_WINDOW_STATE,
  loadWindowState,
  saveWindowState,
  secureWebPreferences,
  type WindowState,
} from './window.ts'
