// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // ═══════════════════════════════════════════════════════════════════
    // 第零优先：初始化日志（必须排在提权重启之前）。
    // 原来 ensure_elevation() 在 init_early_logging() 前面，未提权时那句
    // "当前未提权，尝试通过 UAC 以管理员重启自身"被 env_logger 直接丢掉，
    // 于是"双击图标没反应"在日志里查不到任何痕迹。
    // ═══════════════════════════════════════════════════════════════════
    init_early_logging();

    // ═══════════════════════════════════════════════════════════════════
    // 权限保障。
    // manifest 已从 requireAdministrator 改为 asInvoker（MSIX 包内禁止入口提权），
    // 因此在运行时检测：未提权则通过 UAC（runas）重启自身。
    // 对普通 exe：效果与原来双击弹 UAC 一致；
    // 对 MSIX：解决"不支持该请求"启动失败，提权进程继承包身份。
    // ═══════════════════════════════════════════════════════════════════
    #[cfg(windows)]
    ensure_elevation();

    log::info!("═══════════════════════════════════════════════════════════════");
    log::info!(
        "[BOOT] lunathbox.exe 启动 | pid={} exe={:?} cwd={:?} args={:?}",
        std::process::id(),
        std::env::current_exe().ok(),
        std::env::current_dir().ok(),
        std::env::args().collect::<Vec<_>>()
    );

    // 开机自启修复：Windows 通过注册表 Run 键 / 计划任务启动程序时
    // 工作目录可能是 System32，导致 Tauri 加载资源和依赖失败。
    // 主动切换到 exe 所在目录。
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let _ = std::env::set_current_dir(exe_dir);
            log::info!("[BOOT] 工作目录已切换到: {}", exe_dir.display());
        }
    }

    // ═══════════════════════════════════════════════════════════════════
    // 第二优先：MSIX 包内运行时显式设置进程 AUMID 为包 AUMID。
    // exe 位于 WindowsApps 时窗口默认按 exe 路径生成 AUMID，Shell 对这种
    // "有包身份但 AUMID 非包 AUMID"的窗口按 packaged 语义渲染图标，
    // 给任务栏/跳表图标垫系统强调色底板（用户看到的红底）。
    // 显式设为包 AUMID 后 Shell 解析 manifest 的 altform-unplated 资产，
    // 任务栏图标恢复无底板渲染（必须在任何窗口创建前调用）。
    // 非打包运行（exe 不在 WindowsApps）不设置，保持与手动快捷方式一致。
    // ═══════════════════════════════════════════════════════════════════
    #[cfg(windows)]
    set_packaged_aumid();

    log::info!("[BOOT] 即将进入 lunathbox_lib::run()");
    lunathbox_lib::run();
}

#[cfg(windows)]
fn append_windows_quoted_arg(out: &mut Vec<u16>, arg: &std::ffi::OsStr) {
    use std::os::windows::ffi::OsStrExt;

    let wide: Vec<u16> = arg.encode_wide().collect();
    let needs_quotes = wide.is_empty()
        || wide
            .iter()
            .any(|ch| matches!(*ch, 0x20 | 0x09 | 0x0a | 0x0d | 0x22));
    if !needs_quotes {
        out.extend_from_slice(&wide);
        return;
    }

    out.push(b'"' as u16);
    let mut backslashes = 0usize;
    for ch in wide {
        if ch == b'\\' as u16 {
            backslashes += 1;
        } else if ch == b'"' as u16 {
            out.extend(std::iter::repeat(b'\\' as u16).take(backslashes * 2 + 1));
            out.push(ch);
            backslashes = 0;
        } else {
            out.extend(std::iter::repeat(b'\\' as u16).take(backslashes));
            backslashes = 0;
            out.push(ch);
        }
    }
    out.extend(std::iter::repeat(b'\\' as u16).take(backslashes * 2));
    out.push(b'"' as u16);
}

/// 按 Windows 命令行解析规则重建参数串，确保 UAC 提权重启后参数语义不变。
#[cfg(windows)]
fn build_elevation_parameters(args: &[std::ffi::OsString]) -> Vec<u16> {
    let mut out = Vec::new();
    for (index, arg) in args.iter().enumerate() {
        if index > 0 {
            out.push(b' ' as u16);
        }
        append_windows_quoted_arg(&mut out, arg.as_os_str());
    }
    out
}

/// 检测当前进程是否已提权；未提权则通过 ShellExecuteW("runas") 以管理员重启自身。
/// UAC 被拒绝或启动失败时直接退出（LunathBox 的核心功能依赖管理员权限）。
#[cfg(windows)]
fn ensure_elevation() {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    unsafe {
        let mut token: windows_sys::Win32::Foundation::HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            // 打不开 token（极罕见）：放行，让后续逻辑按原有方式运行/报错
            return;
        }
        let mut elevation: TOKEN_ELEVATION = std::mem::zeroed();
        let mut ret_len: u32 = 0;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            &mut elevation as *mut TOKEN_ELEVATION as *mut core::ffi::c_void,
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut ret_len,
        );
        CloseHandle(token);
        if ok == 0 || elevation.TokenIsElevated != 0 {
            // 已提权（或检测失败）：正常继续
            return;
        }

        // 未提权：以管理员身份重启自身
        log::info!("[BOOT] 当前未提权，尝试通过 UAC 以管理员重启自身");
        // 注意：ShellExecuteW("runas") 会一直等到用户在 UAC 弹窗上点完为止，
        // 这期间进程一个窗口都没有，用户看到的就是"双击没反应/启动未响应"，
        // 所以进入和返回都要留时间戳。
        let t_uac = std::time::Instant::now();
        let exe: Vec<u16> = std::env::current_exe()
            .unwrap_or_default()
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let forwarded_args: Vec<std::ffi::OsString> =
            std::env::args_os().skip(1).collect();
        let parameters = build_elevation_parameters(&forwarded_args);
        let parameters_ptr = if parameters.is_empty() {
            std::ptr::null()
        } else {
            parameters.as_ptr()
        };
        let verb: Vec<u16> = "runas\0".encode_utf16().collect();
        if !forwarded_args.is_empty() {
            log::info!(
                "[BOOT] UAC 提权将保留 {} 个命令行参数",
                forwarded_args.len()
            );
        }
        let result = ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            exe.as_ptr(),
            parameters_ptr,
            std::ptr::null(),
            SW_SHOWNORMAL,
        );
        log::info!(
            "[BOOT] UAC 提权返回 code={}，等待 {}ms",
            result as usize,
            t_uac.elapsed().as_millis()
        );
        if result as usize > 32 {
            // 提权实例已拉起，当前实例退出
            std::process::exit(0);
        } else {
            // 用户拒绝 UAC 或启动失败：退出（无权限跑不下去）
            log::warn!(
                "[BOOT] UAC 提权未成功 (ShellExecuteW code={})，退出",
                result as usize
            );
            std::process::exit(0);
        }
    }
}

/// 仅当 exe 位于 WindowsApps（MSIX 包内运行）时，把进程 AUMID 设为包 AUMID。
/// 包 AUMID = PackageFamilyName!ApplicationId（如 Lunath.LunathBox_rkw8a3fpq7zcw!LunathBox）。
/// PackageFamilyName 从包安装目录名解析（格式固定：<FamilyName>_<Version>_<Arch>__<Hash>，
/// MSIX Identity Name 不允许下划线，故取首尾段拼接即可；哈希固定 13 字符无下划线）。
/// ApplicationId 必须与 msix/AppxManifest.xml 的 <Application Id> 完全一致。
#[cfg(windows)]
fn set_packaged_aumid() {
    use windows_sys::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;

    const APP_ID: &str = "LunathBox"; // msix/build-msix.ps1 生成的 <Application Id="LunathBox">

    let exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(_) => return,
    };
    if !exe
        .to_string_lossy()
        .to_lowercase()
        .contains("\\windowsapps\\")
    {
        return; // 非 MSIX 运行：不设置，保持默认 exe 路径 AUMID
    }
    let dir_name = match exe
        .parent()
        .and_then(|d| d.file_name())
        .and_then(|n| n.to_str())
    {
        Some(n) => n,
        None => return,
    };
    let segs: Vec<&str> = dir_name.split('_').filter(|s| !s.is_empty()).collect();
    if segs.len() < 2 {
        log::warn!("[BOOT] 包目录名不符合预期，跳过 AUMID 设置: {dir_name}");
        return;
    }
    let family = format!("{}_{}", segs[0], segs[segs.len() - 1]);
    let aumid = format!("{}!{}", family, APP_ID);

    let wide: Vec<u16> = aumid.encode_utf16().chain(std::iter::once(0)).collect();
    let hr = unsafe { SetCurrentProcessExplicitAppUserModelID(wide.as_ptr()) };
    if hr == 0 {
        log::info!("[BOOT] 已设置进程 AUMID = {aumid}");
    } else {
        log::warn!("[BOOT] 设置进程 AUMID 失败 hr=0x{:08X}", hr);
    }
}

/// 在 main() 最开始初始化日志，确保 .build() 之前的崩溃也能被记录。
///
/// Release 模式：日志写入文件 `%LOCALAPPDATA%/LunathBox/lunathbox.log`
/// Debug 模式：日志同时输出到控制台和文件
fn init_early_logging() {
    // Debug 模式：由 tauri_plugin_log 处理日志（控制台输出）
    // Release 模式：初始化文件日志，因为开机自启时没有控制台
    if cfg!(debug_assertions) {
        return;
    }

    let log_dir = dirs::data_local_dir()
        .unwrap_or_else(|| std::path::PathBuf::from("."))
        .join("LunathBox");
    let _ = std::fs::create_dir_all(&log_dir);
    let log_path = log_dir.join("lunathbox.log");

    // 限制日志文件大小，避免无限增长（超过 5MB 时截断）
    if let Ok(metadata) = std::fs::metadata(&log_path) {
        if metadata.len() > 5 * 1024 * 1024 {
            let _ = std::fs::remove_file(&log_path);
        }
    }

    let log_file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path);

    let mut builder =
        env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info"));

    if let Ok(file) = log_file {
        builder.target(env_logger::Target::Pipe(Box::new(file)));
    }

    let _ = builder.try_init();
}

#[cfg(all(test, windows))]
mod elevation_tests {
    use super::build_elevation_parameters;
    use std::ffi::{c_void, OsString};
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::UI::Shell::CommandLineToArgvW;

    #[test]
    fn elevation_parameters_preserve_original_command_line_arguments() {
        let args = vec![
            OsString::from("--autostart"),
            OsString::from("--downloader"),
            OsString::from("--music"),
            OsString::from(r"C:\Program Files\Lunath Box\a b.txt"),
            OsString::from(r#"quote"and\slash\"#),
            OsString::from(r"trailing\\"),
            OsString::from(""),
        ];
        let mut command_line = build_elevation_parameters(&args);
        assert!(!command_line.is_empty());
        command_line.push(0);

        let mut argc = 0i32;
        let argv = unsafe { CommandLineToArgvW(command_line.as_ptr(), &mut argc) };
        assert!(!argv.is_null(), "Windows 命令行解析应成功");
        let parsed: Vec<OsString> = (0..argc as usize)
            .map(|index| {
                let ptr = unsafe { *argv.add(index) };
                let mut len = 0usize;
                while unsafe { *ptr.add(len) } != 0 {
                    len += 1;
                }
                let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
                OsString::from_wide(slice)
            })
            .collect();
        unsafe {
            let _ = LocalFree(argv as *mut c_void);
        }
        assert_eq!(parsed, args, "提权后的参数必须与原始参数逐项一致");
    }

    #[test]
    fn elevation_parameters_are_empty_without_arguments() {
        assert!(build_elevation_parameters(&[]).is_empty());
    }
}
