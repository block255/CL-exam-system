# assets\icons\

**自动生成，别手改。** 源文件是 `references\图标稿件\02-*.svg`，生成脚本是 `scripts\make_icons.ps1`。

| 文件 | 用在哪 |
|---|---|
| `client.ico` / `client-512.png` | 客户端（exe 图标、快捷方式、安装器）|
| `admin.ico` / `admin-512.png` | 服务端（管理端）|
| `editor.ico` / `editor-512.png` | 试卷编辑器 |
| `grader.ico` / `grader-512.png` | 判题器 |
| `console.ico` / `console-512.png` | 开发控制台（只在大包里）|

- `.ico` 含 **16 / 24 / 32 / 48 / 64 / 128 / 256** 七档，256 用 PNG 压缩；
- `-512.png` 是 512×512 的透明 PNG，给安装器、文档、商店用。

重新生成（整批）：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\make_icons.ps1
powershell -ExecutionPolicy Bypass -File scripts\make_icons.ps1 -Only client
```

脚本会先把 Electron 运行体拷到工作区外（`D:\Hust-CL-Exam-System\run\icon-gen\`）再渲染——
Chromium 在工作区里初始化会崩（0x80000003），这是环境限制，不是脚本的问题。
