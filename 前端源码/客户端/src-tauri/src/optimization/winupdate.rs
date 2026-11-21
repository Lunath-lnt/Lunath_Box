// 自 optimization.rs 拆出：服务控制与 Windows 更新启停（含 schtasks/系统 DLL 改名）

use super::*;

#[derive(serde::Serialize)]
pub struct PerfTweakResult {
    pub success: bool,
    pub message: String,
}

/// 通用 PowerShell 脚本执行工具：将脚本写入临时 .ps1 文件并通过 -File 参数执行，
/// 避免 Windows 命令行长度限制（错误 206）。
fn run_ps_script(script: &str) -> Result<std::process::Output, String> {
    let ps_path = get_powershell_path();
    let tmp_dir = std::env::temp_dir();
    let script_path = tmp_dir.join(format!("lunathbox_{}.ps1", std::process::id()));
    fs::write(&script_path, script).map_err(|e| format!("写入临时脚本失败: {}", e))?;
    let result = Command::new(&ps_path)
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            &script_path.to_string_lossy(),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("执行命令失败: {}", e));
    let _ = fs::remove_file(&script_path);
    result
}

/// 执行 PowerShell 脚本并返回统一结果，自动处理权限错误
pub(crate) fn run_simple_feature(script: &str) -> Result<PerfTweakResult, String> {
    let result = run_ps_script(script)?;
    if result.status.success() {
        Ok(PerfTweakResult {
            success: true,
            message: "操作成功".to_string(),
        })
    } else {
        let stderr = String::from_utf8_lossy(&result.stderr).to_string();
        let stdout = String::from_utf8_lossy(&result.stdout).to_string();
        let err_msg = if !stderr.trim().is_empty() {
            stderr.trim().to_string()
        } else {
            stdout.trim().to_string()
        };
        let lower = err_msg.to_lowercase();
        if lower.contains("access denied")
            || lower.contains("denied")
            || lower.contains("拒绝访问")
            || lower.contains("权限不足")
        {
            Err("需要管理员权限，请以管理员身份运行 LunathBox".to_string())
        } else {
            Err(format!("操作失败: {}", err_msg))
        }
    }
}

// === Windows Update Disable/Enable (Pure Rust, no PowerShell) ===

/// Convert a Rust string to a null-terminated wide string for Windows API calls.
fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Helper: clear failure actions for a service (prevents auto-restart/reboot).
/// Uses sc.exe to reset failure actions.
fn clear_service_failure_actions(service_name: &str) -> Result<(), String> {
    // sc.exe failure <svc> reset=0 actions=""
    let result = std::process::Command::new("sc.exe")
        .args(["failure", service_name, "reset=", "0", "actions=", ""])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("执行 sc.exe 失败: {}", e))?;

    if !result.status.success() {
        let err = String::from_utf8_lossy(&result.stderr);
        if !err.trim().is_empty() && !err.contains("FAIL") {
            // Non-fatal for some services
            log::info!("sc.exe failure {} 输出: {}", service_name, err.trim());
        }
    }
    Ok(())
}

/// Helper: set a service start type.
/// Preferred method: `sc.exe config` — goes through the SCM (Service Control Manager)
/// official API, which updates the service configuration reliably even for ACL-protected
/// services (wuauserv/UsoSvc/WaaSMedicSvc are owned by TrustedInstaller). Direct reg add
/// on those keys is silently ignored in some environments (reg add returns 0 but the
/// value is unchanged), which is exactly the bug we observed.
/// start_type: 2=auto, 3=demand, 4=disabled
/// Returns Err if the start type could not be set (so callers don't claim success).
fn set_service_start_reg(service_name: &str, start_type: u32) -> Result<(), String> {
    let type_str = match start_type {
        2 => "auto",
        3 => "demand",
        4 => "disabled",
        _ => return Err(format!("未知的启动类型: {}", start_type)),
    };

    // Method 1: sc.exe config (SCM API) — the official & reliable way.
    // NOTE: "start=" and the value MUST be separate args. sc.exe parses them as
    // two tokens ("start= disabled"); a single "start= disabled" arg would be
    // quoted by Rust and rejected with "无效 start= 参数".
    let sc_output = std::process::Command::new("sc.exe")
        .args(["config", service_name, "start=", type_str])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("执行 sc.exe config 失败: {}", e))?;

    if sc_output.status.success() {
        let out = String::from_utf8_lossy(&sc_output.stdout);
        let err = String::from_utf8_lossy(&sc_output.stderr);
        log::info!(
            "sc.exe config {} start={} 输出: {} {}",
            service_name,
            type_str,
            out.trim(),
            err.trim()
        );
        // Verify through the registry (SCM writes Start there as well).
        if get_service_start(service_name) == Some(start_type) {
            log::info!(
                "服务 {} Start={} 设置成功 (sc config)",
                service_name,
                start_type
            );
            return Ok(());
        }
        log::warn!(
            "sc.exe config 后注册表 Start 仍为 {:?}，尝试 reg add",
            get_service_start(service_name)
        );
    } else {
        let err = String::from_utf8_lossy(&sc_output.stderr);
        let out = String::from_utf8_lossy(&sc_output.stdout);
        log::warn!(
            "sc.exe config {} start= {} 失败: {} {}",
            service_name,
            type_str,
            out.trim(),
            err.trim()
        );
    }

    // Method 2 (fallback): direct reg add, retried up to 3 times with verification.
    // Note: for TrustedInstaller-protected keys this may silently no-op; WaaSMedicSvc
    // is fully covered by the DLL rename step in disable_windows_update instead.
    let cmd = format!(
        "reg add \"HKLM\\SYSTEM\\CurrentControlSet\\Services\\{}\" /v Start /t REG_DWORD /d {} /f",
        service_name, start_type
    );
    let mut last_msg = String::new();
    for attempt in 1..=3 {
        let output = std::process::Command::new("cmd.exe")
            .args(["/c", &cmd])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("执行 cmd/reg 失败: {}", e))?;

        if output.status.success() {
            let after = get_service_start(service_name);
            log::info!(
                "reg add 尝试 {} 后 {} Start = {:?}",
                attempt,
                service_name,
                after
            );
            if after == Some(start_type) {
                log::info!(
                    "服务 {} Start={} 设置成功 (reg add)",
                    service_name,
                    start_type
                );
                return Ok(());
            }
            last_msg = format!("写入后 Start = {:?}", after);
        } else {
            last_msg = String::from_utf8_lossy(&output.stderr).trim().to_string();
        }
        thread::sleep(Duration::from_millis(200 * attempt as u64));
    }
    Err(format!(
        "设置服务 {} Start={} 失败: {}",
        service_name, start_type, last_msg
    ))
}

/// Helper: control a service (stop/start).
/// For STOP, it sends the stop control and waits (with retries) until the service
/// actually reaches the STOPPED state, so the running check reflects reality.
unsafe fn control_service(service_name: &str, control: u32) -> Result<(), String> {
    use windows_sys::Win32::System::Services::{
        CloseServiceHandle, ControlService, OpenSCManagerW, OpenServiceW, QueryServiceStatus,
        StartServiceW, SC_MANAGER_CONNECT, SERVICE_CONTINUE_PENDING, SERVICE_CONTROL_STOP,
        SERVICE_PAUSED, SERVICE_PAUSE_PENDING, SERVICE_QUERY_STATUS, SERVICE_RUNNING,
        SERVICE_START, SERVICE_START_PENDING, SERVICE_STOP, SERVICE_STOPPED, SERVICE_STOP_PENDING,
    };

    let scm = OpenSCManagerW(std::ptr::null(), std::ptr::null(), SC_MANAGER_CONNECT);
    if scm.is_null() {
        return Err("无法打开 SCM (服务控制)".to_string());
    }

    let svc_name = to_wide(service_name);
    let access = if control == SERVICE_CONTROL_STOP {
        SERVICE_STOP | SERVICE_QUERY_STATUS
    } else {
        SERVICE_START | SERVICE_QUERY_STATUS
    };
    let svc = OpenServiceW(scm, svc_name.as_ptr(), access);
    if svc.is_null() {
        CloseServiceHandle(scm);
        // Service not found or not accessible – not fatal for disable
        return Ok(());
    }

    let mut status: windows_sys::Win32::System::Services::SERVICE_STATUS = std::mem::zeroed();

    if control == SERVICE_CONTROL_STOP {
        let _ = QueryServiceStatus(svc, &mut status);
        // Skip if already stopped
        if status.dwCurrentState == SERVICE_STOPPED {
            CloseServiceHandle(svc);
            CloseServiceHandle(scm);
            return Ok(());
        }

        // Send stop control, retrying while it is still stopping
        for _ in 0..3 {
            if status.dwCurrentState == SERVICE_STOPPED {
                break;
            }
            if status.dwCurrentState != SERVICE_STOP_PENDING {
                let mut s = std::mem::zeroed();
                ControlService(svc, SERVICE_CONTROL_STOP, &mut s);
            }
            // Wait for the stop to progress (wait up to ~30s total)
            for _ in 0..20 {
                thread::sleep(Duration::from_millis(250));
                let _ = QueryServiceStatus(svc, &mut status);
                if status.dwCurrentState == SERVICE_STOPPED {
                    break;
                }
                // Stop pending may need multiple wait hints; keep polling
                if status.dwCurrentState == SERVICE_RUNNING
                    || status.dwCurrentState == SERVICE_START_PENDING
                    || status.dwCurrentState == SERVICE_CONTINUE_PENDING
                    || status.dwCurrentState == SERVICE_PAUSE_PENDING
                    || status.dwCurrentState == SERVICE_PAUSED
                {
                    break; // stop attempt apparently failed / not progressing; try again
                }
            }
            if status.dwCurrentState == SERVICE_STOPPED {
                break;
            }
        }
    } else {
        // Start
        StartServiceW(svc, 0, std::ptr::null_mut());
        // Wait for start to complete
        for _ in 0..20 {
            thread::sleep(Duration::from_millis(250));
            let _ = QueryServiceStatus(svc, &mut status);
            if status.dwCurrentState == SERVICE_RUNNING || status.dwCurrentState == SERVICE_STOPPED
            {
                break;
            }
        }
    }

    CloseServiceHandle(svc);
    CloseServiceHandle(scm);
    Ok(())
}

/// Helper: kill a process by name.
fn kill_process(name: &str) {
    let _ = std::process::Command::new("taskkill")
        .args(["/f", "/im", name])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
}

/// Helper: disable or enable Windows Update scheduled tasks via schtasks.exe (no PowerShell).
/// Tasks that Windows refuses to toggle (e.g. "Refresh Group Policy Cache" is
/// TrustedInstaller-protected and can NEVER be disabled by any tool) are skipped with
/// a warning instead of failing the whole operation — same behavior as Winhance.
fn schtasks_wu_tasks(enable: bool) -> Result<(), String> {
    let sch_action = if enable { "/enable" } else { "/disable" };

    // One full query to get task name + current status.
    // CSV format: "TaskName","Next Run Time","Status"
    let query = std::process::Command::new("schtasks")
        .args(["/query", "/fo", "csv", "/nh"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    let out = match query {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).to_string(),
        _ => {
            log::warn!("schtasks /query 失败，无法处理计划任务");
            return Ok(());
        }
    };

    // Collect tasks belonging to WU-related folders, with their current status.
    let mut tasks: Vec<(String, String)> = Vec::new();
    for line in out.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let lower = line.to_lowercase();
        if !(lower.contains("windowsupdate")
            || lower.contains("updateorchestrator")
            || lower.contains("waasmedic")
            || lower.contains("updateassistant")
            || lower.contains("installservice"))
        {
            continue;
        }
        let fields: Vec<&str> = line.split(',').collect();
        if fields.len() < 3 {
            continue;
        }
        let name = fields[0].trim().trim_matches('"').to_string();
        let status = fields[2].trim().trim_matches('"').to_string();
        if name.is_empty() {
            continue;
        }
        if !tasks.iter().any(|(n, _)| n == &name) {
            tasks.push((name, status));
        }
    }

    log::info!("找到 {} 个 Windows Update 相关计划任务", tasks.len());

    if tasks.is_empty() {
        log::warn!("未找到任何 Windows Update 计划任务，跳过");
        return Ok(());
    }

    let mut skipped: Vec<String> = Vec::new();
    let mut changed: usize = 0;
    let mut already: usize = 0;

    for (task_path, status) in &tasks {
        // schtasks output language depends on system locale (Disabled / 已禁用).
        let is_disabled = status.eq_ignore_ascii_case("Disabled") || status == "已禁用";
        let is_ready = status.eq_ignore_ascii_case("Ready") || status == "就绪";
        // Skip tasks already in the desired state (fast path, no schtasks call).
        if enable && is_disabled {
            log::info!("计划任务 {} 已禁用，需启用", task_path);
        } else if (enable && is_ready) || (!enable && is_disabled) {
            already += 1;
            continue;
        }

        let result = std::process::Command::new("schtasks")
            .args(["/change", "/tn", task_path, sch_action])
            .creation_flags(CREATE_NO_WINDOW)
            .output();

        match result {
            Ok(output) => {
                if output.status.success() {
                    log::info!("schtasks {} {} -> 成功", sch_action, task_path);
                    changed += 1;
                } else {
                    let out_str = String::from_utf8_lossy(&output.stdout);
                    let err_str = String::from_utf8_lossy(&output.stderr);
                    log::warn!(
                        "schtasks {} {} -> {} {}",
                        sch_action,
                        task_path,
                        out_str.trim(),
                        err_str.trim()
                    );
                    // Windows-protected task (e.g. Refresh Group Policy Cache).
                    // It cannot be toggled even by SYSTEM; skip, not fatal.
                    skipped.push(task_path.clone());
                }
            }
            Err(e) => {
                log::error!("schtasks 调用失败: {}", e);
                skipped.push(task_path.clone());
            }
        }
    }

    log::info!(
        "计划任务处理完成: 成功 {} 个，跳过 {} 个，已处于目标状态 {} 个",
        changed,
        skipped.len(),
        already
    );

    Ok(())
}

/// Check if any WU scheduled task is disabled — via `schtasks.exe /query` (no PowerShell).
/// A task is considered "disabled" if its CSV Status is "Disabled".
/// Lenient: any disabled WindowsUpdate task (e.g. "Scheduled Start") counts as success.
/// Note: "Refresh Group Policy Cache" is Windows-protected and can never be disabled
/// by any tool, so it is excluded from the judgment.
fn check_schtasks_wu_disabled() -> bool {
    let output = std::process::Command::new("schtasks")
        .args(["/query", "/fo", "csv", "/nh"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    let out = match output {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).to_string(),
        _ => {
            log::warn!("schtasks /query 失败，回退到注册表 TaskCache");
            return check_schtasks_wu_disabled_registry();
        }
    };

    let mut disabled_any = false;
    for line in out.lines() {
        if line.trim().is_empty() {
            continue;
        }
        // CSV: "TaskName","Next Run Time","Status"
        let lower = line.to_lowercase();
        if !(lower.contains("windowsupdate")
            || lower.contains("updateorchestrator")
            || lower.contains("waasmedic"))
        {
            continue;
        }
        let fields: Vec<&str> = line.split(',').collect();
        if fields.len() >= 3 {
            let status = fields[2].trim().trim_matches('"');
            // schtasks output language depends on system locale (Disabled / 已禁用).
            if status.eq_ignore_ascii_case("Disabled") || status == "已禁用" {
                let name = fields[0].trim().trim_matches('"');
                log::info!("已禁用的计划任务: {}", name);
                disabled_any = true;
            }
        }
    }

    disabled_any
}

/// Fallback: check the TaskCache registry for a disabled State (used if PowerShell fails).
fn check_schtasks_wu_disabled_registry() -> bool {
    const TREE_PATH: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Schedule\TaskCache\Tree\Microsoft\Windows\WindowsUpdate";
    const TASKS_PATH: &str =
        r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Schedule\TaskCache\Tasks";
    const STATE_DISABLED: u32 = 1;

    fn task_state_disabled(hklm: &RegKey, tasks_path: &str, key: &RegKey) -> bool {
        // 1) 任务键自身的 State
        if let Ok(v) = key.get_value::<u32, _>("State") {
            if v == STATE_DISABLED {
                return true;
            }
        }
        // 2) 通过 Id 定位到 TaskCache\Tasks\{guid} 读取 State
        if let Ok(id) = key.get_value::<String, _>("Id") {
            if let Ok(task_key) = hklm.open_subkey(format!(r"{}\{}", tasks_path, id)) {
                if let Ok(v) = task_key.get_value::<u32, _>("State") {
                    if v == STATE_DISABLED {
                        return true;
                    }
                }
            }
        }
        // 3) 递归子键
        for child in key.enum_keys().flatten() {
            if let Ok(sub) = key.open_subkey(child) {
                if task_state_disabled(hklm, tasks_path, &sub) {
                    return true;
                }
            }
        }
        false
    }

    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    match hklm.open_subkey(TREE_PATH) {
        Ok(root) => task_state_disabled(&hklm, TASKS_PATH, &root),
        Err(_) => false,
    }
}

/// Rename the critical Windows Update DLLs (WaaSMedicSvc.dll, wuaueng.dll) to a
/// ._BAK.dll backup. This is the key hardening step (based on Chris Titus / Winhance):
/// even if Windows re-enables WaaSMedicSvc, the service cannot run without its DLL,
/// so Windows Update stays fully disabled.
/// Returns (renamed, skipped).
fn rename_critical_update_dlls() -> (Vec<String>, Vec<String>) {
    const DLLS: [&str; 2] = ["WaaSMedicSvc.dll", "wuaueng.dll"];
    let sys32 = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    let sys32 = format!(r"{}\System32", sys32);

    let mut renamed = Vec::new();
    let mut skipped = Vec::new();

    for dll in DLLS {
        let dll_path = format!(r"{}\{}", sys32, dll);
        let backup_path = format!(r"{}\{}", sys32, dll.replace(".dll", "_BAK.dll"));

        if !Path::new(&dll_path).exists() {
            if Path::new(&backup_path).exists() {
                renamed.push(dll.to_string()); // already renamed previously
            } else {
                skipped.push(format!("{} (不存在)", dll));
            }
            continue;
        }

        if Path::new(&backup_path).exists() {
            // Original exists AND backup exists: stale backup, remove it first
            let _ = std::process::Command::new("takeown")
                .args(["/f", &backup_path])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
            let _ = std::process::Command::new("icacls")
                .args([&backup_path, "/grant", "*S-1-1-0:F"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
            let _ = fs::remove_file(&backup_path);
        }

        // take ownership + grant full control, then rename
        let _ = std::process::Command::new("takeown")
            .args(["/f", &dll_path])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        let _ = std::process::Command::new("icacls")
            .args([&dll_path, "/grant", "*S-1-1-0:F"])
            .creation_flags(CREATE_NO_WINDOW)
            .output();

        if let Err(e) = fs::rename(&dll_path, &backup_path) {
            log::warn!("重命名 {} 失败: {}", dll, e);
            skipped.push(format!("{} ({})", dll, e));
        } else {
            log::info!("已重命名 {} -> _BAK.dll", dll);
            renamed.push(dll.to_string());
        }
    }

    (renamed, skipped)
}

/// Restore the critical Windows Update DLLs from their _BAK.dll backups.
fn restore_critical_update_dlls() {
    const DLLS: [&str; 2] = ["WaaSMedicSvc.dll", "wuaueng.dll"];
    let sys32 = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    let sys32 = format!(r"{}\System32", sys32);

    for dll in DLLS {
        let dll_path = format!(r"{}\{}", sys32, dll);
        let backup_path = format!(r"{}\{}", sys32, dll.replace(".dll", "_BAK.dll"));

        if !Path::new(&backup_path).exists() {
            continue;
        }

        let _ = std::process::Command::new("takeown")
            .args(["/f", &backup_path])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        let _ = std::process::Command::new("icacls")
            .args([&backup_path, "/grant", "*S-1-1-0:F"])
            .creation_flags(CREATE_NO_WINDOW)
            .output();

        if Path::new(&dll_path).exists() {
            // System already restored it; remove stale backup
            let _ = fs::remove_file(&backup_path);
            log::info!("{} 已恢复，删除多余备份", dll);
        } else if let Err(e) = fs::rename(&backup_path, &dll_path) {
            log::warn!("恢复 {} 失败: {}", dll, e);
        } else {
            log::info!("已恢复 {}", dll);
        }
    }
}

/// Clean up the Windows Update download cache folder.
fn cleanup_software_distribution() {
    let sysroot = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    let path = format!(r"{}\SoftwareDistribution", sysroot);
    // No PowerShell: clear the folder via cmd rd /s /q (ignore failures — files may be in use).
    let cmd = format!("rd /s /q \"{}\"", path);
    let _ = std::process::Command::new("cmd.exe")
        .args(["/c", &cmd])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    log::info!("已清理 SoftwareDistribution 文件夹");
}

#[tauri::command]
pub async fn disable_windows_update() -> Result<String, String> {
    log::info!("开始关闭 Windows Update...");
    let mut warnings: Vec<String> = Vec::new();

    // 1. Stop services
    let services = ["wuauserv", "UsoSvc", "WaaSMedicSvc"];
    for svc in &services {
        log::info!("停止服务: {}", svc);
        unsafe {
            control_service(
                svc,
                windows_sys::Win32::System::Services::SERVICE_CONTROL_STOP,
            )
            .unwrap_or_else(|e| log::error!("停止服务 {} 失败: {}", svc, e));
        }
    }

    // 2. Kill UsoClient.exe
    log::info!("终止 UsoClient.exe 进程");
    kill_process("UsoClient.exe");

    // 3. Set service start types to disabled (4) + clear failure actions
    for svc in &services {
        log::info!("禁用服务启动: {}", svc);
        if let Err(e) = set_service_start_reg(svc, 4) {
            log::error!("禁用 {} 服务启动失败: {}", svc, e);
            warnings.push(format!("{}: {}", svc, e));
        }
        let after = get_service_start(svc);
        log::info!("服务 {} 禁用后 Start = {:?}", svc, after);
        if after != Some(4) {
            warnings.push(format!("{} 的 Start 值未生效(当前={:?})", svc, after));
        }
        clear_service_failure_actions(svc)
            .unwrap_or_else(|e| log::error!("清空失败恢复 {} 失败: {}", svc, e));
    }

    // 4. Disable scheduled tasks (protected ones are skipped, not fatal)
    log::info!("禁用 Windows Update 计划任务");
    schtasks_wu_tasks(false)?;

    // 5. Rename critical DLLs — this is what truly prevents WaaSMedicSvc/wuaueng
    //    from being revived even if Windows tries to repair them.
    log::info!("重命名关键 Windows Update DLL");
    let (renamed, skipped) = rename_critical_update_dlls();
    if renamed.is_empty() {
        warnings.push(format!("未能重命名任何关键 DLL: {:?}", skipped));
    }

    // 6. Registry policies
    log::info!("设置注册表策略: NoAutoUpdate, AUOptions");
    let hklm = winreg::RegKey::predef(winreg::enums::HKEY_LOCAL_MACHINE);
    let (wu_key, _) = hklm
        .create_subkey(r"SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU")
        .map_err(|e| format!("创建/打开注册表键失败: {}", e))?;
    wu_key
        .set_value("NoAutoUpdate", &1u32)
        .map_err(|e| format!("设置 NoAutoUpdate 失败: {}", e))?;
    wu_key
        .set_value("AUOptions", &1u32)
        .map_err(|e| format!("设置 AUOptions 失败: {}", e))?;

    // Optional: DisableWindowsUpdateAccess for Pro/Enterprise
    let (wu_policy_key, _) = hklm
        .create_subkey(r"SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate")
        .map_err(|e| format!("创建 WindowsUpdate 策略键失败: {}", e))?;
    wu_policy_key
        .set_value("DisableWindowsUpdateAccess", &1u32)
        .unwrap_or_else(|e| {
            log::info!(
                "DisableWindowsUpdateAccess 设置跳过（非 Pro/Enterprise 系统）: {}",
                e
            )
        });

    // 7. Clean up downloaded update files
    log::info!("清理 Windows Update 下载缓存");
    cleanup_software_distribution();

    if warnings.is_empty() {
        log::info!("Windows Update 已彻底关闭");
        Ok("Windows Update 已彻底关闭".to_string())
    } else {
        log::warn!("Windows Update 关闭完成，但有警告: {:?}", warnings);
        Ok(format!(
            "Windows Update 已关闭（部分项需注意: {}）",
            warnings.join("; ")
        ))
    }
}

#[tauri::command]
pub async fn enable_windows_update() -> Result<String, String> {
    log::info!("开始恢复 Windows Update...");
    let mut warnings: Vec<String> = Vec::new();

    // 1. Restore critical DLLs first (they block the update services)
    log::info!("恢复关键 Windows Update DLL");
    restore_critical_update_dlls();

    // 2. Restore service start types
    let services_config = [
        ("wuauserv", 3u32),     // demand
        ("UsoSvc", 2u32),       // auto
        ("WaaSMedicSvc", 3u32), // demand
    ];

    for (svc, start_type) in &services_config {
        log::info!("恢复服务启动类型: {} -> {}", svc, start_type);
        if let Err(e) = set_service_start_reg(svc, *start_type) {
            warnings.push(format!("{}: {}", svc, e));
            log::error!("恢复 {} 服务启动类型失败: {}", svc, e);
        }
    }

    // 3. Registry: Delete policy keys
    log::info!("删除注册表策略键值");
    let hklm = winreg::RegKey::predef(winreg::enums::HKEY_LOCAL_MACHINE);

    if let Ok(wu_key) = hklm.open_subkey_with_flags(
        r"SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU",
        winreg::enums::KEY_SET_VALUE,
    ) {
        let _ = wu_key.delete_value("NoAutoUpdate");
        let _ = wu_key.delete_value("AUOptions");
    }

    if let Ok(wu_policy_key) = hklm.open_subkey_with_flags(
        r"SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate",
        winreg::enums::KEY_SET_VALUE,
    ) {
        let _ = wu_policy_key.delete_value("DisableWindowsUpdateAccess");
    }

    // 4. Enable scheduled tasks
    log::info!("启用 Windows Update 计划任务");
    schtasks_wu_tasks(true)?;

    log::info!("Windows Update 恢复完成");
    if warnings.is_empty() {
        Ok("Windows Update 已恢复".to_string())
    } else {
        Ok(format!(
            "Windows Update 已恢复（部分项需注意: {}）",
            warnings.join("; ")
        ))
    }
}

/// Check service Start value via registry (simpler and more reliable than SCM query).
/// 优先直接读注册表（毫秒级），仅当 ACL 阻止读取时回退到 reg query 进程。
fn get_service_start(service_name: &str) -> Option<u32> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let path = format!(r"SYSTEM\CurrentControlSet\Services\{}", service_name);
    if let Ok(key) = hklm.open_subkey(path) {
        if let Ok(v) = key.get_value::<u32, _>("Start") {
            return Some(v);
        }
    }

    // Fallback: use reg query via cmd.exe for reliable reading of ACL-protected keys
    let output = std::process::Command::new("cmd.exe")
        .args([
            "/c",
            &format!(
                "reg query \"HKLM\\SYSTEM\\CurrentControlSet\\Services\\{}\" /v Start",
                service_name
            ),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;

    let out = String::from_utf8_lossy(&output.stdout);
    // Parse: "    Start    REG_DWORD    0x4"
    for line in out.lines() {
        let line = line.trim();
        if line.contains("Start") && line.contains("REG_DWORD") {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if let Some(last) = parts.last() {
                if let Ok(v) = u32::from_str_radix(last.trim_start_matches("0x"), 16) {
                    return Some(v);
                }
            }
        }
    }
    None
}

/// Check whether the critical Windows Update DLLs have been renamed to backups
/// (the strongest indicator that WU is disabled — services can't run without them).
fn are_update_dlls_renamed() -> bool {
    const DLLS: [&str; 2] = ["WaaSMedicSvc.dll", "wuaueng.dll"];
    let sys32 = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    let sys32 = format!(r"{}\System32", sys32);

    DLLS.iter().any(|dll| {
        let dll_path = format!(r"{}\{}", sys32, dll);
        let backup_path = format!(r"{}\{}", sys32, dll.replace(".dll", "_BAK.dll"));
        Path::new(&backup_path).exists() && !Path::new(&dll_path).exists()
    })
}

#[tauri::command]
pub async fn check_windows_update_state() -> Result<serde_json::Value, String> {
    let services_to_check = ["wuauserv", "UsoSvc", "WaaSMedicSvc"];
    let services_disabled = services_to_check
        .iter()
        .all(|svc| get_service_start(svc) == Some(4));
    log::info!(
        "check_windows_update_state: services_disabled={} (wuauserv={:?} UsoSvc={:?} WaaSMedicSvc={:?})",
        services_disabled,
        get_service_start("wuauserv"),
        get_service_start("UsoSvc"),
        get_service_start("WaaSMedicSvc"),
    );

    // Check registry: NoAutoUpdate == 1?
    let hklm = winreg::RegKey::predef(winreg::enums::HKEY_LOCAL_MACHINE);
    let policy_set = hklm
        .open_subkey(r"SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU")
        .and_then(|key| key.get_value::<u32, _>("NoAutoUpdate"))
        .is_ok_and(|v| v == 1);

    let scheduler_disabled = check_schtasks_wu_disabled();
    let dlls_renamed = are_update_dlls_renamed();
    log::info!(
        "check_windows_update_state: policy_set={} scheduler_disabled={} dlls_renamed={}",
        policy_set,
        scheduler_disabled,
        dlls_renamed,
    );
    // "Disabled" is determined by the strongest signals: services + DLL rename.
    // scheduler/policy are treated as contributing factors (some tasks like
    // "Refresh Group Policy Cache" are Windows-protected and can never be disabled).
    let all_disabled = services_disabled && dlls_renamed;

    let result = serde_json::json!({
        "services_disabled": services_disabled,
        "policy_set": policy_set,
        "scheduler_disabled": scheduler_disabled,
        "dlls_renamed": dlls_renamed,
        "all_disabled": all_disabled,
    });

    Ok(result)
}

#[tauri::command]
pub async fn delete_power_plan(guid: String) -> Result<PowerPlanOperationResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    let active_plan = get_active_plan_internal();
    if let Some((active_guid, _)) = active_plan {
        if active_guid == guid {
            return Err("无法删除当前激活的电源计划，请先切换到其他计划".to_string());
        }
    }

    let result = Command::new("powercfg")
        .args(["/delete", &guid])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    match result {
        Ok(output) => {
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr).to_string();
                let stdout = String::from_utf8_lossy(&output.stdout).to_string();
                let err_msg = if !stderr.trim().is_empty() {
                    stderr.trim().to_string()
                } else if !stdout.trim().is_empty() {
                    stdout.trim().to_string()
                } else {
                    "未知错误".to_string()
                };
                return Err(format!("删除电源计划失败: {}", err_msg));
            }

            std::thread::sleep(std::time::Duration::from_millis(500));

            let system_plans = get_system_plans_internal();
            let still_exists = system_plans.iter().any(|(g, _, _)| g == &guid);

            if still_exists {
                Err("电源计划删除可能未生效，请确认是否具有管理员权限".to_string())
            } else {
                Ok(PowerPlanOperationResult {
                    success: true,
                    message: "电源计划已删除".to_string(),
                    guid: None,
                })
            }
        }
        Err(e) => Err(format!("执行删除命令失败: {}", e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn to_wide_appends_null_terminator() {
        assert_eq!(to_wide("abc"), vec![97, 98, 99, 0]);
        assert_eq!(to_wide(""), vec![0]);
    }

    #[test]
    fn to_wide_encodes_utf16() {
        // "服" = U+670D，"务" = U+52A1
        assert_eq!(to_wide("服务"), vec![0x670D, 0x52A1, 0]);
    }

    /// 非法启动类型必须在触达 SCM / 注册表 / sc.exe 之前就被拒绝。
    #[test]
    fn set_service_start_rejects_unknown_start_type() {
        let err = set_service_start_reg("__lunathbox_test_service__", 5).unwrap_err();
        assert!(err.contains("未知的启动类型: 5"), "实际: {err}");
        assert!(set_service_start_reg("__lunathbox_test_service__", 0).is_err());
        assert!(set_service_start_reg("__lunathbox_test_service__", 99).is_err());
    }

    #[test]
    fn perf_tweak_result_serializes_expected_fields() {
        let r = PerfTweakResult {
            success: true,
            message: "操作成功".to_string(),
        };
        let v = serde_json::to_value(&r).unwrap();
        assert_eq!(v["success"], serde_json::json!(true));
        assert_eq!(v["message"], serde_json::json!("操作成功"));
    }

    /// 只读查询：不存在的服务（注册表键缺失 + reg query 查不到）应返回 None。
    #[test]
    fn get_service_start_returns_none_for_missing_service() {
        assert_eq!(get_service_start("__lunathbox_no_such_service__"), None);
    }
}
