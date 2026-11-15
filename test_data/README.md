# test_data\ —— 样卷与测试数据

## 文件名规则

**`<examId>-paper.json`**。服务端就是按这个名字在数据根里找卷子的，
所以测试时把文件拷进去**不用改名**。

## 入库的样卷

| 文件 | examId | 内容 | 用途 |
|---|---|---|---|
| `sample-always-open-paper.json` | `sample-always-open` | 2 个区段 / 3 题，`durationMin: 120` | **唯一的底稿**，所有测试场次都从它派生。注意它**没有时间窗**：卷里没有开了/没开这回事，那归场次 |

> **试卷里没有 `startAt` / `endAt`**（ADR-030）：开考/结束时刻、场次状态都在数据根的 `run.json` 里，
> 由管理端「准备开始考试」写。卷只描述"题目 + 策略 + 默认时长"。
> 所以拿一份卷"随时可考"这件事不再由卷决定，而是由你造的那份场次决定。
>
> 老卷（`schema: 1`）服务端与管理端都会拒绝，并提示重新导出——**只认 `schema: 2`**。

## 造一个"时间合适"的场次

试卷不再带时间，所以这件事由一个脚本一次做完（卷 + 名单 + `run.json`）：

```powershell
# 2 分钟后开考、时长 20 分钟：验待考页 → 到点自动进考试（默认写 _cache\server-test）
powershell -ExecutionPolicy Bypass -File scripts\make_test_exam.ps1 -StartInMinutes 2

# 已开考 30 秒、总时长 2 分钟：验倒计时 → 时间到自动交卷
powershell -ExecutionPolicy Bypass -File scripts\make_test_exam.ps1 -StartInMinutes 0 -DurationMin 2

# 换成 idle：客户端停在首页「尚未收到考试信息」
powershell -ExecutionPolicy Bypass -File scripts\make_test_exam.ps1 -Status idle

# 换名字 / 换目录
powershell -ExecutionPolicy Bypass -File scripts\make_test_exam.ps1 -ExamId demo-1 -OutDir _cache\my-exam
```

它只改 `examId` / `title` / `durationMin`，题面内容永远只有一份来源。

## 名单样例（管理端「选名单」用）

三份内容一致的名单，各验一条路：

| 文件 | 编码 | 有密码列 | 用来验 |
|---|---|---|---|
| `roster-sample.xlsx` | — | ❌ | **教务导出的真实样子**：第 1 行标题、第 2 行空、第 3 行才是表头。没有密码列 → 导入被**拦住**并提示，点「用学号作为密码」才能过 |
| `roster-sample.csv` | UTF-8 | ✅（`123456`）| 直接导入 10 人，不拦不提示 |
| `roster-sample-gbk.csv` | GBK / GB18030 | ✅ | **编码回退**：文件不是合法 UTF-8 → 按 GB18030 解 → 顶部提示一行「按 GB18030 解码（Excel 存的 CSV 默认是这个编码）」 |

表头是教务风格、多余的列故意留着：`序号 学号 姓名 班级 专业 考场 机号`。
识别只看得到 **学号 / 姓名 / 密码**，其余一律 `ignore`（`packages/roster-import` 的列识别规则）。
班级混了 `机械2612` / `自动化2610` / `计算机2608` / `软件2606` / `电信2604`，用来确认"多余的列真的被忽略"。

> 名单里**没有 `class` 这类字段**：名单只有学号 / 姓名 / 密码三项（`契约` 里没班级，服务端也不关心）。
> 班级留在 Excel 里给人看，导进来的只有那三列。

## 真实数据放哪

`test_data/real/` 已被 `.gitignore` 忽略。真实题目、标准答案、隐藏测试点、手工调试用的学生答案都放那里，
**不要放这个目录的根上**——根上入库。

## 结构

```
test_data\
├─ sample-always-open-paper.json   样卷底稿：题目 + 策略 + durationMin（入库）
├─ roster-sample.xlsx              名单：教务风格、无密码列（入库）
├─ roster-sample.csv               名单：UTF-8、带密码列（入库）
├─ roster-sample-gbk.csv           名单：GBK，验编码回退（入库）
├─ real\                           真实数据（忽略）
│   ├─ cases\q1\ 01.in 01.out …
│   └─ submissions\
└─ README.md
```

> 规则：**学生端只允许看到可见样例（`presets`）**；隐藏用例只在答案文件里，只在判题器手上。
