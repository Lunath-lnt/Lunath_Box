// 自 optimization.rs 拆出：内存上限/深度清理/自动清理/启动清理配置

use super::*;

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct MemoryLimitOption {
    pub id: String,
    pub label: String,
    pub limit_gb: f64,
    pub min_physical_gb: f64,
}

#[derive(serde::Serialize)]
pub struct MemoryLimitStatus {
    pub physical_memory_gb: f64,
    pub physical_memory_mb: u64,
    pub current_limit_mb: Option<u64>,
    pub available_options: Vec<MemoryLimitOption>,
}

#[derive(serde::Serialize)]
pub struct MemoryLimitResult {
    pub success: bool,
    pub message: String,
    pub limit_mb: Option<u64>,
    pub requires_restart: bool,
}

pub(crate) fn get_physical_memory_mb() -> u64 {
    let mut sys = System::new_all();
    sys.refresh_all();
    sys.total_memory() / 1024 / 1024
}

fn get_memory_limit_options_internal() -> Vec<MemoryLimitOption> {
    vec![
        MemoryLimitOption {
            id: "7.9gb".to_string(),
            label: "7.9 GB".to_string(),
            limit_gb: 7.9,
            min_physical_gb: 0.0,
        },
        MemoryLimitOption {
            id: "11.9gb".to_string(),
            label: "11.9 GB".to_string(),
            limit_gb: 11.9,
            min_physical_gb: 0.0,
        },
        MemoryLimitOption {
            id: "13.9gb".to_string(),
            label: "13.9 GB".to_string(),
            limit_gb: 13.9,
            min_physical_gb: 0.0,
        },
        MemoryLimitOption {
            id: "15.9gb".to_string(),
            label: "15.9 GB".to_string(),
            limit_gb: 15.9,
            min_physical_gb: 0.0,
        },
    ]
}

fn get_current_memory_limit() -> Option<u64> {
    if !cfg!(target_os = "windows") {
        return None;
    }

    let result = Command::new("bcdedit")
        .args(["/enum", "{current}"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    match result {
        Ok(output) => {
            let stdout = String::from_utf8_lossy(&output.stdout).to_string();
            for line in stdout.lines() {
                let lower_line = line.to_lowercase();
                if lower_line.contains("removememory") {
                    let parts: Vec<&str> = line.split_whitespace().collect();
                    for part in parts.iter().rev() {
                        if let Ok(value) = part.parse::<u64>() {
                            return Some(value);
                        }
                    }
                }
            }
            None
        }
        Err(_) => None,
    }
}

#[tauri::command]
pub async fn get_memory_limit_options() -> Vec<MemoryLimitOption> {
    get_memory_limit_options_internal()
}

#[tauri::command]
pub async fn get_memory_limit_status() -> Result<MemoryLimitStatus, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    let physical_memory_mb = get_physical_memory_mb();
    let physical_memory_gb = physical_memory_mb as f64 / 1024.0;
    let current_limit_mb = get_current_memory_limit();
    let all_options = get_memory_limit_options_internal();

    let available_options: Vec<MemoryLimitOption> = all_options
        .into_iter()
        .filter(|opt| opt.min_physical_gb <= physical_memory_gb)
        .collect();

    Ok(MemoryLimitStatus {
        physical_memory_gb,
        physical_memory_mb,
        current_limit_mb,
        available_options,
    })
}

#[tauri::command]
pub async fn set_memory_limit(limit_gb: f64) -> Result<MemoryLimitResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    let physical_memory_mb = get_physical_memory_mb();
    let physical_memory_gb = physical_memory_mb as f64 / 1024.0;

    if !limit_gb.is_finite() || limit_gb <= 0.0 {
        return Err("限制值必须是大于 0 的有效数字".to_string());
    }

    let limit_mb = (limit_gb * 1024.0) as u64;

    if limit_gb >= physical_memory_gb {
        return Err(format!(
            "限制值 ({:.1} GB) 不能大于或等于物理内存 ({:.1} GB)",
            limit_gb, physical_memory_gb
        ));
    }

    let remove_mb = physical_memory_mb.saturating_sub(limit_mb);
    let args = format!("/set \"{{current}}\" removememory {}", remove_mb);

    match run_bcdedit_admin(&args) {
        Ok(_) => Ok(MemoryLimitResult {
            success: true,
            message: format!("内存限制已设置为 {:.1} GB，需要重启生效", limit_gb),
            limit_mb: Some(limit_mb),
            requires_restart: true,
        }),
        Err(e) => Err(format!("设置内存限制失败: {}。请以管理员身份运行应用。", e)),
    }
}

#[tauri::command]
pub async fn restore_memory_limit() -> Result<MemoryLimitResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    let args = "/deletevalue \"{current}\" removememory";

    match run_bcdedit_admin(args) {
        Ok(_) => Ok(MemoryLimitResult {
            success: true,
            message: "内存限制已恢复默认，需要重启生效".to_string(),
            limit_mb: None,
            requires_restart: true,
        }),
        Err(e) => Err(format!("恢复内存限制失败: {}。请以管理员身份运行应用。", e)),
    }
}

#[derive(serde::Serialize)]
pub struct DetailedMemoryInfo {
    pub physical_total: u64,
    pub physical_used: u64,
    pub physical_available: u64,
    pub virtual_total: u64,
    pub virtual_used: u64,
    pub virtual_available: u64,
    pub working_set_total: u64,
    pub working_set_used: u64,
    pub working_set_available: u64,
}

#[derive(serde::Serialize)]
pub struct MemoryCleanupResult {
    pub success: bool,
    pub message: String,
    pub freed_mb: u64,
}

/// 各内存列表的实时大小（页数换算为 MB），用于清理项勾选前的容量展示
/// available=false 表示当前进程权限不足（需管理员运行），容量不可见
#[derive(serde::Serialize)]
pub struct MemoryListSizes {
    pub available: bool,
    pub zeroed_mb: u64,
    pub free_mb: u64,
    pub standby_mb: u64,
    pub modified_mb: u64,
    pub combined_mb: u64,
}

/// NtQuerySystemInformation(SystemMemoryListInformation=80) 返回的结构（winternl.h 公开定义）
#[repr(C)]
struct SystemMemoryListInformation {
    zero_page_count: usize,
    free_page_count: usize,
    modified_page_count: usize,
    modified_no_write_page_count: usize,
    standby_page_count: usize,
    standby_cache_normal_priority: usize,
    standby_cache_system_priority: usize,
    standby_cache_reserve_priority: usize,
    standby_cache_code_priority: usize,
    modified_no_write_cache_normal_priority: usize,
    modified_no_write_cache_system_priority: usize,
    modified_no_write_cache_reserve_priority: usize,
    modified_no_write_cache_code_priority: usize,
    standby_repurposed_count: usize,
    combines_page_count: usize,
}

const PAGE_SIZE: usize = 4096;

fn pages_to_mb(pages: usize) -> u64 {
    (pages as u64) * (PAGE_SIZE as u64) / 1024 / 1024
}

/// 启用 SeProfileSingleProcessPrivilege（查询/下发内存列表命令所需，管理员进程持有但默认禁用）
fn enable_profile_single_process_privilege() -> bool {
    use windows_sys::Win32::Security::{
        AdjustTokenPrivileges, LookupPrivilegeValueW, LUID_AND_ATTRIBUTES, SE_PRIVILEGE_ENABLED,
        TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Threading::OpenProcessToken;
    unsafe {
        let mut token: HANDLE = std::mem::zeroed();
        if OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY,
            &mut token,
        ) == 0
        {
            return false;
        }
        let mut luid: windows_sys::Win32::Foundation::LUID = std::mem::zeroed();
        let name: Vec<u16> = "SeProfileSingleProcessPrivilege".encode_utf16().collect();
        if LookupPrivilegeValueW(std::ptr::null(), name.as_ptr(), &mut luid) == 0 {
            CloseHandle(token);
            return false;
        }
        let tp = TOKEN_PRIVILEGES {
            PrivilegeCount: 1,
            Privileges: [LUID_AND_ATTRIBUTES {
                Luid: luid,
                Attributes: SE_PRIVILEGE_ENABLED,
            }],
        };
        let ok =
            AdjustTokenPrivileges(token, 0, &tp, 0, std::ptr::null_mut(), std::ptr::null_mut());
        CloseHandle(token);
        ok != 0 && GetLastError() == 0
    }
}

/// 查询各内存列表大小（待机 / 修改 / 组合 / 空闲），失败返回 available=false
#[tauri::command]
pub async fn get_memory_list_sizes() -> Result<MemoryListSizes, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }
    unsafe {
        // 查询系统内存列表需要 SeProfileSingleProcessPrivilege，先尝试启用
        enable_profile_single_process_privilege();

        let mut info: SystemMemoryListInformation = std::mem::zeroed();
        let mut ret_len: u32 = 0;
        let status = NtQuerySystemInformation(
            SYSTEM_MEMORY_LIST_INFORMATION,
            &mut info as *mut _ as *mut std::ffi::c_void,
            std::mem::size_of::<SystemMemoryListInformation>() as u32,
            &mut ret_len,
        );
        if status < 0 {
            // 权限不足（非管理员运行）时返回 available=false，前端显示 "--" 而非误导性的 0
            return Ok(MemoryListSizes {
                available: false,
                zeroed_mb: 0,
                free_mb: 0,
                standby_mb: 0,
                modified_mb: 0,
                combined_mb: 0,
            });
        }
        Ok(MemoryListSizes {
            available: true,
            zeroed_mb: pages_to_mb(info.zero_page_count),
            free_mb: pages_to_mb(info.free_page_count),
            standby_mb: pages_to_mb(info.standby_page_count),
            modified_mb: pages_to_mb(info.modified_page_count + info.modified_no_write_page_count),
            combined_mb: pages_to_mb(info.combines_page_count),
        })
    }
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct AutoCleanConfig {
    pub enabled: bool,
    pub interval_seconds: u64,
    pub threshold_mb: u64,
    pub clean_type: String,
}

use tauri_plugin_store::StoreExt;

static AUTO_CLEAN_CONFIG: Mutex<Option<AutoCleanConfig>> = Mutex::new(None);
static AUTO_CLEAN_GENERATION: AtomicU64 = AtomicU64::new(0);

#[tauri::command]
pub async fn get_detailed_memory_status() -> Result<DetailedMemoryInfo, String> {
    let mut sys = System::new();
    sys.refresh_memory();

    let physical_total = sys.total_memory() / 1024 / 1024;
    let physical_available = sys.available_memory() / 1024 / 1024;
    let physical_used = physical_total - physical_available;

    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    // 原生获取虚拟内存 + 全进程工作集总和（GlobalMemoryStatusEx + EnumProcesses），无需 PowerShell
    let mut virtual_total: u64 = 0;
    let mut virtual_available: u64 = 0;
    let mut working_set_used: u64 = 0;

    unsafe {
        let mut status: MEMORYSTATUSEX = std::mem::zeroed();
        status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if GlobalMemoryStatusEx(&mut status) != 0 {
            virtual_total = status.ullTotalPageFile / 1024 / 1024;
            virtual_available = status.ullAvailPageFile / 1024 / 1024;
        }

        let mut pids: [u32; 8192] = [0; 8192];
        let mut needed: u32 = 0;
        if K32EnumProcesses(
            pids.as_mut_ptr(),
            std::mem::size_of_val(&pids) as u32,
            &mut needed,
        ) != 0
        {
            let count = ((needed as usize) / std::mem::size_of::<u32>()).min(pids.len());
            let access = PROCESS_QUERY_INFORMATION | PROCESS_VM_READ;
            let pmc_size = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
            for &pid in &pids[..count] {
                if pid == 0 {
                    continue;
                }
                let handle = OpenProcess(access, 0, pid);
                if handle.is_null() {
                    continue;
                }
                let mut pmc: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
                if K32GetProcessMemoryInfo(handle, &mut pmc, pmc_size) != 0 {
                    working_set_used += (pmc.WorkingSetSize / 1024 / 1024) as u64;
                }
                CloseHandle(handle);
            }
        }
    }

    let virtual_used = virtual_total.saturating_sub(virtual_available);
    let working_set_total = physical_total;
    let working_set_available = working_set_total.saturating_sub(working_set_used);

    Ok(DetailedMemoryInfo {
        physical_total,
        physical_used,
        physical_available,
        virtual_total,
        virtual_used,
        virtual_available,
        working_set_total,
        working_set_used,
        working_set_available,
    })
}

#[repr(C)]
struct MemoryPurgeStandbyListCommand {
    next: *mut std::ffi::c_void,
    command: u32,
}

/// 执行一条内存列表清理命令（SystemMemoryListInformation 下发给内核），需要管理员权限
fn purge_memory_list_command(command: u32) -> bool {
    unsafe {
        let mut cmd = MemoryPurgeStandbyListCommand {
            next: std::ptr::null_mut(),
            command,
        };
        NtSetSystemInformation(
            SYSTEM_MEMORY_LIST_INFORMATION,
            &mut cmd as *mut _ as *const std::ffi::c_void,
            std::mem::size_of::<MemoryPurgeStandbyListCommand>() as u32,
        ) == 0
    }
}

/// 原生清空待机列表（standby list），需要管理员权限，失败返回 false
fn purge_standby_list_native() -> bool {
    purge_memory_list_command(MEMORY_PURGE_STANDBY_LIST)
}

/// 合并内存列表（Win10+，物理内存去重）
fn combine_memory_lists_native() -> bool {
    unsafe {
        #[repr(C)]
        struct MemoryCombineInformationEx {
            pages_combined: usize,
            pages_combined_failures: usize,
        }
        let mut info: MemoryCombineInformationEx = std::mem::zeroed();
        NtSetSystemInformation(
            SYSTEM_COMBINE_PHYSICAL_MEMORY_INFORMATION,
            &mut info as *mut _ as *const std::ffi::c_void,
            std::mem::size_of::<MemoryCombineInformationEx>() as u32,
        ) == 0
    }
}

/// 刷新注册表缓存（Win8.1+）
fn flush_registry_cache_native() -> bool {
    unsafe {
        NtSetSystemInformation(
            SYSTEM_REGISTRY_RECONCILIATION_INFORMATION,
            std::ptr::null(),
            0,
        ) == 0
    }
}

/// 回收系统文件缓存（压低上限再恢复）
fn reclaim_file_cache_native() {
    unsafe {
        SetSystemFileCacheSize(usize::MAX, usize::MAX, 0);
        thread::sleep(Duration::from_millis(400));
        SetSystemFileCacheSize(usize::MAX, usize::MAX, 1);
    }
}

/// 原生清理待机内存（standby 文件缓存 + 待机列表），无需 PowerShell
pub(crate) fn clean_standby_memory_inner() -> u64 {
    let before = get_memory_info();

    // 1) 清空待机列表（管理员权限下生效）
    let purged = purge_standby_list_native();

    // 2) 回收系统文件缓存
    reclaim_file_cache_native();

    if !purged {
        unsafe {
            // 权限不足时回退：收紧当前进程工作集（原逻辑兜底，保证至少执行一次清理动作）
            let handle = GetCurrentProcess();
            SetProcessWorkingSetSize(handle, usize::MAX, usize::MAX);
        }
    }

    let after = get_memory_info();
    after.available.saturating_sub(before.available)
}

/// 按勾选项执行内存清理，返回释放的 MB。items 支持：
/// standby / low_pri_standby / modified / registry / combined / file_cache / working_set
/// 列表 purge、文件缓存回收、工作集整理三类动作并行执行，缩短总耗时
fn clean_items_inner(items: &[String]) -> u64 {
    let before = get_memory_info();

    let mut purge_cmds: Vec<u32> = Vec::new();
    let mut has_file_cache = false;
    let mut has_working_set = false;

    for item in items {
        match item.as_str() {
            "standby" => purge_cmds.push(MEMORY_PURGE_STANDBY_LIST),
            "low_pri_standby" => purge_cmds.push(MEMORY_PURGE_LOW_PRIORITY_STANDBY_LIST),
            "modified" => purge_cmds.push(MEMORY_FLUSH_MODIFIED_LIST),
            "registry" => {
                flush_registry_cache_native();
            }
            "combined" => {
                combine_memory_lists_native();
            }
            "file_cache" => has_file_cache = true,
            "working_set" => has_working_set = true,
            _ => {}
        }
    }

    std::thread::scope(|s| {
        if !purge_cmds.is_empty() {
            s.spawn(move || {
                for cmd in purge_cmds {
                    purge_memory_list_command(cmd);
                }
            });
        }
        if has_file_cache {
            s.spawn(|| {
                reclaim_file_cache_native();
            });
        }
        if has_working_set {
            s.spawn(|| {
                // 勾选项里的 working_set 也只收紧本程序：不再动无关进程的工作集
                trim_working_set_inner(&[]);
            });
        }
    });

    let after = get_memory_info();
    after.available.saturating_sub(before.available)
}

/// 进程名是否在受保护名单内（两侧都转小写再比，不含 .exe）
fn is_protected_process_name(name: &str) -> bool {
    // 先整体转小写再剥 .exe：否则 "EXPLORER.EXE" 这类大写后缀剥不掉、
    // 名单里混合大小写条目（MsMpEng 等）永远匹配不上，白名单形同虚设
    let lowered = name.trim().to_lowercase();
    let name = lowered.strip_suffix(".exe").unwrap_or(&lowered).trim();
    PROTECTED_SYSTEM_PROCESSES
        .iter()
        .any(|p| name == p.to_lowercase())
}

/// 收紧工作集：只处理「本程序自己 + 用户显式勾选的 PID」，其余进程一律不碰。
/// 跳过的还有正在运行的游戏进程（滤镜名单）与受保护的系统关键进程（名单二次保险）。
/// 以前这里遍历全部 PID 无差别 EmptyWorkingSet，会把无关进程的热页换出，
/// 用户体感就是「清理完之后系统更卡」，本次改动把这个行为彻底去掉。
pub(crate) fn trim_working_set_inner(target_pids: &[u32]) -> u64 {
    // 收集正在运行的滤镜名单游戏进程，避免游戏刚启动就被砍工作集
    let mut sys = System::new();
    sys.refresh_processes();
    let game_pids = crate::game_filter::running_game_pids(&sys);

    let self_pid = std::process::id();
    // 处理队列 = 自身 + 用户显式勾选（去重、去掉 0）
    let mut targets: Vec<u32> = vec![self_pid];
    for &pid in target_pids {
        if pid != 0 && !targets.contains(&pid) {
            targets.push(pid);
        }
    }

    unsafe {
        let access = PROCESS_QUERY_INFORMATION | PROCESS_SET_QUOTA | PROCESS_VM_READ;
        let pmc_size = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;

        // 多线程并行收紧（最多 8 路，目标很少时自动收敛成单路），各线程本地累加释放量
        let worker_count = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .clamp(1, 8)
            .min(targets.len());
        let chunk_size = targets.len().div_ceil(worker_count);
        let freed: Mutex<u64> = Mutex::new(0);

        let game_pids_ref = &game_pids;
        std::thread::scope(|s| {
            for chunk in targets.chunks(chunk_size.max(1)) {
                let freed_ref = &freed;
                s.spawn(move || {
                    let mut local_freed: u64 = 0;
                    for &pid in chunk {
                        // 勾选的进程也避开正在运行的游戏：刚启动就被砍工作集会掉帧
                        if pid != self_pid && game_pids_ref.contains(&pid) {
                            continue;
                        }
                        let handle = OpenProcess(access, 0, pid);
                        if handle.is_null() {
                            continue;
                        }
                        // 受保护的系统关键进程跳过（explorer / dwm / svchost / lsass 等）
                        let mut name_buf: [u16; 260] = [0; 260];
                        let name_len = K32GetProcessImageFileNameW(
                            handle,
                            name_buf.as_mut_ptr(),
                            name_buf.len() as u32,
                        );
                        if name_len > 0 && name_len < name_buf.len() as u32 {
                            let path = String::from_utf16_lossy(&name_buf[..name_len as usize]);
                            let stem = std::path::Path::new(&path)
                                .file_stem()
                                .map(|s| s.to_string_lossy().to_string())
                                .unwrap_or_default();
                            if is_protected_process_name(&stem) {
                                CloseHandle(handle);
                                continue;
                            }
                        }
                        let mut pmc_before: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
                        if K32GetProcessMemoryInfo(handle, &mut pmc_before, pmc_size) == 0 {
                            CloseHandle(handle);
                            continue;
                        }
                        EmptyWorkingSet(handle);
                        let mut pmc_after: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
                        K32GetProcessMemoryInfo(handle, &mut pmc_after, pmc_size);
                        CloseHandle(handle);
                        if pmc_before.WorkingSetSize > pmc_after.WorkingSetSize {
                            local_freed += ((pmc_before.WorkingSetSize - pmc_after.WorkingSetSize)
                                / 1024
                                / 1024) as u64;
                        }
                    }
                    *freed_ref.lock().unwrap() += local_freed;
                });
            }
        });

        freed.into_inner().unwrap()
    }
}

#[tauri::command]
pub async fn clean_standby_memory() -> Result<MemoryCleanupResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    let freed = clean_standby_memory_inner();

    Ok(MemoryCleanupResult {
        success: true,
        message: if freed > 0 {
            format!("待机内存清理完成，释放 {} MB", freed)
        } else {
            "待机内存已清理".to_string()
        },
        freed_mb: freed,
    })
}

/// 收紧工作集。为兼容旧前端保留了原命令名，但语义已收敛为「只清本程序自己」，
/// 想清别的进程必须走 trim_memory_selected_pids 显式传 PID。
#[tauri::command]
pub async fn trim_system_working_set() -> Result<MemoryCleanupResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    let freed = trim_working_set_inner(&[]);

    Ok(MemoryCleanupResult {
        success: true,
        message: if freed > 0 {
            format!("本程序工作集已收紧，释放 {} MB", freed)
        } else {
            "本程序工作集已收紧".to_string()
        },
        freed_mb: freed,
    })
}

/// 工作集收紧的可选目标（供「清理前先预览将影响的进程数」使用）
#[derive(serde::Serialize)]
pub struct MemoryTrimTarget {
    pub pid: u32,
    pub name: String,
    pub memory_mb: f64,
    /// 是否为当前程序自身（自身总是会被清理）
    pub is_self: bool,
}

/// 列出可以被安全收紧工作集的进程：跳过系统关键进程与运行中的游戏进程。
/// 前端拿它做勾选列表，并在执行前展示「将影响 N 个进程」的预览。
#[tauri::command]
pub async fn get_memory_trim_targets() -> Result<Vec<MemoryTrimTarget>, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }
    let mut sys = System::new();
    sys.refresh_processes_specifics(sysinfo::ProcessRefreshKind::everything().with_memory());
    let self_pid = std::process::id();
    let mut out: Vec<MemoryTrimTarget> = Vec::new();
    for (pid, proc_) in sys.processes() {
        let pid = pid.as_u32();
        let name = proc_.name().to_string();
        if name.is_empty() || is_protected_process_name(&name) {
            continue;
        }
        out.push(MemoryTrimTarget {
            pid,
            name,
            memory_mb: proc_.memory() as f64 / 1024.0 / 1024.0,
            is_self: pid == self_pid,
        });
    }
    // 占用大的排前面，用户一眼能看到「清了能省最多内存」的进程
    out.sort_by(|a, b| {
        b.memory_mb
            .partial_cmp(&a.memory_mb)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    out.truncate(300);
    Ok(out)
}

/// 只对「本程序自己 + pids 里显式勾选的进程」收紧工作集；pids 为空即只清本程序
#[tauri::command]
pub async fn trim_memory_selected_pids(pids: Vec<u32>) -> Result<MemoryCleanupResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }
    let freed = trim_working_set_inner(&pids);
    Ok(MemoryCleanupResult {
        success: true,
        message: if freed > 0 {
            format!("已收紧本程序与所选进程的工作集，释放 {} MB", freed)
        } else {
            "工作集已收紧".to_string()
        },
        freed_mb: freed,
    })
}

/// 本程序自身的内存占用（工作集 / 私有提交 / 峰值工作集），单位 MB
#[derive(serde::Serialize)]
pub struct SelfMemoryUsage {
    pub working_set_mb: u64,
    pub private_mb: u64,
    pub peak_working_set_mb: u64,
}

#[tauri::command]
pub async fn get_self_memory_usage() -> Result<SelfMemoryUsage, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }
    unsafe {
        let handle = GetCurrentProcess();
        let mut pmc: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
        let size = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        if K32GetProcessMemoryInfo(handle, &mut pmc, size) == 0 {
            return Err("读取本程序内存占用失败".to_string());
        }
        Ok(SelfMemoryUsage {
            working_set_mb: (pmc.WorkingSetSize / 1024 / 1024) as u64,
            // PagefileUsage 即私有提交（Private Bytes），反映本程序真实占用的物理内存
            private_mb: (pmc.PagefileUsage / 1024 / 1024) as u64,
            peak_working_set_mb: (pmc.PeakWorkingSetSize / 1024 / 1024) as u64,
        })
    }
}

/// 按勾选项执行内存清理。items 支持：
/// standby / low_pri_standby / modified / registry / combined / file_cache / working_set
#[tauri::command]
pub async fn clean_memory_selected(items: Vec<String>) -> Result<MemoryCleanupResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }
    if items.is_empty() {
        return Err("未选择任何清理项".to_string());
    }

    let freed = clean_items_inner(&items);

    Ok(MemoryCleanupResult {
        success: true,
        message: if freed > 0 {
            format!("内存清理完成，释放 {} MB", freed)
        } else {
            "内存已清理".to_string()
        },
        freed_mb: freed,
    })
}

/// 自动清理的 clean_type → 具体清理项列表。
/// 新增清理规则在此登记，与 clean_items_inner 支持的类型保持一致。
fn clean_type_items(clean_type: &str) -> Vec<String> {
    match clean_type {
        // 全量：待机列表 + 低优先级待机 + 已修改页 + 注册表缓存 + 合并列表 + 文件缓存 + 工作集
        "all" => vec![
            "standby".to_string(),
            "low_pri_standby".to_string(),
            "modified".to_string(),
            "registry".to_string(),
            "combined".to_string(),
            "file_cache".to_string(),
            "working_set".to_string(),
        ],
        "standby" => vec!["standby".to_string()],
        "low_pri_standby" => vec!["low_pri_standby".to_string()],
        "modified" => vec!["modified".to_string()],
        "registry" => vec!["registry".to_string()],
        "combined" => vec!["combined".to_string()],
        "file_cache" => vec!["file_cache".to_string()],
        "working_set" => vec!["working_set".to_string()],
        "items" => {
            // 跟随用户勾选的清理项
            let cfg = MEMORY_CLEAN_CONFIG
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            cfg.as_ref()
                .map(|c| c.items.clone())
                .unwrap_or_else(default_memory_clean_items)
        }
        _ => Vec::new(),
    }
}

fn auto_clean_loop(config: AutoCleanConfig, generation: u64) {
    use std::time::Instant;

    const CHECK_INTERVAL_SECS: u64 = 5;
    let mut last_clean_time = Instant::now();

    loop {
        if AUTO_CLEAN_GENERATION.load(Ordering::Relaxed) != generation {
            break;
        }

        thread::sleep(Duration::from_secs(CHECK_INTERVAL_SECS));

        if AUTO_CLEAN_GENERATION.load(Ordering::Relaxed) != generation {
            break;
        }

        let mem_info = get_memory_info();
        let elapsed = last_clean_time.elapsed().as_secs();
        let interval_reached = elapsed >= config.interval_seconds;
        let threshold_reached = mem_info.used >= config.threshold_mb;

        if interval_reached || threshold_reached {
            // clean_type → 具体清理项；新增清理规则在 clean_type_items 里登记，
            // 与 clean_items_inner 支持的类型保持一致（v13.2.0 扩充了规则集）。
            let items = clean_type_items(&config.clean_type);
            if !items.is_empty() {
                clean_items_inner(&items);
            }
            last_clean_time = Instant::now();
        }
    }
}

#[tauri::command]
pub async fn start_auto_clean(config: AutoCleanConfig) -> Result<(), String> {
    let gen = AUTO_CLEAN_GENERATION.fetch_add(1, Ordering::Relaxed) + 1;

    let mut cfg = AUTO_CLEAN_CONFIG.lock().map_err(|e| e.to_string())?;
    *cfg = Some(config.clone());
    drop(cfg);

    thread::spawn(move || {
        auto_clean_loop(config, gen);
    });

    Ok(())
}

#[tauri::command]
pub async fn stop_auto_clean() -> Result<(), String> {
    AUTO_CLEAN_GENERATION.fetch_add(1, Ordering::Relaxed);
    let mut cfg = AUTO_CLEAN_CONFIG.lock().map_err(|e| e.to_string())?;
    *cfg = None;
    Ok(())
}

#[tauri::command]
pub async fn get_auto_clean_config() -> Result<Option<AutoCleanConfig>, String> {
    let cfg = AUTO_CLEAN_CONFIG.lock().map_err(|e| e.to_string())?;
    Ok(cfg.clone())
}

// ===== 内存清理勾选项配置（持久化到 memory_clean_config.json）=====

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, Default)]
pub struct MemoryCleanConfig {
    #[serde(default)]
    pub items: Vec<String>,
}

static MEMORY_CLEAN_CONFIG: Mutex<Option<MemoryCleanConfig>> = Mutex::new(None);

/// 默认勾选项：待机列表 + 系统文件缓存 + 低优先级待机 + 进程工作集
/// 工作集整理带白名单保护（跳过系统关键进程与游戏进程），可安全默认开启
fn default_memory_clean_items() -> Vec<String> {
    vec![
        "standby".to_string(),
        "file_cache".to_string(),
        "low_pri_standby".to_string(),
        "working_set".to_string(),
    ]
}

fn load_memory_clean_config(app: &tauri::AppHandle) -> MemoryCleanConfig {
    match app.store("memory_clean_config.json") {
        Ok(store) => {
            if let Some(value) = store.get("config") {
                if let Ok(config) = serde_json::from_value::<MemoryCleanConfig>(value) {
                    return config;
                }
            }
        }
        Err(e) => {
            log::warn!("Failed to open memory_clean_config store: {}", e);
        }
    }
    MemoryCleanConfig {
        items: default_memory_clean_items(),
    }
}

fn save_memory_clean_config(app: &tauri::AppHandle, config: &MemoryCleanConfig) {
    match app.store("memory_clean_config.json") {
        Ok(store) => {
            store.set("config", serde_json::to_value(config).unwrap());
            if let Err(e) = store.save() {
                log::error!("Failed to save memory_clean_config: {}", e);
            }
        }
        Err(e) => {
            log::error!("Failed to open memory_clean_config store for saving: {}", e);
        }
    }
}

#[tauri::command]
pub async fn get_memory_clean_config(_app: tauri::AppHandle) -> Result<MemoryCleanConfig, String> {
    let cfg = MEMORY_CLEAN_CONFIG.lock().map_err(|e| e.to_string())?;
    Ok(cfg.clone().unwrap_or_else(|| MemoryCleanConfig {
        items: default_memory_clean_items(),
    }))
}

#[tauri::command]
pub async fn set_memory_clean_config(
    app: tauri::AppHandle,
    items: Vec<String>,
) -> Result<MemoryCleanConfig, String> {
    // 空数组视为恢复默认
    let items = if items.is_empty() {
        default_memory_clean_items()
    } else {
        items
    };
    let config = MemoryCleanConfig { items };
    {
        let mut lock = MEMORY_CLEAN_CONFIG.lock().map_err(|e| e.to_string())?;
        *lock = Some(config.clone());
    }
    save_memory_clean_config(&app, &config);
    Ok(config)
}

/// 应用启动时调用：恢复持久化的勾选项配置
pub async fn init_memory_clean_config(app: tauri::AppHandle) -> Result<(), String> {
    let config = load_memory_clean_config(&app);
    {
        let mut lock = MEMORY_CLEAN_CONFIG.lock().map_err(|e| e.to_string())?;
        *lock = Some(config.clone());
    }
    log::info!("[内存清理] 已恢复勾选项配置: {:?}", config.items);
    Ok(())
}

// ===== 游戏启动时自动清理内存 =====

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, Default)]
pub struct GameStartCleanConfig {
    pub enabled: bool,
}

static GAME_START_CLEAN_CONFIG: Mutex<Option<GameStartCleanConfig>> = Mutex::new(None);
static GAME_START_CLEAN_GENERATION: AtomicU64 = AtomicU64::new(0);

fn load_game_start_clean_config(app: &tauri::AppHandle) -> GameStartCleanConfig {
    match app.store("game_start_clean.json") {
        Ok(store) => {
            if let Some(value) = store.get("config") {
                if let Ok(config) = serde_json::from_value::<GameStartCleanConfig>(value) {
                    return config;
                }
            }
        }
        Err(e) => {
            log::warn!("Failed to open game_start_clean store: {}", e);
        }
    }
    GameStartCleanConfig::default()
}

fn save_game_start_clean_config(app: &tauri::AppHandle, config: &GameStartCleanConfig) {
    match app.store("game_start_clean.json") {
        Ok(store) => {
            store.set("config", serde_json::to_value(config).unwrap());
            if let Err(e) = store.save() {
                log::error!("Failed to save game_start_clean config: {}", e);
            }
        }
        Err(e) => {
            log::error!("Failed to open game_start_clean store for saving: {}", e);
        }
    }
}

/// 后台轮询：检测到滤镜名单内游戏启动时自动清理一次内存（完整清理）
fn game_start_clean_loop(generation: u64) {
    let mut system = System::new();
    let mut was_running = false;
    loop {
        if GAME_START_CLEAN_GENERATION.load(Ordering::Relaxed) != generation {
            break;
        }
        thread::sleep(Duration::from_secs(2));
        if GAME_START_CLEAN_GENERATION.load(Ordering::Relaxed) != generation {
            break;
        }

        let enabled = {
            let cfg = GAME_START_CLEAN_CONFIG
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            cfg.as_ref().map(|c| c.enabled).unwrap_or(false)
        };
        if !enabled {
            was_running = false;
            continue;
        }

        system.refresh_processes();
        let running = crate::game_filter::any_game_running(&system);
        if running && !was_running {
            // 按用户勾选的清理项执行（工作集整理已带白名单，游戏进程不会被砍）
            let items = {
                let cfg = MEMORY_CLEAN_CONFIG
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                cfg.as_ref()
                    .map(|c| c.items.clone())
                    .unwrap_or_else(default_memory_clean_items)
            };
            clean_items_inner(&items);
            log::info!("[游戏启动清理] 检测到滤镜名单游戏启动，已按勾选项自动清理一次内存");
        }
        was_running = running;
    }
}

#[tauri::command]
pub async fn get_game_start_clean_config(
    _app: tauri::AppHandle,
) -> Result<GameStartCleanConfig, String> {
    let cfg = GAME_START_CLEAN_CONFIG.lock().map_err(|e| e.to_string())?;
    Ok(cfg.clone().unwrap_or_default())
}

#[tauri::command]
pub async fn set_game_start_clean_config(
    app: tauri::AppHandle,
    enabled: bool,
) -> Result<GameStartCleanConfig, String> {
    let config = GameStartCleanConfig { enabled };
    {
        let mut lock = GAME_START_CLEAN_CONFIG.lock().map_err(|e| e.to_string())?;
        *lock = Some(config.clone());
    }
    save_game_start_clean_config(&app, &config);

    let gen = GAME_START_CLEAN_GENERATION.fetch_add(1, Ordering::Relaxed) + 1;
    if enabled {
        thread::spawn(move || {
            let _ = std::panic::catch_unwind(|| game_start_clean_loop(gen));
        });
        log::info!("[游戏启动清理] 已开启");
    } else {
        log::info!("[游戏启动清理] 已关闭");
    }
    Ok(config)
}

/// 应用启动时调用：恢复持久化配置，开启时启动后台轮询
pub async fn init_game_start_clean(app: tauri::AppHandle) -> Result<(), String> {
    let config = load_game_start_clean_config(&app);
    {
        let mut lock = GAME_START_CLEAN_CONFIG.lock().map_err(|e| e.to_string())?;
        *lock = Some(config.clone());
    }
    if config.enabled {
        let gen = GAME_START_CLEAN_GENERATION.fetch_add(1, Ordering::Relaxed) + 1;
        thread::spawn(move || {
            let _ = std::panic::catch_unwind(|| game_start_clean_loop(gen));
        });
        log::info!("[游戏启动清理] 已根据持久化配置启动后台轮询");
    }
    Ok(())
}

// ===== ACE 自动检测与优化 =====

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pages_to_mb_conversions() {
        assert_eq!(pages_to_mb(0), 0);
        assert_eq!(pages_to_mb(256), 1); // 256 * 4KB = 1MB
        assert_eq!(pages_to_mb(257), 1); // 整除截断
        assert_eq!(pages_to_mb(100), 0);
        assert_eq!(pages_to_mb(262_144), 1024); // 1GB
    }

    /// 白名单小写条目必须能命中（带/不带 .exe、任意大小写的进程名主体）。
    #[test]
    fn protected_process_names_match_lowercase_entries() {
        assert!(is_protected_process_name("explorer"));
        assert!(is_protected_process_name("explorer.exe"));
        assert!(is_protected_process_name("EXPLORER"));
        assert!(is_protected_process_name("svchost"));
        assert!(is_protected_process_name("svchost.exe"));
        assert!(is_protected_process_name("dwm"));
        assert!(is_protected_process_name("lsass"));
        assert!(is_protected_process_name("services"));
        assert!(is_protected_process_name("memory compression"));
        assert!(is_protected_process_name("Memory Compression"));
        assert!(is_protected_process_name("registry"));
    }

    /// 回归：名单里的混合大小写条目此前永远匹配不上（两侧未统一转小写），
    /// Defender / SearchIndexer 等会被误收紧工作集；大写 .EXE 后缀此前也剥不掉。
    #[test]
    fn protected_process_names_match_mixed_case_entries() {
        for name in [
            "MsMpEng",
            "msmpeng",
            "MSMPENG.EXE",
            "SearchIndexer",
            "WmiPrvSE",
            "RuntimeBroker",
            "StartMenuExperienceHost",
            "TextInputHost",
            "backgroundTaskHost",
            "EXPLORER.EXE",
        ] {
            assert!(is_protected_process_name(name), "应命中保护名单: {name}");
        }
        assert!(!is_protected_process_name("notepad"));
    }

    #[test]
    fn unprotected_process_names_do_not_match() {
        assert!(!is_protected_process_name("notepad"));
        assert!(!is_protected_process_name("chrome"));
        assert!(!is_protected_process_name("game.exe"));
        assert!(!is_protected_process_name(""));
        // ".exe" 只按精确后缀剥离，"explorer.exe.old" 不是受保护进程
        assert!(!is_protected_process_name("explorer.exe.old"));
    }

    #[test]
    fn memory_limit_options_shape() {
        let opts = get_memory_limit_options_internal();
        assert_eq!(opts.len(), 4);
        assert_eq!(opts[0].id, "7.9gb");
        assert_eq!(opts[1].id, "11.9gb");
        assert_eq!(opts[2].id, "13.9gb");
        assert_eq!(opts[3].id, "15.9gb");
        // 严格升序
        for w in opts.windows(2) {
            assert!(w[0].limit_gb < w[1].limit_gb, "选项应按容量升序");
        }
        assert!(opts.iter().all(|o| o.min_physical_gb == 0.0));
    }

    #[test]
    fn default_memory_clean_items_are_known_types() {
        let items = default_memory_clean_items();
        assert_eq!(
            items,
            vec![
                "standby".to_string(),
                "file_cache".to_string(),
                "low_pri_standby".to_string(),
                "working_set".to_string()
            ]
        );
    }

    #[test]
    fn memory_clean_config_serde_roundtrip() {
        let cfg = MemoryCleanConfig {
            items: vec!["standby".into(), "combined".into()],
        };
        let json = serde_json::to_string(&cfg).unwrap();
        let back: MemoryCleanConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.items, vec!["standby", "combined"]);
        // items 字段带 #[serde(default)]：缺省时为空数组
        let empty: MemoryCleanConfig = serde_json::from_str("{}").unwrap();
        assert!(empty.items.is_empty());
    }

    #[test]
    fn auto_clean_config_serde_roundtrip() {
        let cfg = AutoCleanConfig {
            enabled: true,
            interval_seconds: 600,
            threshold_mb: 8192,
            clean_type: "all".to_string(),
        };
        let json = serde_json::to_string(&cfg).unwrap();
        let back: AutoCleanConfig = serde_json::from_str(&json).unwrap();
        assert!(back.enabled);
        assert_eq!(back.interval_seconds, 600);
        assert_eq!(back.threshold_mb, 8192);
        assert_eq!(back.clean_type, "all");
    }

    // ===== 输入校验拒绝路径（校验失败时绝不执行清理/不触达 bcdedit）=====

    #[tokio::test]
    async fn clean_memory_selected_rejects_empty_items() {
        let err = clean_memory_selected(vec![])
            .await
            .err()
            .expect("应被输入校验拒绝");
        assert_eq!(err, "未选择任何清理项");
    }

    #[tokio::test]
    async fn set_memory_limit_rejects_value_above_physical() {
        // 1e9 GB 远超任何物理内存，必须在调用 bcdedit 之前被拒绝
        let err = set_memory_limit(1.0e9)
            .await
            .err()
            .expect("应被输入校验拒绝");
        assert!(err.contains("不能大于或等于物理内存"), "实际: {err}");
    }
}
