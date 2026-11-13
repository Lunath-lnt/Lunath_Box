// 自 display_filter.rs 拆出：ICC 工具调用层（xcalib/icc_gen 下载与 HDR 检测）

use super::*;

// ─── Tool invocation layer (xcalib + icc_gen, via std::process::Command) ───

/// Gitee 托管的滤镜工具包(icc-tools)下载地址。
/// 商店版(MSIX)因商店预处理 5001 无法打包这些工具,运行时检测到缺失时按需下载。
pub(crate) const ICC_TOOLS_DOWNLOAD_URL: &str = "https://lunath.top:8445/downloads/icc-tools.zip";
pub(crate) const ICC_TOOLS_DIR: &str = "icc-tools";

/// 滤镜工具包解压根目录(binaries 根,不含 icc-tools 子目录)。
/// 与 `get_tool_path` 的搜索优先级保持一致:
/// dev(`src-tauri/resources/binaries` / `resources/binaries`)→ exe 旁边 → RESOURCE_DIR。
pub(crate) fn get_binaries_root_dir() -> Result<PathBuf, String> {
    let candidates = [
        PathBuf::from("src-tauri/resources/binaries"),
        PathBuf::from("resources/binaries"),
        std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|p| p.join("resources/binaries")))
            .unwrap_or_default(),
    ];
    for dir in candidates.iter().filter(|d| !d.as_os_str().is_empty()) {
        if dir.exists() {
            return Ok(dir.clone());
        }
    }
    if let Ok(resource_dir) = std::env::var("RESOURCE_DIR") {
        return Ok(PathBuf::from(resource_dir).join("binaries"));
    }
    // 都不存在:以 exe 旁边目录为默认(调用方负责创建)
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|p| p.join("resources/binaries")))
        .ok_or_else(|| "无法定位 resources/binaries 目录".to_string())
}

/// 商店版(MSIX)安装目录只读时,滤镜工具包回退到本地应用数据目录。
pub(crate) fn get_writable_binaries_dir() -> Result<PathBuf, String> {
    let path = dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("LunathBox")
        .join("resources")
        .join("binaries");
    fs::create_dir_all(&path).map_err(|e| format!("无法创建滤镜工具目录: {}", e))?;
    Ok(path)
}

/// 探测目录是否可写(通过创建/删除探针文件)。
pub(crate) fn test_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".write_test_{}", uuid::Uuid::new_v4()));
    match fs::write(&probe, b"probe") {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

/// Get the path to a bundled tool in the resources directory.
pub(crate) fn get_tool_path(tool_name: &str) -> Result<PathBuf, String> {
    // In development: src-tauri/resources/binaries/icc-tools/
    // In production: resource_dir/binaries/icc-tools/
    let possible_paths = [
        // Dev path (relative to project root)
        PathBuf::from("src-tauri/resources/binaries/icc-tools").join(tool_name),
        // Dev path (relative to src-tauri)
        PathBuf::from("resources/binaries/icc-tools").join(tool_name),
        // Try from exe directory
        std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|p| p.join("resources/binaries/icc-tools").join(tool_name)))
            .unwrap_or_else(|| PathBuf::from("resources/binaries/icc-tools").join(tool_name)),
    ];

    for path in &possible_paths {
        if path.exists() {
            return Ok(path.clone());
        }
    }

    // Fallback: try Tauri resource dir via env
    if let Ok(resource_dir) = std::env::var("RESOURCE_DIR") {
        let path = PathBuf::from(resource_dir).join("binaries/icc-tools").join(tool_name);
        if path.exists() {
            return Ok(path);
        }
    }

    // Fallback: 商店版兜底目录(MSIX 安装目录只读,工具包下载到本地应用数据)
    if let Ok(writable_dir) = get_writable_binaries_dir() {
        let path = writable_dir.join(ICC_TOOLS_DIR).join(tool_name);
        if path.exists() {
            return Ok(path);
        }
    }

    Err(format!("找不到工具程序: {} (搜索路径: {:?})", tool_name, possible_paths))
}

/// Get the path to a builtin ICC preset file.
/// Also tries the filename without the "LunathBox_" prefix (build output may strip it).
pub(crate) fn get_builtin_icc_path(preset_filename: &str) -> Result<PathBuf, String> {
    // Try exact filename first
    if let Some(path) = try_find_icc_file(preset_filename) {
        return Ok(path);
    }

    // If not found and name starts with "LunathBox_", try without the prefix
    if let Some(stripped) = preset_filename.strip_prefix("LunathBox_") {
        if let Some(path) = try_find_icc_file(stripped) {
            log::info!("get_builtin_icc_path: found '{}' (without LunathBox_ prefix)", stripped);
            return Ok(path);
        }
    }

    Err(format!("找不到内置 ICC 预设文件: {} (也尝试过不带 LunathBox_ 前缀)", preset_filename))
}

fn try_find_icc_file(filename: &str) -> Option<PathBuf> {
    let exe_parent = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|p| p.to_path_buf()));

    let bases: [PathBuf; 3] = [
        PathBuf::from("src-tauri/resources/icc-presets"),
        PathBuf::from("resources/icc-presets"),
        exe_parent
            .as_ref()
            .map(|p| p.join("resources/icc-presets"))
            .unwrap_or_else(|| PathBuf::from("resources/icc-presets")),
    ];

    for base in &bases {
        let path = base.join(filename);
        if path.exists() {
            return Some(path);
        }
    }

    // Also check RESOURCE_DIR env var
    if let Ok(resource_dir) = std::env::var("RESOURCE_DIR") {
        let path = PathBuf::from(&resource_dir).join("icc-presets").join(filename);
        if path.exists() {
            return Some(path);
        }
    }

    None
}

/// Apply an ICC profile to the display using xcalib.exe.
/// Uses std::process::Command (CreateProcessW) — NOT PowerShell.
pub(crate) fn apply_icc_via_xcalib(icc_path: &Path, display_index: usize) -> Result<(), String> {
    let tool = get_tool_path("xcalib.exe")?;
    log::info!("apply_icc_via_xcalib[{}]: {} {}", display_index, tool.display(), icc_path.display());

    let mut cmd = Command::new(&tool);
    cmd.arg("-screen").arg(display_index.to_string());
    cmd.arg(icc_path);

    #[cfg(target_os = "windows")]
    {
        // CREATE_NO_WINDOW = 0x08000000 — prevents a console window from flashing
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }

    // 协调层（DisplayOps::apply_icc）会在调用本函数前置位 restore_pending；
    // 这里只做物理落屏，不参与待恢复标记管理（避免后端递归）。
    let output = cmd.output()
        .map_err(|e| format!("xcalib 调用失败: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        log::error!("xcalib 失败: stdout={}, stderr={}, code={:?}", stdout, stderr, output.status.code());
        return Err(format!("xcalib 应用 ICC 失败: {}", if stderr.is_empty() { stdout.to_string() } else { stderr.to_string() }));
    }

    log::info!("xcalib 应用成功: {}", icc_path.display());
    Ok(())
}

/// Get the temp ICC path for custom filter.
pub(crate) fn get_temp_icc_path(display_index: usize, label: &str) -> PathBuf {
    let config_dir = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
    let temp_dir = config_dir.join("LunathBox").join("temp");
    let _ = fs::create_dir_all(&temp_dir);
    let sequence = TEMP_ICC_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    temp_dir.join(format!("{}_display_{}_{}.icc", label, display_index, sequence))
}

// ─── HDR detection ───

#[cfg(target_os = "windows")]
pub(crate) fn is_hdr_enabled() -> bool {
    use winreg::enums::*;
    use winreg::RegKey;

    if let Ok(video_settings) = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(r"Software\Microsoft\Windows\CurrentVersion\VideoSettings", KEY_READ)
    {
        for name_result in video_settings.enum_values() {
            let (name, value) = match name_result { Ok(v) => v, Err(_) => continue };
            if name.starts_with("EnableHdrForMonitor") {
                if value.vtype == winreg::enums::REG_DWORD && value.bytes.len() >= 4 {
                    let val = u32::from_le_bytes([value.bytes[0], value.bytes[1], value.bytes[2], value.bytes[3]]);
                    if val == 1 { return true; }
                }
            }
        }
    }
    false
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn is_hdr_enabled() -> bool { false }

