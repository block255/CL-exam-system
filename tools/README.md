# tools\ —— 第三方二进制（不入库）

这个目录**由脚本生成**，`.gitignore` 已整体忽略（只保留本文件）。
换机器 clone 后跑一次：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\fetch_tools.ps1
```

## 预期布局

| 路径 | 来源 | 说明 |
|---|---|---|
| `tools\clangd\bin\clangd.exe` | `references\LSP_server\clangd-windows-23.1.0.zip` | C/C++ 语言服务；`lib\clang\` 必须跟着一起解压，否则找不到标准库头 |
| `tools\pyright\dist\pyright-langserver.js` | `references\LSP_server\pyright.tgz` | Python 语言服务（Node 实现，用系统 node 跑） |
| `tools\mingw\` | 后期加 | 目前开发期直接用系统 gcc（**开发机**上的 `D:\C_compiler\MinGW-w64\mingw64\bin\gcc.exe`）；打包时再决定是否随包携带 |

## 为什么这么大还不入库

clangd 解压后约 100 MB，Electron 约 300 MB。它们都是**可重建的下载物**，
放进 git 只会让每次 clone 变成几百 MB，并且产生无法 review 的二进制 diff。
