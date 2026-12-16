// 自 display_filter.rs 拆出：ICC 工具调用层（xcalib/icc_gen 下载与 HDR 检测）

use super::*;

// ─── Tool invocation layer (xcalib + icc_gen, via std::process::Command) ───

/// Gitee 托管的滤镜工具包(icc-tools)下载地址。
/// 商店版(MSIX)因商店预处理 5001 无法打包这些工具,运行时检测到缺失时按需下载。
pub(crate) const ICC_TOOLS_DOWNLOAD_URL: &str = "https://box.lunath.cn/downloads/icc-tools.zip";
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
    // 测试重定向：同 get_temp_icc_path / battery_guard::data_dir，测试进程写不了用户配置目录。
    #[cfg(test)]
    let base = std::env::temp_dir().join("lunathbox_test_data");
    #[cfg(not(test))]
    let base = dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("."));
    let path = base.join("LunathBox").join("resources").join("binaries");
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
            .and_then(|p| {
                p.parent()
                    .map(|p| p.join("resources/binaries/icc-tools").join(tool_name))
            })
            .unwrap_or_else(|| PathBuf::from("resources/binaries/icc-tools").join(tool_name)),
    ];

    for path in &possible_paths {
        if path.exists() {
            return Ok(path.clone());
        }
    }

    // Fallback: try Tauri resource dir via env
    if let Ok(resource_dir) = std::env::var("RESOURCE_DIR") {
        let path = PathBuf::from(resource_dir)
            .join("binaries/icc-tools")
            .join(tool_name);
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

    Err(format!(
        "找不到工具程序: {} (搜索路径: {:?})",
        tool_name, possible_paths
    ))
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
            log::info!(
                "get_builtin_icc_path: found '{}' (without LunathBox_ prefix)",
                stripped
            );
            return Ok(path);
        }
    }

    Err(format!(
        "找不到内置 ICC 预设文件: {} (也尝试过不带 LunathBox_ 前缀)",
        preset_filename
    ))
}

fn try_find_icc_file(filename: &str) -> Option<PathBuf> {
    for base in builtin_icc_search_dirs() {
        let path = base.join(filename);
        if path.exists() {
            return Some(path);
        }
    }
    None
}

/// 统一的内置 ICC 搜索顺序：安装目录优先，其次开发目录与 `RESOURCE_DIR`。
///
/// 领域 crate 拆分后测试的工作目录是 crate 自身而不是 `src-tauri`，
/// 所以额外加入 CARGO_MANIFEST_DIR 对应的主工程 resources 目录。
pub(crate) fn builtin_icc_search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            dirs.push(parent.join("resources/icc-presets"));
        }
    }
    dirs.push(PathBuf::from("src-tauri/resources/icc-presets"));
    dirs.push(PathBuf::from("resources/icc-presets"));
    dirs.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../resources/icc-presets"),
    );
    if let Ok(resource_dir) = std::env::var("RESOURCE_DIR") {
        dirs.push(PathBuf::from(resource_dir).join("icc-presets"));
    }
    // 避免相同目录重复 I/O；路径量很小，按字符串去重即可。
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|path| seen.insert(path.to_string_lossy().to_lowercase()));
    dirs
}

/// Apply an ICC profile to the display using xcalib.exe.
/// Uses std::process::Command (CreateProcessW) — NOT PowerShell.
pub(crate) fn apply_icc_via_xcalib(icc_path: &Path, display_index: usize) -> Result<(), String> {
    let tool = get_tool_path("xcalib.exe")?;
    log::info!(
        "apply_icc_via_xcalib[{}]: {} {}",
        display_index,
        tool.display(),
        icc_path.display()
    );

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
    let output = cmd
        .output()
        .map_err(|e| format!("xcalib 调用失败: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        log::error!(
            "xcalib 失败: stdout={}, stderr={}, code={:?}",
            stdout,
            stderr,
            output.status.code()
        );
        return Err(format!(
            "xcalib 应用 ICC 失败: {}",
            if stderr.is_empty() {
                stdout.to_string()
            } else {
                stderr.to_string()
            }
        ));
    }

    log::info!("xcalib 应用成功: {}", icc_path.display());
    Ok(())
}

/// Get the temp ICC path for custom filter.
pub(crate) fn get_temp_icc_path(display_index: usize, label: &str) -> PathBuf {
    // 测试重定向：同 battery_guard::data_dir，测试进程写不了用户配置目录。
    #[cfg(test)]
    let config_dir = std::env::temp_dir().join("lunathbox_test_data");
    #[cfg(not(test))]
    let config_dir = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
    let temp_dir = config_dir.join("LunathBox").join("temp");
    let _ = fs::create_dir_all(&temp_dir);
    let sequence = TEMP_ICC_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    temp_dir.join(format!(
        "{}_display_{}_{}.icc",
        label, display_index, sequence
    ))
}

// ─── HDR detection ───

#[cfg(target_os = "windows")]
pub(crate) fn is_hdr_enabled() -> bool {
    use winreg::enums::*;
    use winreg::RegKey;

    if let Ok(video_settings) = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(
        r"Software\Microsoft\Windows\CurrentVersion\VideoSettings",
        KEY_READ,
    ) {
        for name_result in video_settings.enum_values() {
            let (name, value) = match name_result {
                Ok(v) => v,
                Err(_) => continue,
            };
            if name.starts_with("EnableHdrForMonitor")
                && value.vtype == winreg::enums::REG_DWORD
                && value.bytes.len() >= 4
            {
                let val = u32::from_le_bytes([
                    value.bytes[0],
                    value.bytes[1],
                    value.bytes[2],
                    value.bytes[3],
                ]);
                if val == 1 {
                    return true;
                }
            }
        }
    }
    false
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn is_hdr_enabled() -> bool {
    false
}

// ====================== ICC 工具层自检 ======================

#[cfg(test)]
mod icc_tools_tests {
    use super::*;

    /// 工具包下载地址契约：走 https 且指向 icc-tools.zip（商店版按需下载依赖此约定）
    #[test]
    fn download_url_points_to_icc_tools_zip_over_https() {
        assert!(
            ICC_TOOLS_DOWNLOAD_URL.starts_with("https://"),
            "工具包必须走 https: {ICC_TOOLS_DOWNLOAD_URL}"
        );
        assert!(
            ICC_TOOLS_DOWNLOAD_URL.ends_with("/icc-tools.zip"),
            "下载物必须是 icc-tools.zip: {ICC_TOOLS_DOWNLOAD_URL}"
        );
    }

    /// binaries 根目录必须落在名为 binaries 的目录下（各候选分支的共同约定）
    #[test]
    fn binaries_root_dir_resolves_under_a_binaries_folder() {
        let dir = get_binaries_root_dir().expect("应能定位 resources/binaries");
        assert_eq!(
            dir.file_name().and_then(|n| n.to_str()),
            Some("binaries"),
            "根目录名应为 binaries: {:?}",
            dir
        );
    }

    /// 商店版回退目录：真实创建到本地应用数据下，且确实可写
    #[test]
    fn writable_binaries_dir_is_created_and_writable() {
        let dir = get_writable_binaries_dir().expect("应能创建本地应用数据回退目录");
        assert!(dir.is_dir(), "回退目录应已创建: {:?}", dir);
        assert!(
            dir.ends_with(
                PathBuf::from("LunathBox")
                    .join("resources")
                    .join("binaries")
            ),
            "回退目录约定为 LunathBox/resources/binaries: {:?}",
            dir
        );
        assert!(test_writable(&dir), "新创建的回退目录应可写");
    }

    /// 可写探测：可写目录返回 true 且探针文件清理干净；不存在的目录返回 false
    #[test]
    fn test_writable_reports_true_and_cleans_probe() {
        let dir = std::env::temp_dir().join(format!(
            "lunathbox_icc_writable_test_{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).expect("创建临时目录");
        assert!(test_writable(&dir), "可写目录应探测为 true");
        let leftover: Vec<_> = fs::read_dir(&dir)
            .map(|rd| rd.filter_map(Result::ok).collect())
            .unwrap_or_default();
        assert!(leftover.is_empty(), "探针文件应被清理: {:?}", leftover);

        let missing = dir.join("not_exists");
        assert!(!test_writable(&missing), "不存在的目录应探测为 false");
        let _ = fs::remove_dir_all(&dir);
    }

    /// 找不到工具/预设时必须报错并带上文件名（不许静默给出错误路径）
    #[test]
    fn missing_tool_and_preset_report_error_with_filename() {
        let err = get_tool_path("__lunath_no_such_tool__.exe").expect_err("不存在的工具应报错");
        assert!(
            err.contains("__lunath_no_such_tool__.exe"),
            "错误应带上文件名: {err}"
        );

        let err =
            get_builtin_icc_path("__lunath_no_such_preset__.icc").expect_err("不存在的预设应报错");
        assert!(
            err.contains("__lunath_no_such_preset__.icc"),
            "错误应带上文件名: {err}"
        );
    }

    /// 临时 ICC 路径：文件名带标签、屏幕序号与递增序号，且目录已创建
    #[test]
    fn temp_icc_path_encodes_label_display_and_unique_sequence() {
        let a = get_temp_icc_path(2, "warm");
        let b = get_temp_icc_path(2, "warm");
        assert!(
            a.parent().map(|p| p.exists()).unwrap_or(false),
            "临时目录应已创建: {:?}",
            a
        );
        let an = a
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_string();
        let bn = b
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_string();
        assert!(
            an.starts_with("warm_display_2_") && an.ends_with(".icc"),
            "文件名应带标签与屏幕序号: {an}"
        );
        assert_ne!(an, bn, "序号应递增，避免互相覆盖");
    }

    /// HDR 检测读真实注册表：不许 panic，同一环境下连续检测结果稳定
    #[test]
    fn hdr_detection_is_stable_and_panic_free() {
        let first = is_hdr_enabled();
        let second = is_hdr_enabled();
        assert_eq!(first, second, "同一环境下连续检测应稳定");
    }
}
