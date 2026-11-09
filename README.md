# HUST C 语言上机考试 · 学生客户端

> 状态：**开发中**（2026-11-09）。工作台外壳与 Monaco 编辑器已可运行；
> 编译运行、登录、交卷尚未接入。

Windows（Electron）与 Web（浏览器）共用同一份前端、同一个引擎。

## 目录

| 目录 | 职责 |
|---|---|
| [`app/`](app/) | 前端：React + TypeScript + Vite + Monaco（web 与 electron 渲染进程共用） |
| [`engine/`](engine/) | 引擎：Node + TypeScript，编译 / 运行 / LSP 网关 / WS 协议 |
| [`desktop/`](desktop/) | Electron 主进程：开窗口、拉起引擎（引擎不塞进主进程） |
| [`packages/shared/`](packages/shared/) | 前端与引擎的唯一契约层（协议版本、DTO、方法名） |
| [`scripts/`](scripts/) | 开发与构建脚本（`.ps1` 带 BOM、`.cmd` 不带） |
| [`tools/`](tools/) | 第三方二进制（clangd / pyright / MinGW），**脚本生成、不入库** |
| [`notes/`](notes/) | 文档：design（规格）/ dev_log / handover / lessons |
| `dist/` | 发布产物（内容不入库） |
| `test_data/` | 样例试卷与测试点（不入库） |
| `references/` | 原始下载物（Electron / clangd / MinGW 压缩包，不入库） |

## 快速开始（Windows）

```powershell
# 0) 准备语言服务二进制（一次性）
powershell -ExecutionPolicy Bypass -File scripts\fetch_tools.ps1

# 1) 装依赖
scripts\dev.cmd install

# 2) 起前端（http://127.0.0.1:5730）
scripts\dev.cmd web

# 3) 起引擎（http://127.0.0.1:5731/health）
scripts\dev.cmd engine

# 4) 起桌面端
scripts\dev.cmd desktop
```

## 环境要求

- Windows 10/11 64 位
- Node.js **≥ 22**（本机实测 v24.18.1）
- pnpm 11（用 `pnpm.cmd`；PowerShell 里 `pnpm.ps1` 可能被执行策略拦住）
- 能访问 npm 镜像（`.npmrc` 已配 npmmirror）

## 文档

- 架构与决策：[`notes/design/架构方案.md`](notes/design/架构方案.md)
- 文档索引与权威顺序：[`notes/README.md`](notes/README.md)
- 协作规范：[`CONTRIBUTING.md`](CONTRIBUTING.md)
- AI agent 约束：[`AGENTS.md`](AGENTS.md)

## 许可

尚未确定（私有仓库）。
