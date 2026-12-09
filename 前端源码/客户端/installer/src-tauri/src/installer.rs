use mslnk::ShellLink;
use serde::Serialize;
use std::fs;
use std::io::{BufWriter, Read, Write};
#[cfg(target_os = "windows")]
use std::os::windows::ffi::OsStrExt;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Emitter;
use winreg::enums::*;
use winreg::RegKey;

const CREATE_NO_WINDOW: u32 = 0x08000000;

/// 标记是否为更新安装（非首次安装）
static IS_UPDATE_INSTALL: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "windows")]
extern "system" {
    fn GetDiskFreeSpaceExW(
        lpDirectoryName: *const u16,
        lpFreeBytesAvailableToCaller: *mut u64,
        lpTotalNumberOfBytes: *mut u64,
        lpTotalNumberOfFreeBytes: *mut u64,
    ) -> i32;
    fn GetLogicalDrives() -> u32;
    fn GetDriveTypeW(lpRootPathName: *const u16) -> u32;
}

#[derive(Serialize)]
pub struct DriveEntry {
    pub letter: String,
    pub free: u64,
    pub total: u64,
    /// 3=固定磁盘 2=可移动 4=网络映射
    pub kind: u32,
}

/// 枚举本机可用盘符。安装页光靠系统文件夹对话框选盘并不总好使：
/// 有的机器装了安全软件会拦下 IFileDialog，有的用户干脆不知道路径可以直接改，
/// 于是"装不到别的盘"。这里把盘符连同剩余空间直接给前端摆成按钮。
#[tauri::command]
pub fn list_drives() -> Vec<DriveEntry> {
    let mut out = Vec::new();
    #[cfg(target_os = "windows")]
    unsafe {
        let mask = GetLogicalDrives();
        for i in 0..26u32 {
            if mask & (1 << i) == 0 {
                continue;
            }
            let letter = (b'A' + i as u8) as char;
            let root = format!("{}:\\", letter);
            let wide: Vec<u16> = std::ffi::OsStr::new(&root)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let kind = GetDriveTypeW(wide.as_ptr());
            // 1=没有根目录 5=光驱 6=内存盘：这几种装不了东西，不列出来
            if !matches!(kind, 2 | 3 | 4) {
                continue;
            }
            let mut free = 0u64;
            let mut total = 0u64;
            let mut avail = 0u64;
            let ok = GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut free as *mut u64,
                &mut total as *mut u64,
                &mut avail as *mut u64,
            );
            if ok == 0 || total == 0 {
                // 没插卡的读卡器也会占一个盘符，容量为 0 的这种列出来只会误导用户
                continue;
            }
            out.push(DriveEntry {
                letter: letter.to_string(),
                free,
                total,
                kind,
            });
        }
    }
    out.sort_by(|a, b| a.letter.cmp(&b.letter));
    out
}

/// UTF-16LE + Base64 编码 PowerShell 脚本
/// 这是 Windows 上传递含非 ASCII 字符脚本的唯一可靠方式。
/// `-EncodedCommand` 参数支持 UTF-16LE Base64，完全绕过系统代码页问题。
fn encode_ps_command(script: &str) -> String {
    let utf16: Vec<u8> = script
        .encode_utf16()
        .flat_map(|c| c.to_le_bytes())
        .collect();
    base64_encode(&utf16)
}

fn base64_encode(data: &[u8]) -> String {
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b = [
            chunk[0] as u32,
            *chunk.get(1).unwrap_or(&0) as u32,
            *chunk.get(2).unwrap_or(&0) as u32,
        ];
        let n = (b[0] << 16) | (b[1] << 8) | b[2];
        out.push(CHARS[((n >> 18) & 0x3F) as usize] as char);
        out.push(CHARS[((n >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 {
            CHARS[((n >> 6) & 0x3F) as usize]
        } else {
            b'='
        } as char);
        out.push(if chunk.len() > 2 {
            CHARS[(n & 0x3F) as usize]
        } else {
            b'='
        } as char);
    }
    out
}

/// 通过 Base64 编码执行 PowerShell 脚本，避免系统代码页导致的乱码。
/// 脚本以 UTF-8 传入，内部自动转为 UTF-16LE Base64。
/// stdout 通过 `[Console]::OutputEncoding` 强制为 UTF-8 返回。
fn run_powershell(script: &str) -> Result<String, String> {
    let full_script = format!(
        "[Console]::OutputEncoding = [Text.Encoding]::UTF8; {}",
        script
    );
    let encoded = encode_ps_command(&full_script);

    let output = Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &encoded])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("无法执行 PowerShell: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("PowerShell 执行失败: {}", stderr));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

#[derive(Serialize)]
pub struct FileEntry {
    relative_path: String,
    size: u64,
}

/// Embedded payload ZIP (created by build.ps1 staging step)
const PAYLOAD_ZIP: &[u8] = include_bytes!("../payload.zip");

/// 从注册表读取已安装 LunathBox 的路径（用于更新场景）
fn get_existing_install_path() -> Option<String> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let uninstall_key_path = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\LunathBox";

    // 检查 64 位注册表视图
    if let Ok(key) = hklm.open_subkey_with_flags(uninstall_key_path, KEY_READ) {
        if let Ok(install_location) = key.get_value::<String, _>("InstallLocation") {
            let path = Path::new(&install_location);
            if path.exists() && path.join("lunathbox.exe").exists() {
                return Some(install_location);
            }
        }
    }

    // 检查 32 位注册表视图 (WOW6432Node)，兼容旧版安装
    let wow64_path = r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\LunathBox";
    if let Ok(key) = hklm.open_subkey_with_flags(wow64_path, KEY_READ) {
        if let Ok(install_location) = key.get_value::<String, _>("InstallLocation") {
            let path = Path::new(&install_location);
            if path.exists() && path.join("lunathbox.exe").exists() {
                return Some(install_location);
            }
        }
    }

    None
}

/// 检测电脑上是否已安装 LunathBox（注册表存在且 lunathbox.exe 有效）
#[tauri::command]
pub fn is_existing_install() -> bool {
    get_existing_install_path().is_some()
}

#[tauri::command]
pub fn get_default_install_path() -> String {
    // 更新场景：优先使用注册表中已记录的安装目录
    if let Some(existing_path) = get_existing_install_path() {
        IS_UPDATE_INSTALL.store(true, Ordering::SeqCst);
        return existing_path;
    }
    // 全新安装：默认 Program Files\LunathBox
    let program_files =
        std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".to_string());
    Path::new(&program_files)
        .join("LunathBox")
        .display()
        .to_string()
}

/// 安装完成后调度安装程序自删除（仅更新场景）
/// 创建后台 PowerShell 脚本，完全无窗口，等待安装程序退出后删除其自身文件。
#[tauri::command]
pub fn schedule_installer_cleanup() -> Result<(), String> {
    // 首次安装不删除安装程序
    if !IS_UPDATE_INSTALL.load(Ordering::SeqCst) {
        return Ok(());
    }

    let exe_path = std::env::current_exe().map_err(|e| format!("无法获取安装程序路径: {}", e))?;

    let temp_dir = safe_temp_dir();
    let _ = std::fs::create_dir_all(&temp_dir);
    let script_path = temp_dir.join("nxb_cleanup.ps1");
    let exe_str = exe_path.display().to_string();

    // PowerShell 脚本：循环等待安装程序退出，删除安装程序，最后自删除
    // 使用单引号包裹路径以处理空格/特殊字符
    let ps_script = format!(
        "$exe = '{}'\r\n\
         while (Test-Path -LiteralPath $exe) {{\r\n\
             try {{\r\n\
                 Remove-Item -Force -LiteralPath $exe -ErrorAction Stop\r\n\
             }} catch {{\r\n\
                 Start-Sleep -Seconds 2\r\n\
             }}\r\n\
         }}\r\n\
         Remove-Item -Force -LiteralPath $MyInvocation.MyCommand.Path -ErrorAction SilentlyContinue\r\n",
        exe_str.replace('\'', "''") // 转义 PowerShell 单引号
    );

    fs::write(&script_path, ps_script).map_err(|e| format!("无法创建清理脚本: {}", e))?;

    // 完全隐藏启动：PowerShell + WindowStyle Hidden + NoProfile + Bypass 执行策略
    Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            script_path.to_str().unwrap(),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("无法启动清理脚本: {}", e))?;

    Ok(())
}

#[tauri::command]
pub fn check_disk_space(path: String) -> Result<u64, String> {
    let path = Path::new(&path);
    let available = fs2_available_space(path).map_err(|e| format!("无法检查磁盘空间: {}", e))?;
    Ok(available)
}

#[tauri::command]
pub fn get_app_version() -> String {
    env!("NEXBOX_APP_VERSION").to_string()
}

#[tauri::command]
pub fn get_resource_files() -> Result<Vec<FileEntry>, String> {
    let cursor = std::io::Cursor::new(PAYLOAD_ZIP);
    let mut archive = zip::ZipArchive::new(cursor).map_err(|e| format!("无法读取安装包: {}", e))?;

    let mut files = Vec::new();
    for i in 0..archive.len() {
        let file = archive
            .by_index(i)
            .map_err(|e| format!("读取文件失败: {}", e))?;
        if !file.name().ends_with('/') {
            files.push(FileEntry {
                relative_path: file.name().to_string(),
                size: file.size(),
            });
        }
    }
    Ok(files)
}

/// 强制结束正在运行的 LunathBox 本体（lunathbox.exe）及其子进程。
/// 若本体正在运行，其 exe/dll 文件被占用会导致解压失败、安装卡住，
/// 因此安装开始前先强制结束本体，并等待其完全退出、文件句柄释放。
fn kill_running_app() {
    // taskkill /T 会连带结束本体的子进程树（如 LunathBoxMonitor.exe）
    let _ = Command::new("taskkill")
        .args(["/F", "/T", "/IM", "lunathbox.exe"])
        .creation_flags(CREATE_NO_WINDOW)
        .status();

    // 兜底清理可能残留的监控子进程，避免其独占文件
    let _ = Command::new("taskkill")
        .args(["/F", "/IM", "LunathBoxMonitor.exe"])
        .creation_flags(CREATE_NO_WINDOW)
        .status();

    // 老版本（NexBox 时代）的监控桥接还可能在跑，它会占住同名文件导致清理不掉
    let _ = Command::new("taskkill")
        .args(["/F", "/IM", "NexBoxMonitor.exe"])
        .creation_flags(CREATE_NO_WINDOW)
        .status();

    // 等待进程完全退出、文件句柄释放
    std::thread::sleep(std::time::Duration::from_millis(500));
}

#[tauri::command]
pub async fn install_silent(
    target_dir: String,
    create_desktop_shortcut: Option<bool>,
    delete_installer: Option<bool>,
) -> Result<(), String> {
    install_core(
        None,
        &target_dir,
        create_desktop_shortcut.unwrap_or(true),
        delete_installer.unwrap_or(false),
    )
    .await
}

#[tauri::command]
pub async fn install(
    app: tauri::AppHandle,
    target_dir: String,
    create_desktop_shortcut: Option<bool>,
    delete_installer: Option<bool>,
) -> Result<(), String> {
    install_core(
        Some(&app),
        &target_dir,
        create_desktop_shortcut.unwrap_or(true),
        delete_installer.unwrap_or(false),
    )
    .await
}

async fn install_core(
    app: Option<&tauri::AppHandle>,
    target_dir: &str,
    create_desktop_shortcut: bool,
    delete_installer: bool,
) -> Result<(), String> {
    let target = PathBuf::from(target_dir);

    // 若本体正在运行则强制结束，避免文件被占用导致安装失败/卡住
    kill_running_app();

    // Cleanup old Inno Setup artifacts before installing
    cleanup_old_innosetup(&target);
    // 覆盖解压不会删掉改名遗留的旧文件，先清一遍
    cleanup_legacy_files(&target);
    // 清掉历史上被误打成 per-user NSIS 包的游离副本（%LOCALAPPDATA%\Lunath Box 等）。
    // 不清的话"设置 → 应用"里会并排躺着两条 Lunath Box，卸载也只卸掉其中一份。
    cleanup_legacy_duplicate_installs(&target);

    // Create target directory
    fs::create_dir_all(&target).map_err(|e| format!("无法创建目标目录: {}", e))?;

    // Extract payload ZIP to target directory
    extract_payload(app, &target)?;

    // 14：随包分发浏览器扩展并写入外部安装注册表（装完即可在浏览器直接启用）

    // Register uninstaller first (before shortcuts, so registry is always written)
    register_uninstall(&target_dir, env!("NEXBOX_APP_VERSION"))
        .map_err(|e| format!("无法注册卸载信息: {}", e))?;

    // v13.2.1：先记下旧快捷方式原本在哪些位置，再删掉重建。
    // 这样覆盖安装时「原来桌面有就还放桌面、原来只在开始菜单就还留开始菜单」，
    // 不会因为这次没勾选就把用户原有的桌面图标弄丢（默认沿用旧位置，而不是一律丢到桌面）。
    let previous_locations = existing_shortcut_locations("Lunath Box");
    let had_desktop = previous_locations
        .iter()
        .any(|loc| *loc == "Desktop" || *loc == "CommonDesktop");

    // Remove any existing shortcuts to avoid duplicates from old version
    delete_existing_shortcuts("Lunath Box");

    // Create Start Menu shortcut (non-fatal — installation succeeds regardless)
    let exe_path = target.join("lunathbox.exe");
    if let Err(e) = create_lnk_shortcut("Lunath Box", &exe_path, "StartMenu") {
        eprintln!("创建开始菜单快捷方式失败 (非致命): {}", e);
    }

    // 桌面快捷方式：这次勾选了就建；没勾但旧版本桌面本来就有，也照旧位置补回来。
    if create_desktop_shortcut || had_desktop {
        if let Err(e) = create_lnk_shortcut("Lunath Box", &exe_path, "Desktop") {
            eprintln!("创建桌面快捷方式失败 (非致命): {}", e);
        }
    }

    // 安装成功后按用户勾选删掉安装包本体（延迟执行，安装器自己正占用这个 exe）
    if delete_installer {
        schedule_installer_self_delete();
    }

    Ok(())
}

/// 探测旧快捷方式存在于哪些位置（必须在 delete_existing_shortcuts 之前调用）
fn existing_shortcut_locations(name: &str) -> Vec<&'static str> {
    let mut out = Vec::new();
    for folder in ["Desktop", "CommonDesktop", "StartMenu", "UserPrograms"] {
        if let Some(dir) = get_special_folder_path(folder) {
            if Path::new(&dir).join(format!("{}.lnk", name)).exists() {
                out.push(folder);
            }
        }
    }
    out
}

/// 安装完成后删除安装包自身。
///
/// 安装器 exe 此时正在运行，直接删会被系统拒绝，所以交给 cmd 延迟 2 秒后删：
/// 那一刻安装器已经退出，句柄随之释放。删除失败不影响安装结果，只写日志。
fn schedule_installer_self_delete() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let script = format!(
        "timeout /t 2 /nobreak >nul & del /f /q \"{}\"",
        exe.display()
    );
    let mut cmd = std::process::Command::new("cmd");
    cmd.args(["/C", &script]);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    if let Err(e) = cmd.spawn() {
        eprintln!("安排删除安装包失败 (非致命): {}", e);
    }
}

#[tauri::command]
pub fn cancel_install(target_dir: String) -> Result<(), String> {
    let path = Path::new(&target_dir);
    if path.exists() {
        fs::remove_dir_all(path).map_err(|e| format!("无法清理安装目录: {}", e))?;
    }
    Ok(())
}

/// 安装完成页的显眼教程入口：只打开随 payload 落地的本地图文页，
/// 不启动浏览器内部页、不安装扩展、不读写浏览器注册表。
#[tauri::command]
pub fn open_extension_guide(target_dir: String) -> Result<(), String> {
    let guide = Path::new(&target_dir)
        .join("浏览器扩展安装教程")
        .join("图文教程.html");
    if !guide.is_file() {
        return Err(format!("安装包缺少浏览器扩展教程: {}", guide.display()));
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer.exe")
            .arg(&guide)
            .spawn()
            .map_err(|e| format!("无法打开浏览器扩展教程: {}", e))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = guide;
        Err("仅支持 Windows".into())
    }
}

#[tauri::command]
pub fn launch_installed_app(target_dir: String) -> Result<(), String> {
    let exe_path = Path::new(&target_dir).join("lunathbox.exe");
    if !exe_path.exists() {
        return Err("未找到 lunathbox.exe".to_string());
    }

    Command::new(&exe_path)
        .spawn()
        .map_err(|e| format!("无法启动应用: {}", e))?;

    Ok(())
}

// === Payload extraction ===

fn extract_payload(app: Option<&tauri::AppHandle>, target_dir: &Path) -> Result<(), String> {
    let cursor = std::io::Cursor::new(PAYLOAD_ZIP);
    let mut archive = zip::ZipArchive::new(cursor).map_err(|e| format!("无法读取安装包: {}", e))?;

    let total = archive.len();
    for i in 0..total {
        let mut file = archive
            .by_index(i)
            .map_err(|e| format!("读取文件失败: {}", e))?;

        let name = file.name().to_string();
        let outpath = target_dir.join(&name);

        if name.ends_with('/') {
            fs::create_dir_all(&outpath)
                .map_err(|e| format!("无法创建目录 {}: {}", outpath.display(), e))?;
        } else {
            if let Some(parent) = outpath.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("无法创建目录 {}: {}", parent.display(), e))?;
            }
            let outfile = fs::File::create(&outpath)
                .map_err(|e| format!("无法创建文件 {}: {}", outpath.display(), e))?;
            let mut writer = BufWriter::with_capacity(1024 * 1024, outfile);
            let mut buffer = vec![0u8; 1024 * 1024];
            loop {
                let read = file
                    .read(&mut buffer)
                    .map_err(|e| format!("无法读取安装包条目 {}: {}", outpath.display(), e))?;
                if read == 0 {
                    break;
                }
                writer
                    .write_all(&buffer[..read])
                    .map_err(|e| format!("无法写入文件 {}: {}", outpath.display(), e))?;
            }
            writer
                .flush()
                .map_err(|e| format!("无法写入文件 {}: {}", outpath.display(), e))?;
        }

        if i % 5 == 0 || i + 1 == total {
            let pct = ((i + 1) as f64 / total as f64 * 100.0) as u32;
            if let Some(app) = app {
                let _ = app.emit("install:progress", pct);
            }
        }
    }

    Ok(())
}

// === Shortcut creation via native Windows IShellLink API ===

fn create_lnk_shortcut(name: &str, target_exe: &Path, location: &str) -> Result<(), String> {
    let folder =
        get_special_folder_path(location).ok_or_else(|| "无法获取系统目录路径".to_string())?;

    let shortcut_path = Path::new(&folder).join(format!("{}.lnk", name));
    let workdir = target_exe.parent().unwrap_or(Path::new(""));

    let mut sl = ShellLink::new(target_exe).map_err(|e| format!("创建快捷方式失败: {}", e))?;
    sl.set_working_dir(Some(workdir.to_string_lossy().to_string()));
    sl.create_lnk(&shortcut_path)
        .map_err(|e| format!("保存快捷方式失败: {}", e))?;

    Ok(())
}

/// 取系统目录路径，不启动 PowerShell。
/// Desktop 走 dirs（当前用户桌面），其余走 SHGetFolderPathW 的 CSIDL：
/// 开始菜单要同时覆盖 ProgramData（12.7.0 旧安装器写的）与用户 AppData（NSIS 包写的），
/// 桌面要同时覆盖当前用户与 Public，否则删掉旧副本后会留下指向空目录的死快捷方式。
fn get_special_folder_path(folder: &str) -> Option<String> {
    match folder {
        "Desktop" => dirs::desktop_dir().map(|p| p.to_string_lossy().to_string()),
        "CommonDesktop" => get_folder_path_csidl(0x0019), // CSIDL_COMMON_DESKTOPDIRECTORY
        "UserPrograms" => get_folder_path_csidl(0x0002),  // CSIDL_PROGRAMS
        _ => get_folder_path_csidl(0x0017),               // CSIDL_COMMON_PROGRAMS
    }
}

#[cfg(target_os = "windows")]
fn get_folder_path_csidl(csidl_code: i32) -> Option<String> {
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

    let mut buf = vec![0u16; 260]; // MAX_PATH

    unsafe {
        let result = SHGetFolderPathW(
            std::ptr::null_mut(),
            csidl_code,
            std::ptr::null_mut(),
            0,
            buf.as_mut_ptr(),
        );
        if result == 0 {
            let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            return Some(
                std::ffi::OsString::from_wide(&buf[..len])
                    .to_string_lossy()
                    .to_string(),
            );
        }
    }
    None
}

/// 升级时清掉改名遗留的旧文件。
/// payload 是覆盖解压，不会删除已经不存在的文件；老版本的传感器桥接叫
/// NexBoxMonitor.exe，留着既占空间，也会让人以为装了两套监控程序。
fn cleanup_legacy_files(target: &Path) {
    let mut stale: Vec<PathBuf> = vec![target.join("NexBoxMonitor.exe")];
    stale.extend(
        [
            "NexBoxMonitor.exe",
            "NexBoxMonitor.exe.config",
            "NexBoxMonitor.pdb",
        ]
        .iter()
        .map(|n| target.join("monitor").join(n)),
    );
    for path in stale {
        if path.is_file() {
            let _ = fs::remove_file(&path);
        }
    }
}

// === Registry operations ===

/// 递归统计目录实际字节数。注册表 EstimatedSize 的单位是 KB，
/// 之前写死 250_000（≈244MB），而整套装完只有 115MB 左右，
/// "设置 → 应用"里显示的大小一直是错的。目录读不动就返回 0，让调用方兜底。
fn dir_size_bytes(path: &Path) -> u64 {
    let mut total = 0u64;
    let entries = match fs::read_dir(path) {
        Ok(e) => e,
        Err(_) => return 0,
    };
    for entry in entries.flatten() {
        let p = entry.path();
        let meta = match fs::symlink_metadata(&p) {
            Ok(m) => m,
            Err(_) => continue,
        };
        if meta.is_dir() {
            total += dir_size_bytes(&p);
        } else {
            total += meta.len();
        }
    }
    total
}

fn register_uninstall(install_dir: &str, version: &str) -> Result<(), String> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let uninstall_path = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\LunathBox";

    let (key, _) = hklm
        .create_subkey(uninstall_path)
        .map_err(|e| format!("无法创建注册表键: {}", e))?;

    let icon_path = format!("{}\\lunathbox.exe", install_dir);
    let uninstaller_path = format!("{}\\Uninstlunathbox.exe", install_dir);
    // UninstallString 是"设置 → 应用"直接拿去执行的命令行，默认安装目录
    // C:\Program Files\LunathBox 本身就带空格，不加引号会被截成 C:\Program 导致卸载失败。
    let uninstall_cmd = format!("\"{}\"", uninstaller_path);

    key.set_value("DisplayName", &"Lunath Box")
        .map_err(|e| format!("写入注册表失败: {}", e))?;
    key.set_value("DisplayVersion", &version)
        .map_err(|e| format!("写入注册表失败: {}", e))?;
    key.set_value("DisplayIcon", &icon_path)
        .map_err(|e| format!("写入注册表失败: {}", e))?;
    key.set_value("Publisher", &"Lunath")
        .map_err(|e| format!("写入注册表失败: {}", e))?;
    key.set_value("InstallLocation", &install_dir)
        .map_err(|e| format!("写入注册表失败: {}", e))?;
    key.set_value("UninstallString", &uninstall_cmd)
        .map_err(|e| format!("写入注册表失败: {}", e))?;
    key.set_value("NoModify", &1u32)
        .map_err(|e| format!("写入注册表失败: {}", e))?;
    key.set_value("NoRepair", &1u32)
        .map_err(|e| format!("写入注册表失败: {}", e))?;
    // 统计失败（返回 0）时退回原来的保守值，别让"设置 → 应用"里显示 0 KB。
    let size_kb = (dir_size_bytes(Path::new(install_dir)) / 1024) as u32;
    key.set_value(
        "EstimatedSize",
        &if size_kb > 0 { size_kb } else { 250_000u32 },
    )
    .map_err(|e| format!("写入注册表失败: {}", e))?;
    // 官网入口统一走 lunath.top（加密连接）。
    // 这里与全仓其余 31 处保持一致，避免"应用和功能"里点链接 404。
    key.set_value("URLInfoAbout", &"https://lunath.top:8445/")
        .map_err(|e| format!("写入注册表失败: {}", e))?;
    // 「设置 → 应用」里那行可点的链接读的是 HelpLink，控制面板那侧读的是 URLInfoAbout，
    // 两个都写才不会出现"只有控制面板有链接、设置页空白"。
    key.set_value("HelpLink", &"https://lunath.top:8445/")
        .map_err(|e| format!("写入注册表失败: {}", e))?;

    Ok(())
}

// === Disk space check ===

/// Remove old Inno Setup uninstaller files (unins000.exe / unins000.dat)
/// and clean up leftover Inno Setup registry entries from the old installer
fn cleanup_old_innosetup(target: &Path) {
    // 1. Delete old Inno uninstaller files
    for name in &["unins000.exe", "unins000.dat"] {
        let path = target.join(name);
        if path.exists() {
            let _ = fs::remove_file(&path);
        }
    }

    // 2. Delete old Inno Setup registry entries
    cleanup_old_innosetup_registry();
}

/// Scan and remove old Inno Setup uninstall registry entries.
/// Inno Setup convention: {AppId}_is1 under HKLM\...\Uninstall
/// These leftover entries cause "ghost" entries in Apps & Features.
fn cleanup_old_innosetup_registry() {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);

    // Check both 64-bit and 32-bit (WOW6432Node) registry views
    let hive_paths = [
        r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
        r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
    ];

    for hive in &hive_paths {
        if let Ok(uninstall_key) = hklm.open_subkey_with_flags(hive, KEY_ALL_ACCESS) {
            // Collect INNO _is1 keys whose DisplayName matches LunathBox
            let to_delete: Vec<String> = uninstall_key
                .enum_keys()
                .filter_map(|k| k.ok())
                .filter(|k| k.ends_with("_is1"))
                .filter(|key_name| {
                    if let Ok(subkey) = uninstall_key.open_subkey_with_flags(key_name, KEY_READ) {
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

/// 删除已存在的快捷方式，避免重装后出现两条。
/// 四个位置都要清：当前用户桌面、Public 桌面、ProgramData 开始菜单（12.7.0 旧安装器写这里）、
/// 用户 AppData 开始菜单（Tauri NSIS 包写这里）。漏掉任何一处都会留下指向旧安装的死快捷方式，
/// 用户双击后打开的还是老版本。
fn delete_existing_shortcuts(name: &str) {
    for folder in ["Desktop", "CommonDesktop", "StartMenu", "UserPrograms"] {
        if let Some(dir) = get_special_folder_path(folder) {
            let path = Path::new(&dir).join(format!("{}.lnk", name));
            if path.exists() {
                let _ = fs::remove_file(&path);
            }
        }
    }
}

// === 旧副本清理（per-user NSIS 误交付遗留） ===

/// 路径归一化：去引号/空白/尾部分隔符并转小写，仅用于比较。
fn normalize_dir(p: &str) -> String {
    p.trim()
        .trim_matches('"')
        .trim()
        .trim_end_matches(|c| c == '\\' || c == '/')
        .to_lowercase()
}

/// 收集已知的"同一个产品、但不是本次安装目标"的历史安装目录。
/// 主程序曾被误用 "tauri build --bundles nsis" 打成 per-user 包，
/// 默认装到 %LOCALAPPDATA%\{productName}，于是机器上会同时存在两套。
fn legacy_duplicate_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    for var in ["LOCALAPPDATA", "APPDATA"] {
        if let Ok(base) = std::env::var(var) {
            if base.trim().is_empty() {
                continue;
            }
            out.push(Path::new(&base).join("Lunath Box"));
            out.push(Path::new(&base).join("Programs").join("Lunath Box"));
        }
    }
    for var in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Ok(base) = std::env::var(var) {
            if base.trim().is_empty() {
                continue;
            }
            out.push(Path::new(&base).join("Lunath Box"));
        }
    }
    out
}

/// 删除旧副本在 HKCU 下写的卸载项。Tauri NSIS per-user 装的是 HKCU 视图，
/// 与正式安装的 HKLM\...\Uninstall\LunathBox 不是同一处，不删就会在
/// "设置 → 应用"里并排显示两条。只删 InstallLocation/UninstallString
/// 确实指向该目录、且 DisplayName 含 lunath 的项，避免误删别的软件。
fn remove_peruser_uninstall_entries(install_dir: &Path) {
    let dir_norm = normalize_dir(&install_dir.to_string_lossy());
    if dir_norm.is_empty() {
        return;
    }
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let uninstall_path = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall";
    let key = match hkcu.open_subkey_with_flags(uninstall_path, KEY_ALL_ACCESS) {
        Ok(k) => k,
        Err(_) => return,
    };

    let to_delete: Vec<String> = key
        .enum_keys()
        .filter_map(|k| k.ok())
        .filter(|name| {
            let sub = match key.open_subkey_with_flags(name, KEY_READ) {
                Ok(s) => s,
                Err(_) => return false,
            };
            let display = sub
                .get_value::<String, _>("DisplayName")
                .unwrap_or_default()
                .to_lowercase();
            if !display.contains("lunath") {
                return false;
            }
            let loc = sub
                .get_value::<String, _>("InstallLocation")
                .unwrap_or_default();
            let uninstall = sub
                .get_value::<String, _>("UninstallString")
                .unwrap_or_default()
                .to_lowercase();
            let loc_norm = normalize_dir(&loc);
            (!loc_norm.is_empty() && loc_norm == dir_norm) || uninstall.contains(&dir_norm)
        })
        .collect();

    for name in &to_delete {
        let _ = key.delete_subkey_all(name);
    }
}

/// 安装前清掉游离副本：目录 + HKCU 卸载项。快捷方式随后由 delete_existing_shortcuts 统一重建。
/// 安全护栏：只处理"目录里确实有 lunathbox.exe"且不是本次安装目标的目录，
/// 绝不碰同名的用户数据目录（%LOCALAPPDATA%\LunathBox 里是 WebView2/设置数据）。
fn cleanup_legacy_duplicate_installs(target: &Path) {
    let target_norm = normalize_dir(&target.to_string_lossy());
    for dir in legacy_duplicate_candidates() {
        let dir_norm = normalize_dir(&dir.to_string_lossy());
        if dir_norm.is_empty() || dir_norm == target_norm {
            continue;
        }
        // 先撤注册表项：即使目录已被用户手删，HKCU 里那条"幽灵"条目也要撤掉，
        // 否则"设置 → 应用"里会一直挂着第二个 Lunath Box。
        remove_peruser_uninstall_entries(&dir);
        // 目录本身只在"里面确有本体"时才删，避免误删同名数据目录。
        if !dir.is_dir() || !dir.join("lunathbox.exe").is_file() {
            continue;
        }
        match fs::remove_dir_all(&dir) {
            Ok(()) => { /* 清掉了一份旧副本 */ }
            Err(e) => eprintln!("清理旧副本目录失败(非致命) {}: {}", dir.display(), e),
        }
    }
}

fn fs2_available_space(path: &Path) -> Result<u64, std::io::Error> {
    let path_str = path.display().to_string();
    // 提取盘符（从路径开头取第一个字符 + ':'）
    let drive_letter = path_str
        .chars()
        .next()
        .filter(|c| c.is_ascii_alphabetic())
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "无效的路径"))?;

    // 方案1: Win32 API GetDiskFreeSpaceExW —— 不依赖 PowerShell，不受安全软件/执行策略影响
    #[cfg(target_os = "windows")]
    {
        let root_path = format!("{}:\\", drive_letter);
        let wide_path: Vec<u16> = std::ffi::OsStr::new(&root_path)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        let mut free_bytes: u64 = 0;
        let mut total_bytes: u64 = 0;
        let mut total_free_bytes: u64 = 0;

        unsafe {
            let result = GetDiskFreeSpaceExW(
                wide_path.as_ptr(),
                &mut free_bytes as *mut u64,
                &mut total_bytes as *mut u64,
                &mut total_free_bytes as *mut u64,
            );
            if result != 0 {
                return Ok(free_bytes);
            }
            // API 调用失败，记录错误信息供排查
            let api_error = std::io::Error::last_os_error();
            eprintln!(
                "GetDiskFreeSpaceExW({}) 失败: {}，回退到 PowerShell",
                root_path, api_error
            );
        }
    }

    // 方案2: PowerShell Get-CimInstance Win32_LogicalDisk（降级方案）
    let ps_cmd = format!(
        "(Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='{}:'\").FreeSpace",
        drive_letter
    );
    match run_powershell(&ps_cmd) {
        Ok(stdout) => {
            // 清理可能的 BOM 字符（U+FEFF）
            let cleaned = stdout.trim().trim_start_matches('\u{feff}');
            if let Ok(bytes) = cleaned.parse::<u64>() {
                return Ok(bytes);
            }
            Err(std::io::Error::new(
                std::io::ErrorKind::Other,
                format!(
                    "无法解析磁盘空间数值 (盘符 {}:): '{}'",
                    drive_letter,
                    stdout.trim()
                ),
            ))
        }
        Err(e) => Err(std::io::Error::new(
            std::io::ErrorKind::Other,
            format!("无法获取磁盘空间 (盘符 {}:): {}", drive_letter, e),
        )),
    }
}

/// 路径是否是盘根（`C:\`、`D:/` 这类两字符盘根）。
fn is_drive_root(p: &std::path::Path) -> bool {
    let s = p.to_string_lossy();
    let s = s.trim_end_matches(['\\', '/']);
    let mut chars = s.chars();
    matches!(
        (chars.next(), chars.next(), chars.next()),
        (Some(drive), Some(':'), None) if drive.is_ascii_alphabetic()
    )
}

/// 安全临时目录：系统 TEMP 可用且非盘根就用它；否则兜到
/// `%LOCALAPPDATA%\LunathBox	emp`（TEMP 未设置时 std::env::temp_dir() 会回落
/// 盘根，不能把自删脚本这类散件建到盘根去）。
fn safe_temp_dir() -> std::path::PathBuf {
    let raw = std::env::temp_dir();
    if is_drive_root(&raw) {
        std::path::PathBuf::from(std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".into()))
            .join("LunathBox")
            .join("temp")
    } else {
        raw
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drive_root_detection() {
        assert!(is_drive_root(std::path::Path::new("C:\\")));
        assert!(is_drive_root(std::path::Path::new("D:/")));
        assert!(!is_drive_root(std::path::Path::new(r"C:\Temp")));
        assert!(!is_drive_root(std::path::Path::new(r"C:\Users\x\Temp")));
    }

    #[test]
    fn safe_temp_never_drive_root() {
        let t = safe_temp_dir();
        assert!(!is_drive_root(&t), "safe_temp_dir 不应返回盘根: {:?}", t);
    }
}
