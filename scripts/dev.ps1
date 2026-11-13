# ⚠️ 本文件必须以 UTF-8 BOM 保存
# 开发入口：scripts\dev.cmd 或 powershell -File scripts\dev.ps1 -Target web
param(
  [ValidateSet('web', 'engine', 'desktop', 'install')]
  [string]$Target = 'web'
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')

# 说明：pnpm 的 store 默认落在工作区根（D:\Flutter_APP_Develop\.pnpm-store），
# 因为项目在 D 盘而 LOCALAPPDATA 在 C 盘，pnpm 只在同盘建 store。这个行为可以接受
# （store 在工作区内，沙箱可写），不再用 --store-dir 强行改路径 —— 那条命令只对
# 显式带 flag 的调用生效，隐式安装会用到另一份 store，反而产生两份缓存。
#
# 子命令一律走**根脚本**（pnpm run dev:xxx），而不是直接 --filter 包：
# 因为 dev:engine 需要先构建 packages\shared 与 packages\runner-core（引擎用 Node
# 原生 TS 跑不了 node_modules 里的 .ts），根脚本已经把这一步串好。
switch ($Target) {
  # 常规环境：直接装（electron 的 postinstall 会走 .npmrc 里的 electron_mirror 下载运行体）。
  # 受限/断网环境：先 `pnpm install --ignore-scripts`，再跑 scripts\fix_electron.ps1。
  'install' { $env:CI = 'true'; & pnpm.cmd install }
  'web'     { & pnpm.cmd run dev:web }
  'engine'  { & pnpm.cmd run dev:engine }
  'desktop' { & pnpm.cmd run dev:desktop }
}
