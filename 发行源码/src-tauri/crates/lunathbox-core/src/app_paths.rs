//! 应用专用缓存与安全临时目录助手。
//!
//! 问题背景：产品里多处直接用 `std::env::temp_dir()` 建自己的文件/文件夹；
//! 当 TEMP/TMP 未设置时它会回落到盘根（`C:\`），于是出现「C 盘根目录多出
//! lunathbox 开头的文件夹/散件」。这里统一收口：
//! - 常驻缓存一律走 `sub()`（%LOCALAPPDATA%\LunathBox\<名字>，与用户数据同根，
//!   卸载器 delete_user_data_dirs 整目录覆盖，删除时不会漏）；
//! - 确实需要临时语义的文件走 `safe_temp_dir()`：系统 TEMP 可用且不是盘根就用它，
//!   否则回落到 %LOCALAPPDATA%\LunathBox\temp，绝不把文件建到盘根。

use std::path::{Path, PathBuf};

/// 路径是否是盘根（`C:\`、`D:/` 这类两字符盘根）。
fn is_drive_root(p: &Path) -> bool {
    let s = p.to_string_lossy();
    let s = s.trim_end_matches(['\\', '/']);
    let mut chars = s.chars();
    matches!((chars.next(), chars.next(), chars.next()), (Some(drive), Some(':'), None) if drive.is_ascii_alphabetic())
}

/// 缓存根解析纯函数（与清理/卸载逻辑同源的 LOCALAPPDATA 优先，绝不回落相对路径 "."）。
fn resolve_cache_root_from(
    local_app_data: Option<std::ffi::OsString>,
    dirs_local: Option<PathBuf>,
    temp_dir: PathBuf,
) -> PathBuf {
    if let Some(p) = local_app_data.filter(|s| !s.is_empty()) {
        return PathBuf::from(p).join("LunathBox");
    }
    if let Some(p) = dirs_local.filter(|p| !p.as_os_str().is_empty()) {
        return p.join("LunathBox");
    }
    if !temp_dir.as_os_str().is_empty() {
        return temp_dir.join("LunathBox-cache");
    }
    PathBuf::from(r"C:\ProgramData").join("LunathBox-cache")
}

/// 应用专用缓存根：优先 %LOCALAPPDATA%\LunathBox，其次 dirs::data_local_dir()/LunathBox，
/// 最后回退系统 TEMP 下的 LunathBox-cache（绝对路径，绝不使用当前工作目录 "."）。
pub fn cache_root() -> PathBuf {
    resolve_cache_root_from(
        std::env::var_os("LOCALAPPDATA"),
        dirs::data_local_dir(),
        std::env::temp_dir(),
    )
}

/// 命名子缓存目录（自动创建），如 `app_paths::sub("PawnIO-setup")`。
pub fn sub(name: &str) -> PathBuf {
    let d = cache_root().join(name);
    let _ = std::fs::create_dir_all(&d);
    d
}

/// 安全临时目录：系统 TEMP 可用且非盘根时用系统 TEMP；
/// 否则回落到 `%LOCALAPPDATA%\LunathBox\temp`（绝不把临时文件建到盘根）。
pub fn safe_temp_dir() -> PathBuf {
    let t = std::env::temp_dir();
    if is_drive_root(&t) {
        sub("temp")
    } else {
        t
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drive_root_detection() {
        assert!(is_drive_root(Path::new("C:\\")));
        assert!(is_drive_root(Path::new("D:/")));
        assert!(is_drive_root(Path::new("c:")));
        assert!(!is_drive_root(Path::new("C:\\Temp")));
        assert!(!is_drive_root(Path::new(
            "C:\\Users\\x\\AppData\\Local\\Temp"
        )));
        assert!(!is_drive_root(Path::new("\\\\server\\share")));
    }

    #[test]
    fn safe_temp_never_drive_root() {
        // 无论系统 TEMP 是什么，safe_temp_dir 都不允许返回盘根
        let t = safe_temp_dir();
        assert!(!is_drive_root(&t), "safe_temp_dir 不应返回盘根: {:?}", t);
    }

    #[test]
    fn cache_root_under_profile() {
        let r = cache_root();
        assert!(r.to_string_lossy().ends_with("LunathBox"));
    }

    #[test]
    fn cache_root_prefers_localappdata_env_and_never_relative() {
        let r1 = resolve_cache_root_from(
            Some(std::ffi::OsString::from(r"D:\EnvLocal")),
            Some(PathBuf::from(r"D:\DirsLocal")),
            PathBuf::from(r"C:\Temp"),
        );
        assert_eq!(r1, PathBuf::from(r"D:\EnvLocal\LunathBox"));

        let r2 = resolve_cache_root_from(
            Some(std::ffi::OsString::from("")),
            Some(PathBuf::from(r"D:\DirsLocal")),
            PathBuf::from(r"C:\Temp"),
        );
        assert_eq!(r2, PathBuf::from(r"D:\DirsLocal\LunathBox"));

        let r3 = resolve_cache_root_from(None, None, PathBuf::from(r"C:\Temp"));
        assert_eq!(r3, PathBuf::from(r"C:\Temp\LunathBox-cache"));
        let r4 = resolve_cache_root_from(None, None, PathBuf::new());
        assert!(r4.is_absolute(), "cache_root fallback must be absolute: {:?}", r4);
        for r in [r1, r2, r3, r4] {
            assert!(!r.components().any(|c| matches!(c, std::path::Component::CurDir)));
        }
    }
}
