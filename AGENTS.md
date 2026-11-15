# AGENTS.md · 给 AI agent 的工作规则

> 人类规范在 [`CONTRIBUTING.md`](CONTRIBUTING.md)：提交格式、测试要求、文档规则以它为准。
> 本文件只写 agent 容易犯错的额外约束，**不要在这里复制第二份规范**。

## 开始前

1. 读 [`README.md`](README.md) → [`notes/design/00-总览.md`](notes/design/00-总览.md) → [`notes/README.md`](notes/README.md) → 最新交接快照。
2. 确认改动属于哪份**现行规格**；找不到就先把问题记进 `notes/dev_log/`，不要凭记忆补规格。
3. 检查工作树：不要覆盖/提交 `dist/`、`tools/`、`test_data/`、`references/`，也不要动别人未提交的改动。

## 硬约束

- **先证据后结论**：说"通过/修好"必须给出命令、测试名或 `文件:行`；没跑就明确说没跑。
- **上下文看实测**：判断上下文占用一律调 **`context_usage`**，不凭对话长度估算（全局《开发守则》§七）。
- **修 bug 先红后绿**：新增/修改守卫测试并确认改前失败；不许用 skip、放宽断言或删断言来"变绿"。
- **架构先改文档**：动目录结构、依赖方向、协议字段，先改 [`notes/design/00-总览.md`](notes/design/00-总览.md) 再动代码。
- **提交格式**：`type(scope): subject`，≤72 字符；scope 是模块名，不是批次号/时间。
  **DSH 沙箱里 git 钩子跑不了**（`sh.exe` 起不来），所以格式由你自觉保证。
- **文档单一事实源**：改行为 → 改对应规格；新文档登记到 `notes/README.md`。
- **不改写历史**：不 force-push、不 rebase 已推送提交、不改已发布 tag。
- **不碰密钥/大文件**：`tools/`、`references/`、任何 token 一律不入库。
- **少即是多**：不引入新依赖除非有明确理由；不做与任务无关的格式化/重命名。

## 工作循环

1. **定位**：先看现有测试与规格；探针可以写，但不留在生产代码里。
2. **写红**：最小守卫测试，覆盖用户看到的现象。
3. **修**：最小改动。
4. **跑绿**：`pnpm typecheck` + 受影响包的测试；前端改动要实际用浏览器点一遍。
5. **文档**：更新规格 / 开发日志 / 索引日期。
6. **提交**：按格式；正文给证据。

## 常用命令

```powershell
scripts\dev.cmd install        # 装依赖（会先设好 _cache 与镜像）
scripts\dev.cmd web            # http://127.0.0.1:5730
scripts\dev.cmd engine         # http://127.0.0.1:5731/health
scripts\dev.cmd desktop
powershell -ExecutionPolicy Bypass -File scripts\fetch_tools.ps1   # 解压 clangd / pyright
pnpm typecheck
```

## 本项目的两个已知环境坑

1. **沙箱只给工作区写权限** → npm 缓存/TEMP 必须重定向（`scripts/env.ps1` 已做）。
   `npm.ps1` / `pnpm.ps1` 被执行策略拦住 → 用 `npm.cmd` / `pnpm.cmd`。
2. **`github.com` 被 hosts 劫持**（S302 未开时不可达）→ 远端用 HTTPS 不用 SSH（沙箱也禁了命名管道）；
   Electron 二进制走 `.npmrc` 的 `electron_mirror`。实测：`git ls-remote https://github.com/...` 可用，
   GitHub API 带 token 可用。

## 交接

结束时写清：改了什么、验证命令/结果、没做什么、下一步入口。
