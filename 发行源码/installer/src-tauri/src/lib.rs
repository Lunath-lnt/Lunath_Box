mod installer;

use installer::*;

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

/// 前端发出「首屏已就绪」之前最多等这么久：到点还没等到也把窗口显示出来。
/// 安装器任何情况下都不能一直不可见（前端加载失败、被安全软件拖慢都算）。
/// 真机实测正常就绪链路在窗口创建后约 0.3 秒内到达，1.5 秒是约 4 倍余量；
/// 超时显示窗口时 index.html 的 #boot-skeleton 首屏即显加载反馈接住，不露白屏。
const FRONTEND_READY_FALLBACK_MS: u64 = 1_500;
/// 关闭窗口之后给进程退出的最长时间：到点进程还活着就强制退出，
/// 不让窗口消失后进程还挂在后台。
const FORCED_EXIT_AFTER_MS: u64 = 3_000;

/// 主窗口是否已经显示过（只显示一次）
static WINDOW_SHOWN: AtomicBool = AtomicBool::new(false);
/// 强制退出兜底是否已经安排
static FORCED_EXIT_ARMED: AtomicBool = AtomicBool::new(false);

#[cfg(feature = "silent-install")]
fn has_silent_install_flag(args: &[String]) -> bool {
    args.iter().any(|a| {
        let a = a.trim();
        a.eq_ignore_ascii_case("/S")
            || a.eq_ignore_ascii_case("/SILENT")
            || a.eq_ignore_ascii_case("/VERYSILENT")
            || a.eq_ignore_ascii_case("/QUIET")
    })
}

/// 检测静默安装参数并执行无界面安装（供 Microsoft Store 等无人值守场景使用）。
/// 支持 /S、/SILENT、/VERYSILENT、/QUIET（不区分大小写），
/// 可选 /D=<路径> 指定安装目录（含空格路径需整体加引号传递）。
/// 命中静默参数时返回 Some(退出码)：成功 0，失败 1；未命中返回 None（正常进入 GUI）。
#[cfg(feature = "silent-install")]
pub fn detect_silent_install() -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();

    if !has_silent_install_flag(&args) {
        return None;
    }
    // 单实例保护：静默安装同样不允许与另一个安装器实例并行写安装目录
    if !acquire_single_instance_lock() {
        eprintln!("LunathBox silent install skipped: another installer instance is running");
        return Some(1);
    }

    let custom_dir = args.iter().find_map(|a| {
        let a = a.trim();
        if a.len() >= 4 && a.as_bytes()[..3].eq_ignore_ascii_case(b"/D=") {
            Some(a[3..].trim_matches('"').to_string())
        } else {
            None
        }
    });

    // 安装目录优先级：显式 /D= > 已安装目录（更新场景，沿用原路径）> 默认 Program Files\LunathBox
    let target_dir = custom_dir.unwrap_or_else(get_default_install_path);

    // 与 GUI 默认行为保持一致：创建桌面快捷方式
    match tauri::async_runtime::block_on(install_silent(target_dir, Some(true), Some(false))) {
        Ok(()) => Some(0),
        Err(e) => {
            eprintln!("LunathBox silent install failed: {}", e);
            Some(1)
        }
    }
}

fn prepare_webview_data_dir() -> Result<std::path::PathBuf, String> {
    let dir_name = format!("LunathBox-Installer-WebView-{}", std::process::id());
    let primary = std::env::temp_dir().join(&dir_name);
    if std::fs::create_dir_all(&primary).is_ok() {
        return Ok(primary);
    }

    let fallback = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .parent()
        .ok_or_else(|| "installer has no parent directory".to_string())?
        .join(format!(".LunathBox-WebView-{}", std::process::id()));
    std::fs::create_dir_all(&fallback).map_err(|e| e.to_string())?;
    Ok(fallback)
}

/// Tauri/tao 默认只给窗口设置 16px 的小图标，任务栏在 125%/150% 缩放下会把它放大，显得糊。
/// 这里按 48px/32px 重新取 exe 原始应用图标（32512），只提升清晰度，不改图标配色与造型。
#[cfg(target_os = "windows")]
unsafe fn apply_taskbar_icon(hwnd: isize) {
    #[link(name = "user32")]
    extern "system" {
        fn LoadImageW(hinst: isize, name: *const u16, typ: u32, cx: i32, cy: i32, fuload: u32) -> isize;
        fn SendMessageW(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> isize;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(name: *const u16) -> isize;
    }
    const IMAGE_ICON: u32 = 1;
    const LR_SHARED: u32 = 0x0000_8000;
    const WM_SETICON: u32 = 0x0080;
    const ICON_BIG: usize = 1;
    const ICON_SMALL: usize = 0;
    let hinst = GetModuleHandleW(std::ptr::null());
    let big = LoadImageW(hinst, 32512 as *const u16, IMAGE_ICON, 48, 48, LR_SHARED);
    if big != 0 {
        SendMessageW(hwnd, WM_SETICON, ICON_BIG, big);
    }
    let small = LoadImageW(hinst, 32512 as *const u16, IMAGE_ICON, 32, 32, LR_SHARED);
    if small != 0 {
        SendMessageW(hwnd, WM_SETICON, ICON_SMALL, small);
    }
}

/// 页面底色，与 index.html 里 body 的浅色 / 深色背景一致。
/// 窗口显示之后、网页画出第一帧之前，屏幕上铺的就是这个颜色。
fn page_background(dark: bool) -> tauri::window::Color {
    if dark {
        tauri::window::Color(0x0C, 0x10, 0x20, 0xFF)
    } else {
        tauri::window::Color(0xEE, 0xF1, 0xFA, 0xFF)
    }
}

/// 把主窗口显示出来并聚焦。只生效一次：前端就绪信号与超时兜底谁先到都行。
/// theme 是前端当时的深浅色主题；兜底超时时前端还没就绪，改按系统深浅色猜，
/// 免得深色主题下窗口一亮是浅色底。
fn show_window_when_ready(app: &tauri::AppHandle, reason: &str, theme: Option<bool>) {
    use tauri::Manager;

    if WINDOW_SHOWN.swap(true, Ordering::SeqCst) {
        return;
    }
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let dark = theme.unwrap_or_else(|| matches!(window.theme(), Ok(tauri::Theme::Dark)));
    let _ = window.set_background_color(Some(page_background(dark)));
    let _ = window.show();
    let _ = window.set_focus();
    eprintln!("[installer] 窗口已显示（{reason}）");
}

/// 前端首屏挂载并画出第一帧后调用：收到它才把窗口显示出来。
#[tauri::command]
fn installer_frontend_ready(app: tauri::AppHandle, theme: Option<String>) {
    let dark = theme.as_deref() == Some("dark");
    show_window_when_ready(&app, "前端已就绪", Some(dark));
}

/// 关闭请求（右上角关闭按钮 / Alt+F4 / 任务栏关闭都走这里）：先把窗口藏起来，再照常关闭。
///
/// 之后的销毁流程里 WebView2 要收尾，万一它卡住，窗口已经不在屏幕上，不会出现一块
/// 「未响应」的幽灵窗口。同时起一个脱离线程兜底：FORCED_EXIT_AFTER_MS 后进程还活着就
/// 强制退出。正常关闭两百毫秒左右就结束，兜底不会触发。
fn on_close_requested(window: &tauri::Window) {
    let _ = window.hide();
    if FORCED_EXIT_ARMED.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_millis(FORCED_EXIT_AFTER_MS));
        std::process::exit(0);
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 单实例保护：连点两次安装器时第二个实例直接退出，避免两个窗口并行写安装目录
    if !acquire_single_instance_lock() {
        eprintln!("[installer] 已有安装器实例在运行，本实例退出");
        return;
    }
    let data_dir = prepare_webview_data_dir().expect("failed to prepare WebView2 data directory");
    let setup_data_dir = data_dir.clone();
    let app = tauri::Builder::default()
        .setup(move |app| {
            let window = tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("Lunath Box 安装程序")
            .inner_size(720.0, 450.0)
            .min_inner_size(720.0, 450.0)
            .max_inner_size(720.0, 450.0)
            .resizable(false)
            .center()
            .decorations(false)
            // 窗口先藏着：创建窗口时 WebView2 还要初始化，网页更要再过一会儿才画出第一帧，
            // 这段时间显示出来就是一块白屏（实测每次启动约 1.7 秒）。
            // 等前端发来 installer_frontend_ready 再 show（另有超时兜底），见 show_window_when_ready。
            .visible(false)
            // 窗口与 WebView 的底色先铺成浅色页面背景（页面实际主题在显示前再对齐一次），
            // 不再是 WebView2 默认的刺眼纯白。
            .background_color(page_background(false))
            .data_directory(setup_data_dir.clone())
            .build()
            .map_err(|e| e.to_string())?;
            #[cfg(target_os = "windows")]
            if let Ok(hwnd) = window.hwnd() {
                unsafe { apply_taskbar_icon(hwnd.0 as isize) };
            }
            // 兜底：前端因为任何原因没发就绪信号（加载失败、被安全软件拖慢），
            // 到点照样把窗口显示出来，安装器不能一直不可见
            let app = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(FRONTEND_READY_FALLBACK_MS));
                show_window_when_ready(&app, "兜底超时", None);
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                on_close_requested(window);
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            get_default_install_path,
            is_existing_install,
            check_disk_space,
            list_drives,
            get_resource_files,
            install,
            cancel_install,
            launch_installed_app,
            open_extension_guide,
            get_app_version,
            installer_frontend_ready,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");
    app.run(|_app_handle, _event| {});
    let _ = std::fs::remove_dir_all(data_dir);
}

#[cfg(all(test, feature = "silent-install"))]
mod tests {
    use super::has_silent_install_flag;

    #[test]
    fn silent_flags_require_explicit_switch() {
        assert!(!has_silent_install_flag(&[]));
        assert!(!has_silent_install_flag(&[
            r"C:\Program Files\LunathBox\lunathbox.exe".to_string()
        ]));
        assert!(!has_silent_install_flag(&[r"/D=C:\S".to_string()]));

        for flag in ["/S", "/s", " /SILENT ", "/VERYSILENT", "/quiet"] {
            assert!(
                has_silent_install_flag(&[flag.to_string()]),
                "flag={flag}"
            );
        }
    }
}
