# scripts\ —— 构建与开发脚本

> **编码铁律**：`.ps1` 必须带 **UTF-8 BOM**（PowerShell 5.1 按 ANSI 读无 BOM 脚本 → 中文全乱 → 解析崩）；
> `.cmd` **不能**带 BOM（cmd 会把 BOM 当命令执行）。这条是工作区踩过多次的坑，新增脚本照抄本目录现状。

| 脚本 | 作用 |
|---|---|
| `env.ps1` | **点源**引入：把 npm 缓存/TEMP/electron 缓存重定向到 `_cache\`、设镜像。其它脚本第一行都 dot-source 它 |
| `dev.ps1` | 开发入口，`-Target web\|engine\|desktop\|install` |
| `dev.cmd` | 上面的双击/命令行包装（`dev.cmd web`） |
| `fetch_tools.ps1` | 从 `references\` 解压 clangd / pyright 到 `tools\`，并做可用性校验 |
| `fix_electron.ps1` | 用 `references\` 里的官方 zip 补 electron 运行体（`dist\` + `path.txt`），离线可用 |

## 常用

```powershell
# 装依赖
scripts\dev.cmd install

# 起前端开发服务器（5730）
scripts\dev.cmd web

# 起引擎（5731）
scripts\dev.cmd engine

# 起桌面端（先构建主进程，再加载 app\dist 或 HUST_EXAM_DEV_URL）
scripts\dev.cmd desktop

# 准备语言服务
powershell -ExecutionPolicy Bypass -File scripts\fetch_tools.ps1

# 补 electron 运行体（当 postinstall 没下载时）
powershell -ExecutionPolicy Bypass -File scripts\fix_electron.ps1
```

## 装依赖的两条路

| 场景 | 做法 |
|---|---|
| 常规（有网、能跑 postinstall） | `scripts\dev.cmd install`，electron 运行体由 postinstall 经 `electron_mirror` 下载 |
| 受限/断网（例如 DSH 沙箱里 spawn 被禁） | `pnpm install --ignore-scripts` → `scripts\fix_electron.ps1`（用 `references\` 里的 zip） |

> 沙箱实测：`pnpm install` 跑到 esbuild / electron 的 postinstall 时会 `spawn EPERM`
> （命名管道被禁），这不是依赖问题，是执行环境限制。

## 端口约定

| 端口 | 谁 | 说明 |
|---|---|---|
| 5730 | Vite 开发服务器 | 仅开发期 |
| 5731 | 引擎服务 | 开发与生产同一个号；浏览器直接访问它 |

## 缓存都放哪

| 内容 | 位置 | 谁设置的 |
|---|---|---|
| npm 包缓存 | `_cache\npm` | `env.ps1` |
| 临时目录 | `_cache\tmp` | `env.ps1` |
| electron 下载缓存 | `_cache\electron` | `env.ps1`（`electron_config_cache`） |
| pnpm store | `<工作区根>\.pnpm-store` | pnpm 自己决定：项目在 D 盘而 LOCALAPPDATA 在 C 盘，pnpm 只在同盘建 store。`--store-dir` 只对显式调用生效、会造出第二份缓存，**不要用** |

> 待补：`build_web.ps1` / `build_win.ps1`（打包批次再加，不要提前写空壳）。
