/**
 * 四个 Electron 壳共用的**边缘**能力。
 *
 * 这里只装"跟业务判定无关"的东西：单实例、窗口、日志、路径、配置、安全基线、**关菜单**。
 *
 * **故意不装的**（各壳自己写）：
 * - 子进程生命周期（探活地址、就绪判据、优雅停止的通道、崩溃后要不要重启，三份全不同）
 * - 关窗确认流程（确认条件各不相同：控制台看有几个程序在跑，客户端看引擎，管理端看场次状态）
 *
 * 抽早了这两个必然变成"一堆回调参数"，比各写一遍更难读——而它们恰好是唯一
 * 在真机上验过的路径，不值得拿能跑的东西去换整洁。
 *
 * ## 新壳（判题器 / 试卷编辑器）开工时至少做这四件事
 *
 * 1. `takeSingleInstance()` —— 双击两次只留一个窗口
 * 2. `removeAppMenu()` —— **不要菜单**（默认菜单里的 Reload / DevTools 是考场噪音）
 * 3. `secureWebPreferences()` —— 与其它三个壳同一套渲染进程安全基线
 * 4. `applyWindowState()` + `ready-to-show` 里 `restore()` —— 记住窗口位置、别继承最小化
 */
export { removeAppMenu } from './menu.ts'
export { enableUiaBridge } from './accessibility.ts'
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
export {
  cleanupDownloads,
  compareVersions,
  checkForUpdate,
  downloadInstaller,
  fetchManifest,
  installerFileName,
  parseVersion,
  pickUpdatesDir,
  readReady,
  clearReady,
  writeReady,
  updatesUrl,
  UPDATE_BASE,
  UPDATE_TIMEOUT_MS,
  type CheckError,
  type CheckResult,
  type DownloadResult,
  type ProductId,
  type ReadyInfo,
  type UpdateManifest,
} from './update.ts'
export { registerUpdateHost, UPDATE_CHANNELS, type UpdateCheckReply, type UpdateDownloadReply, type UpdateHost, type UpdateHostOptions } from './update-host.ts'