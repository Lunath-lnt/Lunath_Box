mod uninstaller;

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::Manager;
use uninstaller::*;

static WINDOW_SHOWN: AtomicBool = AtomicBool::new(false);

/// 把主窗口显示出来并聚焦，只生效一次（前端就绪信号与超时兜底谁先到都行）。
fn show_window_when_ready(app: &tauri::AppHandle, reason: &str) {
    if WINDOW_SHOWN.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
    eprintln!("[uninstaller] 窗口已显示（{reason}）");
}

/// 前端首屏挂载并画出第一帧后调用：收到它才显示窗口。
/// 窗口在配置里是隐藏的，WebView2 初始化期间不会再露出一块白屏。
#[tauri::command]
fn uninstaller_frontend_ready(app: tauri::AppHandle) {
    show_window_when_ready(&app, "前端已就绪");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            // 兜底：前端因为任何原因没发就绪信号，到点也把窗口显示出来
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(4000));
                show_window_when_ready(&handle, "兜底超时");
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_install_info,
            detect_blocking_processes,
            start_uninstall,
            self_delete,
            uninstaller_frontend_ready,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
