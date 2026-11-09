# scripts\ —— 构建与开发脚本

> **编码铁律**：`.ps1` 必须带 **UTF-8 BOM**（PowerShell 5.1 按 ANSI 读无 BOM 脚本 → 中文全乱 → 解析崩）；
> `.cmd` **不能**带 BOM（cmd 会把 BOM 当命令执行）。这条是工作区踩过多次的坑，新增脚本照抄本目录现状。

| 脚本 | 作用 |
|---|---|
| `env.ps1` | **点源**引入：把 npm 缓存/TEMP 重定向到 `_cache\`、设 Electron 镜像。其它脚本第一行都 dot-source 它 |
| `dev.ps1` | 开发入口，`-Target web\|engine\|desktop\|install` |
| `dev.cmd` | 上面的双击/命令行包装（`dev.cmd web`） |
| `fetch_tools.ps1` | 从 `references\` 解压 clangd / pyright 到 `tools\`，并做可用性校验 |

## 常用

```powershell
# 首次装依赖（必须经 dev.ps1，它会先设好缓存目录）
scripts\dev.cmd install

# 起前端开发服务器（5730）
scripts\dev.cmd web

# 起引擎（5731）
scripts\dev.cmd engine

# 起桌面端（会先构建 Electron 主进程，再加载 app\dist 或 HUST_EXAM_DEV_URL）
scripts\dev.cmd desktop

# 准备语言服务
powershell -ExecutionPolicy Bypass -File scripts\fetch_tools.ps1
```

## 端口约定

| 端口 | 谁 | 说明 |
|---|---|---|
| 5730 | Vite 开发服务器 | 仅开发期 |
| 5731 | 引擎服务 | 开发与生产同一个号；浏览器直接访问它 |

> 待补：`build_web.ps1` / `build_win.ps1`（打包批次再加，不要提前写空壳）。
