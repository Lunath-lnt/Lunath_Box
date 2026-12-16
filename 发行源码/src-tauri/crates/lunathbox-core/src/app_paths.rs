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

/// 应用专用缓存根：`%LOCALAPPDATA%\LunathBox`（卸载器已整目录覆盖删除）。
pub fn cache_root() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("LunathBox")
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
}
