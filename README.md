# 考试系统

一个自制的考试系统，可供参考。

## 系统各部分

### 试卷编辑器

产出系统使用的电子试卷。

### 服务端

分为前端管理端和后端服务：

- **前端管理端**：负责选取考试试卷和名单等文件，开始考试、监考、收卷等控制。
- **后端**：负责提供学生客户端可连接的考试服务，并且作为管理端和学生客户端通信的桥梁。

### 学生客户端

连接考试服务，登录，答题，保存，交卷。

编辑器根据试卷设定变量的情况，决定是否开放代码的编译 / 运行 / 调试 / 语言智能提示等功能。

### 判题器（改卷软件）

负责将服务端收卷后打包的产物进行批改处理。

> 试卷编辑器一张试卷会产出试卷本体和答案两个产物，其中作为考试数据部分的是试卷本体，
> 答案可以由操作员单独留下，给判题器使用。

## 开发测试用的 debug 版本独有

### 学生客户端的 debug 版

可以打开调试面板、退出全屏锁定，以及修改覆盖当前加载的试卷变量。

### 开发测试控制台

可以用一个面板启停上述各软件。

---

# Exam System

A self-made exam system, provided for reference.

## Components

### Paper editor

Produces the electronic exam papers used by the system.

### Server

Split into an admin front end and a backend service:

- **Admin front end**: selects the exam paper, roster and other files, and controls starting the exam, proctoring and collecting submissions.
- **Backend**: provides the exam service that student clients connect to, and acts as the bridge between the admin front end and student clients.

### Student client

Connects to the exam service, signs in, answers questions, saves and submits.

Depending on the paper's variables, the editor decides whether to enable compiling, running, debugging and language intelligence features for the code.

### Grader

Grades the packages produced by the server after submissions are collected.

> The paper editor produces two artifacts per paper: the paper itself and the answer key. The paper is
> the part used as exam data; the answer key can be kept separately by the operator and handed to the grader.

## Debug-only builds for development and testing

### Student client (debug)

Allows opening the debug panel, leaving the full-screen lock, and overriding the variables of the currently
loaded paper.

### Development console

Starts and stops each of the above programs from a single panel.
