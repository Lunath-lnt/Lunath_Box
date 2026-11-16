// 自 optimization.rs 拆出：进程底层原语（NT API/优先级/亲和性）

use super::*;

pub(crate) fn get_powershell_path() -> String {
    if let Ok(sysroot) = env::var("SystemRoot") {
        let ps_path = format!(r"{}\System32\WindowsPowerShell\v1.0\powershell.exe", sysroot);
        if Path::new(&ps_path).exists() {
            return ps_path;
        }
    }
    "powershell.exe".to_string()
}

const PROCESS_SET_INFORMATION: u32 = 0x0200;
const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
const IDLE_PRIORITY_CLASS: u32 = 0x00000040;
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x00004000;
const REALTIME_PRIORITY_CLASS: u32 = 0x00000100;
const PROCESS_MODE_BACKGROUND_BEGIN: u32 = 0x00100000;
const IO_PRIORITY_VERY_LOW: u32 = 0;
const PROCESS_MEMORY_PRIORITY_NEW: u32 = 0;
const PROCESS_MEMORY_PRIORITY_OLD: u32 = 11;
const MEMORY_PRIORITY_VERY_LOW: u32 = 1;

// ===== 内存列表清理（NtSetSystemInformation / NtQuerySystemInformation）=====
// SystemMemoryListInformation 的各类命令值，与 Mem Reduct 等主流工具一致
pub(crate) const SYSTEM_MEMORY_LIST_INFORMATION: u32 = 80;
pub(crate) const SYSTEM_COMBINE_PHYSICAL_MEMORY_INFORMATION: u32 = 130;
pub(crate) const SYSTEM_REGISTRY_RECONCILIATION_INFORMATION: u32 = 149;
pub(crate) const MEMORY_FLUSH_MODIFIED_LIST: u32 = 3;
pub(crate) const MEMORY_PURGE_STANDBY_LIST: u32 = 4;
pub(crate) const MEMORY_PURGE_LOW_PRIORITY_STANDBY_LIST: u32 = 5;

/// 受保护的系统关键进程（工作集整理时跳过，避免 UI 闪烁 / 服务卡顿）。
/// 工作集收紧现在只处理「本程序自己 + 用户显式勾选的 PID」，这份名单是第二道保险：
/// 即便用户误勾了 explorer / dwm / lsass 这类进程，也不会真的去换出它们的热页。
pub(crate) const PROTECTED_SYSTEM_PROCESSES: &[&str] = &[
    "system",
    "registry",
    "memory compression",
    "smss",
    "csrss",
    "wininit",
    "winlogon",
    "services",
    "lsass",
    "fontdrvhost",
    "dwm",
    "explorer",
    "svchost",
    "dllhost",
    "conhost",
    "sihost",
    "taskhostw",
    "ctfmon",
    "SearchIndexer",
    "MsMpEng",
    "NisSrv",
    "WmiPrvSE",
    "SecurityHealthService",
    "RuntimeBroker",
    "ShellExperienceHost",
    "StartMenuExperienceHost",
    "TextInputHost",
    "backgroundTaskHost",
];

#[link(name = "ntdll")]
extern "system" {
    fn NtSetInformationProcess(
        ProcessHandle: HANDLE,
        ProcessInformationClass: u32,
        ProcessInformation: *const std::ffi::c_void,
        ProcessInformationSize: u32,
    ) -> i32;
    fn NtQueryInformationProcess(
        ProcessHandle: HANDLE,
        ProcessInformationClass: u32,
        ProcessInformation: *mut std::ffi::c_void,
        ProcessInformationSize: u32,
        ReturnLength: *mut u32,
    ) -> i32;
    pub(crate) fn NtSetSystemInformation(
        InformationClass: u32,
        Information: *const std::ffi::c_void,
        Length: u32,
    ) -> i32;
    pub(crate) fn NtQuerySystemInformation(
        SystemInformationClass: u32,
        SystemInformation: *mut std::ffi::c_void,
        SystemInformationLength: u32,
        ReturnLength: *mut u32,
    ) -> i32;
}

#[link(name = "gdi32")]
extern "system" {
    fn D3DKMTSetProcessSchedulingPriorityClass(hProcess: HANDLE, priority: i32) -> i32;
    fn D3DKMTGetProcessSchedulingPriorityClass(hProcess: HANDLE, priority: *mut i32) -> i32;
}

extern "system" {
    fn SetProcessInformation(
        hProcess: HANDLE,
        ProcessInformationClass: u32,
        ProcessInformation: *const std::ffi::c_void,
        ProcessInformationSize: u32,
    ) -> i32;
    fn GetProcessInformation(
        hProcess: HANDLE,
        ProcessInformationClass: u32,
        ProcessInformation: *mut std::ffi::c_void,
        ProcessInformationSize: u32,
    ) -> i32;
}

pub(crate) fn enable_process_efficiency_mode(pid: u32) -> bool {
    unsafe {
        let handle = open_process_any(pid);
        if handle.is_null() {
            return false;
        }

        let mut applied = false;

        // 1) CPU: BELOW_NORMAL 优先级
        if SetPriorityClass(handle, BELOW_NORMAL_PRIORITY_CLASS) != 0 {
            applied = true;
        }

        // 2) 后台 I/O + 内存：先尝试 PROCESS_MODE_BACKGROUND_BEGIN（旧版 Win11）
        if SetPriorityClass(handle, PROCESS_MODE_BACKGROUND_BEGIN) != 0 {
            SetPriorityClass(handle, BELOW_NORMAL_PRIORITY_CLASS);
        } else {
            // Build 26200+：独立 API 逐项设置
            // I/O 优先级 → VeryLow
            let io: u32 = IO_PRIORITY_VERY_LOW;
            let nt = NtSetInformationProcess(
                handle,
                33,
                &io as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
            if nt != 0 {
                log::warn!("I/O priority failed (pid={}, nt={})", pid, nt);
            }

            // 内存优先级 → VeryLow：新 SDK class=0，回退旧 SDK class=11
            let mem: u32 = MEMORY_PRIORITY_VERY_LOW;
            let mut mem_ok = false;
            for cls in &[PROCESS_MEMORY_PRIORITY_NEW, PROCESS_MEMORY_PRIORITY_OLD] {
                if SetProcessInformation(
                    handle,
                    *cls,
                    &mem as *const _ as *const std::ffi::c_void,
                    std::mem::size_of::<u32>() as u32,
                ) != 0
                {
                    mem_ok = true;
                    break;
                }
            }
            if !mem_ok {
                let err = GetLastError();
                log::warn!("Memory priority failed (pid={}, err={})", pid, err);
            }
        }

        CloseHandle(handle);
        applied
    }
}

/// 启用当前进程的 SeDebugPrivilege（管理员令牌默认禁用），
/// 提升打开受保护进程句柄的能力（与任务管理器一致）
pub(crate) fn enable_se_debug_privilege() {
    unsafe {
        use windows_sys::Win32::Foundation::{CloseHandle, LUID};
        use windows_sys::Win32::Security::{
            AdjustTokenPrivileges, LookupPrivilegeValueW, LUID_AND_ATTRIBUTES, SE_PRIVILEGE_ENABLED,
            TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
        };
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, &mut token) == 0
        {
            return;
        }
        let mut luid = LUID {
            LowPart: 0,
            HighPart: 0,
        };
        let name: Vec<u16> = "SeDebugPrivilege\0".encode_utf16().collect();
        if LookupPrivilegeValueW(std::ptr::null(), name.as_ptr(), &mut luid) != 0 {
            let mut tp = TOKEN_PRIVILEGES {
                PrivilegeCount: 1,
                Privileges: [LUID_AND_ATTRIBUTES {
                    Luid: luid,
                    Attributes: SE_PRIVILEGE_ENABLED,
                }],
            };
            AdjustTokenPrivileges(
                token,
                0,
                &mut tp,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            );
        }
        CloseHandle(token);
    }
}

/// 尽力打开目标进程句柄：先用最小权限（最易被放行），
/// 失败后启用 SeDebugPrivilege 并逐步扩大权限，最后尝试完整权限。
pub(crate) fn open_process_any(pid: u32) -> HANDLE {
    unsafe {
        let desired = PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION;
        let handle = OpenProcess(desired, 0, pid);
        if !handle.is_null() {
            return handle;
        }
        enable_se_debug_privilege();
        let wider = PROCESS_SET_INFORMATION
            | PROCESS_QUERY_LIMITED_INFORMATION
            | 0x0008 // PROCESS_QUERY_INFORMATION
            | 0x0400; // PROCESS_SYNCHRONIZE
        let h2 = OpenProcess(wider, 0, pid);
        if !h2.is_null() {
            return h2;
        }
        // 最后尝试完整权限（PROCESS_ALL_ACCESS）
        OpenProcess(0x001FFFFF, 0, pid)
    }
}

/// 当前进程是否以管理员（提升令牌）身份运行
pub(crate) fn is_admin() -> bool {
    unsafe {
        use std::mem::size_of;
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::Security::{
            GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
        };
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return false;
        }
        let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
        let mut ret_len = 0u32;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            &mut elevation as *mut TOKEN_ELEVATION as *mut _,
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut ret_len,
        ) != 0;
        CloseHandle(token);
        ok && elevation.TokenIsElevated != 0
    }
}

pub(crate) fn set_process_low_priority(pid: u32) -> bool {
    unsafe {
        let handle = open_process_any(pid);
        if handle.is_null() {
            return false;
        }
        let ok = SetPriorityClass(handle, IDLE_PRIORITY_CLASS) != 0;
        CloseHandle(handle);
        ok
    }
}

/// 设置进程优先级为实时（对应 .NET ProcessPriorityClass::RealTime）
pub(crate) fn set_process_realtime_priority(pid: u32) -> bool {
    unsafe {
        let handle = open_process_any(pid);
        if handle.is_null() {
            return false;
        }
        let ok = SetPriorityClass(handle, REALTIME_PRIORITY_CLASS) != 0;
        CloseHandle(handle);
        ok
    }
}

/// 设置进程 CPU 亲和性掩码（直接 Win32 API，无需 PowerShell）
/// 失败时用 ntdll 层 NtSetInformationProcess 兜底（任务管理器同款调用路径）
pub(crate) fn set_process_affinity(pid: u32, mask: u64) -> bool {
    unsafe {
        let handle = open_process_any(pid);
        if handle.is_null() {
            return false;
        }
        // SetProcessAffinityMask 第二参数为 usize（ULONG_PTR），64 位系统为 u64
        let mut ok = SetProcessAffinityMask(handle, mask as usize) != 0;
        if !ok {
            let m = mask as usize;
            ok = NtSetInformationProcess(
                handle,
                5, // ProcessAffinityMask
                &m as *const usize as *const std::ffi::c_void,
                std::mem::size_of::<usize>() as u32,
            ) == 0;
        }
        CloseHandle(handle);
        ok
    }
}

// ─── 游戏模式压制原语（快照/恢复用） ───
// 常量与类别编号对齐 Windows 内核与 Pavise：I/O 优先级=33、内存页优先级=39、
// ProcessPowerThrottling=4 / Nt 类=77、GPU 调度优先级类（Idle=0..High=4）。

fn nt_query_u32(handle: HANDLE, class: u32) -> Option<i32> {
    let mut v: i32 = 0;
    unsafe {
        let r = NtQueryInformationProcess(
            handle,
            class,
            &mut v as *mut i32 as *mut std::ffi::c_void,
            4,
            std::ptr::null_mut(),
        );
        if r == 0 {
            Some(v)
        } else {
            None
        }
    }
}

fn nt_set_u32(handle: HANDLE, class: u32, v: i32) -> bool {
    unsafe {
        NtSetInformationProcess(
            handle,
            class,
            &v as *const i32 as *const std::ffi::c_void,
            4,
        ) == 0
    }
}

/// 设置进程优先级类别（NORMAL/BELOW_NORMAL/IDLE 等）
pub(crate) fn set_process_priority_class(pid: u32, class: u32) -> bool {
    unsafe {
        let handle = open_process_any(pid);
        if handle.is_null() {
            return false;
        }
        let ok = SetPriorityClass(handle, class) != 0;
        CloseHandle(handle);
        ok
    }
}

/// 查询进程当前优先级类别
pub(crate) fn query_process_priority(pid: u32) -> Option<u32> {
    use windows_sys::Win32::System::Threading::GetPriorityClass;
    unsafe {
        let handle = open_process_any(pid);
        if handle.is_null() {
            return None;
        }
        let v = GetPriorityClass(handle);
        CloseHandle(handle);
        if v == 0 {
            None
        } else {
            Some(v)
        }
    }
}

/// 查询进程当前 CPU 亲和性掩码
pub(crate) fn query_process_affinity(pid: u32) -> Option<u64> {
    use windows_sys::Win32::System::Threading::GetProcessAffinityMask;
    unsafe {
        let handle = open_process_any(pid);
        if handle.is_null() {
            return None;
        }
        let mut process_mask: usize = 0;
        let mut system_mask: usize = 0;
        let ok = GetProcessAffinityMask(handle, &mut process_mask, &mut system_mask) != 0;
        CloseHandle(handle);
        if ok {
            Some(process_mask as u64)
        } else {
            None
        }
    }
}

/// 设置进程 I/O 优先级（0=VeryLow, 1=Low, 2=Normal, 3=High）
pub(crate) fn set_process_io_priority(pid: u32, priority: i32) -> bool {
    unsafe {
        let handle = open_process_any(pid);
        if handle.is_null() {
            return false;
        }
        let ok = nt_set_u32(handle, 33, priority);
        CloseHandle(handle);
        ok
    }
}

/// 查询进程 I/O 优先级（-1 表示失败）
pub(crate) fn query_process_io_priority(pid: u32) -> Option<i32> {
    unsafe {
        let handle = open_process_any(pid);
        if handle.is_null() {
            return None;
        }
        let v = nt_query_u32(handle, 33);
        CloseHandle(handle);
        v
    }
}

/// 设置进程内存页优先级（1=VeryLow, 2=Low, 3=Medium, 4=High, 5=RealTime）
pub(crate) fn set_process_memory_priority(pid: u32, priority: i32) -> bool {
    unsafe {
        let handle = open_process_any(pid);
        if handle.is_null() {
            return false;
        }
        let ok = nt_set_u32(handle, 39, priority);
        CloseHandle(handle);
        ok
    }
}

/// 查询进程内存页优先级（-1 表示失败）
pub(crate) fn query_process_memory_priority(pid: u32) -> Option<i32> {
    unsafe {
        let handle = open_process_any(pid);
        if handle.is_null() {
            return None;
        }
        let v = nt_query_u32(handle, 39);
        CloseHandle(handle);
        v
    }
}

/// 设置进程 EcoQoS 效率模式（on=true 开启，on=false 关闭）
pub(crate) fn set_process_eco_qos(pid: u32, on: bool) -> bool {
    unsafe {
        let handle = open_process_any(pid);
        if handle.is_null() {
            return false;
        }
        // POWER_THROTTLING_PROCESS_STATE: Version=1(u32), ControlMask(u32), StateMask(u32)
        let state: [u32; 3] = if on { [1, 1, 1] } else { [1, 0, 0] };
        let ok = SetProcessInformation(
            handle,
            4, // ProcessPowerThrottling
            state.as_ptr() as *const std::ffi::c_void,
            std::mem::size_of::<[u32; 3]>() as u32,
        ) != 0;
        CloseHandle(handle);
        ok
    }
}

/// 查询进程 EcoQoS 状态，返回 Some((control_mask, state_mask))；失败返回 None
pub(crate) fn query_process_eco_state(pid: u32) -> Option<(u32, u32)> {
    unsafe {
        let handle = open_process_any(pid);
        if handle.is_null() {
            return None;
        }
        let mut state: [u32; 3] = [1, 0, 0];
        let ok = GetProcessInformation(
            handle,
            4,
            state.as_mut_ptr() as *mut std::ffi::c_void,
            std::mem::size_of::<[u32; 3]>() as u32,
        ) != 0;
        CloseHandle(handle);
        if ok {
            Some((state[1], state[2]))
        } else {
            None
        }
    }
}

/// 设置进程 GPU 调度优先级类（0=Idle, 1=BelowNormal, 2=Normal, 4=High）
pub(crate) fn set_process_gpu_priority(pid: u32, priority: i32) -> bool {
    unsafe {
        let handle = open_process_any(pid);
        if handle.is_null() {
            return false;
        }
        let ok = D3DKMTSetProcessSchedulingPriorityClass(handle, priority) == 0;
        CloseHandle(handle);
        ok
    }
}

/// 查询进程 GPU 调度优先级类（-1 表示失败）
pub(crate) fn query_process_gpu_priority(pid: u32) -> Option<i32> {
    unsafe {
        let handle = open_process_any(pid);
        if handle.is_null() {
            return None;
        }
        let mut v: i32 = -1;
        let ok = D3DKMTGetProcessSchedulingPriorityClass(handle, &mut v) == 0;
        CloseHandle(handle);
        if ok {
            Some(v)
        } else {
            None
        }
    }
}

pub(crate) fn run_bcdedit_admin(args: &str) -> Result<String, String> {
    let ps_script = format!(
        "Start-Process bcdedit -ArgumentList '{}' -Verb RunAs -Wait -WindowStyle Hidden",
        args
    );
    
    let result = Command::new("powershell")
        .args(&["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &ps_script])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    match result {
        Ok(output) => {
            if output.status.success() {
                Ok("命令执行成功".to_string())
            } else {
                let stderr = String::from_utf8_lossy(&output.stderr).to_string();
                Err(format!("执行失败: {}", stderr))
            }
        }
        Err(e) => Err(format!("执行命令失败: {}", e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 一个几乎不可能存在的 PID（Windows PID 为 4 的倍数且远小于该值）。
    /// OpenProcess 对不存在的 PID 只会失败返回，借此验证各原语的「拒绝路径」，
    /// 不会触碰任何真实进程。
    const GHOST_PID: u32 = 4_000_000;

    #[test]
    fn win32_priority_class_constants_match_documented_values() {
        assert_eq!(IDLE_PRIORITY_CLASS, 0x0000_0040);
        assert_eq!(BELOW_NORMAL_PRIORITY_CLASS, 0x0000_4000);
        assert_eq!(REALTIME_PRIORITY_CLASS, 0x0000_0100);
        assert_eq!(PROCESS_MODE_BACKGROUND_BEGIN, 0x0010_0000);
        assert_eq!(PROCESS_SET_INFORMATION, 0x0200);
        assert_eq!(PROCESS_QUERY_LIMITED_INFORMATION, 0x1000);
    }

    /// 内存列表命令值与 Mem Reduct 等主流工具/内核文档一致。
    #[test]
    fn memory_list_command_constants_match_kernel_values() {
        assert_eq!(SYSTEM_MEMORY_LIST_INFORMATION, 80);
        assert_eq!(SYSTEM_COMBINE_PHYSICAL_MEMORY_INFORMATION, 130);
        assert_eq!(SYSTEM_REGISTRY_RECONCILIATION_INFORMATION, 149);
        assert_eq!(MEMORY_FLUSH_MODIFIED_LIST, 3);
        assert_eq!(MEMORY_PURGE_STANDBY_LIST, 4);
        assert_eq!(MEMORY_PURGE_LOW_PRIORITY_STANDBY_LIST, 5);
    }

    #[test]
    fn protected_process_list_is_unique() {
        assert!(!PROTECTED_SYSTEM_PROCESSES.is_empty());
        let mut seen = PROTECTED_SYSTEM_PROCESSES.to_vec();
        seen.sort();
        seen.dedup();
        assert_eq!(seen.len(), PROTECTED_SYSTEM_PROCESSES.len(), "保护名单不应有重复项");
    }

    #[test]
    fn protected_process_list_contains_core_system_processes() {
        for name in [
            "system", "registry", "csrss", "wininit", "winlogon", "lsass", "dwm", "explorer",
            "svchost", "conhost",
        ] {
            assert!(PROTECTED_SYSTEM_PROCESSES.contains(&name), "缺少关键系统进程: {name}");
        }
    }

    #[test]
    fn powershell_path_resolves_to_powershell() {
        let p = get_powershell_path();
        assert!(p.ends_with("powershell.exe"), "实际: {p}");
    }

    #[test]
    fn open_process_fails_for_nonexistent_pid() {
        assert!(open_process_any(GHOST_PID).is_null());
    }

    #[test]
    fn priority_primitives_fail_for_nonexistent_pid() {
        assert!(!set_process_low_priority(GHOST_PID));
        assert!(!set_process_realtime_priority(GHOST_PID));
        assert!(!set_process_priority_class(GHOST_PID, IDLE_PRIORITY_CLASS));
        assert!(!set_process_affinity(GHOST_PID, 1));
    }

    #[test]
    fn query_primitives_return_none_for_nonexistent_pid() {
        assert_eq!(query_process_priority(GHOST_PID), None);
        assert_eq!(query_process_affinity(GHOST_PID), None);
        assert_eq!(query_process_io_priority(GHOST_PID), None);
        assert_eq!(query_process_memory_priority(GHOST_PID), None);
        assert_eq!(query_process_gpu_priority(GHOST_PID), None);
        assert_eq!(query_process_eco_state(GHOST_PID), None);
    }

    #[test]
    fn set_primitives_fail_for_nonexistent_pid() {
        assert!(!set_process_io_priority(GHOST_PID, 0));
        assert!(!set_process_memory_priority(GHOST_PID, 1));
        assert!(!set_process_eco_qos(GHOST_PID, true));
        assert!(!set_process_gpu_priority(GHOST_PID, 2));
    }
}

