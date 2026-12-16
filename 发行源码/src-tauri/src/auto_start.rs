use std::path::PathBuf;
use std::process::Command;

const APP_NAME: &str = "LunathBox";
const TASK_NAME: &str = "LunathBox";

/// 执行命令（隐藏窗口）
#[cfg(windows)]
fn exec_hidden(cmd: &str, args: &[&str]) -> Result<std::process::Output, String> {
    use std::os::windows::process::CommandExt;
    Command::new(cmd)
        .args(args)
        .creation_flags(0x08000000)
        .output()
        .map_err(|e| format!("执行 {} 失败: {}", cmd, e))
}

/// 获取用户启动文件夹路径
#[cfg(windows)]
fn get_startup_folder() -> Result<PathBuf, String> {
    dirs::config_dir()
        .map(|p| {
            p.join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs")
                .join("Startup")
        })
        .ok_or("无法获取启动文件夹路径".to_string())
}

// ========== 主方案：任务计划程序（onlogon + /rl highest，管理员静默启动） ==========

/// 创建任务计划：用户登录时以最高权限启动 LunathBox（不弹 UAC）
/// schtasks /create /tn "LunathBox" /tr "\"exe\" [--autostart]" /sc onlogon /rl highest /f
/// 必须指定 /rl highest：LunathBox 的 manifest 是 requireAdministrator，
/// 计划任务以最高权限静默启动，避免开机弹 UAC 导致不自启。
/// minimized_start 为 true 时追加 --autostart，主程序据此隐藏窗口静默启动。
/// start_mode = "downloader" 时追加 --downloader：开机只启动分体式下载器
/// 小窗口（NDM 式），不加载完整主界面。
/// start_mode = "music" 时追加 --music：开机只拉起独立在线音乐窗口，同样不出主界面。
#[cfg(windows)]
fn create_scheduled_task(
    exe_path: &str,
    minimized_start: bool,
    start_mode: &str,
) -> Result<(), String> {
    let mut args = format!("\"{}\"", exe_path);
    if start_mode == "downloader" {
        // 下载器模式本身就是可见的小窗口，--autostart 的"隐藏到托盘"语义不适用
        args.push_str(" --downloader");
    } else if start_mode == "music" {
        // 在线音乐模式：只出独立音乐窗口，主窗口保持隐藏
        args.push_str(" --music");
    } else if minimized_start {
        args.push_str(" --autostart");
    }
    let run_cmd = args;

    // /delay 增加约 5 秒启动延迟：登录瞬间桌面合成器/GPU 驱动尚未就绪时，
    // 若立刻以最高权限拉起 WebView2 主窗口，个别机器会出现前端初始化失败、
    // 界面打不开（只启动后端）、托盘无响应的问题。延迟 5 秒待桌面就绪后再启动，
    // 从根源规避该时序脆弱点，同时基本不影响开机可用感。
    let output = exec_hidden(
        "schtasks",
        &[
            "/create", "/tn", TASK_NAME, "/tr", &run_cmd, "/sc", "onlogon", "/rl", "highest",
            "/delay", "0000:05", "/f",
        ],
    )?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("创建计划任务失败: {}", stderr.trim()));
    }

    log::info!("计划任务已创建: {} -> {}", TASK_NAME, run_cmd);
    Ok(())
}

/// 检查注册表 Run 键中的自启项是否存在（用于检测旧版残留）
#[cfg(windows)]
fn check_registry_run() -> bool {
    let hkcu = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    if let Ok(key) = hkcu.open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Run") {
        return key.get_value::<String, _>(APP_NAME).is_ok();
    }
    false
}

// ========== 旧方案清理（注册表 Run 键 / 启动快捷方式，历史遗留） ==========

/// 删除任务计划（用于清理旧版方案残留）
#[cfg(windows)]
fn remove_scheduled_task() -> Result<(), String> {
    let output = exec_hidden("schtasks", &["/delete", "/tn", TASK_NAME, "/f"])?;

    if output.status.success() {
        log::info!("计划任务已删除: {}", TASK_NAME);
        return Ok(());
    }

    // 删除失败：可能是任务不存在（不同系统错误文本不一，甚至 stderr 为空）
    // 用 query 二次确认，任务确实不存在则视为成功跳过，避免误报失败
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    let combined = format!("{} {}", stderr, stdout);
    let lower = combined.to_lowercase();

    let not_found = lower.contains("cannot find")
        || lower.contains("does not exist")
        || lower.contains("system cannot find")
        || lower.contains("不存在")
        || lower.contains("找不到")
        || lower.contains("没有找到");
    if not_found || !check_scheduled_task() {
        log::info!("计划任务不存在，跳过删除");
        return Ok(());
    }

    if lower.contains("denied")
        || lower.contains("access denied")
        || lower.contains("拒绝访问")
        || lower.contains("权限")
    {
        return Err("需要管理员权限，请以管理员身份运行后重试".to_string());
    }

    Err(format!("删除计划任务失败: {}", combined.trim()))
}

/// 检查任务计划是否存在（用于检测旧版残留）
#[cfg(windows)]
fn check_scheduled_task() -> bool {
    match exec_hidden("schtasks", &["/query", "/tn", TASK_NAME]) {
        Ok(output) => output.status.success(),
        Err(_) => false,
    }
}

// ========== 注册表 Run 键清理 ==========

/// 删除注册表 Run 键中的自启条目
#[cfg(windows)]
fn remove_registry_run() -> Result<(), String> {
    let hkcu = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    let key = hkcu
        .open_subkey_with_flags(
            r"Software\Microsoft\Windows\CurrentVersion\Run",
            winreg::enums::KEY_SET_VALUE,
        )
        .map_err(|e| format!("打开注册表 Run 键失败: {}", e))?;

    match key.delete_value(APP_NAME) {
        Ok(()) => {
            log::info!("注册表 Run 键已删除");
            Ok(())
        }
        Err(ref e) if e.kind() == std::io::ErrorKind::NotFound => {
            log::info!("注册表 Run 键不存在，跳过删除");
            Ok(())
        }
        Err(e) => Err(format!("删除注册表 Run 键失败: {}", e)),
    }
}

// ========== 启动文件夹快捷方式清理（旧版方案，历史遗留） ==========

#[cfg(windows)]
fn remove_startup_shortcut() -> Result<(), String> {
    let startup_dir = get_startup_folder()?;
    let lnk_path = startup_dir.join("LunathBox.lnk");

    if lnk_path.exists() {
        std::fs::remove_file(&lnk_path).map_err(|e| format!("删除快捷方式失败: {}", e))?;
        log::info!("启动文件夹快捷方式已删除");
    }
    Ok(())
}

#[cfg(windows)]
fn check_startup_shortcut() -> bool {
    if let Ok(startup_dir) = get_startup_folder() {
        return startup_dir.join("LunathBox.lnk").exists();
    }
    false
}

// ========== Tauri Commands ==========

#[tauri::command]
pub async fn set_lunathbox_auto_start(
    enable: bool,
    minimized_start: bool,
    start_mode: Option<String>,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        // start_mode 未传时先沿用计划任务里已有的模式，防止前端漏传把 downloader 覆盖回 full
        let current_mode = get_lunathbox_auto_start_mode_sync();
        let mode = start_mode
            .filter(|m| m == "full" || m == "downloader" || m == "music")
            .unwrap_or(current_mode);
        if enable {
            let app_path = std::env::current_exe()
                .map_err(|e| format!("获取程序路径失败: {}", e))?
                .to_string_lossy()
                .replace("/", "\\");

            log::info!(
                "准备设置开机自启（计划任务），最小化启动={}, 启动内容={}",
                minimized_start,
                mode
            );

            // 主方案：任务计划程序（管理员静默启动，不弹 UAC）
            create_scheduled_task(&app_path, minimized_start, &mode)?;

            // 新任务确认生效后才清理旧项；创建未生效时不能先删掉用户原有自启。
            if !check_scheduled_task() {
                return Err("开机自启设置失败：计划任务创建未生效".to_string());
            }

            // 清理旧版方案残留（注册表 Run 键、启动快捷方式），确保只保留一个启动项
            match remove_registry_run() {
                Ok(()) => log::info!("旧注册表 Run 键已清理"),
                Err(e) => log::warn!("清理旧注册表 Run 键失败: {}", e),
            }
            match remove_startup_shortcut() {
                Ok(()) => log::info!("旧启动快捷方式已清理"),
                Err(e) => log::warn!("清理旧启动快捷方式失败: {}", e),
            }

            log::info!("开机自启设置成功（计划任务）");
            Ok(())
        } else {
            let mut errors: Vec<String> = Vec::new();

            match remove_scheduled_task() {
                Ok(()) => log::info!("计划任务已删除"),
                Err(e) => {
                    log::warn!("删除计划任务失败: {}", e);
                    errors.push(e);
                }
            }
            match remove_registry_run() {
                Ok(()) => log::info!("注册表 Run 键已删除"),
                Err(e) => {
                    log::warn!("删除注册表 Run 键失败: {}", e);
                    errors.push(e);
                }
            }
            match remove_startup_shortcut() {
                Ok(()) => log::info!("快捷方式已删除"),
                Err(e) => {
                    log::warn!("删除快捷方式失败: {}", e);
                    errors.push(e);
                }
            }

            if errors.is_empty() {
                log::info!("开机自启已完全关闭");
                return Ok(());
            }
            Err(format!("关闭开机自启失败：{}", errors.join("；")))
        }
    }

    #[cfg(not(windows))]
    {
        let _ = enable;
        Err("当前平台不支持开机自启动设置".to_string())
    }
}

#[tauri::command]
pub async fn check_lunathbox_auto_start() -> Result<bool, String> {
    #[cfg(windows)]
    {
        let task_exists = check_scheduled_task();
        let run_exists = check_registry_run();
        let shortcut_exists = check_startup_shortcut();

        let enabled = task_exists || run_exists || shortcut_exists;
        log::debug!(
            "开机自启状态检查：计划任务={}, Run键={}, 快捷方式={}, 最终={}",
            task_exists,
            run_exists,
            shortcut_exists,
            enabled
        );
        Ok(enabled)
    }

    #[cfg(not(windows))]
    {
        Ok(false)
    }
}

/// 当前自启任务的启动内容："full" = 完整版，"downloader" = 仅下载器，"music" = 仅在线音乐。
/// 从计划任务的 XML 里直接找命令行参数，用户在系统侧改过任务也能如实反映。
#[tauri::command]
pub async fn get_lunathbox_auto_start_mode() -> Result<String, String> {
    #[cfg(windows)]
    {
        if !check_scheduled_task() {
            return Ok("full".to_string());
        }
        match exec_hidden("schtasks", &["/query", "/tn", TASK_NAME, "/xml"]) {
            Ok(output) => {
                // schtasks /xml 在部分系统输出夹带 NUL，先剥离再匹配，防止误判 full
                let raw = String::from_utf8_lossy(&output.stdout);
                let xml: String = raw.chars().filter(|c| *c != '\u{0}').collect();
                let xml = xml.to_lowercase();
                // 先判 --music：两种受限模式都必须优先于 full
                if xml.contains("--music") {
                    Ok("music".to_string())
                } else if xml.contains("--downloader") {
                    Ok("downloader".to_string())
                } else {
                    Ok("full".to_string())
                }
            }
            Err(e) => {
                log::warn!("读取自启任务 XML 失败: {}，按完整版处理", e);
                Ok("full".to_string())
            }
        }
    }

    #[cfg(not(windows))]
    {
        Ok("full".to_string())
    }
}

/// 同步版：读取当前计划任务的启动内容（供 set_lunathbox_auto_start 内部使用）。
/// 与 get_lunathbox_auto_start_mode 命令同源：命令版走 async，这里同步阻塞
/// schtasks 一次（约几十毫秒），换取“漏传参数时不覆盖已有模式”。
#[cfg(windows)]
fn get_lunathbox_auto_start_mode_sync() -> String {
    match exec_hidden("schtasks", &["/query", "/tn", TASK_NAME, "/xml"]) {
        Ok(output) => {
            // 同步版同样剥 NUL（schtasks /xml 编码问题防误报）
            let raw = String::from_utf8_lossy(&output.stdout);
            let xml: String = raw.chars().filter(|c| *c != '\u{0}').collect();
            let xml = xml.to_lowercase();
            if xml.contains("--music") {
                "music".to_string()
            } else if xml.contains("--downloader") {
                "downloader".to_string()
            } else {
                "full".to_string()
            }
        }
        Err(_) => "full".to_string(),
    }
}

#[cfg(not(windows))]
fn get_lunathbox_auto_start_mode_sync() -> String {
    "full".to_string()
}
#[cfg(windows)]
#[derive(Debug, Default, PartialEq, Eq)]
struct LegacyCleanupOutcome {
    skipped_without_current_task: bool,
    removed_registry_run: bool,
    removed_startup_shortcut: bool,
}

#[cfg(windows)]
fn cleanup_legacy_auto_start_with(
    current_task_exists: bool,
    registry_run_exists: bool,
    startup_shortcut_exists: bool,
    mut remove_registry: impl FnMut() -> Result<(), String>,
    mut remove_shortcut: impl FnMut() -> Result<(), String>,
) -> LegacyCleanupOutcome {
    let mut outcome = LegacyCleanupOutcome::default();
    if !current_task_exists {
        outcome.skipped_without_current_task = true;
        log::debug!("当前计划任务尚未确认存在，跳过旧版自启项清理");
        return outcome;
    }
    if registry_run_exists {
        match remove_registry() {
            Ok(()) => {
                outcome.removed_registry_run = true;
                log::info!("已自动清理旧版注册表 Run 键启动项");
            }
            Err(error) => log::warn!("自动清理旧注册表 Run 键失败: {}", error),
        }
    }
    if startup_shortcut_exists {
        match remove_shortcut() {
            Ok(()) => {
                outcome.removed_startup_shortcut = true;
                log::info!("已自动清理旧版启动快捷方式");
            }
            Err(error) => log::warn!("自动清理旧启动快捷方式失败: {}", error),
        }
    }
    outcome
}

/// 应用启动时调用：只有当前计划任务已确认存在时，才清理旧版 Run 键/启动快捷方式。
pub fn cleanup_legacy_auto_start() {
    #[cfg(windows)]
    {
        let _ = cleanup_legacy_auto_start_with(
            check_scheduled_task(),
            check_registry_run(),
            check_startup_shortcut(),
            remove_registry_run,
            remove_startup_shortcut,
        );
    }
    #[cfg(not(windows))]
    {
        let _ = ();
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn cleanup_legacy_auto_start_requires_current_scheduled_task() {
        let calls = Cell::new(0usize);
        let outcome = cleanup_legacy_auto_start_with(
            false,
            true,
            true,
            || {
                calls.set(calls.get() + 1);
                Ok(())
            },
            || {
                calls.set(calls.get() + 1);
                Ok(())
            },
        );
        assert!(outcome.skipped_without_current_task);
        assert!(!outcome.removed_registry_run);
        assert!(!outcome.removed_startup_shortcut);
        assert_eq!(calls.get(), 0, "当前计划任务不存在时不得删除任何旧项");
    }

    #[test]
    fn cleanup_legacy_auto_start_only_removes_existing_legacy_items() {
        let registry_calls = Cell::new(0usize);
        let shortcut_calls = Cell::new(0usize);
        let outcome = cleanup_legacy_auto_start_with(
            true,
            true,
            false,
            || {
                registry_calls.set(registry_calls.get() + 1);
                Ok(())
            },
            || {
                shortcut_calls.set(shortcut_calls.get() + 1);
                Ok(())
            },
        );
        assert!(!outcome.skipped_without_current_task);
        assert!(outcome.removed_registry_run);
        assert!(!outcome.removed_startup_shortcut);
        assert_eq!(registry_calls.get(), 1);
        assert_eq!(shortcut_calls.get(), 0);
    }
}
