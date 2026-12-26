use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::Manager;
use winreg::enums::*;
use winreg::RegKey;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const CREATE_NO_WINDOW: u32 = 0x08000000;
const PAWNIO_UNINSTALL_KEY: &str =
    r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\PawnIO";
const PAWNIO_UNINSTALL_KEY_WOW6432: &str =
    r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\PawnIO";
/// 安装器退出后注册表可能稍有延迟，最多轮询 12 秒
const VERIFY_TIMEOUT: Duration = Duration::from_secs(12);
const VERIFY_POLL: Duration = Duration::from_millis(250);
const UAC_CANCELLED_EXIT_CODE: i32 = 1223;
/// 安装 / 卸载共用固定临时路径，串行化避免并发覆盖
static SETUP_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Serialize, Deserialize)]
pub struct PawnIoStatus {
    /// 注册表是否登记已安装（保留字段，兼容旧调用方）
    pub installed: bool,
    /// 已安装版本（如 "2.2.0"）
    pub version: Option<String>,
    /// 安装路径
    pub install_path: Option<String>,
    /// 真实运行四态：not_installed | installed_stopped | running | files_missing | unknown
    pub state: String,
    /// SCM 中是否存在 PawnIO 服务（sc.exe query 成功）
    pub service_exists: bool,
    /// PawnIO.sys 物理驱动文件是否存在
    pub driver_file_present: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PawnIoRegistryInfo {
    version: Option<String>,
    install_path: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PawnioOperation {
    Install,
    Uninstall,
}

impl PawnioOperation {
    /// 与捆绑的 PawnIO_setup.exe 2.2.0 用法一致：
    /// `PawnIOSetup.exe [-install] [-uninstall] [-silent]`。
    /// `-silent` 禁止交互式确认，避免提权进程在后台等待用户点击而看似卡死。
    fn args(self) -> &'static [&'static str] {
        match self {
            PawnioOperation::Install => &["-install", "-silent"],
            PawnioOperation::Uninstall => &["-uninstall", "-silent"],
        }
    }

    fn action_label(self) -> &'static str {
        match self {
            PawnioOperation::Install => "安装",
            PawnioOperation::Uninstall => "卸载",
        }
    }
}

/// 注册表键存在且至少有一个可信的 PawnIO 登记值，才视为有效安装。
/// 这样既兼容旧版本缺少 DisplayVersion 的情况，也不会把空壳键误判为已安装。
fn registry_entry_is_installed(
    display_version: Option<&str>,
    display_name: Option<&str>,
    uninstall_string: Option<&str>,
    install_location: Option<&str>,
) -> bool {
    let non_empty = |v: Option<&str>| v.map(|s| !s.trim().is_empty()).unwrap_or(false);
    if non_empty(display_version) || non_empty(uninstall_string) || non_empty(install_location) {
        return true;
    }
    display_name
        .map(|s| s.to_ascii_lowercase().contains("pawnio"))
        .unwrap_or(false)
}

fn read_pawnio_registry_view(path: &str, view: Option<u32>) -> Option<PawnIoRegistryInfo> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let key = match view {
        Some(flag) => hklm.open_subkey_with_flags(path, KEY_READ | flag).ok()?,
        None => hklm.open_subkey(path).ok()?,
    };
    let display_version = key.get_value::<String, _>("DisplayVersion").ok();
    let display_name = key.get_value::<String, _>("DisplayName").ok();
    let uninstall_string = key.get_value::<String, _>("UninstallString").ok();
    let install_location = key.get_value::<String, _>("InstallLocation").ok();

    if !registry_entry_is_installed(
        display_version.as_deref(),
        display_name.as_deref(),
        uninstall_string.as_deref(),
        install_location.as_deref(),
    ) {
        return None;
    }

    Some(PawnIoRegistryInfo {
        version: display_version.filter(|s| !s.trim().is_empty()),
        install_path: install_location.filter(|s| !s.trim().is_empty()),
    })
}

/// 读取 PawnIO 安装信息：兼容 64 位视图、32 位 WoW64 视图以及显式 WOW6432Node 路径。
fn get_pawnio_info() -> Option<PawnIoRegistryInfo> {
    const CANDIDATES: [(&str, Option<u32>); 3] = [
        (PAWNIO_UNINSTALL_KEY, Some(KEY_WOW64_64KEY)),
        (PAWNIO_UNINSTALL_KEY, Some(KEY_WOW64_32KEY)),
        (PAWNIO_UNINSTALL_KEY_WOW6432, None),
    ];
    for (path, view) in CANDIDATES {
        if let Some(info) = read_pawnio_registry_view(path, view) {
            return Some(info);
        }
    }
    None
}

/// 检查 PawnIO 是否已安装
fn check_pawnio_installed() -> bool {
    get_pawnio_info().is_some()
}

/// 解析 sc.exe query 输出中的 STATE 状态码（4 = RUNNING, 1 = STOPPED，中英系统通用）。
fn parse_sc_state_code(text: &str) -> Option<u32> {
    for line in text.lines() {
        let upper = line.to_ascii_uppercase();
        if let Some(idx) = upper.find("STATE") {
            let rest = &line[idx + 5..];
            if let Some(colon) = rest.find(':') {
                let after = rest[colon + 1..].trim_start();
                let num_str: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
                if let Ok(v) = num_str.parse::<u32>() {
                    return Some(v);
                }
            }
        }
    }
    None
}

/// 查询 SCM 中 PawnIO 服务状态：(服务是否存在, 状态码)。
/// 只读执行 sc.exe query，绝不创建或修改服务。
fn query_pawnio_scm_service() -> (bool, Option<u32>) {
    let out = Command::new("sc.exe")
        .args(["query", "PawnIO"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    match out {
        Ok(o) if o.status.success() => {
            let text = String::from_utf8_lossy(&o.stdout);
            (true, parse_sc_state_code(&text))
        }
        _ => (false, None),
    }
}

fn pawnio_service_running() -> bool {
    query_pawnio_scm_service().1 == Some(4)
}

/// 检查 PawnIO.sys 物理文件是否存在（System32\drivers 或 DriverStore\FileRepository\pawnio*）
fn driver_sys_file_present() -> bool {
    let root = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    let direct = root.join("System32").join("drivers").join("PawnIO.sys");
    if direct.is_file() {
        return true;
    }
    let repo = root.join("System32").join("DriverStore").join("FileRepository");
    if let Ok(entries) = std::fs::read_dir(repo) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if name.starts_with("pawnio") && entry.path().join("PawnIO.sys").is_file() {
                return true;
            }
        }
    }
    false
}

/// 纯函数：综合注册表、SCM 服务状态码、物理驱动文件计算真实四态（绝不只看注册表）。
fn compute_pawnio_state_code(
    service_state_code: Option<u32>,
    service_exists: bool,
    driver_file_present: bool,
    registry_installed: bool,
) -> &'static str {
    if service_state_code == Some(4) {
        return "running";
    }
    if (registry_installed || service_exists) && !driver_file_present {
        return "files_missing";
    }
    if !registry_installed && !service_exists && !driver_file_present {
        return "not_installed";
    }
    if driver_file_present || service_exists {
        return "installed_stopped";
    }
    "not_installed"
}

fn query_pawnio_status_sync() -> PawnIoStatus {
    let info = get_pawnio_info();
    let (service_exists, service_state_code) = query_pawnio_scm_service();
    let driver_file_present = driver_sys_file_present();
    let registry_installed = info.is_some();
    let state = compute_pawnio_state_code(
        service_state_code,
        service_exists,
        driver_file_present,
        registry_installed,
    )
    .to_string();
    PawnIoStatus {
        installed: registry_installed,
        version: info.as_ref().and_then(|i| i.version.clone()),
        install_path: info.and_then(|i| i.install_path),
        state,
        service_exists,
        driver_file_present,
    }
}

/// 检查 PawnIO 驱动真实运行状态（四态 + 服务存在性 + 驱动文件存在性）
#[tauri::command]
pub async fn check_pawnio_status() -> PawnIoStatus {
    tauri::async_runtime::spawn_blocking(query_pawnio_status_sync)
        .await
        .unwrap_or_else(|_| PawnIoStatus {
            installed: false,
            version: None,
            install_path: None,
            state: "unknown".to_string(),
            service_exists: false,
            driver_file_present: false,
        })
}

fn pawnio_setup_candidates(resource_dir: &Path, exe_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut candidates = vec![
        // Tauri bundle 将资源配置映射到 resource_dir/binaries/ 的情况
        resource_dir.join("binaries").join("PawnIO_setup.exe"),
        // dev 模式 / 保留 resources 层级的 bundle
        resource_dir
            .join("resources")
            .join("binaries")
            .join("PawnIO_setup.exe"),
        // updater _up_ 临时目录的两种常见层级
        resource_dir
            .join("_up_")
            .join("binaries")
            .join("PawnIO_setup.exe"),
        resource_dir
            .join("_up_")
            .join("resources")
            .join("binaries")
            .join("PawnIO_setup.exe"),
    ];
    if let Some(dir) = exe_dir {
        candidates.push(dir.join("PawnIO_setup.exe"));
        candidates.push(dir.join("resources").join("binaries").join("PawnIO_setup.exe"));
        candidates.push(dir.join("_up_").join("PawnIO_setup.exe"));
        candidates.push(
            dir.join("_up_")
                .join("resources")
                .join("binaries")
                .join("PawnIO_setup.exe"),
        );
    }
    let mut unique = Vec::new();
    for candidate in candidates {
        if !unique.contains(&candidate) {
            unique.push(candidate);
        }
    }
    unique
}

/// 从 Tauri 资源中查找 PawnIO_setup.exe（多路径兼容 dev / bundle / updater 模式）
fn locate_pawnio_setup(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let resource_dir = app
        .path()
        .resource_dir()
        .map_err(|e| format!("获取资源目录失败: {e}"))?;
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf));
    let candidates = pawnio_setup_candidates(&resource_dir, exe_dir.as_deref());

    candidates
        .iter()
        .find(|p| p.is_file())
        .cloned()
        .ok_or_else(|| {
            let paths: Vec<String> = candidates.iter().map(|p| p.display().to_string()).collect();
            format!("未找到 PawnIO_setup.exe 资源文件，已尝试路径: {}", paths.join("；"))
        })
}

fn escape_ps_single_quoted(value: &str) -> String {
    value.replace('\'', "''")
}

fn build_setup_powershell_script(
    exe: &Path,
    operation: PawnioOperation,
    needs_elevation: bool,
) -> String {
    let exe = escape_ps_single_quoted(&exe.to_string_lossy());
    let args = operation
        .args()
        .iter()
        .map(|arg| format!("'{}'", escape_ps_single_quoted(arg)))
        .collect::<Vec<_>>()
        .join(",");
    let verb = if needs_elevation { " -Verb RunAs" } else { "" };
    format!(
        "$ErrorActionPreference='Stop'; try {{ \
         $p=Start-Process -FilePath '{exe}' -ArgumentList @({args}) -PassThru -Wait -WindowStyle Hidden{verb}; \
         if ($null -eq $p) {{ throw 'PawnIO setup did not return a process handle' }}; \
         exit [int]$p.ExitCode \
         }} catch {{ \
         $hr=0; if ($_.Exception.HResult) {{ $hr=[int64]$_.Exception.HResult }}; \
         $native=0; if ($_.Exception.NativeErrorCode) {{ $native=[int]$_.Exception.NativeErrorCode }}; \
         if ($hr -eq -2147023673 -or $hr -eq 1223 -or $native -eq 1223) {{ \
           [Console]::Error.WriteLine('PAWNIO_UAC_CANCELLED'); exit 1223 \
         }}; \
         [Console]::Error.WriteLine($_.Exception.Message); exit 1 \
         }}"
    )
}

fn clean_error_detail(text: &str) -> String {
    let joined = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.contains("PAWNIO_UAC_CANCELLED"))
        .collect::<Vec<_>>()
        .join(" ");
    let collapsed = joined.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() > 240 {
        let mut short = collapsed.chars().take(240).collect::<String>();
        short.push_str("...");
        short
    } else {
        collapsed
    }
}

fn setup_error_message(
    operation: PawnioOperation,
    exit_code: Option<i32>,
    output_text: &str,
) -> String {
    if exit_code == Some(UAC_CANCELLED_EXIT_CODE) || output_text.contains("PAWNIO_UAC_CANCELLED") {
        return format!(
            "已取消管理员授权，PawnIO 驱动未{}。",
            operation.action_label()
        );
    }
    if exit_code == Some(5) {
        return format!(
            "PawnIO {}程序拒绝访问，可能被安全软件拦截或权限不足。",
            operation.action_label()
        );
    }
    let code = exit_code
        .map(|c| c.to_string())
        .unwrap_or_else(|| "未知".to_string());
    let detail = clean_error_detail(output_text);
    if detail.is_empty() {
        format!(
            "PawnIO {}程序执行失败（退出码 {}），请查看安装程序日志或手动{}。",
            operation.action_label(),
            code,
            operation.action_label()
        )
    } else {
        format!(
            "PawnIO {}程序执行失败（退出码 {}）：{}",
            operation.action_label(),
            code,
            detail
        )
    }
}

/// 提取到临时目录后运行安装器并等待真正退出。
///
/// 当前进程已是管理员时不再额外附加 `-Verb RunAs`；非管理员才走 UAC。
/// PowerShell 使用 `-PassThru -Wait` 并显式 `exit $p.ExitCode`，让安装器退出码
/// 真正传回 Rust，避免“UAC 取消 / 安装器失败但外层 PowerShell 返回 0”的假成功。
fn run_pawnio_setup(exe: &Path, operation: PawnioOperation) -> Result<(), String> {
    let _guard = SETUP_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let temp_dir = crate::app_paths::sub("PawnIO-setup");
    std::fs::create_dir_all(&temp_dir)
        .map_err(|e| format!("创建 PawnIO 临时目录失败: {e}"))?;
    let temp_exe = temp_dir.join("PawnIO_setup.exe");
    std::fs::copy(exe, &temp_exe)
        .map_err(|e| format!("复制 PawnIO {}程序失败: {e}", operation.action_label()))?;

    let needs_elevation = !crate::optimization::is_admin();
    let ps_script = build_setup_powershell_script(&temp_exe, operation, needs_elevation);
    let output_result = Command::new("powershell")
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            &ps_script,
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    // 无论 PowerShell 是否成功启动都清理本轮复制的安装器。
    let _ = std::fs::remove_file(&temp_exe);
    let _ = std::fs::remove_dir(&temp_dir);

    let output = output_result.map_err(|e| {
        format!(
            "启动 PawnIO {}程序失败: {e}",
            operation.action_label()
        )
    })?;
    if output.status.success() {
        return Ok(());
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let output_text = format!("{stdout}\n{stderr}");
    log::warn!(
        "[pawnio] setup {} failed: code={:?}, output={}",
        operation.action_label(),
        output.status.code(),
        clean_error_detail(&output_text)
    );
    Err(setup_error_message(
        operation,
        output.status.code(),
        &output_text,
    ))
}

fn wait_for_state<F>(
    expected: bool,
    timeout: Duration,
    poll: Duration,
    mut detect: F,
) -> bool
where
    F: FnMut() -> bool,
{
    let deadline = Instant::now() + timeout;
    loop {
        if detect() == expected {
            return true;
        }
        let now = Instant::now();
        if now >= deadline {
            return false;
        }
        std::thread::sleep(poll.min(deadline.saturating_duration_since(now)));
    }
}

fn wait_for_pawnio_state(expected_installed: bool) -> bool {
    wait_for_state(
        expected_installed,
        VERIFY_TIMEOUT,
        VERIFY_POLL,
        check_pawnio_installed,
    )
}

fn refresh_sensor_runtime(operation: PawnioOperation) {
    if let Err(e) = crate::sensor::restart_sensor_process_internal() {
        log::warn!(
            "[pawnio] 驱动{}已生效，但重启传感器监控进程失败: {e}",
            operation.action_label()
        );
    }
}

/// 两次非 already_running 安装/启动动作之间的最小间隔（秒），防止连续点击触发 UAC 风暴。
const ACTION_RETRY_COOLDOWN_SECS: u64 = 60;
static LAST_ACTION_ATTEMPT_UNIX: std::sync::Mutex<Option<u64>> =
    std::sync::Mutex::new(None);

fn now_unix_sec() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn should_throttle_pawnio_action(
    last_attempt: Option<u64>,
    now: u64,
    cooldown_secs: u64,
) -> bool {
    match last_attempt {
        Some(last) => now.saturating_sub(last) < cooldown_secs,
        None => false,
    }
}

fn check_and_record_action_cooldown() -> Result<(), String> {
    let mut guard = LAST_ACTION_ATTEMPT_UNIX.lock().unwrap_or_else(|p| p.into_inner());
    let now = now_unix_sec();
    if should_throttle_pawnio_action(*guard, now, ACTION_RETRY_COOLDOWN_SECS) {
        let elapsed = now.saturating_sub(guard.unwrap_or(now));
        let remain = ACTION_RETRY_COOLDOWN_SECS.saturating_sub(elapsed);
        return Err(format!(
            "PawnIO 驱动操作过于频繁，请在 {remain} 秒后重试（避免重复弹出管理员授权窗口）。"
        ));
    }
    *guard = Some(now);
    Ok(())
}

/// 生成启动已有 PawnIO 服务的 PowerShell 脚本（仅 sc.exe start PawnIO，绝不 create/delete 服务）。
fn build_sc_start_powershell_script(needs_elevation: bool) -> String {
    let verb = if needs_elevation { " -Verb RunAs" } else { "" };
    format!(
        "$ErrorActionPreference='Stop'; try {{ \
         $p=Start-Process -FilePath 'sc.exe' -ArgumentList @('start','PawnIO') -PassThru -Wait -WindowStyle Hidden{verb}; \
         if ($null -eq $p) {{ throw 'sc.exe did not return a process handle' }}; \
         exit [int]$p.ExitCode \
         }} catch {{ \
         $hr=0; if ($_.Exception.HResult) {{ $hr=[int64]$_.Exception.HResult }}; \
         if ($hr -eq -2147023673 -or $hr -eq 1223) {{ exit 1223 }}; \
         exit 1 \
         }}"
    )
}

/// 内部静默启动已有 PawnIO 服务并等待 SCM RUNNING（不做节流检查，节流只在命令入口检查一次）。
fn try_start_pawnio_service_quiet() -> Result<String, String> {
    if pawnio_service_running() {
        return Ok("already_installed".to_string());
    }
    let needs_elevation = !crate::optimization::is_admin();
    let output = if needs_elevation {
        Command::new("powershell")
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                &build_sc_start_powershell_script(true),
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
    } else {
        Command::new("sc.exe")
            .args(["start", "PawnIO"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
    };

    let out = output.map_err(|e| format!("启动 PawnIO 服务命令执行失败: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    let combined = format!("{stdout}\n{stderr}");

    // sc.exe start 成功返回 0，已在运行返回 1056 (ERROR_SERVICE_ALREADY_RUNNING)；服务处于启动中返回 1053 需进一步轮询状态
    if !out.status.success() && !combined.contains("1056") {
        if out.status.code() == Some(UAC_CANCELLED_EXIT_CODE) || stderr.contains("1223") {
            return Err("已取消管理员授权，PawnIO 服务未启动。".to_string());
        }
        if out.status.code() == Some(5) || combined.contains("Access is denied") || combined.contains("拒绝访问") {
            return Err("启动 PawnIO 服务被拒绝访问，请以管理员权限运行后重试。".to_string());
        }
        log::warn!("[pawnio] sc start returned code={:?}: {}", out.status.code(), clean_error_detail(&combined));
    }

    let running = wait_for_state(true, Duration::from_secs(12), VERIFY_POLL, pawnio_service_running);
    if running {
        refresh_sensor_runtime(PawnioOperation::Install);
        Ok("started".to_string())
    } else {
        Err("PawnIO 服务启动命令已执行，但内核驱动尚未进入运行状态（STATE != RUNNING）。若驱动文件缺失或被安全软件隔离，请点击「修复驱动」重新安装；若曾被安全软件隔离，请在 Windows 安全中心「保护历史记录」中恢复 PawnIO 文件（请勿关闭实时防护）。".to_string())
    }
}

fn wait_for_pawnio_running(timeout: Duration) -> bool {
    wait_for_state(true, timeout, VERIFY_POLL, pawnio_service_running)
}

fn install_pawnio_driver_blocking(app: &tauri::AppHandle) -> Result<String, String> {
    // 1. 只有 SCM 真实处于 RUNNING 才允许直接秒回 already_installed（不再只看注册表！）
    if pawnio_service_running() {
        return Ok("already_installed".to_string());
    }

    // 2. 60s 重试节流
    check_and_record_action_cooldown()?;

    // 3. 已安装且驱动文件齐全但服务未运行时，优先直接启动已有服务（PawnIO 默认为 DEMAND_START 手动启动）
    let before = query_pawnio_status_sync();
    if before.state == "installed_stopped" {
        if let Ok(r) = try_start_pawnio_service_quiet() {
            if r == "started" || pawnio_service_running() {
                return Ok("started".to_string());
            }
        }
        // 直接启动失败则继续走安装器覆盖修复
    }

    // 4. 运行官方安装器 -install -silent（同时覆盖 files_missing 修复场景）
    let resource_path = locate_pawnio_setup(app)?;
    run_pawnio_setup(&resource_path, PawnioOperation::Install)?;

    // 5. 三重 VERIFY：注册表有效 + 物理驱动文件存在 + SCM 服务真实 RUNNING；
    //    若安装器只写入 Manual 服务而未拉起，主动 sc start PawnIO 后再轮询确认。
    if get_pawnio_info().is_some() && driver_sys_file_present() {
        if pawnio_service_running() || try_start_pawnio_service_quiet().is_ok() {
            if wait_for_pawnio_running(Duration::from_secs(15)) {
                if get_pawnio_info().is_some() && driver_sys_file_present() {
                    refresh_sensor_runtime(PawnioOperation::Install);
                    return Ok("success".to_string());
                }
            }
        }
    }

    // 未满足三重 VERIFY：绝不再返回假成功或假 already_installed
    let after = query_pawnio_status_sync();
    if after.state == "files_missing" {
        return Err("PawnIO 安装程序已退出，但驱动文件 PawnIO.sys 仍缺失。驱动文件可能被 Windows Defender 或其他安全软件隔离：请在 Windows 安全中心「保护历史记录」中找到 PawnIO 相关项目并选择「还原」，随后重新点击「修复驱动」（请勿关闭 Defender 实时防护）。".to_string());
    }
    Err("PawnIO 安装程序已退出，但内核驱动服务未进入运行状态（三重校验未通过：服务未 RUNNING）。请重启电脑后再打开本软件重试「修复驱动」，或在 Windows 安全中心确认驱动文件未被隔离。".to_string())
}

fn uninstall_pawnio_driver_blocking(app: &tauri::AppHandle) -> Result<String, String> {
    if !check_pawnio_installed() {
        return Ok("not_installed".to_string());
    }

    let resource_path = locate_pawnio_setup(app)?;
    run_pawnio_setup(&resource_path, PawnioOperation::Uninstall)?;

    if !wait_for_pawnio_state(false) {
        return Err(
            "PawnIO 卸载程序已退出，但注册表中仍检测到 PawnIO 安装信息，请检查安装程序输出或手动卸载"
                .to_string(),
        );
    }

    refresh_sensor_runtime(PawnioOperation::Uninstall);
    Ok("success".to_string())
}

/// 安装 PawnIO 驱动：定位资源 → 提权运行 `-install -silent` 并等待退出 → 轮询注册表 → 刷新传感器监控进程
#[tauri::command]
pub async fn install_pawnio_driver(app: tauri::AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || install_pawnio_driver_blocking(&app))
        .await
        .map_err(|e| format!("PawnIO 安装任务异常: {e}"))?
}

/// 启动已安装但未运行的 PawnIO 服务（仅启动已有 SCM 服务，绝不创建新服务；带 60s 节流与真实 RUNNING 校验）
#[tauri::command]
pub async fn start_pawnio_service() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        if pawnio_service_running() {
            return Ok("already_installed".to_string());
        }
        check_and_record_action_cooldown()?;
        try_start_pawnio_service_quiet()
    })
    .await
    .map_err(|e| format!("PawnIO 启动任务异常: {e}"))?
}

/// 卸载 PawnIO 驱动：提权运行 `-uninstall -silent` 并等待退出 → 轮询注册表移除 → 刷新传感器监控进程
#[tauri::command]
pub async fn uninstall_pawnio_driver(app: tauri::AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || uninstall_pawnio_driver_blocking(&app))
        .await
        .map_err(|e| format!("PawnIO 卸载任务异常: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn setup_uses_official_silent_arguments() {
        assert_eq!(
            PawnioOperation::Install.args(),
            &["-install", "-silent"]
        );
        assert_eq!(
            PawnioOperation::Uninstall.args(),
            &["-uninstall", "-silent"]
        );
    }

    #[test]
    fn powershell_script_propagates_exit_code_and_only_elevates_when_needed() {
        let exe = Path::new(r"C:\Users\O'Brien\PawnIO-setup\PawnIO_setup.exe");
        let elevated =
            build_setup_powershell_script(exe, PawnioOperation::Install, true);
        assert!(elevated.contains(r"O''Brien"));
        assert!(elevated.contains("-ArgumentList @('-install','-silent')"));
        assert!(elevated.contains("-PassThru -Wait"));
        assert!(elevated.contains("-Verb RunAs"));
        assert!(elevated.contains("exit [int]$p.ExitCode"));
        assert!(elevated.contains("PAWNIO_UAC_CANCELLED"));

        let plain = build_setup_powershell_script(exe, PawnioOperation::Uninstall, false);
        assert!(plain.contains("-ArgumentList @('-uninstall','-silent')"));
        assert!(!plain.contains("-Verb RunAs"));
    }

    #[test]
    fn resource_candidates_cover_dev_bundle_and_updater_layouts() {
        let resource_dir = Path::new(r"C:\Apps\LunathBox");
        let exe_dir = Path::new(r"C:\Apps\LunathBox\bin");
        let candidates = pawnio_setup_candidates(resource_dir, Some(exe_dir));
        let expected = [
            PathBuf::from(r"C:\Apps\LunathBox\binaries\PawnIO_setup.exe"),
            PathBuf::from(r"C:\Apps\LunathBox\resources\binaries\PawnIO_setup.exe"),
            PathBuf::from(r"C:\Apps\LunathBox\_up_\binaries\PawnIO_setup.exe"),
            PathBuf::from(r"C:\Apps\LunathBox\_up_\resources\binaries\PawnIO_setup.exe"),
            PathBuf::from(r"C:\Apps\LunathBox\bin\PawnIO_setup.exe"),
            PathBuf::from(r"C:\Apps\LunathBox\bin\resources\binaries\PawnIO_setup.exe"),
            PathBuf::from(r"C:\Apps\LunathBox\bin\_up_\PawnIO_setup.exe"),
            PathBuf::from(r"C:\Apps\LunathBox\bin\_up_\resources\binaries\PawnIO_setup.exe"),
        ];
        for path in expected {
            assert!(candidates.contains(&path), "缺少候选路径: {}", path.display());
        }
        let mut deduped = candidates.clone();
        deduped.sort();
        deduped.dedup();
        assert_eq!(deduped.len(), candidates.len());
    }

    #[test]
    fn registry_detection_rejects_empty_keys_and_accepts_real_values() {
        assert!(registry_entry_is_installed(Some("2.2.0"), None, None, None));
        assert!(registry_entry_is_installed(
            None,
            Some("PawnIO"),
            None,
            None
        ));
        assert!(registry_entry_is_installed(
            None,
            None,
            Some(r"C:\Program Files\PawnIO\uninstall.exe -uninstall -silent"),
            None
        ));
        assert!(registry_entry_is_installed(
            None,
            None,
            None,
            Some(r"C:\Program Files\PawnIO")
        ));
        assert!(!registry_entry_is_installed(None, None, None, None));
        assert!(!registry_entry_is_installed(
            Some("   "),
            Some("Other App"),
            Some(""),
            Some("  ")
        ));
    }

    #[test]
    fn setup_errors_distinguish_uac_cancel_access_denied_and_failure() {
        let cancelled = setup_error_message(
            PawnioOperation::Install,
            Some(1223),
            "PAWNIO_UAC_CANCELLED",
        );
        assert!(cancelled.contains("取消管理员授权"));
        assert!(cancelled.contains("未安装"));

        let denied = setup_error_message(PawnioOperation::Install, Some(5), "Access denied");
        assert!(denied.contains("拒绝访问"));

        let failed = setup_error_message(
            PawnioOperation::Uninstall,
            Some(87),
            "line one\r\nline two",
        );
        assert!(failed.contains("退出码 87"));
        assert!(failed.contains("line one line two"));
    }

    #[test]
    fn wait_for_state_polls_until_expected_value() {
        let mut calls = 0;
        let reached = wait_for_state(
            true,
            Duration::from_millis(100),
            Duration::from_millis(1),
            || {
                calls += 1;
                calls >= 2
            },
        );
        assert!(reached);
        assert_eq!(calls, 2);
    }

    #[test]
    fn pawnio_four_state_resolution_is_accurate() {
        // 未安装：注册表无、SCM 无、文件无
        assert_eq!(compute_pawnio_state_code(None, false, false, false), "not_installed");
        // 已安装且运行中（STATE 4）
        assert_eq!(compute_pawnio_state_code(Some(4), true, true, true), "running");
        // 已安装、文件齐全、服务停止（STATE 1）
        assert_eq!(compute_pawnio_state_code(Some(1), true, true, true), "installed_stopped");
        // 本机真实案例：注册表卸载键残留、SCM 服务登记还在且停止，但 PawnIO.sys 物理文件丢失 → files_missing
        assert_eq!(compute_pawnio_state_code(Some(1), true, false, true), "files_missing");
        // 注册表声称已安装但服务和文件都没 → files_missing（假注册表绝不显示已安装就绪）
        assert_eq!(compute_pawnio_state_code(None, false, false, true), "files_missing");
    }

    #[test]
    fn sc_query_state_parser_handles_spacing_and_formats() {
        assert_eq!(parse_sc_state_code("SERVICE_NAME: PawnIO \r\n        TYPE               : 1  KERNEL_DRIVER  \r\n        STATE              : 4  RUNNING \r\n"), Some(4));
        assert_eq!(parse_sc_state_code("        STATE              : 1  STOPPED\n"), Some(1));
        assert_eq!(parse_sc_state_code("[SC] EnumQueryServicesStatus:OpenService FAILED 1060:\n\nThe specified service does not exist as an installed service.\n"), None);
    }

    #[test]
    fn pawnio_action_cooldown_blocks_repeat_within_60s() {
        assert!(!should_throttle_pawnio_action(None, 1000, 60));
        assert!(should_throttle_pawnio_action(Some(1000), 1030, 60));
        assert!(should_throttle_pawnio_action(Some(1000), 1059, 60));
        assert!(!should_throttle_pawnio_action(Some(1000), 1060, 60));
    }

    #[test]
    fn sc_start_script_only_starts_existing_service_never_creates_or_deletes() {
        let elevated = build_sc_start_powershell_script(true);
        assert!(elevated.contains("'sc.exe'"));
        assert!(elevated.contains("@('start','PawnIO')"));
        assert!(elevated.contains("-Verb RunAs"));
        assert!(!elevated.to_ascii_lowercase().contains(" create "));
        assert!(!elevated.to_ascii_lowercase().contains(" delete "));
        let plain = build_sc_start_powershell_script(false);
        assert!(!plain.contains("-Verb RunAs"));
    }
}
