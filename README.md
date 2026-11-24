# HUST 上机考试系统

> 目录名 `hust_CL_examination_system` 里的 **CL = Computer Language**，不是 C 语言——别把它"改对"。
> 语言包有 c / cpp / python 三门，具体某场考试用哪些由试卷的 `policy.languages` 决定。

> 状态：**开发中**（2026-11-24）。**四个程序**：
> 客户端（登录 → 待考 → 答题 → 交卷；调试器、语言智能、阶段门控、全屏锁定、沙箱；桌面绿色目录与浏览器两形态）、
> 考试服务（五个学生端点 + `/admin/*` 管理接口 + 批次包）、
> 考试服务管理端（场次 / 监考 / 收卷 + 名单导入）、
> 开发控制台（进程起停、日志、测试数据）。
> **判题器批次 B 已完成**（2026-11-23）：一条批改状态机（全部自动批改 / 暂停批改 / 继续批改）、
> 开始前环境预检、交卷损坏按学生级 error 并人工处理、重判**覆盖**手动分（不再保留 `edits`）、
> 配对三项 ✓/✗、阶段选择器固定在题目条外；`grader-ui` 三栏页面与 Electron 壳继续在区外手测。
> 批次 A 的窗口手测与记录管理仍有效；`mergeRegraded` 已删除。
> **复核界面批已完成**（2026-11-23）：中栏就地标对错 + 小问标题「得分 / 满分」、右栏选择题两行汇总、
> 用例明细标签独立行 + 缩字号 + 色块差异、编译诊断可展开（成败都行）、底栏删平均分、壳补右键菜单；
> 比较器 `compareStdout` 搬进 `packages/shared`（客户端与判题器同一份）。
> **判题器 B-2 已完成**（2026-11-23）：中栏换 Monaco 只读（高亮、行号、编译诊断波浪线）、
> 五个快捷键（Ctrl+S / ↑↓ / Ctrl+F / Esc / Enter，其余默认开放）。
> **判题器 B-3 已完成**（2026-11-23）：独立绿色目录（890.5 MB）+ 进开发测试版大包（4.57 GB）+ 控制台卡片；
> strict 沙箱（runner-host 起不来就拦批改）、worker 自己初始化沙箱、C 试用批与沙箱探针已验。
> **判题器 B-5（启动与准备）已完成**（2026-11-23）：启动不再卡在沙箱自检上（16.8 s → 3.0 s）、
> 自检挪进预检并改成"校验优先"、底栏补 `正在准备批改…`、学生行补 `◐`（在飞优先）、
> 修掉 `学生 6/4` 与批改中误显 `⟳`；判题器绿色目录已重打（890.4 MB）；411 条测试。
> **判题编译规则已落地 + C 语言完善批次跑通**（2026-11-24）：编译集合改成**从入口按 `#include` 推出**
> （头文件带实现、被 include 的源文件不重复编、没引到的不编），规格见 `notes/design/判题器/判题流程.md` §4.3；
> 7 人批次（覆盖单选/多选/填空/编程各情形）已批改并导出 xlsx + csv，产物在 `test_data\样例\C语言测试\`。
> **沙箱并发修复**（2026-11-24）：判题器每轮偶发少分的根因是 `runner-host` **每次启动都建 profile**——
> 4 路并发下 Windows 偶发 `0x8000FFFF`、把 profile 删了重建，那一两秒 `AC\Temp` 没写权限，
> gcc / 子进程失败被记成学生 0 分。现在**运行期只 derive、不 create**（创建只在预检、带跨进程互斥），
> 预检用"容器里真写 TEMP"探针把关，这类失败归环境异常（整批停，不扣分）。
> 探针改前 `compile` 12/120 失败、改后 0/120；包内两轮批改分数逐人一致。
> **C++ / Python 迁移卷已出**（2026-11-24）：各 40 客观 + 40 基础编程（q11/q12/q14，C++ 的 q14 是头文件+实现三文件）
> + 20 挑战（q17 约瑟夫，替换杨辉三角），各 33 条用例；参考解在编辑器里生成期望输出并导出到
> `test_data\样例\C++测试\` 与 `Python测试\`。
> **模板送分修复 + 两卷批次已出**（2026-11-24）：q11/q12 删占位输出、q14 模板不实现函数
> （空模板 C++ 链接失败 / Python NameError），空模板只保留 q12 `no-crash` 1 分；
> 两卷各 5 提交 + 1 缺考的真实收卷批次已由服务端打出（`test_data\样例\` 下），
> 预期分 100 / 87·82 / 90 / 80 / **41** / 缺考。
> **锁定段视觉**（2026-11-24）：gate 通过后前段左栏置灰、不画锁（🔒 只归 gate），
> 锁定段的客观题控件禁用但已答仍亮。
> **左栏标题 + Python 卷调整**（2026-11-24）：左栏显示题目标题（空标题只显示题号，阻塞题也显示）；
> Python 卷补 12 个题目名称并重导出 paper/answer，旧 1040 批次已删，T3b 已用新 paper 重造批次。
> **T3 判题完成**（2026-11-24）：C++ T3a 与 Python T3b 各跑两轮自动批改，逐人分数与预期一致
> （C++ 100 / 87 / 90 / 80 / **41** / 缺考，Python 100 / 82 / 90 / 80 / **41** / 缺考），
> 两轮逐小问 verdict 无差异；xlsx / csv 已导出到 `test_data\样例\C++测试\` 与 `Python测试\`。
> **规模 / 并发完成**（2026-11-24）：判题器 4 路并发判 48 份提交，含中途暂停/继续，
> 最终 48 / 48、2160 / 2160 格、79.7 秒、0 mismatch；暂停兜底误杀新 worker 的竞态已修（`41b5e46`）。
> **6 人 UI 冒烟通过**（2026-11-24）：新大包客户端跑 6 人全流程，左栏 12 个标题、锁定段只灰不画锁、
> 客观题控件已禁用（`disabledInputs=4`），交卷与批次核对正常。
> **局域网发现 + 首页两态**（2026-11-24）：客户端开机广播发现考试服务（UDP 8082），
> 多个考场时按试卷标题选；`client.json` 只做"认领自己那台"和发现失败时的兜底，
> 学生界面里没有任何 IP / 路径 / 输入框。服务端加 UDP 应答器，管理端顶栏显示本机学生连接地址。
> **发布规格与打包**（2026-11-24）：发布/更新规格定稿（四产品独立版本、清单指向具体 tag、
> 下载到指定目录但不自动安装）；五套图标落地 `assets\icons\`，大包 8 个 exe 已带图标与中文产品名；
> 大包已清使用数据，压成 `dist\dev\考试系统开发测试包-<日期>.zip`。下一步 = 安装器。
> **收口口径**（2026-11-24 用户定）：软件功能终点 = 判题器导出 xlsx / csv；
> **下一步 = 最终系统封装**（四程序独立包 / 安装包 / 签名哈希 / 版本说明），细节待定；
> 外部部署（机房安装 / 50 台学生机 / 教务登记）不属于软件职责。
> **四产品安装器**（2026-11-24）：四套 `Setup.exe` 已出（客户端 204.5 / 编辑器 179.8 / 判题器 180.6 / 服务端 108.3 MB），
> 客户端 / 编辑器 / 服务端已装机验收；判题器露出"安装目录属管理员 → 普通用户改不了权限 → 沙箱授不了权"，
> 修法已落盘待重打复验。规格见 [`notes/design/安装与更新/`](notes/design/安装与更新/安装器.md)。
> 详见[最新交接快照](notes/handover/会话状态快照-20261124-安装器.md)。
> **客户端与试卷编辑器已于 2026-11-22 手测定版**：六批反馈全部落地；编辑器含纯模型 `editor-core`、
> 页面 `editor-ui`、桌面壳 `editor-shell`（打开 / 保存 / 自动保存 / 导出 / 参考解生成期望输出），
> 绿色目录（`scripts\pack_editor.ps1`）已能出，并装进大包的 `editor\`、接上控制台卡片。
> **开发测试版大包**（`scripts\pack_dev_bundle.ps1`）已打完并搬走验过全链路；
> 语言智能（[LSP](notes/design/客户端/语言智能.md)）已实现，clangd / pyright 也随客户端打包；
> **debug 版客户端**（调试面板 + 退出全屏锁定 + 留痕）已做完，随大包的 `client-debug\` 一起发。
>
> 规格索引：[`notes/README.md`](notes/README.md)；现行状况与下一步：[最新交接快照](notes/handover/会话状态快照-20261124-安装器.md)。

Windows（Electron）与 Web（浏览器）共用同一份前端、同一个引擎。

## 目录

| 目录 | 职责 |
|---|---|
| [`app/`](app/) | 前端：React + TypeScript + Vite + Monaco（web 与 electron 渲染进程共用） |
| [`engine/`](engine/) | 引擎：Node + TypeScript，编译 / 运行 / LSP 网关 / WS 协议 |
| [`server/`](server/) | 考试服务：发元信息 / 登录 / 发卷 / 收卷 / 批次包 / 管理接口 |
| [`desktop/`](desktop/) | Electron 主进程：开窗口、拉起引擎（引擎不塞进主进程） |
| [`console-shell/`](console-shell/) | 开发控制台的 Electron 壳（后端在 `scripts/console/`） |
| [`admin-shell/`](admin-shell/) | 管理端的 Electron 壳；页面在 [`admin-ui/`](admin-ui/) |
| [`packages/shared/`](packages/shared/) | 四个程序的唯一契约层（协议版本、DTO、方法名） |
| [`packages/runner-core/`](packages/runner-core/) | 编译 / 运行 / 语言包（引擎、判题器、编辑器共用） |
| [`packages/editor-core/`](packages/editor-core/) | 试卷编辑器的纯模型：`PaperDraft`、分数树、导出、校验、预览适配（不依赖 Electron/React） |
| [`packages/grader-core/`](packages/grader-core/) | 判题器的纯模型：配对校验、计分（两位小数）、总分规则、结果结构、复核界面的着色语义（不依赖 Electron/React） |
| [`editor-ui/`](editor-ui/) | 试卷编辑器页面（Vite + React）：首页 / 设定页 / 三栏编辑页 / 学生视角预览 |
| [`editor-shell/`](editor-shell/) | 试卷编辑器的 Electron 壳：窗口、文件对话框、草稿读写、关窗保护 |
| [`packages/roster-import/`](packages/roster-import/) | 名单导入（xlsx / csv → 学生列表），管理端用 |
| [`packages/desktop-kit/`](packages/desktop-kit/) | 三个 Electron 壳共用的边缘能力（单实例 / 窗口 / 日志 / 路径） |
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

# 5) 起试卷编辑器页面（http://localhost:5751）
pnpm.cmd --filter @hust-exam/editor-ui dev

# 6) 起试卷编辑器桌面壳（区内构建 → 同步到区外 → 启动；-Dev 时页面走 5751）
powershell -ExecutionPolicy Bypass -File scripts\run_editor.ps1 -Dev
#    工具链在仓库里、数据根在区外时 gcc 会报 Permission denied（工作区 exe 带受限令牌）：
#    powershell -ExecutionPolicy Bypass -File scripts\run_editor.ps1 -ToolsRoot D:\Hust-CL-Exam-System\run\client\resources\tools

# 7) 打试卷编辑器绿色目录（默认 D:\Hust-CL-Exam-System\run\editor-dist；双击 HUST-Exam-Editor.exe）
powershell -ExecutionPolicy Bypass -File scripts\pack_editor.ps1
```

## 环境要求

- Windows 10/11 64 位
- Node.js **≥ 22**（本机实测 v24.18.1）
- pnpm 11（用 `pnpm.cmd`；PowerShell 里 `pnpm.ps1` 可能被执行策略拦住）
- 能访问 npm 镜像（`.npmrc` 已配 npmmirror）

## 文档

- 架构与决策：[`notes/design/00-总览.md`](notes/design/00-总览.md)
- 文档索引与权威顺序：[`notes/README.md`](notes/README.md)
- 协作规范：[`CONTRIBUTING.md`](CONTRIBUTING.md)
- AI agent 约束：[`AGENTS.md`](AGENTS.md)

## 许可

尚未确定（私有仓库）。
