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
    /// 是否已安装
    pub installed: bool,
    /// 已安装版本（如 "2.2.0"）
    pub version: Option<String>,
    /// 安装路径
    pub install_path: Option<String>,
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

/// 检查 PawnIO 驱动安装状态
#[tauri::command]
pub async fn check_pawnio_status() -> PawnIoStatus {
    let info = get_pawnio_info();
    PawnIoStatus {
        installed: info.is_some(),
        version: info.as_ref().and_then(|i| i.version.clone()),
        install_path: info.and_then(|i| i.install_path),
    }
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

fn install_pawnio_driver_blocking(app: &tauri::AppHandle) -> Result<String, String> {
    if check_pawnio_installed() {
        return Ok("already_installed".to_string());
    }

    let resource_path = locate_pawnio_setup(app)?;
    run_pawnio_setup(&resource_path, PawnioOperation::Install)?;

    if !wait_for_pawnio_state(true) {
        return Err(
            "PawnIO 安装程序已退出，但未检测到有效的注册表安装信息，请检查安装程序输出或手动安装"
                .to_string(),
        );
    }

    // 驱动安装完成后让监控子进程重新打开设备，前端下一次采样即可看到新传感器。
    refresh_sensor_runtime(PawnioOperation::Install);
    Ok("success".to_string())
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
}
