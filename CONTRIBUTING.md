# 贡献指南 · HUST 上机考试学生客户端

> 目标不是"流程好看"，而是让改动**可追溯、可验证、可交接**。
> 架构事实源：[`notes/design/00-总览.md`](notes/design/00-总览.md)；AI 额外约束：[`AGENTS.md`](AGENTS.md)。

## 1. 先读什么

1. [`README.md`](README.md) — 项目定位与目录
2. [`notes/design/00-总览.md`](notes/design/00-总览.md) — **改结构前必读**
3. [`notes/README.md`](notes/README.md) — 文档索引与权威顺序
4. 最近的交接快照（`notes/handover/`）

## 2. 环境与编码铁律

- Windows 10/11，Node ≥ 22，pnpm 11（用 `pnpm.cmd`，`pnpm.ps1` 可能被执行策略拦住）
- 装依赖**一律**走 `scripts\dev.cmd install`：它先 dot-source `scripts\env.ps1`，把
  `npm_config_cache` / `TEMP` 指到工作区（`TEMP` → `tmp\`、依赖缓存 → 项目内 `依赖仓库\`；沙箱只允许写工作区），并设 Electron 镜像
- `github.com` 在本机不可达时，Electron 二进制靠 `.npmrc` 里的 `electron_mirror` 走 npmmirror

**脚本编码铁律（踩过多次的坑）**：

| 类型 | 要求 | 原因 |
|---|---|---|
| `.ps1` | **必须 UTF-8 BOM** | PowerShell 5.1 按 ANSI 读无 BOM 脚本 → 中文乱码 → 解析崩 |
| `.cmd` | **无 BOM ＋ 全 ASCII ＋ CRLF** | BOM 会被当命令执行；非 ASCII 配上 LF 行尾会让 cmd 吞掉换行、把注释当命令（`.gitattributes` 已声明 `*.cmd eol=crlf`，别绕过 git 直接写文件）|

新增脚本请直接复制 `scripts\` 里现有文件的编码（用 VS Code 看右下角编码应为 `UTF-8 with BOM`）。

## 3. 代码结构

| 目录 | 职责 | 不许做什么 |
|---|---|---|
| `app/src/workbench` | 工作台外壳：标签页、活动栏、状态栏、命令面板 | 不写业务数据逻辑 |
| `app/src/editor` | Monaco 封装：创建/主题/快捷键/模型管理 | 不直接发网络请求 |
| `app/src/lsp` | LSP 客户端（JSON-RPC over WS） | 不碰 Monaco 之外的 UI |
| `app/src/engine-client` | 与引擎的唯一通道（连接、请求、重连、错误） | 不写业务语义 |
| `app/src/exam` | 题型渲染与判题结果展示 | 不发原始网络请求（走 engine-client） |
| `app/src/pages` | 路由级页面（登录/答题/交卷） | 不写编辑器内部逻辑 |
| `engine/src/*` | 见 [`00-总览.md`](notes/design/00-总览.md) §7 依赖方向 | 不认识 React，不 import 前端代码 |
| `packages/shared` | 协议版本、DTO、方法名 | **不 import 任何运行时依赖** |

依赖方向：`app → shared`、`engine → shared`、`desktop → 无`。**方向不可反转。**

## 4. 改动流程

- 默认直接提交 `main`；跨 3 个以上模块或高风险改动先开短分支
- **先讨论方案再写代码**（批次：对齐 → 实现 → 一次验证），不为一处小改反复跑构建
- 改动前先确认"行为判据"写在哪条测试/哪份规格里；找不到就先补判据
- 修 bug 必须带**守卫测试**：先让新测试红，再修到绿；提交正文写"改前红、改后绿"的证据
- 合并前至少跑：`pnpm typecheck`（全包）+ 受影响包的测试

## 5. 提交信息（唯一格式）

```text
type(scope): subject

现象：
根因：
修法：
验证：（测试名 / 命令 / 改前红→改后绿）

Refs: <notes/... 或 commit>
AI-Assisted: DeepSeek/DSH
```

- **type**：`feat` `fix` `docs` `test` `refactor` `chore` `build` `ci` `revert`
- **scope**：模块名（`app` `engine` `desktop` `shared` `scripts` `docs` `release`），**不要用批次号/时间**
- **subject**：≤72 字符，句末不加句号
- 一次性配置（提交模板 + 标题校验）：

```powershell
git config commit.template .gitmessage
git config core.hooksPath .githooks
```

> ⚠️ 钩子是 `sh` 脚本。**DSH 沙箱里 `sh.exe` 起不来**（命名管道被禁），
> 所以 AI 会话里的提交由 AI 自觉遵守格式；你在本地终端提交时钩子正常生效。

## 6. 文档规则（单一事实源）

- 新文档必须在 [`notes/README.md`](notes/README.md) **登记**，与内容同一提交
- 每份文档顶部写清状态（现行规格 / 现行参考 / 历史 / 草稿）与最后核对日期
- 权威顺序：**代码 + 测试 > design 现行规格 > 开发日志 > 交接快照 > 草稿**
- 同一事实只在一处维护：架构 → `notes/design/`；过程 → `notes/dev_log/`；交接 → `notes/handover/`
- 过期内容**直接删干净**：不留「已修订」「旧方案如下」之类横幅，也不留旧符号稿
  （与 [`notes/README.md`](notes/README.md) 规则 3、全局《文档守则》§三 一致）

## 7. 安全与隐私

- 不提交：`tools/`、`references/`、`test_data/`、`dist/`、任何 token/密钥
- 真实学生数据、真实考卷，一律不进仓库
- 引擎监听**只绑 127.0.0.1**；将来开浏览器访问要带握手 token，不做"裸奔"
- 考试期禁用能力（DevTools 等）走配置开关，不硬编码进业务逻辑

## 8. 发布

仓库是**源码 + 产物同仓**的开源仓库（`block255/CL-exam-system`）：四个产品各一个 tag、开发测试大包一个 tag；
安装包等产物不入库，发版用 `scripts\publish_release.ps1`。规格见
[`notes/design/发布与更新.md`](notes/design/发布与更新.md)。
按全局约定：**改完 → 构建绿色开发版 → 用户上手验 → 确认后才发版**。
