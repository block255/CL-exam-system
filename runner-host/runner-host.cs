// runner-host —— 把学生程序放进 AppContainer + Job Object 里跑。
//
// 为什么用 C# 而不是 C：C 版在这台机器上始终拿不到可用的 container（CreateProcess
// 报 87 / 5），而同样的 P/Invoke 顺序在 .NET 里一次就通（见 notes/dev_log/2026-11-19.md §13）。
// Windows 10/11 自带 .NET Framework 4.8，所以不需要额外运行时。
//
// 契约（与 packages/runner-core/src/runner.ts 对齐）：
//
//   runner-host.exe --print-sid [--create]
//   runner-host.exe --print-temp [--create]
//       打印容器身份 SID / 容器自己的 TEMP 目录（`%LOCALAPPDATA%\Packages\hust-exam-runner\AC\Temp`）。
//       **只有这两个入口允许改 profile**：先查注册表里有没有这个 profile 的映射，
//       缺了且给了 --create 才建（创建走跨进程命名互斥，避免并发 create 把 profile 删了重建）。
//       打包脚本与预检用；不给 --create 时缺 profile 直接报错退出 2。
//
//       ★ 判断"profile 在不在"**不能用 derive**：`DeriveAppContainerSidFromAppContainerName`
//       只是把名字哈希成 SID，profile 不存在也照样成功。2026-11-25 的回归就是这么来的
//       （把 derive 当存在性检查 → 创建分支永远走不到 → 干净机器上永远没有 profile →
//       CreateProcess 报 GetLastError=2、退出码 2）。现在的判据是注册表映射：
//       `HKCU\...\AppContainer\Mappings\<sid>` 存在且 `Moniker` 等于容器名。
//
//   runner-host.exe --delete
//       删除本程序自己的容器 profile（`DeleteAppContainerProfile`）。只给测试与人工修复用；
//       正常流程永远不需要删 profile。
//
//   runner-host.exe --exe <path> [--cwd <dir>] [--memory-mb N] [--max-procs N] [--] [args...]
//       在容器里跑 <path>。stdin/stdout/stderr 直通。
//       退出码 = 学生程序的退出码；host 自己出错时 2。
//       ★ 这条路**只 derive、永不 create**：运行期并发起几十个也不会改 profile 的注册与 ACL。
//
// 三个必须留着的东西（都是踩出来的）：
//   1. 三个标准句柄必须可继承，且**确认**可继承；否则容器进程起不来
//      （报 0xC0000142 或 ACCESS_DENIED，都看不出是句柄）。
//   2. 容器 attribute list 用页对齐的内存（VirtualAlloc），不能用普通堆。
//   3. host 自己要有控制台（父进程可能没有），否则子进程去要控制台要不到。
//
// 运行位置：runner-host.exe 必须放在**工作区之外**跑。工作区里的文件带
// AppContainer capability 标记，从它启动的进程已经在半个容器里，再建容器进程会被拒。
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Text;
using System.Threading;
using Microsoft.Win32;

internal static class RunnerHost
{
    /// <summary>
    /// 容器名。默认就是产品用的那个；`HUST_EXAM_CONTAINER_NAME` 只给测试/自检用
    /// —— 守卫测试必须能在"从没建过的名字"上走一遍创建流程，否则永远测不到这条路径
    /// （开发机上的真 profile 是历史遗留，会把它盖住；2026-11-25 就是这么漏掉的）。
    /// </summary>
    private static readonly string ContainerName = ResolveContainerName();

    /// <summary>
    /// 创建 profile 的跨进程互斥。只有"注册表里缺这条映射"时才会走到；正常启动只读注册表。
    /// `Local\` 是同一登录会话，判题器与它拉起的子进程都在里面。
    /// </summary>
    private static readonly string CreateMutexName = @"Local\" + ContainerName + "-profile-create";
    private const int CreateMutexTimeoutMs = 20000;
    /// <summary>`CreateAppContainerProfile` 命中已有 profile 时的 HRESULT（ERROR_ALREADY_EXISTS）。</summary>
    private const int HrAlreadyExists = unchecked((int)0x800700B7);
    /// <summary>注册表里名字 → SID 的映射（系统在创建 profile 时写）。</summary>
    private const string MappingsKey =
        @"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppContainer\Mappings";
    private const int JobObjectExtendedLimitInformation = 9;
    private const uint JOB_OBJECT_LIMIT_PROCESS_MEMORY = 0x00000100;
    private const uint JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x00000008;
    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    private const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
    private const uint CREATE_NO_WINDOW = 0x08000000;
    private const int PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = 0x00020009;
    private const uint HANDLE_FLAG_INHERIT = 1;

    [StructLayout(LayoutKind.Sequential)]
    private struct SECURITY_ATTRIBUTES
    {
        public int nLength;
        public IntPtr lpSecurityDescriptor;
        public int bInheritHandle;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars;
        public int dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct STARTUPINFOEX
    {
        public STARTUPINFO StartupInfo;
        public IntPtr lpAttributeList;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess, hThread;
        public int dwProcessId, dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SECURITY_CAPABILITIES
    {
        public IntPtr AppContainerSid;
        public IntPtr Capabilities;
        public uint CapabilityCount;
        public uint Reserved;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
        public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AllocConsole();

    [DllImport("userenv.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern int CreateAppContainerProfile(string name, string displayName, string description,
        IntPtr capabilities, uint capabilityCount, out IntPtr sid);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern int DeleteAppContainerProfile(string name);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool ConvertSidToStringSid(IntPtr sid, out IntPtr str);

    [DllImport("advapi32.dll")]
    private static extern IntPtr FreeSid(IntPtr sid);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr h);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute,
        IntPtr value, IntPtr size, IntPtr prev, IntPtr ret);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern void DeleteProcThreadAttributeList(IntPtr list);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr VirtualAlloc(IntPtr addr, UIntPtr size, uint allocType, uint protect);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CreatePipe(out IntPtr rd, out IntPtr wr, ref SECURITY_ATTRIBUTES attrs, uint size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr sa,
        uint disp, uint flags, IntPtr tmpl);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GetStdHandle(int which);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcess(string app, StringBuilder cmdline, IntPtr pa, IntPtr ta,
        bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr h, uint ms);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr h, out uint code);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr h);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateJobObject(IntPtr sa, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint len);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    private static int Main(string[] args)
    {
        string exe = null;
        string cwd = null;
        int memoryMb = 0;
        int maxProcs = 0;
        bool printSid = false;
        bool printTemp = false;
        bool create = false;
        bool delete = false;
        int i = 0;

        while (i < args.Length)
        {
            string a = args[i];
            if (a == "--print-sid") { printSid = true; i++; continue; }
            if (a == "--print-temp") { printTemp = true; i++; continue; }
            if (a == "--create") { create = true; i++; continue; }
            if (a == "--delete") { delete = true; i++; continue; }
            if (a == "--exe" && i + 1 < args.Length) { exe = args[++i]; i++; continue; }
            if (a == "--cwd" && i + 1 < args.Length) { cwd = args[++i]; i++; continue; }
            if (a == "--memory-mb" && i + 1 < args.Length) { memoryMb = int.Parse(args[++i]); i++; continue; }
            if (a == "--max-procs" && i + 1 < args.Length) { maxProcs = int.Parse(args[++i]); i++; continue; }
            if (a == "--") { i++; break; }
            break;
        }

        // 只给测试与人工修复用：删掉我们这个 profile（正常流程永远不需要）
        if (delete)
        {
            int hrDelete = DeleteAppContainerProfile(ContainerName);
            if (hrDelete == 0) { Console.WriteLine("deleted " + ContainerName); return 0; }
            if (hrDelete == unchecked((int)0x80070002)) { Console.WriteLine("nothing to delete"); return 0; }
            Console.Error.WriteLine("runner-host: DeleteAppContainerProfile 失败 (hr=0x" + hrDelete.ToString("X8") + ")");
            return 2;
        }

        if (printSid || printTemp)
        {
            IntPtr printSidValue = ContainerSid(create);
            if (printTemp)
            {
                try { Directory.CreateDirectory(AcTempDir()); }
                catch (Exception error)
                {
                    Console.Error.WriteLine("runner-host: 建不了容器 TEMP 目录（" + error.Message + "）");
                    return 2;
                }
                Console.WriteLine(AcTempDir());
            }
            if (printSid) Console.WriteLine(SidToString(printSidValue));
            return 0;
        }

        if (exe == null)
        {
            Console.Error.WriteLine("runner-host: --exe is required (or --print-sid / --print-temp)");
            return 2;
        }

        // 父进程可能没有控制台；容器子进程会去要一个，要不到就起不来
        AllocConsole();

        // ★ 运行期只 derive：缺 profile 就报错退出，绝不在这里重建（并发重建会打断别的编译/用例）
        IntPtr sid = ContainerSid(false);
        IntPtr job = MakeJob(memoryMb, maxProcs);

        string rest = "";
        for (int k = i; k < args.Length; k++) rest += " \"" + args[k] + "\"";
        StringBuilder cmd = new StringBuilder("\"" + exe + "\"" + rest);

        IntPtr stdin = InheritableStd(-10, 0x80000000);   // STD_INPUT_HANDLE,  GENERIC_READ
        IntPtr stdout = InheritableStd(-11, 0x40000000);  // STD_OUTPUT_HANDLE, GENERIC_WRITE
        IntPtr stderr = InheritableStd(-12, 0x40000000);  // STD_ERROR_HANDLE

        STARTUPINFOEX si = new STARTUPINFOEX();
        si.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
        si.StartupInfo.dwFlags = 0x00000100; // STARTF_USESTDHANDLES
        si.StartupInfo.hStdInput = stdin;
        si.StartupInfo.hStdOutput = stdout;
        si.StartupInfo.hStdError = stderr;

        IntPtr attrSize = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref attrSize);
        // 页对齐：普通堆在这条路上会拒绝（ERROR_INVALID_PARAMETER 87）
        IntPtr list = VirtualAlloc(IntPtr.Zero, (UIntPtr)(attrSize.ToInt64() + 64), 0x3000, 0x04);
        if (list == IntPtr.Zero) Fail("VirtualAlloc");
        IntPtr passSize = attrSize;
        if (!InitializeProcThreadAttributeList(list, 1, 0, ref passSize)) Fail("InitializeProcThreadAttributeList");
        si.lpAttributeList = list;

        SECURITY_CAPABILITIES caps = new SECURITY_CAPABILITIES();
        caps.AppContainerSid = sid;
        caps.Capabilities = IntPtr.Zero;
        caps.CapabilityCount = 0;
        caps.Reserved = 0;
        IntPtr capsPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SECURITY_CAPABILITIES)));
        Marshal.StructureToPtr(caps, capsPtr, false);
        if (!UpdateProcThreadAttribute(list, 0, (IntPtr)PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
                capsPtr, (IntPtr)Marshal.SizeOf(typeof(SECURITY_CAPABILITIES)), IntPtr.Zero, IntPtr.Zero))
        {
            Fail("UpdateProcThreadAttribute");
        }

        PROCESS_INFORMATION pi = new PROCESS_INFORMATION();
        bool ok = CreateProcess(exe, cmd, IntPtr.Zero, IntPtr.Zero, true,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW, IntPtr.Zero, cwd, ref si, out pi);
        if (!ok)
        {
            int err = Marshal.GetLastWin32Error();
            Console.Error.WriteLine("runner-host: CreateProcess failed (GetLastError=" + err + ")");
            if (err == 5)
            {
                Console.Error.WriteLine("  hint: run this exe from OUTSIDE the workspace. Files inside it");
                Console.Error.WriteLine("        carry an AppContainer capability mark; a process started");
                Console.Error.WriteLine("        from such a file cannot create a container process.");
            }
            return 2;
        }

        if (!AssignProcessToJobObject(job, pi.hProcess))
        {
            // 进程可能已经自己退了；Job 只影响资源上限，不因此判失败
            Console.Error.WriteLine("runner-host: warning: AssignProcessToJobObject failed (" +
                                    Marshal.GetLastWin32Error() + ")");
        }
        CloseHandle(pi.hThread);

        WaitForSingleObject(pi.hProcess, 0xFFFFFFFF);
        uint code;
        GetExitCodeProcess(pi.hProcess, out code);
        CloseHandle(pi.hProcess);
        CloseHandle(job);  // KILL_ON_JOB_CLOSE：到这里整棵树都保证没了
        DeleteProcThreadAttributeList(list);
        return unchecked((int)code);
    }

    private static void Fail(string what)
    {
        Console.Error.WriteLine("runner-host: " + what + " failed (GetLastError=" + Marshal.GetLastWin32Error() + ")");
        Environment.Exit(2);
    }

    /// <summary>
    /// 容器身份 SID。**存在性看注册表映射，不看 derive**：derive 只是名字哈希，
    /// profile 不存在也成功（2026-11-25 的回归就是把它当成了存在性检查）。
    /// 创建走跨进程命名互斥——并发 create 会让 Windows 把 profile 删了重建，
    /// 那几秒里 AC\Temp 没有容器 SID 的写权限，撞上的编译/用例就白跑（2026-11-24 的坑）。
    /// </summary>
    private static IntPtr ContainerSid(bool allowCreate)
    {
        IntPtr sid = DeriveSid();
        if (sid == IntPtr.Zero) Fail("DeriveAppContainerSidFromAppContainerName");

        if (ProfileRegistered(sid))
        {
            EnsureProfileDirs(sid);
            return sid;
        }

        if (!allowCreate)
        {
            Console.Error.WriteLine("runner-host: 容器 profile '" + ContainerName +
                                    "' 还没有创建（运行期不现场创建；先跑一次预检）");
            Environment.Exit(2);
        }

        Mutex mutex = new Mutex(false, CreateMutexName);
        bool locked = false;
        int lastHr = 0;
        try
        {
            try { locked = mutex.WaitOne(CreateMutexTimeoutMs); }
            catch (AbandonedMutexException) { locked = true; }
            if (!locked)
            {
                Console.Error.WriteLine("runner-host: 等容器 profile 创建锁超时");
                Environment.Exit(2);
            }

            // 拿到锁再看一次注册表：可能别的进程刚建好
            if (!ProfileRegistered(sid))
            {
                for (int attempt = 1; attempt <= 3; attempt++)
                {
                    if (attempt > 1) Thread.Sleep(200);
                    IntPtr created;
                    lastHr = CreateAppContainerProfile(ContainerName, ContainerName, "HUST exam sandbox",
                        IntPtr.Zero, 0, out created);
                    // ERROR_ALREADY_EXISTS 也算成功：并发下另一个进程可能刚建好
                    if (lastHr == 0 || lastHr == HrAlreadyExists) break;
                }
                if (lastHr != 0 && lastHr != HrAlreadyExists)
                {
                    Console.Error.WriteLine("runner-host: CreateAppContainerProfile 失败 (hr=0x" + lastHr.ToString("X8") + ")");
                    Environment.Exit(2);
                }
                // 建完必须真的能在注册表里看到映射，否则就是半截状态——宁可现在报错，也别到 CreateProcess 才炸
                if (!ProfileRegistered(sid))
                {
                    Console.Error.WriteLine("runner-host: profile 建完但注册表里没有映射 (hr=0x" + lastHr.ToString("X8") + ")");
                    Environment.Exit(2);
                }
            }
        }
        finally
        {
            if (locked) mutex.ReleaseMutex();
            mutex.Dispose();
        }
        EnsureProfileDirs(sid);
        return sid;
    }

    /// <summary>
    /// profile 是否真的注册过：`HKCU\…\AppContainer\Mappings\<SID>` 存在、且 `Moniker` 就是容器名。
    /// 读注册表失败按"没注册"处理（创建路径会把 ERROR_ALREADY_EXISTS 当成功，不会误建）。
    /// </summary>
    private static bool ProfileRegistered(IntPtr sid)
    {
        try
        {
            string keyName = MappingsKey + @"\" + SidToString(sid);
            using (RegistryKey key = Registry.CurrentUser.OpenSubKey(keyName))
            {
                if (key == null) return false;
                string moniker = key.GetValue("Moniker") as string;
                return string.IsNullOrEmpty(moniker)
                    || string.Equals(moniker, ContainerName, StringComparison.OrdinalIgnoreCase);
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("runner-host: 读不了 profile 注册表（" + error.Message + "），按未注册处理");
            return false;
        }
    }

    private static IntPtr DeriveSid()
    {
        IntPtr sid;
        DeriveAppContainerSidFromAppContainerName(ContainerName, out sid);
        return sid;
    }

    /// <summary>容器自己的 TEMP：系统在容器里把 TMP/TEMP 指到这里，编译器的临时文件也写这里。</summary>
    private static string AcTempDir()
    {
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        return Path.Combine(local, "Packages", ContainerName, "AC", "Temp");
    }

    /// <summary>
    /// 确保容器 profile 的目录在（AC\Temp 缺了 gcc 就编不了）。
    /// `AC` 是**这次新建的**（profile 目录被删过）时补授容器 SID——否则它只有用户权限，
    /// 容器进程会起不来。正常的 profile 由 Windows 创建，本来就带这条 ACE。
    /// </summary>
    private static void EnsureProfileDirs(IntPtr sid)
    {
        string ac = Path.GetDirectoryName(AcTempDir());
        bool createdAc = !Directory.Exists(ac);
        foreach (string sub in new string[] { "Temp", "INetCache", "INetCookies", "INetHistory" })
        {
            try { Directory.CreateDirectory(Path.Combine(ac, sub)); }
            catch { /* 建不了就没法编译，由预检的写探针 / gcc 的报错说话 */ }
        }
        if (createdAc) GrantContainerAce(ac, sid);
    }

    /// <summary>给目录补一条容器 SID 的继承 ACE（只在目录是新建的时候调用）。</summary>
    private static void GrantContainerAce(string dir, IntPtr sid)
    {
        try
        {
            DirectoryInfo info = new DirectoryInfo(dir);
            DirectorySecurity security = info.GetAccessControl();
            security.AddAccessRule(new FileSystemAccessRule(
                new System.Security.Principal.SecurityIdentifier(sid),
                FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                PropagationFlags.None,
                AccessControlType.Allow));
            info.SetAccessControl(security);
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("runner-host: 给新建的 AC 目录补容器权限失败（" + error.Message + "）");
        }
    }

    /// <summary>容器名：默认产品用；`HUST_EXAM_CONTAINER_NAME` 只给测试/自检换名字用。</summary>
    private static string ResolveContainerName()
    {
        string fromEnv = Environment.GetEnvironmentVariable("HUST_EXAM_CONTAINER_NAME");
        if (!string.IsNullOrWhiteSpace(fromEnv)) return fromEnv.Trim();
        return "hust-exam-runner";
    }

    private static string SidToString(IntPtr sid)
    {
        IntPtr text;
        if (!ConvertSidToStringSid(sid, out text)) Fail("ConvertSidToStringSid");
        string s = Marshal.PtrToStringUni(text);
        LocalFree(text);
        return s;
    }

    /// <summary>可继承的标准句柄。确认不了可继承就换 NUL —— 不可继承的句柄会让容器进程起不来。</summary>
    private static IntPtr InheritableStd(int which, uint access)
    {
        IntPtr h = GetStdHandle(which);
        if (h != IntPtr.Zero && h != (IntPtr)(-1))
        {
            if (SetHandleInformation(h, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)) return h;
        }
        SECURITY_ATTRIBUTES sa = new SECURITY_ATTRIBUTES();
        sa.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES));
        sa.bInheritHandle = 1;
        IntPtr saPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)));
        Marshal.StructureToPtr(sa, saPtr, false);
        return CreateFile("NUL", access, 3, saPtr, 3, 0, IntPtr.Zero);
    }

    private static IntPtr MakeJob(int memoryMb, int maxProcs)
    {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) Fail("CreateJobObject");

        JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if (memoryMb > 0)
        {
            info.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_PROCESS_MEMORY;
            info.ProcessMemoryLimit = (UIntPtr)((ulong)memoryMb * 1024UL * 1024UL);
        }
        if (maxProcs > 0)
        {
            info.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
            info.BasicLimitInformation.ActiveProcessLimit = (uint)maxProcs;
        }

        int len = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        IntPtr ptr = Marshal.AllocHGlobal(len);
        Marshal.StructureToPtr(info, ptr, false);
        if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ptr, (uint)len)) Fail("SetInformationJobObject");
        Marshal.FreeHGlobal(ptr);
        return job;
    }
}
