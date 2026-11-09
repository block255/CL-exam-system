# HUST C 语言上机考试 · 学生客户端

> **状态：骨架（2026-11-09）** — 目录、构建配置、脚本与文档已就位；
> Monaco 编辑器、引擎、题型均**尚未实现**，现在只保证"结构真实、能装能起"。
> 现行架构见 [`notes/design/架构方案.md`](notes/design/架构方案.md)。

一个把"电子白纸"换成 **VS Code 手感工作台**的考试客户端：真编辑器、真编译、真运行、真测试。
Windows（Electron）与 Web（浏览器）**同一份前端、同一个引擎**。

## 它解决什么

学校 C 语言课上机考试目前只是一个纯文本框：看不到语法高亮，写错了不知道，
更没法编译运行验证。本客户端把这段体验补成：

- 编辑器：Monaco（VS Code 同一个内核）+ 深色主题 + 多光标 + 查找替换 + F1 命令面板
- 语言智能：clangd 提供补全、悬停、跳转、实时诊断
- 编译运行：gcc 真编译，错误直接标在行号上；支持自定义输入、样例比对
- 考试流程：题目侧栏、计时、交卷（对接层可替换，见 architecture §11）

## 它不是什么

- 不是完整考试系统（题库管理、成绩统计、监考后台不在本期）
- 不与学校现有系统对接（C 语言课没有系统；C++ 那门是外包租用）

## 目录

| 目录 | 职责 |
|---|---|
| [`app/`](app/) | 前端：React + TypeScript + Vite + Monaco（web 与 electron 渲染进程共用） |
| [`engine/`](engine/) | 引擎：Node + TypeScript，编译 / 运行 / 判题 / LSP 网关 / WS 协议 |
| [`desktop/`](desktop/) | Electron 主进程：开窗口、拉起引擎（**引擎不塞进主进程**） |
| [`packages/shared/`](packages/shared/) | 前端与引擎的唯一契约层（协议版本、DTO、方法名） |
| [`scripts/`](scripts/) | 开发与构建脚本（`.ps1` 带 BOM、`.cmd` 不带） |
| [`tools/`](tools/) | 第三方二进制（clangd / pyright / 后期 MinGW），**脚本生成、不入库** |
| [`notes/`](notes/) | 文档：design（规格）/ dev_log / handover / lessons |
| `dist/` | 发布产物（内容不入库） |
| `test_data/` | 样例试卷与测试点（不入库） |
| `references/` | 原始下载物（Electron/Monaco/clangd 安装包，不入库） |

## 快速开始（Windows）

```powershell
# 0) 准备语言服务二进制（一次性）
powershell -ExecutionPolicy Bypass -File scripts\fetch_tools.ps1

# 1) 装依赖（必须经 dev.ps1：它会把 npm 缓存重定向到工作区 _cache\）
scripts\dev.cmd install

# 2) 起前端（http://127.0.0.1:5730）
scripts\dev.cmd web

# 3) 起引擎（http://127.0.0.1:5731/health）
scripts\dev.cmd engine

# 4) 起桌面端（先构建主进程，再加载 app\dist 或 HUST_EXAM_DEV_URL）
scripts\dev.cmd desktop
```

> ⚠️ 骨架阶段脚本已就绪，但业务代码还没写，`dev:web` 起来的是一个引导页。

## 环境要求

- Windows 10/11 64 位
- Node.js **≥ 22**（本机实测 v24.18.1）
- pnpm 11（`pnpm.cmd`；PowerShell 里 `pnpm.ps1` 可能被执行策略拦住）
- 内网/校园网可访问 npm 镜像（`.npmrc` 已配 npmmirror）

## 文档

- 架构与决策：[`notes/design/架构方案.md`](notes/design/架构方案.md)
- 文档索引与权威顺序：[`notes/README.md`](notes/README.md)
- 协作规范：[`CONTRIBUTING.md`](CONTRIBUTING.md)
- AI agent 约束：[`AGENTS.md`](AGENTS.md)

## 许可

尚未确定（私有仓库）。确定前不要引入与闭源冲突的第三方代码。
