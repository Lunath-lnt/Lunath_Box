use mslnk::ShellLink;
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
#[cfg(target_os = "windows")]
use std::os::windows::ffi::OsStrExt;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::Ordering;
use tauri::Emitter;
use winreg::enums::*;
use winreg::RegKey;

const CREATE_NO_WINDOW: u32 = 0x08000000;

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

/// 安装器单实例保护：Win32 命名互斥量。用户连点两次安装器时，第二个实例直接退出，
/// 免得两个安装窗口并行写同一个安装目录。不引入任何新 crate：
/// CreateMutexW/GetLastError/CloseHandle 全在 kernel32，与本文件既有裸 extern 同一手法。
/// 返回 true = 本进程是第一个实例；false = 已有实例在运行。
#[cfg(target_os = "windows")]
pub fn acquire_single_instance_lock() -> bool {
    extern "system" {
        fn CreateMutexW(mutex_attributes: isize, initial_owner: i32, name: *const u16) -> isize;
        fn GetLastError() -> u32;
        fn CloseHandle(handle: isize) -> i32;
    }
    const ERROR_ALREADY_EXISTS: u32 = 183;

    // Local 前缀 = 每登录会话一个：防的是同一用户重复打开，不拦其他会话/用户
    let name: Vec<u16> = std::ffi::OsStr::new("Local\\LunathBoxInstallerSingleInstance")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    let handle = unsafe { CreateMutexW(0, 0, name.as_ptr()) };
    if handle == 0 {
        // 创建失败不拦启动：单实例是防呆，不能因为它把安装器锁死
        eprintln!("[installer] 创建单实例互斥量失败，跳过单实例保护");
        return true;
    }
    let already = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    if already {
        let _ = unsafe { CloseHandle(handle) };
    } else {
        // 句柄故意不关：进程存活期间一直持有，第二个实例才会撞上 ERROR_ALREADY_EXISTS；
        // 进程退出时系统自动回收，不存在锁文件那样的残留需要清
        SINGLE_INSTANCE_MUTEX.store(handle, Ordering::SeqCst);
    }
    !already
}

/// 单实例互斥量句柄（进程存活期间持有，不关闭）
#[cfg(target_os = "windows")]
static SINGLE_INSTANCE_MUTEX: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);

#[cfg(not(target_os = "windows"))]
pub fn acquire_single_instance_lock() -> bool {
    true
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
/// 断网的网络映射盘上 GetDiskFreeSpaceExW 会阻塞到系统超时（数秒到数十秒），
/// 同步命令会把整个 UI 卡死。所以整段枚举挪到后台线程执行（与 check_disk_space 同一模式），
/// 盘符枚举逻辑一字未改，返回结构与前端 bridge（src/lib/bridge.ts listDrives）保持一致。
#[tauri::command]
pub async fn list_drives() -> Result<Vec<DriveEntry>, String> {
    tauri::async_runtime::spawn_blocking(list_drives_blocking)
        .await
        .map_err(|e| format!("盘符枚举任务调度失败: {}", e))?
}

/// list_drives 的同步实现（在 spawn_blocking 线程池里跑，不占主线程）。
fn list_drives_blocking() -> Result<Vec<DriveEntry>, String> {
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
    Ok(out)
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

/// 构建后追加在 exe 尾部的载荷窗口尾标记。
const PAYLOAD_FOOTER_MAGIC: &[u8; 8] = b"LBOXPAY1";
const PAYLOAD_FOOTER_LEN: u64 = 16;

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

/// 写出清理脚本并启动它：等安装程序退出后删除安装程序，最后删脚本自己。
/// 仅由安装成功且勾选「安装后删除安装包」时的 schedule_installer_self_delete 调用。
fn start_installer_cleanup_script() -> Result<(), String> {
    let exe_path = std::env::current_exe().map_err(|e| format!("无法获取安装程序路径: {}", e))?;

    let temp_dir = safe_temp_dir();
    let _ = std::fs::create_dir_all(&temp_dir);
    let script_path = temp_dir.join("nxb_cleanup.ps1");
    let exe_str = exe_path.display().to_string();

    // PowerShell 脚本：循环等待安装程序退出，删除安装程序，最后自删除
    // 使用单引号包裹路径以处理空格/特殊字符
    // 开头的 \u{feff} 是 UTF-8 BOM：Windows PowerShell 5.1 把不带 BOM 的脚本按系统代码页读
    // （简体中文系统是 GBK），安装包路径含中文时会被读乱，Test-Path 永远为 false，等于没删。
    let ps_script = format!(
        "\u{feff}$exe = '{}'\r\n\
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
    spawn_detached(Command::new("powershell.exe").args([
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        script_path.to_str().unwrap(),
    ]))
    .map_err(|e| format!("无法启动清理脚本: {}", e))?;

    Ok(())
}

/// 起一个「用完即走」的子进程：标准输入输出全部接到空设备。
///
/// 不接空设备时 Rust 起子进程不限定句柄清单，安装程序手里所有可继承的句柄
/// （包括 WebView2 初始化留下的）都会原样漏给 PowerShell / explorer / 被启动的本体，
/// 它们在安装程序退出后还替它攥着这些句柄。接上之后只有这三个空句柄会被继承。
fn spawn_detached(cmd: &mut Command) -> std::io::Result<std::process::Child> {
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
}

#[tauri::command]
pub async fn check_disk_space(path: String) -> Result<u64, String> {
    // 选目录页每次改路径都会调：断连的网络盘上 GetDiskFreeSpaceExW 会卡住，
    // 回退方案还要起 PowerShell（动辄一两秒），都不能占主线程
    tauri::async_runtime::spawn_blocking(move || {
        fs2_available_space(Path::new(&path))
            .map_err(|e| format!("无法检查磁盘空间: {}", e))
    })
    .await
    .map_err(|e| format!("磁盘空间检查任务调度失败: {}", e))?
}

#[tauri::command]
pub fn get_app_version() -> String {
    env!("NEXBOX_APP_VERSION").to_string()
}

#[tauri::command]
pub fn get_resource_files() -> Result<Vec<FileEntry>, String> {
    let reader = open_appended_payload()?;
    let mut archive = zip::ZipArchive::new(reader).map_err(|e| format!("无法读取安装包: {}", e))?;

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

#[cfg(feature = "silent-install")]
#[tauri::command]
pub async fn install_silent(
    target_dir: String,
    create_desktop_shortcut: Option<bool>,
    delete_installer: Option<bool>,
) -> Result<(), String> {
    // 阻塞安装逻辑放进 spawn_blocking 线程池，不要占住异步运行时 worker（见 install_core_blocking 注释）
    tauri::async_runtime::spawn_blocking(move || {
        install_core_blocking(
            None,
            &target_dir,
            create_desktop_shortcut.unwrap_or(true),
            delete_installer.unwrap_or(false),
        )
    })
    .await
    .map_err(|e| format!("安装任务调度失败: {}", e))?
}

#[tauri::command]
pub async fn install(
    app: tauri::AppHandle,
    target_dir: String,
    create_desktop_shortcut: Option<bool>,
    delete_installer: Option<bool>,
) -> Result<(), String> {
    // AppHandle 是 Clone + Send，移动进阻塞闭包后仍可从中向前端 emit 进度事件
    let app_h = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        install_core_blocking(
            Some(&app_h),
            &target_dir,
            create_desktop_shortcut.unwrap_or(true),
            delete_installer.unwrap_or(false),
        )
    })
    .await
    .map_err(|e| format!("安装任务调度失败: {}", e))?
}

/// 安装主流程（同步实现）。
///
/// 为什么不走 async fn 里直接写：这段全是阻塞操作——三次 taskkill 子进程同步等待、
/// 500ms 等待句柄释放、目录快照/清理、177MB / 381 条目逐条解压、注册表读写、快捷方式落盘。
/// 若放在 async 任务里直接执行，会一直占住 Tauri 异步运行时的一个 worker 线程，
/// 期间其它异步命令与事件派发被拖住，窗口表现为“未响应”。因此这里保持纯同步，
/// 由上面的 `install`（以及启用 silent-install feature 时的 `install_silent`）
/// 用 `spawn_blocking` 包到独立线程池执行。
fn install_core_blocking(
    app: Option<&tauri::AppHandle>,
    target_dir: &str,
    create_desktop_shortcut: bool,
    delete_installer: bool,
) -> Result<(), String> {
    validate_install_target(target_dir)?;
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

    // 安装前快照已有条目：失败回滚时只删本次新增；目录里没有可运行本体视为全新安装
    let fresh = !target.exists() || !target.join("lunathbox.exe").exists();
    let snapshot = snapshot_entries(&target);

    // 解压开始前先推一个 0%，让前端准备阶段立刻拿到一条真实事件，而不是只靠缓动兜底
    if let Some(app) = app {
        let _ = app.emit("install:progress", 0u32);
    }

    let install_result: Result<(), String> = {
        // Create target directory
        fs::create_dir_all(&target).map_err(|e| format!("无法创建目标目录: {}", e))?;

        // Extract payload ZIP to target directory
        extract_payload(app, &target)?;

        // 14：随包分发浏览器扩展并写入外部安装注册表（装完即可在浏览器直接启用）

        // Register uninstaller first (before shortcuts, so registry is always written)
        register_uninstall(&target_dir, env!("NEXBOX_APP_VERSION"))
            .map_err(|e| format!("无法注册卸载信息: {}", e))?;
        Ok(())
    };

    if let Err(ref err) = install_result {
        // 解压/登记卸载信息失败：按快照回滚，避免半成品目录残留
        rollback_partial_install(&target, &snapshot, fresh);
        if fresh {
            remove_uninstall_entry();
        }
        return Err(err.clone());
    }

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
    schedule_installer_self_delete_if_requested(delete_installer, schedule_installer_self_delete);

    Ok(())
}

/// 安装目录合法性/安全性前置校验：非空、无非法字符、非盘根、非系统受保护目录、不是已有文件、上级目录存在。
fn validate_install_target(target_dir: &str) -> Result<(), String> {
    let raw = target_dir.trim();
    if raw.trim_matches('"').trim().is_empty() {
        return Err("安装目录不能为空".to_string());
    }
    let p = Path::new(raw);
    // 非法字符：冒号只允许出现在盘符之后，先剔除盘符再判
    let body = if raw.len() >= 2 && raw.as_bytes()[0].is_ascii_alphabetic() && raw.as_bytes()[1] == b':' {
        &raw[2..]
    } else {
        raw
    };
    if body.chars().any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*')) {
        return Err("安装目录包含非法字符（< > : \" | ? *）".to_string());
    }
    if is_drive_root(p) {
        return Err("不能安装到磁盘根目录".to_string());
    }
    if p.exists() && !p.is_dir() {
        return Err("该路径已被一个文件占用，不是目录".to_string());
    }
    let lower = normalize_dir(raw);
    let tail = lower.chars().skip_while(|c| *c != ':').skip(1).collect::<String>();
    const PROTECTED_TAILS: [&str; 7] = [
        "\\windows",
        "\\windows\\system32",
        "\\program files",
        "\\program files (x86)",
        "\\programdata",
        "\\users",
        "\\program files\\windowsapps",
    ];
    if PROTECTED_TAILS.contains(&tail.as_str()) {
        return Err("目标目录是系统受保护目录，请选择其它目录".to_string());
    }
    if p.is_dir() && !p.join("lunathbox.exe").is_file() {
        let mut entries = fs::read_dir(p)
            .map_err(|e| format!("无法检查安装目录是否为空: {}", e))?;
        if entries.next().is_some() {
            return Err(
                "目标目录已存在且非空，但未检测到 lunathbox.exe；为防止覆盖非 LunathBox 文件，已拒绝安装。请选择空目录或新的目录，或确认这是现有 LunathBox 安装目录。"
                    .to_string(),
            );
        }
    }
    if let Some(parent) = p.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            return Err("上级目录不存在，请检查路径后重试".to_string());
        }
    }
    Ok(())
}

/// 安装前快照目标目录内已有的相对条目（文件/目录，递归），失败回滚时只删本次新增。
fn snapshot_entries(target: &Path) -> HashSet<String> {
    let mut out = HashSet::new();
    collect_snapshot(target, target, &mut out);
    out
}

fn collect_snapshot(root: &Path, current: &Path, out: &mut HashSet<String>) {
    let Ok(entries) = fs::read_dir(current) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let rel = path
            .strip_prefix(root)
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        if rel.is_empty() {
            continue;
        }
        out.insert(rel);
        if path.is_dir() {
            collect_snapshot(root, &path, out);
        }
    }
}

/// 安装失败回滚：全新安装整目录删除；覆盖升级只删快照之后新增的条目，保留旧版本内容。
fn rollback_partial_install(target: &Path, snapshot: &HashSet<String>, fresh: bool) {
    if fresh {
        let _ = fs::remove_dir_all(target);
        return;
    }
    remove_new_entries(target, target, snapshot);
}

fn remove_new_entries(root: &Path, current: &Path, snapshot: &HashSet<String>) {
    let Ok(entries) = fs::read_dir(current) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let rel = path
            .strip_prefix(root)
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        if snapshot.contains(&rel) {
            continue;
        }
        if path.is_dir() {
            remove_new_entries(root, &path, snapshot);
            let is_empty = fs::read_dir(&path)
                .map(|mut d| d.next().is_none())
                .unwrap_or(false);
            if is_empty {
                let _ = fs::remove_dir(&path);
            }
        } else {
            let _ = fs::remove_file(&path);
        }
    }
}

/// 全新安装失败时撤掉本次写入的卸载注册表项（覆盖升级场景旧条目保留，不调用）。
fn remove_uninstall_entry() {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let uninstall_path = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\LunathBox";
    let _ = hklm.delete_subkey_all(uninstall_path);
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

/// 安装完成后删除安装包自身（首页勾选「安装后删除安装包」时）。
///
/// 安装器 exe 运行期间系统不允许删除它，所以这里不是「延迟几秒再删」，而是启动清理脚本
/// 等安装器退出后再删。
/// 原实现是 `cmd /C "timeout /t 2 /nobreak >nul & del ..."`：装完 2 秒时用户还停在完成页、
/// 安装器没退出，exe 被占用删不掉；路径带空格时那层 \" 引号还会让整条命令落空（实测）。
/// 所以这个勾选项一直没有真正生效过。删除失败不影响安装结果，只写日志。
fn schedule_installer_self_delete() {
    if let Err(e) = start_installer_cleanup_script() {
        eprintln!("安排删除安装包失败 (非致命): {}", e);
    }
}

fn schedule_installer_self_delete_if_requested<F>(delete_installer: bool, schedule: F)
where
    F: FnOnce(),
{
    if delete_installer {
        schedule();
    }
}

#[tauri::command]
pub async fn cancel_install(target_dir: String) -> Result<(), String> {
    // 安装失败页点「关闭 / 重试」会走到这里：回滚可能要删掉解压了一半的几百兆文件，
    // 耗时以秒计，占着主线程的话窗口直接未响应。清理逻辑没动，只是挪到阻塞线程池。
    tauri::async_runtime::spawn_blocking(move || cancel_install_blocking(&target_dir))
        .await
        .map_err(|e| format!("清理任务调度失败: {}", e))?
}

fn cancel_install_blocking(target_dir: &str) -> Result<(), String> {
    let path = Path::new(target_dir);
    if !path.exists() {
        return Ok(());
    }
    // 安全护栏：目录里已有可运行本体时视为旧版安装，整目录保留，避免误删可用程序
    if path.join("lunathbox.exe").is_file() {
        return Ok(());
    }
    fs::remove_dir_all(path).map_err(|e| format!("无法清理安装目录: {}", e))?;
    Ok(())
}

/// 安装完成页的显眼教程入口：只打开随 payload 落地的本地图文页，
/// 不启动浏览器内部页、不安装扩展、不读写浏览器注册表。
#[tauri::command]
pub async fn open_extension_guide(target_dir: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || open_extension_guide_blocking(&target_dir))
        .await
        .map_err(|e| format!("打开教程任务调度失败: {}", e))?
}

fn open_extension_guide_blocking(target_dir: &str) -> Result<(), String> {
    let guide = Path::new(target_dir)
        .join("浏览器扩展安装教程")
        .join("图文教程.html");
    if !guide.is_file() {
        return Err(format!("安装包缺少浏览器扩展教程: {}", guide.display()));
    }
    #[cfg(target_os = "windows")]
    {
        spawn_detached(Command::new("explorer.exe").arg(&guide))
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
pub async fn launch_installed_app(target_dir: String) -> Result<(), String> {
    // 完成页「立即启动」：起本体是一次 CreateProcess，杀毒软件盯着时能拖到几百毫秒，
    // 不能占主线程（紧接着的关窗要靠主线程处理）
    tauri::async_runtime::spawn_blocking(move || launch_installed_app_blocking(&target_dir))
        .await
        .map_err(|e| format!("启动任务调度失败: {}", e))?
}

fn launch_installed_app_blocking(target_dir: &str) -> Result<(), String> {
    let exe_path = Path::new(target_dir).join("lunathbox.exe");
    if !exe_path.exists() {
        return Err("未找到 lunathbox.exe".to_string());
    }

    // 第一路径：普通权限直接启动（与原行为一致）
    if spawn_detached(&mut Command::new(&exe_path)).is_ok() {
        return Ok(());
    }

    // 启动失败回退：ShellExecuteW(runas, explorer.exe, 目标) 提升权限打开目标，
    // 失败（含用户取消 UAC）只报错，绝不降级再起第二个普通权限实例。
    launch_via_elevated_explorer(&exe_path)
}

/// 用提升权限的 Explorer 打开目标程序：ShellExecuteW 以 runas 动词启动 explorer.exe，
/// 参数是带引号的目标 exe。explorer.exe 清单为 autoElevate，runas 会触发 UAC，
/// 提权后的 Explorer 再把目标拉起，覆盖普通权限下 CreateProcess 被拒（如 ERROR_ELEVATION_REQUIRED）的场景。
/// 返回值 > 32 表示成功；<= 32 为失败（1223 = 用户取消了 UAC），一律报错、不再拉起第二个普通实例。
#[cfg(target_os = "windows")]
fn launch_via_elevated_explorer(exe_path: &Path) -> Result<(), String> {
    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: isize,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show_cmd: i32,
        ) -> isize;
    }
    extern "system" {
        fn GetLastError() -> u32;
    }

    fn wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    const SW_SHOWNORMAL: i32 = 1;
    let operation = wide("runas");
    let file = wide("explorer.exe");
    let parameters = wide(&format!("\"{}\"", exe_path.display()));
    let directory = exe_path
        .parent()
        .map(|p| wide(&p.display().to_string()))
        .unwrap_or_else(|| wide(""));

    let rc = unsafe {
        ShellExecuteW(
            0,
            operation.as_ptr(),
            file.as_ptr(),
            parameters.as_ptr(),
            directory.as_ptr(),
            SW_SHOWNORMAL,
        )
    };
    if rc > 32 {
        Ok(())
    } else {
        let code = unsafe { GetLastError() };
        Err(format!(
            "提升权限启动应用失败 (ShellExecuteW 返回 {}, GetLastError={})",
            rc, code
        ))
    }
}

#[cfg(not(target_os = "windows"))]
fn launch_via_elevated_explorer(_exe_path: &Path) -> Result<(), String> {
    Err("仅支持 Windows".to_string())
}

// === Payload extraction ===

/// 只允许在追加载荷区间内读取的 File 视图；ZipArchive 用相对偏移即可直接解包，
/// 不需要把 100+ MB 载荷搬进 Rust 静态数据或整块读入内存。
struct SectionReader {
    file: fs::File,
    start: u64,
    len: u64,
    pos: u64,
}

impl SectionReader {
    fn new(file: fs::File, start: u64, len: u64) -> Self {
        Self { file, start, len, pos: 0 }
    }
}

impl Read for SectionReader {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.pos >= self.len || buf.is_empty() {
            return Ok(0);
        }
        let remaining = usize::try_from((self.len - self.pos).min(buf.len() as u64)).unwrap_or(buf.len());
        self.file.seek(SeekFrom::Start(self.start + self.pos))?;
        let read = self.file.read(&mut buf[..remaining])?;
        self.pos += read as u64;
        Ok(read)
    }
}

impl Seek for SectionReader {
    fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
        let next = match pos {
            SeekFrom::Start(value) => i128::from(value),
            SeekFrom::Current(delta) => i128::from(self.pos) + i128::from(delta),
            SeekFrom::End(delta) => i128::from(self.len) + i128::from(delta),
        };
        if next < 0 || next > i128::from(self.len) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "payload seek out of range",
            ));
        }
        self.pos = next as u64;
        Ok(self.pos)
    }
}

fn open_appended_payload_from_path(exe_path: &Path) -> Result<SectionReader, String> {
    let mut file = fs::File::open(exe_path).map_err(|e| format!("无法打开安装器: {}", e))?;
    let file_len = file
        .metadata()
        .map_err(|e| format!("无法读取安装器大小: {}", e))?
        .len();
    if file_len < PAYLOAD_FOOTER_LEN {
        return Err("安装包缺少内置载荷，请重新下载完整安装器".to_string());
    }

    file.seek(SeekFrom::End(-(PAYLOAD_FOOTER_LEN as i64)))
        .map_err(|e| format!("无法定位安装载荷: {}", e))?;
    let mut footer = [0u8; PAYLOAD_FOOTER_LEN as usize];
    file.read_exact(&mut footer)
        .map_err(|e| format!("无法读取安装载荷尾标: {}", e))?;
    if &footer[8..] != PAYLOAD_FOOTER_MAGIC {
        return Err("安装载荷尾标无效，请重新下载完整安装器".to_string());
    }

    let payload_len = u64::from_le_bytes(footer[..8].try_into().unwrap());
    let payload_start = file_len
        .checked_sub(PAYLOAD_FOOTER_LEN)
        .and_then(|value| value.checked_sub(payload_len))
        .ok_or_else(|| "安装载荷长度无效".to_string())?;
    Ok(SectionReader::new(file, payload_start, payload_len))
}

fn open_appended_payload() -> Result<SectionReader, String> {
    let exe_path = std::env::current_exe().map_err(|e| format!("无法定位安装器路径: {}", e))?;
    open_appended_payload_from_path(&exe_path)
}

fn extract_payload_from_reader<R: Read + Seek>(
    reader: R,
    app: Option<&tauri::AppHandle>,
    target_dir: &Path,
) -> Result<(), String> {
    let mut archive = zip::ZipArchive::new(reader).map_err(|e| format!("无法读取安装包: {}", e))?;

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

fn extract_payload(app: Option<&tauri::AppHandle>, target_dir: &Path) -> Result<(), String> {
    let reader = open_appended_payload()?;
    extract_payload_from_reader(reader, app, target_dir)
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
    use std::sync::atomic::{AtomicUsize, Ordering};

    static DIR_SEQ: AtomicUsize = AtomicUsize::new(0);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "lunathbox_installer_test_{}_{}_{}",
                tag,
                std::process::id(),
                DIR_SEQ.fetch_add(1, Ordering::SeqCst)
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).expect("创建测试目录应成功");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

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

    #[test]
    fn section_reader_is_limited_to_appended_payload() {
        let path = std::env::temp_dir().join(format!(
            "lunathbox-section-reader-{}.bin",
            std::process::id()
        ));
        let mut bytes = b"MZ-BASE-EXE".to_vec();
        let start = bytes.len() as u64;
        let payload = b"PK-payload-content";
        bytes.extend_from_slice(payload);
        std::fs::write(&path, &bytes).expect("write test payload");

        let file = fs::File::open(&path).expect("open test payload");
        let mut reader = SectionReader::new(file, start, payload.len() as u64);
        let mut actual = Vec::new();
        reader.read_to_end(&mut actual).expect("read payload window");
        assert_eq!(actual, payload);
        assert_eq!(reader.seek(SeekFrom::Start(3)).unwrap(), 3);
        let mut tail = Vec::new();
        reader.read_to_end(&mut tail).expect("read payload tail");
        assert_eq!(tail, &payload[3..]);
        assert!(reader.seek(SeekFrom::End(1)).is_err());

        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn appended_payload_rejects_bad_magic_and_out_of_range_length() {
        let dir = TempDir::new("payload-footer");

        let bad_magic = dir.path().join("bad-magic.exe");
        let mut bytes = b"MZ".to_vec();
        bytes.extend_from_slice(&[0u8; 8]);
        bytes.extend_from_slice(b"BADMAGIC");
        fs::write(&bad_magic, bytes).unwrap();
        let err = open_appended_payload_from_path(&bad_magic)
            .err()
            .expect("错误尾标必须拒绝");
        assert!(err.contains("尾标无效"), "{err}");

        let oversized = dir.path().join("oversized.exe");
        let mut bytes = b"MZ".to_vec();
        bytes.extend_from_slice(&(u64::MAX - 8).to_le_bytes());
        bytes.extend_from_slice(b"LBOXPAY1");
        fs::write(&oversized, bytes).unwrap();
        let err = open_appended_payload_from_path(&oversized)
            .err()
            .expect("越界载荷长度必须拒绝");
        assert!(err.contains("载荷长度无效"), "{err}");
    }

    #[test]
    fn real_installer_fixture_extracts_all_required_payload_entries() {
        let Ok(fixture) = std::env::var("LUNATHBOX_INSTALLER_FIXTURE") else {
            return;
        };
        let target = TempDir::new("real-payload");
        let reader = open_appended_payload_from_path(Path::new(&fixture))
            .expect("真实安装器应包含有效载荷尾标");
        extract_payload_from_reader(reader, None, target.path()).expect("真实载荷应能流式解包");

        for required in [
            "lunathbox.exe",
            "uninstlunathbox.exe",
            "monitor/LunathBoxMonitor.exe",
            "LICENSE.md",
            "OPEN_SOURCE_NOTICES.md",
            "浏览器扩展安装教程/图文教程.html",
            "浏览器扩展安装教程/扩展/Lunath_Download_Expand/manifest.json",
        ] {
            assert!(
                target.path().join(required).is_file(),
                "解包结果缺少 {required}"
            );
        }
        assert!(
            target.path().join("lunathbox.exe").metadata().unwrap().len() > 10_000_000,
            "主程序解包后大小异常"
        );
    }

    #[test]
    fn installer_self_delete_is_scheduled_only_when_requested() {
        let mut scheduled = 0;
        schedule_installer_self_delete_if_requested(false, || scheduled += 1);
        assert_eq!(scheduled, 0);

        schedule_installer_self_delete_if_requested(true, || scheduled += 1);
        assert_eq!(scheduled, 1);
    }

    #[test]
    fn rollback_preserves_old_files_on_upgrade_and_removes_fresh_install() {
        let root = TempDir::new("rollback");

        let upgrade = root.path().join("upgrade");
        fs::create_dir_all(upgrade.join("old-dir")).unwrap();
        fs::write(upgrade.join("old.txt"), b"old").unwrap();
        fs::write(upgrade.join("old-dir").join("keep.txt"), b"keep").unwrap();
        let snapshot = snapshot_entries(&upgrade);

        fs::write(upgrade.join("new.txt"), b"new").unwrap();
        fs::create_dir_all(upgrade.join("new-dir").join("nested")).unwrap();
        fs::write(upgrade.join("new-dir").join("nested").join("partial.bin"), b"x").unwrap();
        rollback_partial_install(&upgrade, &snapshot, false);

        assert_eq!(fs::read(upgrade.join("old.txt")).unwrap(), b"old");
        assert_eq!(
            fs::read(upgrade.join("old-dir").join("keep.txt")).unwrap(),
            b"keep"
        );
        assert!(!upgrade.join("new.txt").exists());
        assert!(!upgrade.join("new-dir").exists());

        let fresh = root.path().join("fresh");
        fs::create_dir_all(fresh.join("nested")).unwrap();
        fs::write(fresh.join("nested").join("partial.bin"), b"x").unwrap();
        rollback_partial_install(&fresh, &HashSet::new(), true);
        assert!(!fresh.exists(), "全新安装失败后应删除整个目标目录");
    }

    #[test]
    fn install_target_guard_rejects_foreign_nonempty_dir_but_allows_repair() {
        let root = TempDir::new("target-guard");

        let empty = root.path().join("empty");
        fs::create_dir_all(&empty).unwrap();
        assert!(
            validate_install_target(&empty.to_string_lossy()).is_ok(),
            "空目录可作为全新安装目标"
        );

        let foreign = root.path().join("foreign");
        fs::create_dir_all(&foreign).unwrap();
        fs::write(foreign.join("user-notes.txt"), b"keep me").unwrap();
        let err = validate_install_target(&foreign.to_string_lossy())
            .expect_err("非空且无 lunathbox.exe 的目录必须拒绝");
        assert!(err.contains("非空"), "{err}");
        assert!(err.contains("lunathbox.exe"), "{err}");
        assert_eq!(fs::read(foreign.join("user-notes.txt")).unwrap(), b"keep me");

        let foreign_subdir = root.path().join("foreign-subdir");
        fs::create_dir_all(foreign_subdir.join("nested")).unwrap();
        assert!(
            validate_install_target(&foreign_subdir.to_string_lossy()).is_err(),
            "只有子目录的既有目录同样属于非空目录"
        );

        let repair = root.path().join("repair");
        fs::create_dir_all(&repair).unwrap();
        fs::write(repair.join("lunathbox.exe"), b"MZexisting").unwrap();
        fs::write(repair.join("user-settings.txt"), b"existing").unwrap();
        assert!(
            validate_install_target(&repair.to_string_lossy()).is_ok(),
            "已有 lunathbox.exe 的安装目录应允许修复/更新"
        );
    }
}
