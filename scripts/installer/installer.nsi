; ══════════════════════════════════════════════════════════════════
;  CL 考试系统 · 安装器模板（四个产品共用一份）
;
;  由 scripts\pack_installer.ps1 用 /D 传入产品差异，不要在这里写死产品。
;  规格：notes\design\安装与更新\安装器.md、安装器界面.md
;  编译：makensis /V2 /INPUTCHARSET UTF8 ...
; ══════════════════════════════════════════════════════════════════

!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"

; ── 外部必须传的 ─────────────────────────────────────
!ifndef PRODUCT_ID
  !error "缺少 PRODUCT_ID（client|editor|grader|server）"
!endif
!ifndef PRODUCT_CAP
  !error "缺少 PRODUCT_CAP（Client|Editor|Grader|Server）"
!endif
!ifndef VERSION
  !error "缺少 VERSION"
!endif
!ifndef VERSION4
  !define VERSION4 "${VERSION}.0"
!endif
!ifndef DISPLAY_NAME
  !error "缺少 DISPLAY_NAME"
!endif
!ifndef EXE_NAME
  !error "缺少 EXE_NAME"
!endif
!ifndef EXE_REL
  !define EXE_REL "${EXE_NAME}"
!endif
!ifndef PAYLOAD
  !error "缺少 PAYLOAD"
!endif
!ifndef OUTFILE
  !error "缺少 OUTFILE"
!endif
!ifndef ESTIMATED_KB
  !define ESTIMATED_KB 0
!endif

!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\CL-Exam-System-${PRODUCT_CAP}"

Unicode true
; 标题栏 = Name + SimpChinese 的 $(^SetupCaption)（=「安装」），所以这里不要再写「安装」
Name "${DISPLAY_NAME} ${VERSION}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\CL-Exam-System\${PRODUCT_CAP}"
InstallDirRegKey HKCU "${UNINST_KEY}" "InstallLocation"
RequestExecutionLevel highest
SetCompressor /SOLID lzma
SetCompressorDictSize 32
BrandingText "CL 考试系统"

VIProductVersion "${VERSION4}"
VIAddVersionKey "ProductName" "${DISPLAY_NAME}"
VIAddVersionKey "FileDescription" "${DISPLAY_NAME} 安装程序"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "CL 考试系统"

!define MUI_ABORTWARNING
!ifdef HEADER_BMP
  !define MUI_HEADERIMAGE
  !define MUI_HEADERIMAGE_BITMAP "${HEADER_BMP}"
!endif
!ifdef ICON
  !define MUI_ICON "${ICON}"
  !define MUI_UNICON "${ICON}"
!endif

!define MUI_DIRECTORYPAGE_TEXT_TOP "${DISPLAY_NAME} 会装到下面这个文件夹。可以改成别的路径，也可以点「浏览…」选。"

; ── 页面 ─────────────────────────────────────────────
!insertmacro MUI_PAGE_DIRECTORY
!if "${PRODUCT_ID}" == "client"
  Page custom ServerPageCreate ServerPageLeave
!endif
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"

; ══════════════════════════════════════════════════════
;  客户端专用：服务器地址页（只记地址，不连服务器）
; ══════════════════════════════════════════════════════
!if "${PRODUCT_ID}" == "client"
Var ServerUrl
Var ServerEdit
Var ServerSkip

Function ServerPageCreate
  !insertmacro MUI_HEADER_TEXT "考试服务器地址" "不填就靠局域网自动发现"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 0 100% 20u "把服务端（管理端）「本机网卡 IP 列表」里带 ★ 的那一行「学生连接地址」粘到这里。"
  Pop $0
  ${NSD_CreateLabel} 0 22u 100% 10u "不填也行：客户端启动后会在局域网里自动寻找考试服务（同一网段才能找到）。"
  Pop $0
  ${NSD_CreateLabel} 0 38u 100% 10u "服务器地址"
  Pop $0
  ${NSD_CreateText} 0 49u 100% 12u "$ServerUrl"
  Pop $ServerEdit
  ${NSD_CreateLabel} 0 63u 100% 10u "装完会写进 client.json"
  Pop $0
  ${NSD_CreateCheckbox} 0 78u 100% 12u "暂不填写"
  Pop $ServerSkip

  nsDialogs::Show
FunctionEnd

Function ServerPageLeave
  ; 勾选框不覆盖已填的地址：填了合法地址就照样写进 client.json；只有地址为空才等于"不配置"
  ${NSD_GetText} $ServerEdit $ServerUrl
  ${If} $ServerUrl == ""
    Return
  ${EndIf}

  ; 只认 http:// 与 https:// 开头（与客户端 normalizeServerUrl 的口径一致）
  StrCpy $1 $ServerUrl 7
  StrCpy $2 $ServerUrl 8
  ${If} $1 == "http://"
  ${OrIf} $1 == "HTTP://"
  ${OrIf} $2 == "https://"
  ${OrIf} $2 == "HTTPS://"
    Return
  ${EndIf}

  MessageBox MB_ICONEXCLAMATION|MB_OK "地址要以 http:// 或 https:// 开头，例如 http://10.19.218.38:8080"
  Abort
FunctionEnd

!endif ; PRODUCT_ID == client

; ── 哪些产品的载荷里带沙箱宿主（决定了要不要在安装时授工具链权限）─────
; 只有客户端与判题器会跑学生程序；编辑器的参考答案不走容器，载荷里没有 runner-host.exe。
!if "${PRODUCT_ID}" == "client"
  !define NEEDS_SANDBOX
!endif
!if "${PRODUCT_ID}" == "grader"
  !define NEEDS_SANDBOX
!endif

; ══════════════════════════════════════════════════════
;  安装前：产品在跑就**替人关掉它**（文件被占用，装不进去）
;
;  为什么不是"请先退出再安装"：下载完的自然动作就是双击安装包，
;  让人回头去关程序、再双击一次是纯摩擦。这里问一次，同意就关。
;  先温柔（taskkill 不发 /F = 发 WM_CLOSE），3 秒还不退再强杀。
; ══════════════════════════════════════════════════════
Function .onInit
  SetShellVarContext current
  SetRegView 64
  Call CheckRunning
FunctionEnd

Function CheckRunning
  Push "${EXE_NAME}"
  Call CheckOneName
  !if "${PRODUCT_ID}" == "client"
    Push "HUST-Exam-Client-App.exe"
    Call CheckOneName
  !endif
FunctionEnd

Function CheckOneName
  Pop $R0
  nsExec::Exec 'cmd /c tasklist /NH /FI "IMAGENAME eq $R0" | findstr /i /c:"$R0"'
  Pop $0
  ${If} $0 != 0
    Return
  ${EndIf}
  MessageBox MB_YESNO|MB_ICONEXCLAMATION "${DISPLAY_NAME}正在运行。$\r$\n$\r$\n继续安装会先关闭它——正在进行的考试或批改会就此中断。$\r$\n要关闭它并继续安装吗？" IDYES close_running
  Quit
  close_running:
    DetailPrint "正在关闭 $R0 …"
    nsExec::Exec 'cmd /c taskkill /IM "$R0" /T >nul 2>&1'
    Sleep 3000
    nsExec::Exec 'cmd /c tasklist /NH /FI "IMAGENAME eq $R0" | findstr /i /c:"$R0"'
    Pop $1
    ${If} $1 == 0
      DetailPrint "$R0 没有自己退出，强制结束"
      nsExec::Exec 'cmd /c taskkill /IM "$R0" /T /F >nul 2>&1'
      Sleep 1500
    ${EndIf}
FunctionEnd

; ══════════════════════════════════════════════════════
;  安装
; ══════════════════════════════════════════════════════
Section "-install"
  SetOutPath "$INSTDIR"
  File /r "${PAYLOAD}\*.*"

  ; ── 沙箱：把容器身份对工具链的只读权限在**安装时**授好；授不上就**中止安装** ────
  ; 为什么在这里做：安装器是提权的，装出来的目录 Owner=Administrators，普通用户只有
  ; Modify（不含"改权限" WRITE_DAC）→ 运行期再补授会被拒，客户端/判题器报「给工具链授权失败」。
  ; 为什么失败要中止：装上一个跑不了沙箱的程序等于没装（编译、判题全不可用），还要重装一遍。
  ; 只授 `resources\tools` 根目录：`(OI)(CI)` 会被下面几千个文件继承（实测子文件显示 `(I)(RX)`），
  ; 比 `/T` 逐个写快得多，icacls 的输出也干净（成功只有一行汇总，失败会回显路径）。
  !ifdef NEEDS_SANDBOX
    IfFileExists "$INSTDIR\resources\runner-host.exe" 0 sandbox_broken
    IfFileExists "$INSTDIR\resources\tools\mingw\bin\gcc.exe" 0 sandbox_broken

    DetailPrint "授予容器身份对工具链的只读权限…"
    nsExec::ExecToStack '"$INSTDIR\resources\runner-host.exe" --print-sid --create'
    Pop $0
    Pop $1
    ; 剥掉尾部 CR/LF —— 少这一步 SID 会带 `\r`，icacls 报 1337「安全 ID 结构无效」。
    sandbox_trim:
      StrCpy $3 $1 1 -1
      ${If} $3 == "$\n"
      ${OrIf} $3 == "$\r"
        StrCpy $1 $1 -1
        Goto sandbox_trim
      ${EndIf}
    StrCpy $2 $1 8
    ${If} $0 != 0
    ${OrIf} $2 != "S-1-15-2"
      MessageBox MB_ICONSTOP|MB_OK "这台机器上建不出判题用的容器身份（沙箱），安装已停止（程序没有装进来，重试很干净）。$\r$\n$\r$\n常见原因：安全软件拦住了容器/进程创建；系统策略限制；或者当前账户权限不足。$\r$\n可以依次试：$\r$\n  1）先退出杀毒 / 安全软件，再装一次；$\r$\n  2）右键安装器 →「以管理员身份运行」；$\r$\n  3）重启电脑后再装（历史上删过容器配置的机器要重启才干净）。$\r$\n$\r$\n排查信息：runner-host 退出码 $0，输出「$1」。"
      SetErrorLevel 2
      Quit
    ${EndIf}
    DetailPrint "容器身份：$1"

    nsExec::ExecToStack 'icacls "$INSTDIR\resources\tools" /grant "*$1:(OI)(CI)RX" /Q'
    Pop $R0
    Pop $R1
    ; icacls 在「拒绝访问」时退出码仍是 0，但会把目标路径打进输出；成功只有一行汇总。
    FileOpen $9 "$TEMP\cl-sandbox-acl.log" w
    FileWrite $9 "$R1"
    FileClose $9
    nsExec::ExecToStack 'findstr /c:"$INSTDIR\resources\tools" "$TEMP\cl-sandbox-acl.log"'
    Pop $R2
    Delete "$TEMP\cl-sandbox-acl.log"
    ${If} $R0 != 0
    ${OrIf} $R2 == 0
      MessageBox MB_ICONSTOP|MB_OK "沙箱权限没有授上，安装已停止（程序文件已拷入，但没有卸载登记和快捷方式，删掉那个目录就能重来）。$\r$\n$\r$\n可以依次试：$\r$\n  1）右键安装器 →「以管理员身份运行」；$\r$\n  2）或换一个你有写权限的目录（默认位置也行）。$\r$\n$\r$\n排查信息：目标 $INSTDIR\resources\tools，icacls 退出码 $R0。"
      SetErrorLevel 2
      Quit
    ${EndIf}
    DetailPrint "工具链授权完成"
    Goto sandbox_done

  sandbox_broken:
    MessageBox MB_ICONSTOP|MB_OK "安装包不完整（缺少 resources\runner-host.exe 或 resources\tools\mingw\bin\gcc.exe），安装已停止。$\r$\n$\r$\n请重新下载安装包。"
    SetErrorLevel 2
    Quit
  sandbox_done:
  !endif

  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; 桌面快捷方式（只建这一条，不建开始菜单）
  !if "${PRODUCT_ID}" == "server"
    CreateShortCut "$DESKTOP\${DISPLAY_NAME}.lnk" "$INSTDIR\${EXE_REL}" '"$INSTDIR\app"' "$INSTDIR\${EXE_REL}" 0
  !else
    CreateShortCut "$DESKTOP\${DISPLAY_NAME}.lnk" "$INSTDIR\${EXE_REL}" "" "$INSTDIR\${EXE_REL}" 0
  !endif

  ; 客户端：只在填了地址时写 client.json（跳过 = 不动已有文件）
  !if "${PRODUCT_ID}" == "client"
    ${If} $ServerUrl != ""
      FileOpen $9 "$INSTDIR\client.json" w
      FileWrite $9 '{$\r$\n'
      FileWrite $9 '  "server": {$\r$\n'
      FileWrite $9 '    "url": "$ServerUrl",$\r$\n'
      FileWrite $9 '    "name": ""$\r$\n'
      FileWrite $9 '  }$\r$\n'
      FileWrite $9 '}$\r$\n'
      FileClose $9
    ${EndIf}
  !endif

  ; 卸载登记（当前用户）
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${DISPLAY_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\${EXE_REL}"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" ${ESTIMATED_KB}
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
SectionEnd

; ══════════════════════════════════════════════════════
;  卸载
; ══════════════════════════════════════════════════════
Function un.onInit
  SetShellVarContext current
  SetRegView 64
  ; 卸载目录以登记项为准（安装时写进去的那份）；没有登记就用安装时烘进来的 $INSTDIR
  ReadRegStr $0 HKCU "${UNINST_KEY}" "InstallLocation"
  ${If} $0 != ""
    StrCpy $INSTDIR $0
  ${EndIf}
FunctionEnd

Section "Uninstall"
  Delete "$DESKTOP\${DISPLAY_NAME}.lnk"
  DeleteRegKey HKCU "${UNINST_KEY}"
  ; 只删「看起来还是我们那一份」的目录：整个目录搬走之后，老路径可能已经住了别的程序
  IfFileExists "$INSTDIR\uninstall.exe" 0 un_done
  RMDir /r "$INSTDIR"
  un_done:
SectionEnd
