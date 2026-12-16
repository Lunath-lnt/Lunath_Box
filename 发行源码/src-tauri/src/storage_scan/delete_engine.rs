// ============================================================================
// 删除引擎(从 light-c-main 移植)
// 多层安全保护,确保不会误删重要文件
// ============================================================================

use log::{debug, error, info, warn};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};

use super::safety_constants::{
    contains_reparse_point, is_rebuildable_system_cache_path, is_reparse_point, normalize_path_key,
    path_has_reparse_point, CleanupPolicy, PROTECTED_EXTENSIONS_IN_WINDOWS, PROTECTED_FILES,
    PROTECTED_PATH_PREFIXES,
};
use super::DeleteResult;
use super::DeleteTarget;

// ============================================================================
// Windows API 绑定(使用 extern 声明,避免引入额外 winapi feature)
// ============================================================================

#[cfg(windows)]
mod windows_api {
    use std::ptr;

    pub const MOVEFILE_DELAY_UNTIL_REBOOT: u32 = 0x00000004;

    pub const FILE_ATTRIBUTE_READONLY: u32 = 0x00000001;
    pub const FILE_ATTRIBUTE_HIDDEN: u32 = 0x00000002;
    pub const FILE_ATTRIBUTE_SYSTEM: u32 = 0x00000004;
    // SHEmptyRecycleBin 标志
    pub const SHERB_NOCONFIRMATION: u32 = 0x00000001;
    pub const SHERB_NOPROGRESSUI: u32 = 0x00000002;
    pub const SHERB_NOSOUND: u32 = 0x00000004;

    #[link(name = "kernel32")]
    extern "system" {
        /// 标记文件在重启时删除
        pub fn MoveFileExW(
            lpExistingFileName: *const u16,
            lpNewFileName: *const u16,
            dwFlags: u32,
        ) -> i32;
        pub fn GetFileAttributesW(lpFileName: *const u16) -> u32;
        pub fn SetFileAttributesW(lpFileName: *const u16, dwFileAttributes: u32) -> i32;
        pub fn GetLastError() -> u32;
    }

    #[link(name = "shell32")]
    extern "system" {
        /// 清空回收站(Windows Shell API)
        pub fn SHEmptyRecycleBinW(hwnd: *const u16, pszRootPath: *const u16, dwFlags: u32) -> i32;
    }

    pub fn to_wide_string(s: &str) -> Vec<u16> {
        use std::os::windows::ffi::OsStrExt;
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    /// 标记文件在重启时删除(仅用于已通过安全检查的文件)
    pub fn mark_for_delete_on_reboot(path: &str) -> Result<(), String> {
        let wide_path = to_wide_string(path);
        unsafe {
            let result = MoveFileExW(
                wide_path.as_ptr(),
                ptr::null(), // NULL 表示删除而非移动
                MOVEFILE_DELAY_UNTIL_REBOOT,
            );
            if result != 0 {
                Ok(())
            } else {
                Err(format!("标记重启删除失败，错误代码: {}", GetLastError()))
            }
        }
    }

    /// 移除文件的只读、隐藏、系统属性
    pub fn remove_protection_attributes(path: &str) -> Result<(), String> {
        let wide_path = to_wide_string(path);
        unsafe {
            let attrs = GetFileAttributesW(wide_path.as_ptr());
            if attrs == u32::MAX {
                return Err("无法获取文件属性".to_string());
            }
            let new_attrs =
                attrs & !(FILE_ATTRIBUTE_READONLY | FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM);
            if new_attrs != attrs {
                let result = SetFileAttributesW(wide_path.as_ptr(), new_attrs);
                if result == 0 {
                    return Err("无法修改文件属性".to_string());
                }
            }
        }
        Ok(())
    }

    /// 使用 Windows Shell API 清空指定驱动器的回收站。
    ///
    /// 直接删除 C:\$Recycle.Bin 下的文件会被系统拒绝(需要 SYSTEM 权限),
    /// 也会留下元数据残留。而 SHEmptyRecycleBinW 走的是 Shell 标准流程。
    pub fn empty_recycle_bin(drive_root: Option<&str>) -> Result<(), String> {
        let root_wide: Vec<u16>;
        let root_ptr: *const u16;

        if let Some(root) = drive_root {
            root_wide = to_wide_string(root);
            root_ptr = root_wide.as_ptr();
        } else {
            root_ptr = std::ptr::null();
        }

        let flags = SHERB_NOCONFIRMATION | SHERB_NOPROGRESSUI | SHERB_NOSOUND;

        // HRESULT 白名单:
        // S_OK (0) — 清空成功
        // E_INVALIDARG (0x80070057) — 回收站原本就为空,也视为成功
        const S_OK: i32 = 0;
        const E_INVALIDARG: i32 = -2147024809i32;

        unsafe {
            let hresult = SHEmptyRecycleBinW(std::ptr::null(), root_ptr, flags);
            if hresult == S_OK || hresult == E_INVALIDARG {
                Ok(())
            } else {
                Err(format!("清空回收站失败，HRESULT: 0x{:08X}", hresult as u32))
            }
        }
    }
}

/// 清空所有磁盘的回收站(复用 Shell 标准流程,不依赖 PowerShell)。
#[cfg(windows)]
pub fn empty_all_recycle_bins() -> Result<(), String> {
    windows_api::empty_recycle_bin(None)
}

#[cfg(not(windows))]
pub fn empty_all_recycle_bins() -> Result<(), String> {
    Err("清空回收站仅支持 Windows".to_string())
}

/// 删除引擎
pub struct DeleteEngine {
    /// 是否跳过正在使用的文件
    skip_in_use: bool,
    /// 清理策略与关键路径保护
    policy: CleanupPolicy,
    /// true = 只允许清理白名单中的垃圾路径(delete_junk_files)
    strict_cleanup: bool,
}

impl DeleteEngine {
    /// 创建新的删除引擎
    pub fn new() -> Self {
        DeleteEngine {
            skip_in_use: true, // 默认跳过正在使用的文件
            policy: CleanupPolicy::from_system(),
            strict_cleanup: false,
        }
    }

    /// 用于“垃圾清理”的严格删除引擎:目标必须通过统一清理白名单。
    pub(crate) fn new_cleanup() -> Self {
        DeleteEngine {
            skip_in_use: true,
            policy: CleanupPolicy::from_system(),
            strict_cleanup: true,
        }
    }

    #[cfg(test)]
    pub(crate) fn new_cleanup_with_policy(policy: CleanupPolicy) -> Self {
        DeleteEngine {
            skip_in_use: true,
            policy,
            strict_cleanup: true,
        }
    }

    /// 删除指定路径列表
    pub fn delete_paths(&self, targets: &[DeleteTarget]) -> DeleteResult {
        let mut result = DeleteResult::new();
        if targets.is_empty() {
            return result;
        }

        info!("开始删除 {} 个路径", targets.len());

        // 分离回收站路径:回收站文件应通过 Shell API 清空,而非逐文件删除
        // 直接删除 $Recycle.Bin 下的文件需要 SYSTEM 权限,SHEmptyRecycleBinW 是标准方式
        let (recycle_paths, normal_paths): (Vec<&DeleteTarget>, Vec<&DeleteTarget>) = targets
            .iter()
            .partition(|t| is_recycle_bin_path(&t.path));

        if !recycle_paths.is_empty() {
            self.delete_recycle_paths(&recycle_paths, &mut result);
        }

        self.delete_normal_paths(&normal_paths, &mut result);

        info!(
            "删除完成: 成功 {} 个, 失败 {} 个, 待重启 {} 个, 释放空间 {} 字节",
            result.success_count,
            result.failed_count,
            result.reboot_pending_count,
            result.freed_size
        );

        result
    }

    /// 回收站路径按盘符调用 Shell API 清空
    fn delete_recycle_paths(&self, targets: &[&DeleteTarget], result: &mut DeleteResult) {
        #[cfg(windows)]
        {
            info!(
                "检测到 {} 个回收站条目，按盘符调用 Shell API 清空",
                targets.len()
            );

            // 必须在 Shell API 运行前读取大小,否则成功清空后路径已不存在,只能得到 0 字节。
            let mut recycle_by_drive: BTreeMap<String, Vec<(String, u64)>> = BTreeMap::new();
            for target in targets {
                let file_path = Path::new(&target.path);
                if self.strict_cleanup && !self.policy.is_allowed_recycle_path(file_path) {
                    result.add_failure(target.path.clone(), "不在回收站清理白名单内".to_string());
                    continue;
                }
                let logical_size = target.size.unwrap_or_else(|| self.get_path_size(file_path));
                let Some(drive_root) = recycle_drive_root(&target.path) else {
                    result.add_failure(target.path.clone(), "回收站路径缺少有效盘符".to_string());
                    continue;
                };
                recycle_by_drive
                    .entry(drive_root)
                    .or_default()
                    .push((target.path.clone(), logical_size));
            }

            for (drive_root, entries) in recycle_by_drive {
                match windows_api::empty_recycle_bin(Some(&drive_root)) {
                    Ok(_) => {
                        info!("Shell API 清空回收站成功: {}", drive_root);
                        for (_path, logical_size) in entries {
                            result.add_success(logical_size);
                        }
                    }
                    Err(error) => {
                        warn!("Shell API 清空回收站失败 ({}): {}", drive_root, error);
                        for (path, logical_size) in entries {
                            let _ = logical_size;
                            result.add_failure(
                                path,
                                format!("清空回收站失败 ({}): {}", drive_root, error),
                            );
                        }
                    }
                }
            }
        }

        #[cfg(not(windows))]
        {
            let _ = (paths, result);
        }
    }

    /// 并行删除普通路径(垃圾清理的主路径)。
    ///
    /// 先并行删除文件(文件数量可能上万,单线程逐个删除是清理耗时的主要瓶颈),
    /// 目录目标随后串行删除,避免目录与其内部文件的删除并发竞争。
    fn delete_normal_paths(&self, targets: &[&DeleteTarget], result: &mut DeleteResult) {
        if targets.is_empty() {
            return;
        }

        // 根据删除时点是否为目录划分。目录数量通常极少,串行删除即可。
        let (dir_targets, file_targets): (Vec<&DeleteTarget>, Vec<&DeleteTarget>) =
            targets.iter().partition(|t| {
                let path = Path::new(&t.path);
                !is_reparse_point(path)
                    && fs::symlink_metadata(path)
                        .map(|metadata| metadata.file_type().is_dir())
                        .unwrap_or(false)
            });

        // ---- 阶段1:并行删除文件 ----
        const PARALLEL_THRESHOLD: usize = 256;
        if file_targets.len() < PARALLEL_THRESHOLD {
            // 文件较少时直接串行,避免线程调度开销
            for target in &file_targets {
                self.delete_one_target(target, result);
            }
        } else {
            let worker_count = std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(4)
                .min(4);
            let counter = AtomicUsize::new(0);

            std::thread::scope(|scope| {
                let mut handles = Vec::with_capacity(worker_count);
                for _ in 0..worker_count {
                    let handle = scope.spawn(|| {
                        // 每个线程独立的本地结果,结束后一次性合并,避免锁竞争
                        let mut local = DeleteResult::new();
                        loop {
                            let idx = counter.fetch_add(1, Ordering::Relaxed);
                            if idx >= file_targets.len() {
                                break;
                            }
                            self.delete_one_target(file_targets[idx], &mut local);
                        }
                        local
                    });
                    handles.push(handle);
                }
                for handle in handles {
                    match handle.join() {
                        Ok(local) => result.merge(local),
                        Err(_) => warn!("并行删除线程异常退出"),
                    }
                }
            });
        }

        // ---- 阶段2:串行删除目录 ----
        for target in dir_targets {
            self.delete_one_target(target, result);
        }
    }

    /// 删除单个目标并把结果写入指定 DeleteResult。
    fn delete_one_target(&self, target: &DeleteTarget, result: &mut DeleteResult) {
        let file_path = Path::new(&target.path);
        // 优先复用扫描阶段已知的大小,避免删除阶段对每个文件再 stat 一次
        let size = target.size.unwrap_or_else(|| self.get_path_size(file_path));

        match self.delete_single_path(file_path, size) {
            Ok((freed, marked_for_reboot)) => {
                if marked_for_reboot {
                    result.add_reboot_pending(freed);
                    debug!("已标记重启删除: {}", target.path);
                } else {
                    result.add_success(freed);
                    debug!("成功删除: {}", target.path);
                }
            }
            Err(e) => {
                result.add_failure(target.path.clone(), e);
                warn!("删除失败: {}", target.path);
            }
        }
    }

    /// 删除单个文件或目录(多层安全检查)
    /// 返回 (释放大小, 是否标记为重启删除)
    fn delete_single_path(&self, path: &Path, size: u64) -> Result<(u64, bool), String> {
        // 安全检查第0层:拒绝符号链接/联接点/重解析点。先检查链接本身,避免
        // 悬空链接因 exists() 返回 false 而绕过重解析点诊断。
        if is_reparse_point(path) || path_has_reparse_point(path) {
            return Err("符号链接/联接点禁止删除".to_string());
        }

        // 检查路径是否存在
        if !path.exists() {
            return Err("文件不存在".to_string());
        }

        if normalize_path_key(path).is_none() {
            return Err("路径格式无效或包含非法穿越段".to_string());
        }

        // 严格清理模式下,目标必须同时命中统一白名单(文件/缓存目录)。
        if self.strict_cleanup {
            let is_dir = path.is_dir();
            let allowed = if is_dir {
                self.policy.is_allowed_cleanup_directory(path)
            } else {
                self.policy.is_allowed_cleanup_file(path)
            };
            if !allowed {
                return Err("不在清理白名单内，禁止删除".to_string());
            }
        }

        // 安全检查第1层:原始路径与规范化目标都要通过受保护前缀校验,
        // 防止相对路径/大小写差异/链接目标位于受保护目录时绕过。
        if self.is_protected_path(path) {
            return Err("系统保护路径，禁止删除".to_string());
        }
        if let Ok(canonical) = fs::canonicalize(path) {
            if self.is_protected_path(canonical.as_path()) {
                return Err("系统保护路径，禁止删除".to_string());
            }
            if self.strict_cleanup {
                let canonical_allowed = if canonical.is_dir() {
                    self.policy.is_allowed_cleanup_directory(&canonical)
                } else {
                    self.policy.is_allowed_cleanup_file(&canonical)
                };
                if !canonical_allowed {
                    return Err("规范化目标不在清理白名单内，禁止删除".to_string());
                }
            }
        }

        // 尝试删除
        if path.is_dir() {
            self.delete_directory(path, size)
        } else {
            self.delete_file(path, size)
        }
    }

    /// 删除文件,返回 (大小, 是否标记为重启删除)
    fn delete_file(&self, path: &Path, size: u64) -> Result<(u64, bool), String> {
        match fs::remove_file(path) {
            Ok(_) => Ok((size, false)),
            Err(e) => {
                // 尝试移除只读属性后再删除
                if e.kind() == std::io::ErrorKind::PermissionDenied {
                    #[cfg(windows)]
                    {
                        let path_str = path.to_string_lossy();
                        if windows_api::remove_protection_attributes(&path_str).is_ok()
                            && fs::remove_file(path).is_ok()
                        {
                            return Ok((size, false));
                        }
                    }
                    #[cfg(not(windows))]
                    {
                        let _ = e;
                        if let Ok(metadata) = fs::metadata(path) {
                            let mut permissions = metadata.permissions();
                            permissions.set_readonly(false);
                            if fs::set_permissions(path, permissions).is_ok() {
                                if fs::remove_file(path).is_ok() {
                                    return Ok((size, false));
                                }
                            }
                        }
                    }
                    Err(format!("权限不足: {}", e))
                } else {
                    // 检测共享冲突(错误码 32, ERROR_SHARING_VIOLATION),
                    // 文件正被其他进程使用时无法直接删除,标记为重启后删除
                    #[cfg(windows)]
                    let is_sharing_violation = e.raw_os_error() == Some(32);
                    #[cfg(not(windows))]
                    let is_sharing_violation = false;

                    if is_sharing_violation && self.skip_in_use {
                        #[cfg(windows)]
                        {
                            let path_str = path.to_string_lossy();
                            match windows_api::mark_for_delete_on_reboot(&path_str) {
                                Ok(_) => {
                                    info!("文件已标记为重启删除: {}", path_str);
                                    return Ok((size, true));
                                }
                                Err(mark_err) => {
                                    warn!("标记重启删除失败: {} - {}", path_str, mark_err);
                                }
                            }
                        }
                        Err(format!("文件被系统占用: {}", e))
                    } else {
                        Err(format!("删除失败: {}", e))
                    }
                }
            }
        }
    }

    /// 删除目录,返回 (大小, 是否标记为重启删除)
    fn delete_directory(&self, path: &Path, size: u64) -> Result<(u64, bool), String> {
        // 目录树中出现任何符号链接/联接点都拒绝整体删除,避免 remove_dir_all
        // 在边界情况或竞态下沿链接清理到预期目录之外。
        if contains_reparse_point(path) {
            return Err("目录内包含符号链接/联接点，禁止删除".to_string());
        }

        match fs::remove_dir_all(path) {
            Ok(_) => Ok((size, false)),
            Err(e) => {
                if e.kind() == std::io::ErrorKind::PermissionDenied {
                    Err(format!("权限不足: {}", e))
                } else {
                    Err(format!("删除目录失败: {}", e))
                }
            }
        }
    }

    /// 获取路径大小
    fn get_path_size(&self, path: &Path) -> u64 {
        if is_reparse_point(path) {
            return 0;
        }
        let Ok(metadata) = fs::symlink_metadata(path) else {
            return 0;
        };
        if metadata.file_type().is_file() {
            metadata.len()
        } else if metadata.file_type().is_dir() {
            walkdir::WalkDir::new(path)
                .follow_links(false)
                .follow_root_links(false)
                .into_iter()
                .filter_entry(|entry| !is_reparse_point(entry.path()))
                .filter_map(|e| e.ok())
                .filter(|e| e.file_type().is_file())
                .filter_map(|e| e.metadata().ok())
                .map(|m| m.len())
                .sum()
        } else {
            0
        }
    }

    /// 检查是否为受保护的路径(多层安全检查)
    fn is_protected_path(&self, path: &Path) -> bool {
        let Some(path_str) = normalize_path_key(path) else {
            error!("安全拦截: 非法路径 {:?}", path);
            return true;
        };

        // 统一策略覆盖系统关键目录、用户关键目录、浏览器核心配置/扩展数据库。
        if self.policy.is_protected_cleanup_path(path) {
            error!("安全拦截: 尝试删除关键保护路径 {}", path_str);
            return true;
        }

        // 第1层:检查路径前缀
        for protected in PROTECTED_PATH_PREFIXES {
            if path_str.starts_with(protected) && !is_rebuildable_system_cache_path(&path_str) {
                error!("安全拦截: 尝试删除受保护路径 {}", path_str);
                return true;
            }
        }

        // 第2层:检查文件名
        if let Some(file_name) = path.file_name() {
            let name = file_name.to_string_lossy().to_lowercase();
            for protected in PROTECTED_FILES {
                if name == *protected {
                    error!("安全拦截: 尝试删除系统关键文件 {}", name);
                    return true;
                }
            }
        }

        // 第3层:在Windows目录下保护特定扩展名
        if path_str.contains("\\windows\\") {
            if let Some(ext) = path.extension() {
                let ext_str = ext.to_string_lossy().to_lowercase();
                if PROTECTED_EXTENSIONS_IN_WINDOWS.contains(&ext_str.as_str()) {
                    error!("安全拦截: 尝试删除Windows目录下的系统文件 {}", path_str);
                    return true;
                }
            }
        }

        // 第4层:检查是否是驱动器根目录
        if path_str.len() <= 3 && path_str.ends_with("\\") {
            error!("安全拦截: 尝试删除驱动器根目录 {}", path_str);
            return true;
        }

        false
    }
}

impl Default for DeleteEngine {
    fn default() -> Self {
        Self::new()
    }
}

/// 仅当 `$Recycle.Bin` 是盘符根目录下的第一层目录时才按回收站处理。
/// 避免 `C:\foo\$Recycle.Bin` 之类的普通路径触发整盘回收站清空。
fn is_recycle_bin_path(path: &str) -> bool {
    let Some(key) = normalize_path_key(Path::new(path)) else {
        return false;
    };
    if key.len() <= 3 {
        return false;
    }
    let first = key[3..].split('\\').find(|part| !part.is_empty());
    first == Some("$recycle.bin")
}

/// 从回收站数据路径提取 Shell API 所需的驱动器根路径。
fn recycle_drive_root(path: &str) -> Option<String> {
    let bytes = path.as_bytes();
    if bytes.len() < 2 || bytes[1] != b':' || !bytes[0].is_ascii_alphabetic() {
        return None;
    }
    Some(format!("{}:\\", (bytes[0] as char).to_ascii_uppercase()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage_scan::safety_constants::test_support::{
        create_junction, remove_junction, TestLayout,
    };

    fn target(path: &Path) -> DeleteTarget {
        DeleteTarget {
            path: path.to_string_lossy().to_string(),
            size: None,
        }
    }

    #[test]
    fn cleanup_engine_deletes_whitelisted_file_and_rejects_critical_ones() {
        let layout = TestLayout::new("delete_policy");
        let policy = layout.policy();
        let engine = DeleteEngine::new_cleanup_with_policy(policy);

        let temp_file = layout.temp_root.join("safe.tmp");
        fs::write(&temp_file, b"12345").unwrap();
        let result = engine.delete_paths(&[target(&temp_file)]);
        assert_eq!(result.success_count, 1);
        assert_eq!(result.freed_size, 5);
        assert!(!temp_file.exists());

        let document = layout.user_profile.join("Documents").join("secret.txt");
        let browser_login = layout
            .local_app_data
            .join(r"Google\Chrome\User Data\Default\Login Data");
        let system_file = layout.system_root.join(r"System32\driver.sys");
        for path in [&document, &browser_login, &system_file] {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            fs::write(path, b"keep").unwrap();
        }

        let result = engine.delete_paths(&[
            target(&document),
            target(&browser_login),
            target(&system_file),
        ]);
        assert_eq!(result.success_count, 0);
        assert_eq!(result.failed_count, 3);
        assert!(document.exists());
        assert!(browser_login.exists());
        assert!(system_file.exists());
    }

    #[test]
    fn cleanup_engine_rejects_reparse_target_and_ancestor() {
        let layout = TestLayout::new("delete_reparse");
        let policy = layout.policy();
        let engine = DeleteEngine::new_cleanup_with_policy(policy);

        let external = layout.root.join("external");
        fs::create_dir_all(&external).unwrap();
        let victim = external.join("victim.bin");
        fs::write(&victim, b"keep").unwrap();
        let link = layout.temp_root.join("junction");
        assert!(create_junction(&link, &external), "创建临时目录联接失败");

        let through_link = link.join("victim.bin");
        let result = engine.delete_paths(&[target(&link), target(&through_link)]);
        assert_eq!(result.success_count, 0);
        assert_eq!(result.failed_count, 2);
        assert!(victim.exists(), "不得沿目录联接删除外部目标");

        remove_junction(&link);
        assert!(victim.exists());
    }

    #[test]
    fn directory_with_nested_reparse_point_is_not_deleted() {
        let layout = TestLayout::new("delete_nested_reparse");
        let policy = layout.policy();
        let engine = DeleteEngine::new_cleanup_with_policy(policy);

        let external = layout.root.join("external_nested");
        fs::create_dir_all(&external).unwrap();
        let victim = external.join("victim.bin");
        fs::write(&victim, b"keep").unwrap();
        let dir = layout.temp_root.join("delete_tree");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("normal.tmp"), b"tmp").unwrap();
        let link = dir.join("nested_junction");
        assert!(create_junction(&link, &external), "创建嵌套目录联接失败");

        let result = engine.delete_paths(&[target(&dir)]);
        assert_eq!(result.success_count, 0);
        assert_eq!(result.failed_count, 1);
        assert!(dir.exists());
        assert!(victim.exists());

        remove_junction(&link);
        assert!(victim.exists());
    }

    #[test]
    fn recycle_bin_detection_requires_first_component_under_drive_root() {
        assert!(is_recycle_bin_path(r"C:\$Recycle.Bin"));
        assert!(is_recycle_bin_path(r"C:\$Recycle.Bin\$R123456.txt"));
        assert!(is_recycle_bin_path(r"\\?\C:\$Recycle.Bin\entry"));
        assert!(!is_recycle_bin_path(r"C:\Temp\$Recycle.Bin\entry"));
        assert!(!is_recycle_bin_path(r"C:\$Recycle.BinBackup\entry"));
        assert!(!is_recycle_bin_path(r"C:\Users\Alice\Documents"));
    }
}
