use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use winreg::enums::*;
use winreg::RegKey;

// ===== 卸载残留清理所需的常量（卸载器是独立 crate，无法引用主程序 src-tauri，
//        因此这里按 src-tauri 中的同名常量复制一份，改动时两边必须同步） =====

/// 计划任务名（对应 src-tauri/src/auto_start.rs 的 TASK_NAME）。
/// 开机自启用 schtasks 建计划任务，不删会留下一个指向已删除 exe 的登录任务。
const SCHEDULED_TASK_NAME: &str = "LunathBox";

/// 需要结束的进程（主程序 + 硬件监控子进程）
const APP_PROCESS_NAMES: &[&str] = &["lunathbox.exe", "LunathBoxMonitor.exe"];

/// 需要清理的浏览器扩展 id。
/// - 商店版（v13.2.1 起由商店分发）
/// - 旧自托管版（LunathBox-Extension-1.2.1，历史安装写进注册表的就是它）
/// 两个都清，否则从旧版升级上来的机器会留下一条指向已删扩展的策略/注册项。
const BROWSER_EXTENSION_IDS: &[&str] = &[
    "cbmdmclfflfoljmgbplpgmlplhhppmon",
    "edmkffcbijnhfjanpnnpifdgfkfgbini",
];

/// 安装器写入 ExtensionInstallAllowlist 的四家浏览器策略根键（HKCU）
const BROWSER_POLICY_KEYS: &[&str] = &[
    r"Software\Policies\Microsoft\Edge",
    r"Software\Policies\Google\Chrome",
    r"Software\Policies\BraveSoftware\Brave",
    r"Software\Policies\Vivaldi",
];

/// 外部安装表根键（与 src-tauri/src/extension_shared.rs 的 EXTERNAL_BASES 一一对应）。
/// 主程序在 HKCU 与 HKLM 两个 hive 下都写，卸载时两侧都要清；Brave/Vivaldi 不写外部表。
const BROWSER_EXTENSION_KEYS: &[&str] = &[
    r"Software\Microsoft\Edge\Extensions",
    r"Software\Google\Chrome\Extensions",
    r"SOFTWARE\WOW6432Node\Microsoft\Edge\Extensions",
    r"SOFTWARE\WOW6432Node\Google\Chrome\Extensions",
];

/// 本产品在 HKLM\SOFTWARE\Classes 下登记的右键菜单项（对应 src-tauri/src/context_menu.rs
/// 的 APP_CONTEXT_MENU_ENTRIES）：(相对路径, 默认值 CLSID)
const CONTEXT_MENU_ENTRIES: &[(&str, &str)] = &[
    (
        r"AllFilesystemObjects\shellex\ContextMenuHandlers\Copy To",
        "{C2FBB630-2971-11D1-A18C-00C04FD75D13}",
    ),
    (
        r"AllFilesystemObjects\shellex\ContextMenuHandlers\Move To",
        "{C2FBB631-2971-11D1-A18C-00C04FD75D13}",
    ),
];

/// 「隐藏右键菜单项」功能的旁路备份键（HKCR 下），卸载时要把里面的 verb 还原回 shell
const CONTEXT_MENU_SHELL_HIDDEN_ROOTS: &[&str] = &[
    "*",
    "Directory",
    r"Directory\Background",
    "Drive",
    "AllFilesystemObjects",
    "Folder",
];


/// 本产品可导入的内置电源计划显示名（对应 src-tauri/src/optimization/power_plans.rs
/// 的 BUILTIN_POWER_PLAN_IDS 经 get_builtin_plan_metadata 得到的显示名）
const BUILTIN_POWER_PLAN_NAMES: &[&str] = &[
    "ACMEPCAMD",
    "AMD电源计划",
    "ggOS Desktop Gaming",
    "Intel大核心电源计划",
    "PowerX v2",
    "卓越性能",
];

/// 音频 EQ 虚拟声卡的服务名（对应 src-tauri/src/audio_eq.rs 的 FXVAD_SERVICE）
const FXVAD_SERVICE: &str = "FXVAD";

/// 卸载后可能残留的驱动文件（驱动未加载时才可安全删除）
const DRIVER_RESIDUE_FILES: &[(&str, &str)] = &[
    (r"C:\Windows\System32\drivers\fxvad.sys", FXVAD_SERVICE),
    (r"C:\Windows\System32\drivers\pawnio.sys", "PawnIO"),
];

#[derive(Serialize)]
pub struct UninstallInfo {
    pub install_dir: String,
    pub app_name: String,
}

#[derive(Serialize)]
pub struct UninstallProgress {
    pub percent: u32,
    pub message: String,
    pub done: bool,
}

/// 归一化路径：去首尾空白、去尾部分隔符、转小写，用于安全比较
fn normalize_path(p: &str) -> String {
    p.trim().trim_end_matches(|c| c == '\\' || c == '/').to_lowercase()
}

/// 判断目录是否为系统关键目录（盘根、Windows、Program Files、用户目录等）。
/// 命中则禁止删除，防止安装目录解析异常时误删整个系统/程序目录。
fn is_critical_dir(dir: &Path) -> bool {
    if dir.parent().is_none() {
        return true; // 文件系统根目录
    }
    let target = normalize_path(&dir.to_string_lossy());
    if target.is_empty() {
        return true;
    }
    let mut critical: Vec<String> = Vec::new();
    for var in [
        "SystemRoot",
        "windir",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramData",
        "USERPROFILE",
        "SystemDrive",
        "HomeDrive",
    ] {
        if let Ok(v) = std::env::var(var) {
            critical.push(normalize_path(&v));
        }
    }
    critical.iter().any(|c| !c.is_empty() && *c == target)
}

/// 权威安装目录来源：读取安装器写入注册表的 InstallLocation，
/// 不再使用 exe 所在目录，避免卸载器被复制/放置到其他软件目录时误删该目录。
/// require_app_exe=true 时额外要求目录内存在 lunathbox.exe（删除内容前的强校验）。
fn resolve_install_dir(require_app_exe: bool) -> Result<std::path::PathBuf, String> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let reg_paths = [
        r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\LunathBox",
        r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\LunathBox",
    ];

    let mut location: Option<String> = None;
    for rp in reg_paths {
        if let Ok(key) = hklm.open_subkey_with_flags(rp, KEY_READ) {
            if let Ok(loc) = key.get_value::<String, _>("InstallLocation") {
                if !loc.trim().is_empty() {
                    location = Some(loc);
                    break;
                }
            }
        }
    }

    let loc =
        location.ok_or("注册表中未找到 LunathBox 安装目录(InstallLocation)，已中止以防误删")?;
    let dir = Path::new(&loc).to_path_buf();

    if !dir.is_dir() {
        return Err(format!("安装目录不存在，已中止: {}", dir.display()));
    }
    if is_critical_dir(&dir) {
        return Err("安装目录指向系统关键路径，已中止卸载以防误删".to_string());
    }
    if require_app_exe && !dir.join("lunathbox.exe").is_file() {
        return Err("安装目录内未检测到 lunathbox.exe，已中止卸载以防误删".to_string());
    }
    Ok(dir)
}

/// 安装目录落盘标记文件路径：start_uninstall 在删除卸载登记键前写入，
/// 供完成页 self_delete 回读（此时注册表 InstallLocation 已被清掉）。
fn install_dir_marker_path() -> Option<PathBuf> {
    dirs::data_local_dir().map(|p| p.join("com.lunathbox.uninstaller").join("install_dir.txt"))
}

fn has_app_executable(dir: &Path) -> bool {
    dir.join("lunathbox.exe").is_file() || dir.join("uninstlunathbox.exe").is_file()
}

/// 安装目录护栏：目录必须存在、不是系统关键路径，且至少包含一个应用可执行文件。
fn guard_install_dir(dir: &Path) -> Result<PathBuf, String> {
    if !dir.is_dir() {
        return Err(format!("安装目录不存在，已中止: {}", dir.display()));
    }
    if is_critical_dir(dir) {
        return Err("安装目录指向系统关键路径，已中止卸载以防误删".to_string());
    }
    if !has_app_executable(dir) {
        return Err(
            "安装目录内未检测到 lunathbox.exe 或 uninstlunathbox.exe，已中止以防误删非应用文件"
                .to_string(),
        );
    }
    Ok(dir.to_path_buf())
}

/// self_delete 用的安装目录解析：落盘标记 → 注册表（直接调用 self_delete 时兜底）→
/// 两者都必须指向带应用可执行文件的真实安装目录，不再信任任意 exe 父目录。
/// 正常流程下 start_uninstall 已先删卸载登记键，注册表必然读不到，故优先读标记文件。
fn resolve_self_delete_dir(_exe_path: &Path) -> Result<PathBuf, String> {
    if let Some(marker) = install_dir_marker_path() {
        if let Ok(text) = fs::read_to_string(&marker) {
            let text = text.trim().to_string();
            if !text.is_empty() {
                let candidate = PathBuf::from(text);
                return guard_install_dir(&candidate);
            }
        }
    }
    if let Ok(reg) = resolve_install_dir(true) {
        return Ok(reg);
    }
    Err("无法从落盘标记或注册表确认安装目录，已中止自删以防误删非应用文件".to_string())
}

fn vbs_quote(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\"\""))
}

fn build_cleanup_vbs(exe_path: &Path, install_dir: &Path, vbs_path: &Path) -> String {
    let exe = vbs_quote(&exe_path.display().to_string());
    let dir = vbs_quote(&install_dir.display().to_string());
    let script = vbs_quote(&vbs_path.display().to_string());
    format!(
        r#"Set WMI = GetObject("winmgmts:root\cimv2")
Set Processes = WMI.ExecQuery("SELECT * FROM Win32_Process WHERE Name='uninstlunathbox.exe'")
For Each P In Processes
    P.Terminate()
Next
WScript.Sleep 3000
Set F = CreateObject("Scripting.FileSystemObject")
On Error Resume Next
F.DeleteFile {exe}, True
F.DeleteFolder {dir}, True
F.DeleteFile {script}, True
"#
    )
}

/// 自删脚本与安装目录标记都只在自删流程使用；成功派生脚本后连父目录一起收掉。
fn cleanup_marker_file(marker: &Path) {
    let _ = fs::remove_file(marker);
    if let Some(parent) = marker.parent() {
        let _ = fs::remove_dir(parent);
    }
}

#[tauri::command]
pub fn get_install_info() -> Result<UninstallInfo, String> {
    // 展示真实安装目录（来自注册表），与后续删除目标保持一致
    let install_dir = resolve_install_dir(false)?;

    Ok(UninstallInfo {
        install_dir: install_dir.display().to_string(),
        app_name: "Lunath Box".to_string(),
    })
}

/// 卸载前预检：列出正在占用程序的进程名（不结束任何进程）。
/// 前端拿到非空列表后弹窗询问用户，确认了才带 kill_blocking=true 重新调用 start_uninstall。
#[tauri::command]
pub fn detect_blocking_processes() -> Result<Vec<String>, String> {
    Ok(running_process_names())
}

// ===== 卸载清理辅助函数 =====

/// 隐藏窗口执行命令（失败返回 Err，不静默吞掉）
fn exec_hidden(cmd: &str, args: &[&str]) -> Result<std::process::Output, String> {
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        Command::new(cmd)
            .args(args)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("执行 {} 失败: {}", cmd, e))
    }
    #[cfg(not(target_os = "windows"))]
    {
        Command::new(cmd)
            .args(args)
            .output()
            .map_err(|e| format!("执行 {} 失败: {}", cmd, e))
    }
}

/// 通过 cmd + chcp 65001 调 powercfg，避免中文计划名乱码（与主程序一致）
fn run_powercfg(args: &[&str]) -> Option<std::process::Output> {
    let cmdline = format!("chcp 65001 >nul && powercfg {}", args.join(" "));
    exec_hidden("cmd", &["/C", &cmdline]).ok()
}

/// 注册表键是否存在（不存在/无权限都返回 false，不视作失败）
fn reg_key_exists(root: RegKey, path: &str) -> bool {
    root.open_subkey_with_flags(path, KEY_READ).is_ok()
}

/// 查询当前正在运行的本产品进程名（用于卸载前询问用户，不主动结束任何进程）。
///
/// tasklist 用 csv 输出：命中时每行以引号开头，无命中时是 "INFO: No tasks..." 之类的提示行，
/// 所以「首字符是引号」可以作为「该进程确实在跑」的判据。
fn running_process_names() -> Vec<String> {
    let mut running = Vec::new();
    for name in APP_PROCESS_NAMES {
        let filter = format!("imagename eq {}", name);
        let Ok(out) = exec_hidden("tasklist", &["/fi", &filter, "/fo", "csv", "/nh"]) else {
            continue;
        };
        let text = String::from_utf8_lossy(&out.stdout);
        let hit = text
            .lines()
            .map(str::trim_start)
            .any(|line| line.starts_with('"'));
        if hit {
            running.push(name.to_string());
        }
    }
    running
}

/// 结束主程序与监控进程：不结束会因文件占用导致程序文件删不干净
fn stop_running_processes(failures: &mut Vec<String>) {
    for name in APP_PROCESS_NAMES {
        // taskkill 在"进程本来就不存在"时也返回非 0，这不算失败，只看是否启动成功
        if let Err(e) = exec_hidden("taskkill", &["/f", "/im", name]) {
            failures.push(format!("结束进程 {} 失败: {}", name, e));
        }
    }
    std::thread::sleep(std::time::Duration::from_millis(800));
}

/// 删除开机自启的计划任务（先 query 判断是否存在，避免把"任务不存在"误报成失败）
fn remove_scheduled_task(failures: &mut Vec<String>) {
    let exists = exec_hidden("schtasks", &["/query", "/tn", SCHEDULED_TASK_NAME])
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !exists {
        return;
    }
    match exec_hidden("schtasks", &["/delete", "/tn", SCHEDULED_TASK_NAME, "/f"]) {
        Ok(out) if out.status.success() => {}
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let detail = if stderr.is_empty() { stdout } else { stderr };
            failures.push(format!("删除计划任务 {} 失败: {}", SCHEDULED_TASK_NAME, detail));
        }
        Err(e) => failures.push(format!("删除计划任务 {} 失败: {}", SCHEDULED_TASK_NAME, e)),
    }
}

/// 用户启动文件夹路径（与 src-tauri/src/auto_start.rs 的 get_startup_folder 一致）
fn get_startup_folder() -> Option<PathBuf> {
    dirs::config_dir().map(|p| {
        p.join("Microsoft")
            .join("Windows")
            .join("Start Menu")
            .join("Programs")
            .join("Startup")
    })
}

/// 删除启动文件夹里的自启快捷方式（旧版方案遗留的 Startup\LunathBox.lnk）
fn remove_startup_shortcut(failures: &mut Vec<String>) {
    let Some(startup) = get_startup_folder() else {
        failures.push("无法定位用户启动文件夹，启动项快捷方式未清理".to_string());
        return;
    };
    for name in ["LunathBox.lnk", "Lunath Box.lnk"] {
        let lnk = startup.join(name);
        if lnk.is_file() {
            if let Err(e) = fs::remove_file(&lnk) {
                failures.push(format!("删除启动快捷方式 {} 失败: {}", lnk.display(), e));
            }
        }
    }
}

/// 补漏删除快捷方式：用户开始菜单、公共桌面，以及公共开始菜单下的 Lunath Box 文件夹。
/// 既有 delete_shortcut 只覆盖「公共开始菜单 + 用户桌面」，这里补齐其余位置。
fn remove_extra_shortcuts(failures: &mut Vec<String>) {
    let mut dirs_to_scan: Vec<PathBuf> = Vec::new();
    if let Some(data) = dirs::data_dir() {
        dirs_to_scan.push(
            data.join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs"),
        );
    }
    if let Ok(public) = std::env::var("PUBLIC") {
        dirs_to_scan.push(PathBuf::from(public).join("Desktop"));
    }
    for dir in dirs_to_scan {
        for name in ["Lunath Box.lnk", "LunathBox.lnk"] {
            let lnk = dir.join(name);
            if lnk.is_file() {
                if let Err(e) = fs::remove_file(&lnk) {
                    failures.push(format!("删除快捷方式 {} 失败: {}", lnk.display(), e));
                }
            }
        }
    }
    if let Ok(pd) = std::env::var("ProgramData") {
        let folder = PathBuf::from(pd)
            .join("Microsoft")
            .join("Windows")
            .join("Start Menu")
            .join("Programs")
            .join("Lunath Box");
        if folder.is_dir() {
            if let Err(e) = fs::remove_dir_all(&folder) {
                failures.push(format!("删除开始菜单文件夹 {} 失败: {}", folder.display(), e));
            }
        }
    }
}

/// 删除 HKCU 下四家浏览器的扩展策略值（Allowlist + Forcelist）与
/// HKCU/HKLM 两侧外部安装表（按本产品扩展 id 精确删值/删键）
fn cleanup_browser_extension(failures: &mut Vec<String>) {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);

    // 策略列表：主程序同时写 ExtensionInstallAllowlist 与 ExtensionInstallForcelist（均 HKCU）。
    // 白名单值为裸扩展 id；强制列表值格式为 "<id>;<更新URL>"，按 id 前缀（忽略大小写）匹配。
    let policy_lists = ["ExtensionInstallAllowlist", "ExtensionInstallForcelist"];
    for base in BROWSER_POLICY_KEYS {
        for list in policy_lists {
            let allow = format!(r"{}\{}", base, list);
            let Ok(key) = hkcu.open_subkey_with_flags(&allow, KEY_READ | KEY_SET_VALUE) else {
                continue;
            };
            let ours: Vec<String> = key
                .enum_values()
                .filter_map(|v| v.ok())
                .filter(|(_, val)| {
                    BROWSER_EXTENSION_IDS.iter().any(|id| {
                        if list == "ExtensionInstallForcelist" {
                            let text = String::from_utf8_lossy(&val.bytes);
                            let prefix = format!("{id};");
                            text.to_ascii_lowercase().starts_with(&prefix.to_ascii_lowercase())
                        } else {
                            val.bytes == id.as_bytes()
                        }
                    })
                })
                .map(|(name, _)| name)
                .collect();
            for name in &ours {
                if let Err(e) = key.delete_value(name) {
                    failures.push(format!("删除浏览器策略 {}\\{} 失败: {}", allow, name, e));
                }
            }
            drop(key);
            // 本产品写入的值已删完且列表已空 → 连空壳键一起删，不留痕迹
            if !ours.is_empty() {
                let empty = hkcu
                    .open_subkey_with_flags(&allow, KEY_READ)
                    .ok()
                    .map(|k| k.enum_values().filter_map(|v| v.ok()).next().is_none())
                    .unwrap_or(false);
                if empty {
                    if let Err(e) = hkcu.delete_subkey(&allow) {
                        failures.push(format!("删除空策略键 {} 失败: {}", allow, e));
                    }
                }
            }
        }
    }

    // 外部安装表：HKCU + HKLM 两个 hive × 四个根键（与写入侧 EXTERNAL_BASES 对齐）
    let hives = [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE];
    for base in BROWSER_EXTENSION_KEYS {
        for hive in hives {
            let root = RegKey::predef(hive);
            for id in BROWSER_EXTENSION_IDS {
                let ext = format!(r"{}\{}", base, id);
                if let Err(e) = root.delete_subkey_all(&ext) {
                    // 键本来就不存在（os error 2）视为已清理
                    if e.raw_os_error() != Some(2) {
                        failures.push(format!("删除扩展注册 {} 失败: {}", ext, e));
                    }
                }
            }
        }
    }
}

/// 删除 HKCU 下的 Lunath 卸载登记项（部分安装方式只写 HKCU，不写 HKLM）
fn cleanup_user_uninstall_entries(failures: &mut Vec<String>) {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let base = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall";
    let Ok(uninstall) = hkcu.open_subkey_with_flags(base, KEY_ALL_ACCESS) else {
        return;
    };
    let targets: Vec<String> = uninstall
        .enum_keys()
        .flatten()
        .filter(|name| name.to_lowercase().contains("lunath"))
        .collect();
    for name in targets {
        if let Err(e) = uninstall.delete_subkey_all(&name) {
            failures.push(format!("删除 HKCU 卸载登记 {} 失败: {}", name, e));
        }
    }
}

fn restore_context_hidden_branch(
    root: &RegKey,
    hidden_path: &str,
    visible_path: &str,
    failures: &mut Vec<String>,
) {
    let Ok(hidden) = root.open_subkey_with_flags(hidden_path, KEY_READ) else {
        return;
    };
    let names: Vec<String> = hidden
        .enum_keys()
        .flatten()
        .filter(|name| {
            !name.eq_ignore_ascii_case("__move_staging__")
                && !name.eq_ignore_ascii_case("__move_legacy__")
        })
        .collect();
    drop(hidden);
    if names.is_empty() {
        let _ = root.delete_subkey_all(hidden_path);
        return;
    }
    if let Err(e) = root.create_subkey(visible_path) {
        failures.push(format!(
            "还原右键菜单项失败（无法打开 {}）: {}",
            visible_path, e
        ));
        return;
    }
    for name in names {
        let src = format!(r"{}\{}", hidden_path, name);
        let dst = format!(r"{}\{}", visible_path, name);
        if root.open_subkey_with_flags(&dst, KEY_READ).is_ok() {
            let _ = root.delete_subkey_all(&dst);
        }
        if let Err(e) = copy_key(root, &src, &dst) {
            failures.push(format!("还原右键菜单项 {} 失败: {}", name, e));
        } else {
            let _ = root.delete_subkey_all(&src);
        }
    }
    let has_remaining = root
        .open_subkey_with_flags(hidden_path, KEY_READ)
        .ok()
        .map(|key| key.enum_keys().flatten().next().is_some())
        .unwrap_or(false);
    if !has_remaining {
        let _ = root.delete_subkey_all(hidden_path);
    }
}

/// 删除本产品登记的 HKLM\SOFTWARE\Classes 右键菜单项，并还原 shell_hidden /
/// ContextMenuHandlers_hidden 备份（HKCR + HKCU + HKLM）
fn cleanup_context_menu(failures: &mut Vec<String>) {
    match RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(r"SOFTWARE\Classes", KEY_ALL_ACCESS)
    {
        Ok(classes) => {
            for (sub, clsid) in CONTEXT_MENU_ENTRIES {
                let (parent, leaf) = match sub.rfind('\\') {
                    Some(p) => (&sub[..p], &sub[p + 1..]),
                    None => ("", *sub),
                };
                let parent_key = match parent.is_empty() {
                    true => RegKey::predef(HKEY_LOCAL_MACHINE)
                        .open_subkey_with_flags(r"SOFTWARE\Classes", KEY_ALL_ACCESS),
                    false => classes.open_subkey_with_flags(parent, KEY_ALL_ACCESS),
                };
                let Ok(parent_key) = parent_key else {
                    continue; // 父键不存在 → 没有登记过
                };
                // 精确判定：默认值仍是本产品的 CLSID 才删，避免误删第三方同名项
                let is_ours = parent_key
                    .open_subkey_with_flags(leaf, KEY_READ)
                    .ok()
                    .and_then(|k| k.get_value::<String, _>("").ok())
                    .map(|v| v.eq_ignore_ascii_case(clsid))
                    .unwrap_or(false);
                if !is_ours {
                    continue;
                }
                if let Err(e) = parent_key.delete_subkey_all(leaf) {
                    failures.push(format!("删除右键菜单项 {} 失败: {}", sub, e));
                }
            }
        }
        Err(e) => failures.push(format!("打开 HKLM SOFTWARE Classes 失败: {}", e)),
    }

    // 还原「隐藏右键菜单项」造成的旁路备份，否则用户被隐藏的项永久回不来
    for hive in ["HKCR", "HKCU", "HKLM"] {
        let root = match hive {
            "HKCR" => RegKey::predef(HKEY_CLASSES_ROOT),
            "HKCU" => RegKey::predef(HKEY_CURRENT_USER),
            _ => RegKey::predef(HKEY_LOCAL_MACHINE),
        };
        let prefix = if hive == "HKCR" { "" } else { r"Software\Classes" };
        let join = |tail: &str| {
            if prefix.is_empty() {
                tail.to_string()
            } else {
                format!(r"{}\{}", prefix, tail)
            }
        };
        for assoc in CONTEXT_MENU_SHELL_HIDDEN_ROOTS {
            let visible_shell = join(&format!(r"{}\shell", assoc));
            let hidden_shell = join(&format!(r"{}\shell_hidden", assoc));
            restore_context_hidden_branch(
                &root,
                &hidden_shell,
                &visible_shell,
                failures,
            );

            let visible_shellex =
                join(&format!(r"{}\shellex\ContextMenuHandlers", assoc));
            let hidden_shellex =
                join(&format!(r"{}\shellex\ContextMenuHandlers_hidden", assoc));
            restore_context_hidden_branch(
                &root,
                &hidden_shellex,
                &visible_shellex,
                failures,
            );
        }
    }
}

/// 递归复制注册表键（winreg 的 copy_tree 只复制值不复制子键，这里自行递归）
fn copy_key(root: &RegKey, src_path: &str, dst_path: &str) -> Result<(), String> {
    let src = root
        .open_subkey_with_flags(src_path, KEY_READ)
        .map_err(|e| e.to_string())?;
    let (dst, _) = root.create_subkey(dst_path).map_err(|e| e.to_string())?;
    for (name, value) in src.enum_values().filter_map(|v| v.ok()) {
        let _ = dst.set_raw_value(&name, &value);
    }
    for child in src.enum_keys().flatten() {
        copy_key(root, &format!(r"{}\{}", src_path, child), &format!(r"{}\{}", dst_path, child))?;
    }
    Ok(())
}

/// 从 powercfg 输出行里提取 GUID（与主程序 optimization/power_plans.rs 同一判据）
fn extract_power_guid(line: &str) -> Option<String> {
    for part in line.split_whitespace() {
        let segs: Vec<&str> = part.split('-').collect();
        if segs.len() == 5
            && segs[0].len() == 8
            && segs[1].len() == 4
            && segs[2].len() == 4
            && segs[3].len() == 4
            && segs[4].len() == 12
            && segs.iter().all(|s| s.chars().all(|c| c.is_ascii_hexdigit()))
        {
            return Some(part.to_string());
        }
    }
    None
}

/// 检测并删除残留的内置电源计划，返回 (已删除数, 残留描述)。
/// 活动计划 powercfg 不允许删除，此时不擅自改用户的电源设置，只如实报告。
fn cleanup_power_plans() -> (usize, Vec<String>) {
    let mut removed = 0usize;
    let mut left: Vec<String> = Vec::new();
    let Some(out) = run_powercfg(&["/list"]) else {
        return (0, left);
    };
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Some(guid) = extract_power_guid(trimmed) else {
            continue;
        };
        let after = trimmed
            .find(&guid)
            .map(|p| &trimmed[p + guid.len()..])
            .unwrap_or("");
        let name = after
            .trim()
            .trim_start_matches('(')
            .trim_end_matches(')')
            .trim()
            .to_string();
        if !BUILTIN_POWER_PLAN_NAMES.iter().any(|w| name.contains(w)) {
            continue;
        }
        if trimmed.contains('*') {
            left.push(format!("{}（正在使用，需手动切换电源计划后再删）", name));
            continue;
        }
        match run_powercfg(&["/delete", &guid]) {
            Some(o) if o.status.success() => removed += 1,
            _ => left.push(name),
        }
    }
    (removed, left)
}

/// 检测残留驱动：服务已不存在、只剩文件的直接删；
/// 服务仍在的只提示（强行删服务会留下坏掉的设备节点，属于危险操作）。
fn cleanup_drivers() -> Vec<String> {
    let mut left: Vec<String> = Vec::new();

    if reg_key_exists(
        RegKey::predef(HKEY_LOCAL_MACHINE),
        &format!(r"SYSTEM\CurrentControlSet\Services\{}", FXVAD_SERVICE),
    ) {
        left.push(format!(
            "音频 EQ 虚拟声卡驱动服务 {} 仍在（请先在音频均衡器里卸载驱动，或重启后手动清理）",
            FXVAD_SERVICE
        ));
    }

    let pawnio = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\PawnIO";
    if reg_key_exists(RegKey::predef(HKEY_LOCAL_MACHINE), pawnio)
        || reg_key_exists(
            RegKey::predef(HKEY_LOCAL_MACHINE),
            r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\PawnIO",
        )
    {
        left.push("检测到 PawnIO 驱动仍在（传感器功能使用，可能被其他软件共用，未自动卸载）".to_string());
    }

    for (file, service) in DRIVER_RESIDUE_FILES {
        let p = Path::new(file);
        if !p.is_file() {
            continue;
        }
        let service_left = reg_key_exists(
            RegKey::predef(HKEY_LOCAL_MACHINE),
            &format!(r"SYSTEM\CurrentControlSet\Services\{}", service),
        );
        if service_left {
            continue; // 服务在用，文件不能删
        }
        if let Err(e) = fs::remove_file(p) {
            left.push(format!("遗留驱动文件 {} 删除失败: {}", file, e));
        }
    }

    left
}

#[tauri::command]
pub fn start_uninstall(
    kill_blocking: Option<bool>,
    keep_user_data: Option<bool>,
) -> Result<UninstallProgress, String> {
    let kill_blocking = kill_blocking.unwrap_or(false);
    let keep_user_data = keep_user_data.unwrap_or(false);
    let exe_path = std::env::current_exe().map_err(|e| format!("获取路径失败: {}", e))?;

    // 失败项与残留项分开统计：
    // - failures：真的没删掉/没清干净 → 不允许报"卸载完成/100%"
    // - residue ：检测到但仍需用户手动处理的残留（活动电源计划、在用驱动）→ 提示
    let mut failures: Vec<String> = Vec::new();
    let mut residue: Vec<String> = Vec::new();

    // 安装目录必须以注册表为准且存在 lunathbox.exe；否则不删除目录内容，防止误删非应用文件。
    let install_dir = resolve_install_dir(true)?;

    // 0. 主程序与监控进程会占用 exe/dll，导致文件删不干净。
    //    v13.2.1：改成「先问再关」——只有在用户于确认弹窗里同意（kill_blocking=true）时才结束进程；
    //    没同意就保持原样，直接告诉用户还有哪些进程在跑，让他自己关掉再重试，
    //    避免用户什么都没点程序就被强杀。
    if kill_blocking {
        stop_running_processes(&mut failures);
    } else {
        let running = running_process_names();
        if !running.is_empty() {
            return Err(format!(
                "以下程序仍在运行，会占用安装目录导致文件删不干净：\n{}\n\n请关闭后重新卸载，或在提示中选择「关闭并继续」。",
                running.join("、")
            ));
        }
    }

    // 1. 删除安装目录内容（除自身）：失败逐条记录，不再用 let _ 吞错
    delete_directory_contents(&install_dir, &exe_path, &mut failures);

    // 1b. 删除用户数据目录（确认页勾了「保存用户数据」就整段跳过，只卸程序文件）
    if keep_user_data {
        residue.push("已按你的选择保留用户数据目录（设置、登录状态、日志与缓存）".to_string());
    } else {
        delete_user_data_dirs(&mut failures);
    }
    // 1c. 清理散落在 TEMP 与各盘根的本产品临时件/缓存文件夹
    //     （历史版本会在 TEMP 建 LunathBox_PawnIO/LunathBox-qishui，在盘根建
    //     LunathBoxTemp；TEMP 未设置时甚至直接落盘根。按产品名前缀精确匹配删除）
    cleanup_stray_cache(&mut failures);

    // 2. 删除开机自启：计划任务 LunathBox + 启动文件夹快捷方式
    remove_scheduled_task(&mut failures);
    remove_startup_shortcut(&mut failures);

    // 3. 快捷方式：公共开始菜单 + 用户桌面（沿用既有实现），再补漏用户开始菜单/公共桌面
    if let Err(e) = delete_shortcut("Lunath Box", "StartMenu") {
        failures.push(format!("删除开始菜单快捷方式失败: {}", e));
    }
    if let Err(e) = delete_shortcut("Lunath Box", "Desktop") {
        failures.push(format!("删除桌面快捷方式失败: {}", e));
    }
    remove_extra_shortcuts(&mut failures);

    // 4. 注册表：HKLM 卸载登记、HKCU 卸载登记、浏览器扩展策略、右键菜单项
    //    先把解析好的安装目录落盘到标记文件：self_delete 在登记键删除后回读，
    //    注册表 InstallLocation 此时已不存在，不能再从同一键回读
    if let Some(marker) = install_dir_marker_path() {
        if let Some(parent) = marker.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::write(&marker, install_dir.display().to_string());
    }
    if let Err(e) = unregister_uninstall() {
        failures.push(format!("删除注册表项失败: {}", e));
    }
    cleanup_user_uninstall_entries(&mut failures);
    cleanup_browser_extension(&mut failures);
    cleanup_context_menu(&mut failures);

    // 5. 电源计划与驱动：能安全删的删掉，删不掉的如实提示
    let (plans_removed, plans_left) = cleanup_power_plans();
    if plans_removed > 0 {
        eprintln!("[uninstall] 已删除残留电源计划 {} 个", plans_removed);
    }
    residue.extend(plans_left);
    residue.extend(cleanup_drivers());

    // 6. 只要有删除失败就不报"卸载完成/100%"：把失败清单返回给界面
    if !failures.is_empty() {
        return Err(format!(
            "卸载未完全成功，共 {} 项失败：\n{}\n\n请关闭 Lunath Box 后重新运行卸载程序重试。",
            failures.len(),
            failures.join("\n")
        ));
    }

    let mut message = "卸载完成".to_string();
    if !residue.is_empty() {
        message.push_str(&format!(
            "（{} 项残留需手动处理：{}）",
            residue.len(),
            residue.join("；")
        ));
    }

    Ok(UninstallProgress {
        percent: 100,
        message,
        done: true,
    })
}

#[tauri::command]
pub fn self_delete() -> Result<(), String> {
    let exe_path = std::env::current_exe().map_err(|e| format!("获取路径失败: {}", e))?;
    // 安装目录解析：登记键已被 start_uninstall 删除，优先读落盘标记，
    // 再退回注册表（直接调用时）与卸载器 exe 父目录兜底；均过关键目录护栏
    let install_dir = resolve_self_delete_dir(&exe_path)?;

    let temp_dir = if is_drive_root(&std::env::temp_dir()) {
        // TEMP 未设置时 std::env::temp_dir() 会回落盘根，兜到用户数据目录防乱建
        PathBuf::from(std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".into()))
            .join("LunathBox")
            .join("temp")
    } else {
        std::env::temp_dir()
    };
    let _ = fs::create_dir_all(&temp_dir);
    let vbs_path = temp_dir.join("lunathbox_cleanup.vbs");

    let vbs_content = build_cleanup_vbs(&exe_path, &install_dir, &vbs_path);

    // VBS 文件使用 UTF-16 LE + BOM 确保中文路径正确解析
    let mut vbs_bytes: Vec<u8> = vec![0xFF, 0xFE];
    for c in vbs_content.encode_utf16() {
        vbs_bytes.extend_from_slice(&c.to_le_bytes());
    }
    fs::write(&vbs_path, &vbs_bytes)
        .map_err(|e| format!("无法创建清理脚本: {}", e))?;

    #[cfg(target_os = "windows")]
    {
        const DETACHED_PROCESS: u32 = 0x00000008;
        Command::new("wscript.exe")
            .args(["//B", "//Nologo", &vbs_path.display().to_string()])
            .creation_flags(DETACHED_PROCESS)
            .spawn()
            .map_err(|e| format!("无法执行清理脚本: {}", e))?;
    }

    // 自删脚本已派生，标记文件使命完成，best-effort 删除，不留持久化残留
    if let Some(marker) = install_dir_marker_path() {
        cleanup_marker_file(&marker);
    }

    Ok(())
}

/// 删除安装目录下除自身以外的全部内容。
/// 改：原先用 let _ 吞掉删除错误，导致"卸载完成"但文件还在；
/// 现在逐条把失败原因收集到 failures，交给 start_uninstall 决定是否允许报成功。
fn delete_directory_contents(dir: &Path, exclude: &Path, failures: &mut Vec<String>) {
    if !dir.exists() {
        return;
    }

    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) => {
            failures.push(format!("无法读取目录 {}: {}", dir.display(), e));
            return;
        }
    };

    for entry in entries {
        let entry = match entry {
            Ok(e) => e,
            Err(e) => {
                failures.push(format!("读取目录项失败: {}", e));
                continue;
            }
        };
        let path = entry.path();

        if path == exclude {
            continue;
        }

        let result = if path.is_dir() {
            fs::remove_dir_all(&path)
        } else {
            fs::remove_file(&path)
        };
        if let Err(e) = result {
            failures.push(format!("删除 {} 失败: {}", path.display(), e));
        }
    }
}

/// 直接删除整个用户数据目录树（不逐文件枚举），避免 EBWebView 等上千个小文件逐个删。
fn delete_user_data_dirs(failures: &mut Vec<String>) {
    let local_appdata = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let appdata = std::env::var("APPDATA").unwrap_or_default();
    if local_appdata.is_empty() || appdata.is_empty() {
        failures.push("无法定位用户数据目录（APPDATA/LOCALAPPDATA 为空）".to_string());
        return;
    }
    let targets = [
        format!(r"{}\LunathBox", appdata),           // Roaming\LunathBox
        format!(r"{}\LunathBox", local_appdata),      // Local\LunathBox
        format!(r"{}\com.lunathbox.uninstaller", local_appdata),
        format!(r"{}\com.lunathbox.installer", local_appdata),
    ];
    for t in &targets {
        let p = Path::new(t);
        if p.is_dir() {
            // 改：不再静默忽略失败，删不掉要能如实报出来（例如 WebView2 目录仍被占用）
            if let Err(e) = fs::remove_dir_all(p) {
                failures.push(format!("删除用户数据目录 {} 失败: {}", p.display(), e));
            }
        }
    }
}

/// 判断路径是否是盘根（`C:\`、`D:/` 这类两字符盘根）。
fn is_drive_root(p: &Path) -> bool {
    let s = p.to_string_lossy();
    let s = s.trim_end_matches(['\\', '/']);
    let mut chars = s.chars();
    matches!(
        (chars.next(), chars.next(), chars.next()),
        (Some(drive), Some(':'), None) if drive.is_ascii_alphabetic()
    )
}

/// 清理散落在 TEMP 与各盘根的本产品临时件/缓存（文件与文件夹）。
/// 只按产品名前缀（`lunathbox`，大小写不敏感）精确匹配，绝不误删他人物品；
/// 路径再过 `is_critical_dir` 护栏（盘根/系统目录本身不删）。
/// 散件名匹配：仅本产品名前缀（lunathbox，大小写不敏感），绝不误删他人物品。
fn stray_matches(name: &str) -> bool {
    name.to_ascii_lowercase().starts_with("lunathbox")
}

fn cleanup_stray_cache(failures: &mut Vec<String>) {
    fn sweep_dir(dir: &Path, failures: &mut Vec<String>) {
        let Ok(entries) = fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if !stray_matches(&name) || is_critical_dir(&path) {
                continue;
            }
            let result = if path.is_dir() {
                fs::remove_dir_all(&path)
            } else {
                fs::remove_file(&path)
            };
            if let Err(e) = result {
                failures.push(format!("删除临时残留 {} 失败: {}", path.display(), e));
            }
        }
    }

    // TEMP/TMP 两个变量都扫（历史版本经 std::env::temp_dir() 写入）
    for var in ["TEMP", "TMP"] {
        if let Ok(v) = std::env::var(var) {
            let p = PathBuf::from(v);
            if p.is_dir() && !is_drive_root(&p) {
                sweep_dir(&p, failures);
            }
        }
    }
    // 各盘根：LunathBoxTemp（磁盘测试）与 TEMP 未设置时回落盘根的散件
    for letter in 'C'..='Z' {
        let root = PathBuf::from(format!(r"{}:\", letter));
        if root.exists() {
            sweep_dir(&root, failures);
        }
    }
}

fn delete_shortcut(name: &str, location: &str) -> Result<(), String> {
    let folder = if location == "Desktop" {
        get_special_folder_path("Desktop")
    } else {
        get_special_folder_path("StartMenu")
    };

    let folder = folder.ok_or_else(|| "无法获取系统目录路径".to_string())?;
    let shortcut_path = format!("{}\\{}.lnk", folder, name);

    if Path::new(&shortcut_path).exists() {
        fs::remove_file(&shortcut_path)
            .map_err(|e| format!("无法删除快捷方式 {}: {}", shortcut_path, e))?;
    }

    Ok(())
}

fn get_special_folder_path(folder: &str) -> Option<String> {
    if folder == "Desktop" {
        dirs::desktop_dir().map(|p| p.to_string_lossy().to_string())
    } else {
        get_common_programs_path()
    }
}

#[cfg(target_os = "windows")]
fn get_common_programs_path() -> Option<String> {
    use std::os::windows::ffi::OsStringExt;

    extern "system" {
        fn SHGetFolderPathW(
            hwnd: *mut std::ffi::c_void,
            csidl: i32,
            h_token: *mut std::ffi::c_void,
            dw_flags: u32,
            psz_path: *mut u16,
        ) -> i32;
    }

    const CSIDL_COMMON_PROGRAMS: i32 = 0x0017;
    let mut buf = vec![0u16; 260]; // MAX_PATH

    unsafe {
        let result = SHGetFolderPathW(
            std::ptr::null_mut(),
            CSIDL_COMMON_PROGRAMS,
            std::ptr::null_mut(),
            0,
            buf.as_mut_ptr(),
        );
        if result == 0 {
            let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            return Some(std::ffi::OsString::from_wide(&buf[..len]).to_string_lossy().to_string());
        }
    }
    None
}

fn unregister_uninstall() -> Result<(), String> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    // 改：64 位与 WOW6432Node 两处卸载登记都要删（安装器按位数可能只写一处，
    // 旧版只删 64 位路径，32 位残留会继续出现在「应用和功能」里）
    let uninstall_paths = [
        r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\LunathBox",
        r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\LunathBox",
    ];
    for uninstall_path in uninstall_paths {
        if let Err(e) = hklm.delete_subkey_all(uninstall_path) {
            // 键本来就不存在（os error 2）视为已清理
            if e.raw_os_error() != Some(2) {
                return Err(format!("无法删除注册表键 {}: {}", uninstall_path, e));
            }
        }
    }

    // Also clean up old Inno Setup registry entries
    cleanup_old_innosetup_registry();

    Ok(())
}

/// Remove leftover Inno Setup uninstall registry entries.
/// This handles the case where a user installs the new version
/// over an old INNO installation without the installer catching it.
fn cleanup_old_innosetup_registry() {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);

    let hive_paths = [
        r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
        r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
    ];

    for hive in &hive_paths {
        if let Ok(uninstall_key) = hklm.open_subkey_with_flags(hive, KEY_ALL_ACCESS) {
            let to_delete: Vec<String> = uninstall_key
                .enum_keys()
                .filter_map(|k| k.ok())
                .filter(|k| k.ends_with("_is1"))
                .filter(|key_name| {
                    if let Ok(subkey) =
                        uninstall_key.open_subkey_with_flags(key_name, KEY_READ)
                    {
                        if let Ok(name) = subkey.get_value::<String, _>("DisplayName") {
                            return name.contains("Lunath Box")
                                || name.to_lowercase().contains("lunathbox");
                        }
                    }
                    false
                })
                .collect();

            for key_name in &to_delete {
                let _ = uninstall_key.delete_subkey_all(key_name);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn drive_root_detection() {
        assert!(is_drive_root(Path::new("C:\\")));
        assert!(is_drive_root(Path::new("D:/")));
        assert!(is_drive_root(Path::new("c:")));
        assert!(!is_drive_root(Path::new(r"C:\Temp")));
        assert!(!is_drive_root(Path::new(r"C:\Users\x")));
    }

    #[test]
    fn stray_name_matching_is_prefix_strict() {
        assert!(stray_matches("lunathbox.log"));
        assert!(stray_matches("LunathBoxTemp"));
        assert!(stray_matches("LunathBox_PawnIO"));
        assert!(stray_matches("lunathbox-qishui"));
        assert!(!stray_matches("Lunath_APP"));
        assert!(!stray_matches("lunath_tools.zip"));
        assert!(!stray_matches("Windows"));
    }

    #[test]
    fn install_dir_guard_rejects_non_app_directory() {
        let dir = std::env::temp_dir().join(format!(
            "lunathbox_test_data\\uninstaller_guard_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("unrelated.txt"), b"keep me").unwrap();

        let err = guard_install_dir(&dir).expect_err("无应用可执行文件的目录必须拒绝");
        assert!(err.contains("未检测到"), "{err}");
        assert_eq!(fs::read(dir.join("unrelated.txt")).unwrap(), b"keep me");

        fs::write(dir.join("uninstlunathbox.exe"), b"MZ").unwrap();
        assert!(
            guard_install_dir(&dir).is_ok(),
            "仅剩卸载器 exe 的真实安装目录应允许完成自删"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    /// sweep_dir 只删本产品散件：同目录的他人文件/目录必须原样保留。
    #[test]
    fn sweep_removes_only_lunathbox_strays() {
        let dir = std::env::temp_dir().join("lunathbox_test_data").join("sweep_test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("LunathBoxTemp")).unwrap();
        fs::create_dir_all(dir.join("lunathbox_cache")).unwrap();
        fs::write(dir.join("lunathbox_bench_1.tmp"), b"x").unwrap();
        fs::write(dir.join("keep_me.txt"), b"y").unwrap();
        fs::create_dir_all(dir.join("Lunath_APP")).unwrap();

        let mut failures = Vec::new();
        // 直接复用 cleanup_stray_cache 的内部逻辑：这里调 sweep 等价路径
        // （cleanup_stray_cache 本身扫真实 TEMP/盘根，不在测试里跑）
        for entry in fs::read_dir(&dir).unwrap().flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if !stray_matches(&name) || is_critical_dir(&path) {
                continue;
            }
            let r = if path.is_dir() { fs::remove_dir_all(&path) } else { fs::remove_file(&path) };
            if let Err(e) = r {
                failures.push(format!("{}: {e}", path.display()));
            }
        }

        assert!(failures.is_empty(), "删除失败: {failures:?}");
        assert!(!dir.join("LunathBoxTemp").exists(), "本产品目录应删");
        assert!(!dir.join("lunathbox_cache").exists(), "本产品目录应删");
        assert!(!dir.join("lunathbox_bench_1.tmp").exists(), "本产品文件应删");
        assert!(dir.join("keep_me.txt").exists(), "他人文件必须保留");
        assert!(dir.join("Lunath_APP").exists(), "非本产品名前缀必须保留");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cleanup_vbs_removes_installer_directory_and_itself() {
        let script = build_cleanup_vbs(
            Path::new(r"C:\Program Files\Lunath Box\uninstlunathbox.exe"),
            Path::new(r"C:\Program Files\Lunath Box"),
            Path::new(r"C:\Users\Alice\AppData\Local\Temp\lunathbox_cleanup.vbs"),
        );
        assert!(script.contains(
            r#"F.DeleteFile "C:\Program Files\Lunath Box\uninstlunathbox.exe", True"#
        ));
        assert!(script.contains(r#"F.DeleteFolder "C:\Program Files\Lunath Box", True"#));
        assert!(script.contains(
            r#"F.DeleteFile "C:\Users\Alice\AppData\Local\Temp\lunathbox_cleanup.vbs", True"#
        ));
    }

    #[test]
    fn marker_cleanup_removes_empty_dedicated_directory() {
        let root = std::env::temp_dir()
            .join("lunathbox_test_data")
            .join(format!("marker_cleanup_{}", std::process::id()));
        let marker = root.join("install_dir.txt");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        fs::write(&marker, b"test").unwrap();

        cleanup_marker_file(&marker);

        assert!(!marker.exists());
        assert!(!root.exists(), "标记文件删除后空的专用目录也必须一并收掉");
        let _ = fs::remove_dir(root.parent().unwrap());
    }
}
