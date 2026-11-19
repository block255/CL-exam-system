/*
 * 客户端启动器（Windows GUI 子系统，双击不出黑框）。
 *
 * 存在理由：极少数机器上 Chromium 的进程沙箱起不来 —— 进程在**加载我们的代码之前**
 * 就以 0x80000003（STATUS_BREAKPOINT）秒退。因为死得太早，应用内部任何"自愈"逻辑
 * 都来不及跑，只能由外面这一层来兜。
 *
 * 行为：
 *   1. 正常带沙箱启动同一目录下的 `<自己的名字>-App.exe`
 *      （正常版 `HUST-Exam-Client.exe` → `HUST-Exam-Client-App.exe`，
 *        debug 版 `HUST-Exam-Client-Debug.exe` → `HUST-Exam-Client-Debug-App.exe`）
 *   2. 若退出码是 0x80000003（沙箱起不来）或 0xC0000005（启动期崩溃），
 *      设 HUST_EXAM_NO_SANDBOX=1 并加 --no-sandbox 重试一次
 *      —— 应用读到这个环境变量会在界面底部挂一条"已降级运行"的提示，不静默降级
 *   3. 退出码原样返回给调用方
 *
 * 编译：tools\mingw\bin\gcc.exe -O2 -municode -mwindows -o HUST-Exam-Client.exe launcher.c
 */
#include <windows.h>

/* 用 winnt.h 里的 STATUS_BREAKPOINT / STATUS_ACCESS_VIOLATION，别自己再定义（会重定义告警） */

static void app_exe_path(wchar_t *out, int cap)
{
    wchar_t self[MAX_PATH];
    int dot;
    int i;

    GetModuleFileNameW(NULL, self, MAX_PATH);

    /* 找最后一个点，但只在最后一段文件名里找：目录名里的点不算 */
    dot = -1;
    for (i = 0; self[i] != 0; i++) {
        if (self[i] == L'\\' || self[i] == L'/') dot = -1;
        else if (self[i] == L'.') dot = i;
    }
    if (dot < 0) dot = i;   /* 没有扩展名：整段保留，直接接后缀 */

    self[dot] = 0;
    lstrcpynW(out, self, cap);
    lstrcatW(out, L"-App.exe");
}

static DWORD run_app(const wchar_t *exe, wchar_t *cmdline, BOOL no_sandbox)
{
    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    DWORD code = 0;

    ZeroMemory(&si, sizeof(si));
    si.cb = sizeof(si);
    ZeroMemory(&pi, sizeof(pi));

    if (no_sandbox) {
        SetEnvironmentVariableW(L"HUST_EXAM_NO_SANDBOX", L"1");
    }

    if (!CreateProcessW(exe, cmdline, NULL, NULL, FALSE, 0, NULL, NULL, &si, &pi)) {
        return 0xFFFFFFFFu;
    }

    WaitForSingleObject(pi.hProcess, INFINITE);
    GetExitCodeProcess(pi.hProcess, &code);
    CloseHandle(pi.hProcess);
    CloseHandle(pi.hThread);
    return code;
}

int WINAPI wWinMain(HINSTANCE hInst, HINSTANCE hPrev, PWSTR cmdline, int show)
{
    wchar_t exe[MAX_PATH];
    wchar_t base[32768];
    wchar_t retry[32768];
    DWORD code;

    (void)hInst;
    (void)hPrev;
    (void)show;

    app_exe_path(exe, MAX_PATH);

    lstrcpynW(base, L"\"", 32768);
    lstrcatW(base, exe);
    lstrcatW(base, L"\"");
    if (cmdline != NULL && *cmdline != 0) {
        lstrcatW(base, L" ");
        lstrcatW(base, cmdline);
    }

    /* 第一次：正常（带沙箱） */
    lstrcpynW(retry, base, 32768);
    code = run_app(exe, retry, FALSE);

    if (code == STATUS_BREAKPOINT || code == STATUS_ACCESS_VIOLATION) {
        /* 第二次：降级。命令行的缓冲区会被 CreateProcess 改写，所以每次都要重新拷 */
        lstrcpynW(retry, base, 32768);
        lstrcatW(retry, L" --no-sandbox");
        code = run_app(exe, retry, TRUE);
    }

    return (int)code;
}
