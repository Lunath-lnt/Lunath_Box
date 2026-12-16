// ============================================================================
// 扫描引擎(从 light-c-main 移植)
// 使用并行扫描优化性能,只扫描已知缓存/临时目录,不做全盘泛匹配
// ============================================================================

use log::{debug, info};
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Instant;
use walkdir::WalkDir;

use super::safety_constants::{
    is_reparse_point, normalize_path_key, path_has_reparse_point, CleanupPolicy,
};
use super::{CategoryScanResult, FileInfo, JunkCategory, JunkScanResult};

/// 扫描引擎
pub struct ScanEngine {
    /// 要扫描的分类列表
    categories: Vec<JunkCategory>,
    /// 最大扫描深度
    max_depth: usize,
    /// 清理白名单与关键目录保护
    policy: CleanupPolicy,
}

impl ScanEngine {
    /// 创建新的扫描引擎
    pub fn new() -> Self {
        ScanEngine {
            categories: JunkCategory::all(),
            max_depth: 10,
            policy: CleanupPolicy::from_system(),
        }
    }

    /// 设置要扫描的分类
    pub fn with_categories(mut self, categories: Vec<JunkCategory>) -> Self {
        self.categories = categories;
        self
    }

    #[cfg(test)]
    pub(crate) fn with_policy(mut self, policy: CleanupPolicy) -> Self {
        self.policy = policy;
        self
    }

    /// 执行完整扫描(并行扫描所有分类)
    pub fn scan(&self) -> JunkScanResult {
        let start_time = Instant::now();
        let categories = self.categories.clone();
        let max_depth = self.max_depth;
        let policy = self.policy.clone();

        info!("开始并行扫描，共 {} 个分类", categories.len());

        // 使用线程并行扫描所有分类
        let results: Arc<Mutex<Vec<CategoryScanResult>>> = Arc::new(Mutex::new(Vec::new()));
        let mut handles = vec![];

        for category in categories {
            let results_clone = Arc::clone(&results);
            let policy_for_thread = policy.clone();
            let handle = thread::spawn(move || {
                let engine = ScanEngine {
                    categories: vec![category.clone()],
                    max_depth,
                    policy: policy_for_thread,
                };
                let category_result = engine.scan_category(&category);

                info!(
                    "分类 {} 扫描完成: {} 个文件, {}",
                    category.display_name(),
                    category_result.file_count,
                    category_result.human_readable_total_size()
                );

                let mut results = results_clone.lock().unwrap();
                results.push(category_result);
            });
            handles.push(handle);
        }

        // 等待所有线程完成
        for handle in handles {
            let _ = handle.join();
        }

        // 汇总结果
        let mut result = JunkScanResult::new();
        let category_results = results.lock().unwrap();
        for category_result in category_results.iter() {
            result.add_category_result(category_result.clone());
        }

        let duration = start_time.elapsed();
        result.set_duration(duration.as_millis() as u64);

        info!(
            "扫描完成，共发现 {} 个文件，总大小 {}，耗时 {}ms",
            result.total_file_count,
            result.human_readable_total_size(),
            result.scan_duration_ms
        );

        result
    }

    /// 扫描单个分类
    pub fn scan_category(&self, category: &JunkCategory) -> CategoryScanResult {
        let mut result = CategoryScanResult::new(category.clone());

        // 回收站的物理目录包含多用户 SID 和 Shell 元数据,必须使用专用扫描器保持与 Explorer 一致。
        if matches!(category, JunkCategory::RecycleBin) {
            super::recycle_bin::scan_current_user(category, &mut result);
            return result;
        }

        let scan_paths = category.get_scan_paths();
        let patterns = category.get_file_patterns();

        // 收集所有解析后的路径,去重后再扫描
        // 例如 %TEMP% 和 %TMP% 可能指向同一个目录,避免重复扫描
        let mut unique_paths: HashSet<String> = HashSet::new();
        let mut resolved_list: Vec<std::path::PathBuf> = Vec::new();

        for scan_path in scan_paths {
            for resolved_path in scan_path.resolve_all() {
                // 只做词法去重,不调用 canonicalize,避免通过根目录符号链接/联接点越界。
                if path_has_reparse_point(&resolved_path) {
                    debug!("跳过重解析点路径: {:?}", resolved_path);
                    continue;
                }
                if matches!(category, JunkCategory::WindowsTemp)
                    && !self.policy.is_safe_temp_root(&resolved_path)
                {
                    debug!("跳过非安全临时目录: {:?}", resolved_path);
                    continue;
                }
                if self.policy.is_protected_cleanup_path(&resolved_path) {
                    debug!("跳过关键保护路径: {:?}", resolved_path);
                    continue;
                }
                let Some(key) = normalize_path_key(&resolved_path) else {
                    debug!("跳过非法路径: {:?}", resolved_path);
                    continue;
                };
                if unique_paths.insert(key) {
                    resolved_list.push(resolved_path);
                } else {
                    debug!("跳过重复路径: {:?}", resolved_path);
                }
            }
        }

        for resolved_path in &resolved_list {
            debug!("扫描路径: {:?}", resolved_path);
            self.scan_path(resolved_path, category, &patterns, &mut result);
        }

        result
    }

    /// 扫描指定路径
    fn scan_path(
        &self,
        path: &Path,
        category: &JunkCategory,
        patterns: &[&str],
        result: &mut CategoryScanResult,
    ) {
        // 根目录本身或祖先为符号链接/联接点时直接跳过,且 WalkDir 不跟随根链接。
        if path_has_reparse_point(path) {
            debug!("拒绝扫描重解析点路径: {:?}", path);
            return;
        }

        // 检查路径是否存在
        if !path.exists() {
            debug!("路径不存在: {:?}", path);
            return;
        }

        // 如果是文件,直接处理
        if path.is_file() {
            if !self.policy.is_allowed_cleanup_file(path) {
                debug!("文件不在清理白名单内: {:?}", path);
                return;
            }
            if let Ok(metadata) = fs::metadata(path) {
                if let Some(file_info) = self.get_file_info(path, &metadata, category) {
                    result.add_file(file_info);
                }
            }
            return;
        }

        // 遍历目录,只统计文件,跳过目录条目避免与文件重复计数
        let walker = WalkDir::new(path)
            .max_depth(self.max_depth)
            .follow_links(false)
            .follow_root_links(false)
            .into_iter()
            .filter_entry(|e| {
                !is_reparse_point(e.path())
                    && !self.is_system_protected(e.path())
                    && !self.is_persistent_app_profile_path(e.path())
            });

        for entry in walker.filter_map(|e| e.ok()) {
            let entry_path = entry.path();

            // 跳过根目录本身
            if entry_path == path {
                continue;
            }

            // 只处理文件,跳过目录(避免 calculate_dir_size 与逐文件统计重复计数)
            if !entry.file_type().is_file() {
                continue;
            }

            // 检查是否匹配模式
            if !self.matches_patterns(entry_path, patterns) {
                continue;
            }

            if !self.policy.is_allowed_cleanup_file(entry_path) {
                continue;
            }

            // 二次防线:即便未来新增扫描根,也不要把 WebView/Chromium 的持久化 Profile 数据当垃圾。
            if self.is_persistent_app_profile_path(entry_path) {
                continue;
            }

            // 复用 DirEntry 自带元数据,避免对每个文件再做一次 fs::metadata 系统调用
            // (walkdir 在 Windows 上直接使用 FindFirstFile/FindNextFile 的目录项数据)
            let entry_metadata = match entry.metadata() {
                Ok(m) => m,
                Err(e) => {
                    debug!("无法获取文件元数据 {:?}: {}", entry_path, e);
                    continue;
                }
            };

            // 获取文件信息
            if let Some(file_info) = self.get_file_info(entry_path, &entry_metadata, category) {
                result.add_file(file_info);
            }
        }
    }

    /// 获取文件信息(仅处理文件,目录已在 scan_path 中跳过)
    ///
    /// metadata 由调用方提供:遍历目录时复用 DirEntry::metadata(),
    /// 避免对每个文件额外发起一次 fs::metadata 系统调用。
    fn get_file_info(
        &self,
        path: &Path,
        metadata: &fs::Metadata,
        category: &JunkCategory,
    ) -> Option<FileInfo> {
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "未知".to_string());

        let size = metadata.len();

        let modified_time = metadata
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);

        Some(FileInfo::new(
            path.to_string_lossy().to_string(),
            name,
            size,
            modified_time,
            false, // 始终为文件,目录不会传入此函数
            category.clone(),
        ))
    }

    /// 检查文件名是否匹配模式
    fn matches_patterns(&self, path: &Path, patterns: &[&str]) -> bool {
        // 如果模式包含 "*",匹配所有文件
        if patterns.contains(&"*") {
            return true;
        }

        let file_name = match path.file_name() {
            Some(name) => name.to_string_lossy().to_lowercase(),
            None => return false,
        };

        for pattern in patterns {
            if self.matches_glob(&file_name, pattern) {
                return true;
            }
        }

        false
    }

    /// 简单的glob模式匹配
    fn matches_glob(&self, name: &str, pattern: &str) -> bool {
        // Windows 文件名匹配不区分大小写,名称和模式必须使用同一规范化口径。
        let name = name.to_lowercase();
        let pattern = pattern.to_lowercase();

        if pattern == "*" {
            return true;
        }

        // 将单个星号视为任意长度字符串,支持前缀、后缀和中间通配符组合。
        let starts_with_wildcard = pattern.starts_with('*');
        let ends_with_wildcard = pattern.ends_with('*');
        let parts: Vec<&str> = pattern.split('*').filter(|part| !part.is_empty()).collect();
        if parts.is_empty() {
            return true;
        }

        let mut cursor = 0usize;
        for (index, part) in parts.iter().enumerate() {
            let is_first = index == 0;
            let is_last = index == parts.len() - 1;

            if is_first && !starts_with_wildcard {
                if !name[cursor..].starts_with(part) {
                    return false;
                }
                cursor += part.len();
                continue;
            }

            let Some(relative_position) = name[cursor..].find(part) else {
                return false;
            };
            let match_start = cursor + relative_position;
            if is_last && !ends_with_wildcard && !name[match_start..].ends_with(part) {
                return false;
            }
            cursor = match_start + part.len();
        }

        true
    }

    /// 检查是否为系统保护路径(不应扫描)
    pub(crate) fn is_system_protected(&self, path: &Path) -> bool {
        self.policy.is_protected_cleanup_path(path)
    }

    /// 检查是否为 WebView/Chromium 应用的持久化 Profile 数据。
    ///
    /// MSIX/Tauri/Electron/WebView2 应用常把用户状态放在 LocalCache 下,例如 Claude 的
    /// EBWebView\Default。这里面的 IndexedDB、Local Storage、各种 SQLite/LevelDB 文件
    /// 不是纯缓存,删除后会导致会话列表、应用偏好或索引丢失。
    pub(crate) fn is_persistent_app_profile_path(&self, path: &Path) -> bool {
        is_persistent_app_profile_path(path)
    }
}

/// 判断是否为 WebView/Chromium 应用的持久化 Profile 数据。
pub(crate) fn is_persistent_app_profile_path(path: &Path) -> bool {
    let path_str = path.to_string_lossy().to_lowercase();
    if !path_str.contains("\\appdata\\local\\packages\\") && !path_str.contains("\\ebwebview\\") {
        return false;
    }

    let persistent_markers = [
        "\\ebwebview\\default\\",
        "\\local storage\\",
        "\\indexeddb\\",
        "\\session storage\\",
        "\\databases\\",
        "\\file system\\",
        "\\shared_proto_db\\",
        "\\shared dictionary\\",
        "\\autofillaimodelcache\\",
        "\\autofillstrikedatabase\\",
        "\\budgetdatabase\\",
        "\\browsingtopicssitedata",
        "\\browsingtopicsstate",
        "\\bookmarkmergedsurfaceordering",
    ];

    persistent_markers
        .iter()
        .any(|marker| path_str.contains(marker))
}

impl Default for ScanEngine {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage_scan::safety_constants::test_support::{
        create_junction, remove_junction, TestLayout,
    };

    #[test]
    fn scan_skips_reparse_roots_and_nested_junctions() {
        let layout = TestLayout::new("scan_reparse");
        let policy = layout.policy();
        let external = layout.root.join("external");
        fs::create_dir_all(&external).unwrap();
        fs::write(external.join("victim.bin"), b"victim-data").unwrap();

        let cache_root = layout.local_app_data.join("D3DSCache");
        fs::create_dir_all(&cache_root).unwrap();
        fs::write(cache_root.join("good.bin"), b"good").unwrap();
        let child_junction = cache_root.join("linked");
        assert!(
            create_junction(&child_junction, &external),
            "创建临时目录联接失败"
        );

        let category = JunkCategory::GraphicsShaderCache;
        let patterns = category.get_file_patterns();
        let engine = ScanEngine::new().with_policy(policy.clone());
        let mut result = CategoryScanResult::new(category.clone());
        engine.scan_path(&cache_root, &category, &patterns, &mut result);
        assert_eq!(result.file_count, 1);
        assert!(result.files[0].path.ends_with("good.bin"));
        assert!(result
            .files
            .iter()
            .all(|file| !file.path.ends_with("victim.bin")));

        let root_junction = layout.root.join("cache_junction");
        assert!(
            create_junction(&root_junction, &cache_root),
            "创建根目录联接失败"
        );
        let mut root_result = CategoryScanResult::new(category.clone());
        engine.scan_path(&root_junction, &category, &patterns, &mut root_result);
        assert_eq!(root_result.file_count, 0, "重解析点根目录不得被跟随");

        remove_junction(&root_junction);
        remove_junction(&child_junction);
        assert!(external.join("victim.bin").exists());
    }

    #[test]
    fn scan_new_developer_cache_only_accepts_whitelisted_files() {
        let layout = TestLayout::new("scan_dev_cache");
        let policy = layout.policy();
        let cache_root = layout.local_app_data.join("npm-cache");
        let unknown_root = layout.local_app_data.join("UnknownApp");
        fs::create_dir_all(&cache_root).unwrap();
        fs::create_dir_all(&unknown_root).unwrap();
        fs::write(cache_root.join("package.tgz"), b"123456").unwrap();
        fs::write(unknown_root.join("state.db"), b"unknown").unwrap();

        let category = JunkCategory::DeveloperToolCache;
        let patterns = category.get_file_patterns();
        let engine = ScanEngine::new().with_policy(policy);
        let mut result = CategoryScanResult::new(category.clone());
        engine.scan_path(&cache_root, &category, &patterns, &mut result);
        assert_eq!(result.file_count, 1);
        assert_eq!(result.total_size, 6);
        assert!(result.files[0].path.ends_with("package.tgz"));

        let mut unknown_result = CategoryScanResult::new(category.clone());
        engine.scan_path(&unknown_root, &category, &patterns, &mut unknown_result);
        assert_eq!(unknown_result.file_count, 0);
    }

    #[test]
    fn system_user_and_persistent_profile_paths_are_protected() {
        let layout = TestLayout::new("scan_protected");
        let engine = ScanEngine::new().with_policy(layout.policy());

        assert!(engine.is_system_protected(&layout.system_root.join(r"System32\driver.sys")));
        assert!(engine.is_system_protected(&layout.user_profile.join(r"Documents\notes.txt")));
        assert!(engine.is_system_protected(
            &layout
                .local_app_data
                .join(r"Google\Chrome\User Data\Default\Login Data")
        ));
        assert!(!engine.is_system_protected(
            &layout.local_app_data.join(r"D3DSCache\shader.bin")
        ));
        assert!(is_persistent_app_profile_path(
            &layout
                .local_app_data
                .join(r"Packages\Vendor.App\LocalCache\EBWebView\Default\IndexedDB\data")
        ));
    }
}
