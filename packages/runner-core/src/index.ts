/**
 * @hust-exam/runner-core —— 编译 / 运行 / 语言包 / 工作区。
 *
 * 三个程序共用同一份：
 *  - 客户端引擎：学生点「运行测试」
 *  - 判题器：跑隐藏用例
 *  - 试卷编辑器：跑参考解生成期望输出
 *
 * 共用是为了保证**行为一致**：同样的编译参数、同样的输出归一化、同样的限额。
 * 否则会出现"客户端显示通过、判题却不过"这类最伤信任的问题。
 *
 * 本包**不认识** WebSocket、HTTP、React——它只做"给它文件，把程序跑起来"。
 * 路径与工具链位置由宿主在启动时用 `configureRunnerCore()` 指定。
 */
export {
  BUILD_TIMEOUT_MS,
  DEFAULT_MEMORY_LIMIT_MB,
  DEFAULT_TIMEOUT_MS,
  MAX_OUTPUT_BYTES,
  MAX_TIMEOUT_MS,
  MEMORY_POLL_MS,
  RUNNER_CORE_ROOT,
  configureRunnerCore,
  options,
  type RunnerCoreOptions,
  type RunnerCoreOverrides,
} from './config.ts'

export {
  allPacks,
  availableIds,
  envWithToolchain,
  expandArgs,
  getPack,
  loadBuiltinPacks,
  probePack,
  resolveLsp,
  toolchainDir,
  type ExpandContext,
  type LanguagePack,
  type LspSpec,
  type PreludeSpec,
} from './languages.ts'

export {
  cleanBuild,
  clearSession,
  materializeWorkspace,
  pathsOf,
  clearBuildOf,
  pruneReceipts,
  readProgress,
  readSnapshot,
  safeRelPath,
  savePaperCache,
  saveProgress,
  saveReceipt,
  scanSessions,
  sessionDirOf,
  writeSnapshot,
  type QuestionPaths,
} from './workspace.ts'

export {
  compileQuestion,
  hostFailureFrom,
  parseDiagnostics,
  resolveCompileSet,
  type BuildResult,
  type CompileSetInput,
} from './build.ts'

export {
  startProcess,
  type Runner,
  type RunnerHooks,
  type RunResult,
  type SandboxSpec,
  type StopReason,
} from './runner.ts'

export {
  ensureWorkspaceGranted,
  initSandbox,
  probeContainerTemp,
  sandboxSpec,
  sandboxState,
  type InitSandboxOptions,
  type SandboxState,
} from './sandbox.ts'
