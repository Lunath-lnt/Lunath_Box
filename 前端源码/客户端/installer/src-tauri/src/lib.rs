mod installer;

use installer::*;

/// 检测静默安装参数并执行无界面安装（供 Microsoft Store 等无人值守场景使用）。
/// 支持 /S、/SILENT、/VERYSILENT、/QUIET（不区分大小写），
/// 可选 /D=<路径> 指定安装目录（含空格路径需整体加引号传递）。
/// 命中静默参数时返回 Some(退出码)：成功 0，失败 1；未命中返回 None（正常进入 GUI）。
pub fn detect_silent_install() -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();

    let silent = args.iter().any(|a| {
        let a = a.trim();
        a.eq_ignore_ascii_case("/S")
            || a.eq_ignore_ascii_case("/SILENT")
            || a.eq_ignore_ascii_case("/VERYSILENT")
            || a.eq_ignore_ascii_case("/QUIET")
    });
    if !silent {
        return None;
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
    match tauri::async_runtime::block_on(install_silent(target_dir, true)) {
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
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
            .visible(true)
            .data_directory(setup_data_dir.clone())
            .build()
            .map_err(|e| e.to_string())?;
            window.show().map_err(|e| e.to_string())?;
            window.set_focus().map_err(|e| e.to_string())?;
            Ok(())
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
            schedule_installer_cleanup,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");
    app.run(|_app_handle, _event| {});
    let _ = std::fs::remove_dir_all(data_dir);
}
