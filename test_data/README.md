# test_data\ —— 样卷与测试数据

## 文件名规则

**`<examId>-paper.json`**。服务端就是按这个名字在数据根里找卷子的，
所以测试时把文件拷进去**不用改名**。

## 入库的两份样卷

| 文件 | examId | 时间窗 | 用途 |
|---|---|---|---|
| `sample-always-open-paper.json` | `sample-always-open` | 2020-01-01 → 2099-12-31 | **随时可进**。点登录直接进考试，不用等。代价是顶栏剩余时间显示成六万多个小时——这是故意的，别拿它验倒计时 |
| `sample-quick-paper.json` | `sample-quick` | 生成时刻 −30s → +2min | 生成出来的，验**倒计时 / 时间到自动交卷**。**几分钟后就过期**，所以不入库 |

两份都只有合成题面，不含真实考试内容。

## 生成"时间合适"的卷子

```powershell
# 已开考 30 秒、还剩 2 分钟：验倒计时、时间到自动交卷
powershell -ExecutionPolicy Bypass -File scripts\make_sample_paper.ps1 -DurationMin 2

# 60 秒后才开考、时长 5 分钟：验待考页、自动进入考试
powershell -ExecutionPolicy Bypass -File scripts\make_sample_paper.ps1 -StartInSec 60 -DurationMin 5

# 换名字（换成别的 examId 就生成另一份）
powershell -ExecutionPolicy Bypass -File scripts\make_sample_paper.ps1 -ExamId demo-1 -DurationMin 3
```

脚本以 `sample-always-open-paper.json` 为底稿，只改 `examId` / `title` / `startAt` / `endAt`，
所以题面内容永远只有一份来源。

## 真实数据放哪

`test_data/real/` 已被 `.gitignore` 忽略。真实题目、标准答案、隐藏测试点、手工调试用的学生答案都放那里，
**不要放这个目录的根上**——根上入库。

## 结构

```
test_data\
├─ sample-always-open-paper.json   随时可进（入库）
├─ sample-quick-paper.json         生成物，一会儿就过期（忽略）
├─ real\                           真实数据（忽略）
│   ├─ cases\q1\ 01.in 01.out …
│   └─ submissions\
└─ README.md
```

> 规则：**学生端只允许看到可见样例（`presets`）**；隐藏用例只在答案文件里，只在判题器手上。
