use crate::storage_scan::{current_user_visible_size, empty_all_recycle_bins};
use crate::storage_scan::safety_constants::{
    browser_cache_roots_from, developer_cache_roots_from, gpu_cache_roots_from, is_reparse_point,
    normalize_path_key, path_has_reparse_point, third_party_cache_roots_from, CleanupPolicy,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

fn default_risk_level() -> u8 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanItem {
    pub id: String,
    pub name: String,
    pub path: String,
    pub exists: bool,
    pub size_bytes: u64,
    pub requires_admin: bool,
    pub description: String,
    #[serde(default = "default_risk_level")]
    pub risk_level: u8,
    #[serde(default)]
    pub safety_note: String,
    /// 清理前预估文件数（仅统计白名单内普通文件）。
    #[serde(default)]
    pub estimated_files: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanResult {
    pub items: Vec<CleanItem>,
    pub total_size: u64,
    pub total_items: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanResult {
    pub success: bool,
    pub message: String,
    pub freed_bytes: u64,
    pub skipped_files: Vec<String>,
    /// 清理前预估字节数。
    #[serde(default)]
    pub estimated_bytes: u64,
    /// 清理前预估文件数。
    #[serde(default)]
    pub estimated_files: u64,
    /// 实际释放字节数（与 freed_bytes 一致，便于前端对账）。
    #[serde(default)]
    pub cleaned_bytes: u64,
    /// 实际删除文件数。
    #[serde(default)]
    pub freed_files: u64,
    /// 跳过（被占用 / 不在白名单）条目数。
    #[serde(default)]
    pub skipped_count: u64,
    /// 删除失败条目数（与跳过条目数口径一致）。
    #[serde(default)]
    pub failed_count: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum QuickCleanKind {
    Files,
    RecycleBin,
}

#[derive(Debug, Clone)]
struct CleanTarget {
    root: PathBuf,
    patterns: &'static [&'static str],
    recursive: bool,
}

#[derive(Debug, Clone)]
struct QuickCleanSpec {
    id: &'static str,
    name: &'static str,
    path_label: String,
    requires_admin: bool,
    risk_level: u8,
    description: &'static str,
    safety_note: &'static str,
    kind: QuickCleanKind,
    targets: Vec<CleanTarget>,
}

fn clean_target(
    root: PathBuf,
    patterns: &'static [&'static str],
    recursive: bool,
) -> CleanTarget {
    CleanTarget {
        root,
        patterns,
        recursive,
    }
}

fn matches_clean_pattern(name: &str, pattern: &str) -> bool {
    let name = name.to_lowercase();
    let pattern = pattern.to_lowercase();
    if pattern == "*" {
        return true;
    }
    if let Some(star) = pattern.find('*') {
        let prefix = &pattern[..star];
        let suffix = &pattern[star + 1..];
        return name.len() >= prefix.len() + suffix.len()
            && name.starts_with(prefix)
            && name.ends_with(suffix);
    }
    name == pattern
}

struct TargetEntries {
    files: Vec<(PathBuf, u64)>,
    dirs: Vec<PathBuf>,
    skipped: Vec<String>,
}

fn collect_target_entries(target: &CleanTarget, policy: &CleanupPolicy) -> TargetEntries {
    let mut entries = TargetEntries {
        files: Vec::new(),
        dirs: Vec::new(),
        skipped: Vec::new(),
    };
    let root = &target.root;

    if path_has_reparse_point(root) {
        entries.skipped.push(root.to_string_lossy().to_string());
        return entries;
    }
    let Ok(metadata) = fs::symlink_metadata(root) else {
        return entries;
    };
    if metadata.file_type().is_file() {
        let name = root
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_default();
        if target
            .patterns
            .iter()
            .any(|pattern| matches_clean_pattern(&name, pattern))
            && policy.is_allowed_cleanup_file(root)
        {
            entries.files.push((root.clone(), metadata.len()));
        }
        return entries;
    }
    if !metadata.file_type().is_dir() {
        return entries;
    }

    let max_depth = if target.recursive { 10 } else { 1 };
    let walker = walkdir::WalkDir::new(root)
        .max_depth(max_depth)
        .follow_links(false)
        .follow_root_links(false)
        .into_iter()
        .filter_entry(|entry| {
            !is_reparse_point(entry.path()) && !policy.is_protected_cleanup_path(entry.path())
        });
    let mut seen = HashSet::new();
    for entry in walker.filter_map(|entry| entry.ok()) {
        let path = entry.path();
        if path == root {
            continue;
        }
        if entry.file_type().is_dir() {
            entries.dirs.push(path.to_path_buf());
            continue;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_default();
        if !target
            .patterns
            .iter()
            .any(|pattern| matches_clean_pattern(&name, pattern))
        {
            continue;
        }
        if !policy.is_allowed_cleanup_file(path) {
            continue;
        }
        let key = normalize_path_key(path).unwrap_or_else(|| path.to_string_lossy().to_lowercase());
        if !seen.insert(key) {
            continue;
        }
        let size = entry.metadata().map(|metadata| metadata.len()).unwrap_or(0);
        entries.files.push((path.to_path_buf(), size));
    }
    entries
}

fn scan_quick_spec(spec: &QuickCleanSpec, policy: &CleanupPolicy) -> CleanItem {
    if spec.kind == QuickCleanKind::RecycleBin {
        return CleanItem {
            id: spec.id.to_string(),
            name: spec.name.to_string(),
            path: spec.path_label.clone(),
            exists: true,
            size_bytes: current_user_visible_size(),
            requires_admin: spec.requires_admin,
            description: spec.description.to_string(),
            risk_level: spec.risk_level,
            safety_note: spec.safety_note.to_string(),
            estimated_files: 0,
        };
    }

    let mut exists = false;
    let mut size_bytes = 0u64;
    let mut file_count = 0u64;
    let mut seen = HashSet::new();
    for target in &spec.targets {
        if matches!(spec.id, "temp_user" | "temp_system")
            && !policy.is_safe_temp_root(&target.root)
        {
            continue;
        }
        if !path_has_reparse_point(&target.root) && fs::symlink_metadata(&target.root).is_ok() {
            exists = true;
        }
        for (path, size) in collect_target_entries(target, policy).files {
            let key =
                normalize_path_key(&path).unwrap_or_else(|| path.to_string_lossy().to_lowercase());
            if seen.insert(key) {
                size_bytes += size;
                file_count += 1;
            }
        }
    }

    CleanItem {
        id: spec.id.to_string(),
        name: spec.name.to_string(),
        path: spec.path_label.clone(),
        exists,
        size_bytes,
        requires_admin: spec.requires_admin,
        description: spec.description.to_string(),
        risk_level: spec.risk_level,
        safety_note: spec.safety_note.to_string(),
        estimated_files: file_count,
    }
}

fn delete_one_cleanup_file(path: &Path, policy: &CleanupPolicy) -> Result<u64, String> {
    if is_reparse_point(path) || path_has_reparse_point(path) {
        return Err("符号链接/联接点已跳过".to_string());
    }
    if !policy.is_allowed_cleanup_file(path) {
        return Err("不在清理白名单内，已跳过".to_string());
    }
    let metadata = fs::symlink_metadata(path).map_err(|error| error.to_string())?;
    if !metadata.file_type().is_file() {
        return Err("非普通文件，已跳过".to_string());
    }
    fs::remove_file(path)
        .map(|_| metadata.len())
        .map_err(|error| error.to_string())
}

/// 并行删除白名单内的普通文件,返回 (释放字节数, 跳过路径列表)。
fn delete_files_parallel(paths: &[PathBuf], policy: &CleanupPolicy) -> (u64, Vec<String>) {
    const PARALLEL_THRESHOLD: usize = 256;

    if paths.len() < PARALLEL_THRESHOLD {
        let mut freed = 0u64;
        let mut skipped = Vec::new();
        for path in paths {
            match delete_one_cleanup_file(path, policy) {
                Ok(size) => freed += size,
                Err(_) => skipped.push(path.to_string_lossy().to_string()),
            }
        }
        return (freed, skipped);
    }

    use std::sync::atomic::{AtomicUsize, Ordering};

    let worker_count = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .min(4);
    let counter = AtomicUsize::new(0);

    std::thread::scope(|scope| {
        let mut handles = Vec::with_capacity(worker_count);
        for _ in 0..worker_count {
            let handle = scope.spawn(|| {
                let mut freed = 0u64;
                let mut skipped = Vec::new();
                loop {
                    let idx = counter.fetch_add(1, Ordering::Relaxed);
                    if idx >= paths.len() {
                        break;
                    }
                    let path = &paths[idx];
                    match delete_one_cleanup_file(path, policy) {
                        Ok(size) => freed += size,
                        Err(_) => skipped.push(path.to_string_lossy().to_string()),
                    }
                }
                (freed, skipped)
            });
            handles.push(handle);
        }

        let mut total_freed = 0u64;
        let mut total_skipped = Vec::new();
        for handle in handles {
            if let Ok((freed, skipped)) = handle.join() {
                total_freed += freed;
                total_skipped.extend(skipped);
            }
        }
        (total_freed, total_skipped)
    })
}

fn prune_empty_dirs(dirs: Vec<PathBuf>, policy: &CleanupPolicy, skipped: &mut Vec<String>) {
    let mut dirs = dirs;
    dirs.sort_by_key(|dir| std::cmp::Reverse(dir.components().count()));
    let mut seen = HashSet::new();
    for dir in dirs {
        let key = normalize_path_key(&dir).unwrap_or_else(|| dir.to_string_lossy().to_lowercase());
        if !seen.insert(key)
            || is_reparse_point(&dir)
            || path_has_reparse_point(&dir)
            || policy.is_protected_cleanup_path(&dir)
        {
            continue;
        }
        if fs::remove_dir(&dir).is_err() {
            let has_remaining_entries = fs::read_dir(&dir)
                .map(|mut entries| entries.next().is_some())
                .unwrap_or(false);
            if !has_remaining_entries {
                skipped.push(dir.to_string_lossy().to_string());
            }
        }
    }
}

fn run_recycle_cleanup_with<FRead, FEmpty>(
    mut read_visible_size: FRead,
    empty_recycle_bin: FEmpty,
) -> Result<(u64, Vec<String>), String>
where
    FRead: FnMut() -> u64,
    FEmpty: FnOnce() -> Result<(), String>,
{
    let before = read_visible_size();
    empty_recycle_bin()?;
    let after = read_visible_size();
    let freed = before.saturating_sub(after);
    let skipped = if after > 0 {
        vec![format!("回收站仍有 {} 未能清除", format_size(after))]
    } else {
        Vec::new()
    };
    Ok((freed, skipped))
}

fn clean_recycle_bin_now() -> Result<(u64, Vec<String>), String> {
    run_recycle_cleanup_with(current_user_visible_size, empty_all_recycle_bins)
}

const AUTO_CLEAN_MIN_FILE_AGE_SECS: u64 = 3600;

fn is_file_older_than(path: &Path, min_age_secs: u64, now_ts: i64) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else { return false };
    if !meta.file_type().is_file() { return false }
    let Ok(modified) = meta.modified() else { return false };
    let Ok(dur) = modified.duration_since(std::time::UNIX_EPOCH) else { return false };
    now_ts - (dur.as_secs() as i64) >= (min_age_secs as i64)
}

fn clean_quick_spec(spec: &QuickCleanSpec, policy: &CleanupPolicy) -> (u64, Vec<String>) {
    clean_quick_spec_filtered(spec, policy, None, 0)
}

fn clean_quick_spec_filtered(
    spec: &QuickCleanSpec,
    policy: &CleanupPolicy,
    min_age_secs: Option<u64>,
    now_ts: i64,
) -> (u64, Vec<String>) {
    if spec.kind == QuickCleanKind::RecycleBin {
        return match clean_recycle_bin_now() {
            Ok(result) => result,
            Err(error) => (0, vec![format!("清空回收站失败: {}", error)]),
        };
    }

    let mut files = Vec::new();
    let mut dirs = Vec::new();
    let mut skipped = Vec::new();
    let mut seen = HashSet::new();
    for target in &spec.targets {
        if matches!(spec.id, "temp_user" | "temp_system")
            && !policy.is_safe_temp_root(&target.root)
        {
            skipped.push(target.root.to_string_lossy().to_string());
            continue;
        }
        if spec.id == "ai_tool_cache" && !is_safe_ai_tool_cache_path(&target.root) {
            skipped.push(target.root.to_string_lossy().to_string());
            continue;
        }
        let entries = collect_target_entries(target, policy);
        skipped.extend(entries.skipped);
        dirs.extend(entries.dirs);
        for (path, _) in entries.files {
            if let Some(age) = min_age_secs {
                if !is_file_older_than(&path, age, now_ts) {
                    skipped.push(path.to_string_lossy().to_string());
                    continue;
                }
            }
            let key =
                normalize_path_key(&path).unwrap_or_else(|| path.to_string_lossy().to_lowercase());
            if seen.insert(key) {
                files.push(path);
            }
        }
    }
    let (freed, file_skipped) = delete_files_parallel(&files, policy);
    skipped.extend(file_skipped);
    prune_empty_dirs(dirs, policy, &mut skipped);
    (freed, skipped)
}

fn get_file_size(path: &Path) -> u64 {
    if is_reparse_point(path) || path_has_reparse_point(path) {
        return 0;
    }
    fs::symlink_metadata(path)
        .ok()
        .filter(|metadata| metadata.file_type().is_file())
        .map(|metadata| metadata.len())
        .unwrap_or(0)
}

fn get_temp_path() -> Option<PathBuf> {
    std::env::var_os("TEMP")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn get_local_app_data() -> Option<PathBuf> {
    dirs::data_local_dir()
}

fn get_roaming_app_data() -> Option<PathBuf> {
    dirs::data_dir()
}

fn get_local_low() -> Option<PathBuf> {
    get_local_app_data()
        .and_then(|path| path.parent().map(|parent| parent.join("LocalLow")))
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .map(PathBuf::from)
                .map(|profile| profile.join("AppData").join("LocalLow"))
        })
}

fn get_windows_dir() -> PathBuf {
    std::env::var_os("SystemRoot")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .filter(|path| {
            path.file_name()
                .map(|name| name.to_string_lossy().eq_ignore_ascii_case("windows"))
                .unwrap_or(false)
        })
        .or_else(|| {
            std::env::var_os("WINDIR")
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
                .filter(|path| {
                    path.file_name()
                        .map(|name| name.to_string_lossy().eq_ignore_ascii_case("windows"))
                        .unwrap_or(false)
                })
        })
        .unwrap_or_else(|| PathBuf::from("C:\\Windows"))
}

fn get_program_data() -> PathBuf {
    std::env::var_os("ProgramData")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .filter(|path| {
            path.file_name()
                .map(|name| name.to_string_lossy().eq_ignore_ascii_case("programdata"))
                .unwrap_or(false)
        })
        .unwrap_or_else(|| {
            get_windows_dir()
                .parent()
                .map(|root| root.join("ProgramData"))
                .unwrap_or_else(|| PathBuf::from("C:\\ProgramData"))
        })
}

fn file_spec(
    id: &'static str,
    name: &'static str,
    path_label: String,
    requires_admin: bool,
    risk_level: u8,
    description: &'static str,
    safety_note: &'static str,
    targets: Vec<CleanTarget>,
) -> QuickCleanSpec {
    QuickCleanSpec {
        id,
        name,
        path_label,
        requires_admin,
        risk_level,
        description,
        safety_note,
        kind: QuickCleanKind::Files,
        targets,
    }
}

/// AI 编程工具的明确缓存子目录（仅缓存叶子目录，不含账号配置 / 会话 / 项目历史）。
pub(crate) fn ai_tool_cache_roots(
    local: Option<&PathBuf>,
    roaming: Option<&PathBuf>,
) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    let roaming_apps: &[(&str, &[&str])] = &[
        ("Code", &["Cache", "Code Cache", "CachedData", "GPUCache"]),
        ("Cursor", &["Cache", "Code Cache", "CachedData"]),
        ("Claude", &["Cache", "Code Cache"]),
        ("Trae", &["Cache", "Code Cache", "CachedData"]),
    ];
    if let Some(roaming) = roaming {
        for (app, leaves) in roaming_apps {
            for leaf in *leaves {
                roots.push(roaming.join(app).join(leaf));
            }
        }
    }
    // npm / Yarn 统一归 dev_tool_cache 与 package_manager_cache，避免与 AI 工具缓存重叠。
    let _ = local;
    roots
}

pub(crate) fn launcher_cache_roots_from(local: Option<&Path>, roaming: Option<&Path>) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(local) = local {
        roots.push(local.join("Steam").join("htmlcache"));
        roots.push(local.join("EpicGamesLauncher").join("Saved").join("webcache"));
        roots.push(local.join("Battle.net").join("Cache"));
    }
    if let Some(roaming) = roaming {
        roots.push(roaming.join("Battle.net").join("Cache"));
        roots.push(roaming.join("uplay").join("cache"));
    }
    roots
}

pub(crate) fn package_manager_cache_roots_from(local: Option<&Path>) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(local) = local {
        // pnpm 独立缓存与内容寻址存储（与 dev_tool_cache 的 npm/pip/NuGet/Yarn 不重叠）。
        roots.push(local.join("pnpm-cache"));
        roots.push(local.join("pnpm").join("store"));
    }
    roots
}

pub(crate) fn extra_cache_and_launcher_roots() -> Vec<PathBuf> {
    let local = get_local_app_data().map(PathBuf::from);
    let roaming = get_roaming_app_data().map(PathBuf::from);
    let mut all = launcher_cache_roots_from(local.as_deref(), roaming.as_deref());
    all.extend(package_manager_cache_roots_from(local.as_deref()));
    all.extend(
        ai_tool_cache_roots(local.as_ref(), roaming.as_ref())
            .into_iter()
            .filter(|root| is_safe_ai_tool_cache_path(root)),
    );
    all
}

/// 判断某路径是否属于安全的 AI 工具缓存目录。
///
/// 仅允许已知应用下的缓存叶子目录；`.codex` 根目录、`auth.json`、会话、项目、
/// 历史记录、登录数据等一律拒绝。
pub fn is_safe_ai_tool_cache_path(path: &Path) -> bool {
    let lower = path.to_string_lossy().to_lowercase();
    for bad in [
        ".codex",
        "auth.json",
        "sessions",
        "projects",
        "history",
        "login data",
        "cookies",
        "config",
    ] {
        if lower.contains(bad) {
            return false;
        }
    }
    let leaf = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_lowercase();
    matches!(leaf.as_str(), "cache" | "code cache" | "cacheddata" | "gpucache" | "npm-cache")
}

fn build_quick_clean_specs() -> Vec<QuickCleanSpec> {
    let local = get_local_app_data();
    let roaming = get_roaming_app_data();
    let local_low = get_local_low();
    let windows = get_windows_dir();
    let program_data = get_program_data();
    let mut specs = Vec::new();

    if let Some(temp) = get_temp_path() {
        specs.push(file_spec(
            "temp_user",
            "用户临时文件",
            temp.to_string_lossy().to_string(),
            false,
            1,
            "程序运行时产生的中间文件，可安全删除",
            "仅清理用户临时目录内的普通文件；拒绝符号链接/联接点，不触碰文档、桌面、下载等用户目录。",
            vec![clean_target(temp, &["*"], true)],
        ));
    }

    let windows_temp = windows.join("Temp");
    specs.push(file_spec(
        "temp_system",
        "系统临时文件",
        windows_temp.to_string_lossy().to_string(),
        true,
        1,
        "系统级临时文件，需要管理员权限",
        "仅清理 Windows\\Temp；不触碰 System32 等系统关键目录。",
        vec![clean_target(windows_temp, &["*"], true)],
    ));

    specs.push(QuickCleanSpec {
        id: "recycle_bin",
        name: "回收站",
        path_label: "各磁盘 $Recycle.Bin".to_string(),
        requires_admin: false,
        risk_level: 3,
        description: "已删除文件的暂存区，清空后释放磁盘空间",
        safety_note: "通过 Shell 标准流程清空回收站；只统计当前用户可见条目。",
        kind: QuickCleanKind::RecycleBin,
        targets: Vec::new(),
    });

    if let Some(local) = &local {
        let explorer = local.join("Microsoft").join("Windows").join("Explorer");
        specs.push(file_spec(
            "thumbnail_cache",
            "缩略图缓存",
            explorer.to_string_lossy().to_string(),
            false,
            1,
            "图片、视频预览图缓存，删除后自动重建",
            "仅删除 thumbcache_*.db，不删除 iconcache_*.db 或其他文件。",
            vec![clean_target(explorer, &["thumbcache_*.db"], true)],
        ));

        let wer = local.join("Microsoft").join("Windows").join("WER");
        specs.push(file_spec(
            "wer_archive",
            "错误报告存档",
            wer.join("ReportArchive").to_string_lossy().to_string(),
            false,
            2,
            "程序崩溃错误报告存档",
            "仅清理 WER 报告存档，不包含用户文档、聊天记录和程序配置。",
            vec![clean_target(wer.join("ReportArchive"), &["*"], true)],
        ));
        specs.push(file_spec(
            "wer_queue",
            "错误报告队列",
            wer.join("ReportQueue").to_string_lossy().to_string(),
            false,
            2,
            "待上报的错误报告",
            "仅清理待上报的 WER 报告队列，不触碰用户配置。",
            vec![clean_target(wer.join("ReportQueue"), &["*"], true)],
        ));

        let crash_dumps = local.join("CrashDumps");
        specs.push(file_spec(
            "crash_dumps",
            "崩溃转储",
            crash_dumps.to_string_lossy().to_string(),
            false,
            2,
            "应用程序崩溃转储文件",
            "仅清理 *.dmp 崩溃转储，不含目录中的其他文件。",
            vec![clean_target(crash_dumps, &["*.dmp"], true)],
        ));

        let internet_targets = vec![
            clean_target(
                local.join("Microsoft").join("Windows").join("INetCache"),
                &["*"],
                true,
            ),
            clean_target(
                local.join("Microsoft").join("Windows").join("Caches"),
                &["*"],
                true,
            ),
        ];
        specs.push(file_spec(
            "windows_internet_cache",
            "Windows 网络缓存",
            "INetCache / Windows\\Caches".to_string(),
            false,
            1,
            "Windows 网络与系统缓存，删除后自动重建",
            "仅限 INetCache 与 Windows\\Caches；不含登录态、Cookie 和用户配置。",
            internet_targets,
        ));
    }

    let prefetch = windows.join("Prefetch");
    specs.push(file_spec(
        "prefetch",
        "预读文件",
        prefetch.to_string_lossy().to_string(),
        true,
        2,
        "程序启动预读数据，删除后首次启动略慢",
        "仅清理 Prefetch 目录内的 *.pf 文件。",
        vec![clean_target(prefetch, &["*.pf"], true)],
    ));

    let memory_dmp = windows.join("MEMORY.DMP");
    specs.push(file_spec(
        "memory_dmp",
        "完整内存转储",
        memory_dmp.to_string_lossy().to_string(),
        true,
        3,
        "蓝屏完整内存转储文件",
        "仅删除 Windows\\MEMORY.DMP 这一个文件。",
        vec![clean_target(memory_dmp, &["MEMORY.DMP"], false)],
    ));

    let minidump = windows.join("Minidump");
    specs.push(file_spec(
        "minidump",
        "蓝屏精简转储",
        minidump.to_string_lossy().to_string(),
        true,
        2,
        "蓝屏精简转储文件，排查问题后可删除",
        "仅清理 Minidump 目录内的 *.dmp 文件。",
        vec![clean_target(minidump, &["*.dmp"], true)],
    ));

    let windows_logs = windows.join("Logs");
    specs.push(file_spec(
        "windows_logs",
        "系统日志",
        windows_logs.to_string_lossy().to_string(),
        true,
        2,
        "Windows各组件运行日志",
        "仅清理 .log/.etl/.evtx 日志，明确排除 Windows\\Logs\\CBS 保护目录。",
        vec![clean_target(
            windows_logs,
            &["*.log", "*.etl", "*.evtx"],
            true,
        )],
    ));

    let wer_system = program_data.join("Microsoft").join("Windows").join("WER");
    specs.push(file_spec(
        "wer_system",
        "系统错误报告",
        "ProgramData\\Microsoft\\Windows\\WER".to_string(),
        true,
        2,
        "系统级错误报告存档与待上报队列",
        "仅清理系统 WER 的 ReportArchive、ReportQueue 和 Temp 子目录。",
        vec![
            clean_target(wer_system.join("ReportArchive"), &["*"], true),
            clean_target(wer_system.join("ReportQueue"), &["*"], true),
            clean_target(wer_system.join("Temp"), &["*"], true),
        ],
    ));

    let browser_targets = browser_cache_roots_from(local.as_deref(), roaming.as_deref())
        .into_iter()
        .map(|root| clean_target(root, &["*"], true))
        .collect::<Vec<_>>();
    if !browser_targets.is_empty() {
        specs.push(file_spec(
            "browser_cache",
            "浏览器缓存",
            "Chrome / Edge / Brave / Firefox / Opera / Vivaldi 缓存".to_string(),
            false,
            2,
            "浏览器网页资源缓存，删除后首次访问较慢",
            "仅清理明确缓存目录；不触碰书签、密码、Cookie、登录态、扩展数据库和用户配置。",
            browser_targets,
        ));
    }

    let app_targets = third_party_cache_roots_from(local.as_deref(), roaming.as_deref())
        .into_iter()
        .map(|root| clean_target(root, &["*"], true))
        .collect::<Vec<_>>();
    if !app_targets.is_empty() {
        specs.push(file_spec(
            "app_cache",
            "应用缓存",
            "Discord / Slack / Teams / VS Code / Steam / Epic / 音乐应用缓存".to_string(),
            false,
            2,
            "常见桌面应用的明确可再生缓存目录",
            "仅限应用缓存子目录；不含聊天记录、数据库、用户配置和程序安装目录。",
            app_targets,
        ));
    }

    let shader_targets = gpu_cache_roots_from(
        local.as_deref(),
        roaming.as_deref(),
        local_low.as_deref(),
        Some(program_data.as_path()),
    )
    .into_iter()
    .map(|root| clean_target(root, &["*"], true))
    .collect::<Vec<_>>();
    if !shader_targets.is_empty() {
        specs.push(file_spec(
            "shader_cache",
            "图形着色器缓存",
            "DirectX / NVIDIA / AMD / Intel 着色器缓存".to_string(),
            false,
            1,
            "DirectX、NVIDIA、AMD、Intel 着色器缓存，删除后自动重新生成",
            "仅限明确着色器缓存目录；不触碰驱动设置、程序安装目录和游戏存档。",
            shader_targets,
        ));
    }

    let dev_targets = developer_cache_roots_from(local.as_deref(), roaming.as_deref())
        .into_iter()
        .map(|root| clean_target(root, &["*"], true))
        .collect::<Vec<_>>();
    if !dev_targets.is_empty() {
        specs.push(file_spec(
            "dev_tool_cache",
            "开发工具缓存",
            "npm / pip / NuGet / Go / Yarn 缓存".to_string(),
            false,
            2,
            "开发工具下载与构建缓存，删除后需重新下载或重建",
            "仅限明确缓存目录；不含项目源码、依赖清单、全局依赖包和用户配置。",
            dev_targets,
        ));
    }

    let ai_targets = ai_tool_cache_roots(local.as_ref(), roaming.as_ref())
        .into_iter()
        .filter(|root| is_safe_ai_tool_cache_path(root))
        .map(|root| clean_target(root, &["*"], true))
        .collect::<Vec<_>>();
    // 分类常驻展示（未安装对应软件时显示 0 占用但入口可见可勾选），不再因本机目录暂缺而隐藏分类。
    specs.push(file_spec(
        "ai_tool_cache",
        "AI 工具缓存",
        "VS Code / Cursor / Claude / Trae 缓存".to_string(),
        false,
        2,
        "AI 编程与编辑器界面的可再生缓存目录",
        "仅限明确缓存子目录；不触碰账号配置、auth.json、会话、项目与历史记录。",
        ai_targets,
    ));

    let launcher_targets = launcher_cache_roots_from(local.as_deref(), roaming.as_deref())
        .into_iter()
        .map(|root| clean_target(root, &["*"], true))
        .collect::<Vec<_>>();
    specs.push(file_spec(
        "launcher_cache",
        "启动器缓存",
        "Steam / Epic / Battle.net 启动器网页与界面缓存".to_string(),
        false,
        2,
        "游戏启动器的网页与界面缓存，删除后自动重建",
        "仅清理启动器缓存子目录，不触碰游戏安装目录、存档与登录配置。",
        launcher_targets,
    ));

    let pm_targets = package_manager_cache_roots_from(local.as_deref())
        .into_iter()
        .map(|root| clean_target(root, &["*"], true))
        .collect::<Vec<_>>();
    specs.push(file_spec(
        "package_manager_cache",
        "包管理器缓存",
        "pnpm store 与包元数据缓存".to_string(),
        false,
        2,
        "包管理器下载缓存，删除后安装依赖时需重新下载",
        "仅清理 pnpm 缓存目录，不含项目 node_modules、源码与 lock 文件。",
        pm_targets,
    ));

    if let Some(temp) = get_temp_path() {
        let log_targets = vec![clean_target(temp.clone(), &["*.log"], false)];
        specs.push(file_spec(
            "old_logs",
            "旧日志",
            "临时目录顶层 .log 文件".to_string(),
            false,
            2,
            "应用遗留于临时目录的旧日志文件（自动清理跳过近 1 小时内写入的文件）",
            "仅匹配 %TEMP% 顶层 *.log 普通文件，拒绝联接点，不触碰子目录日志配置。",
            log_targets,
        ));
    }

    specs
}

#[tauri::command]
pub async fn scan_storage_items() -> Result<ScanResult, String> {
    let policy = CleanupPolicy::from_system();
    let items: Vec<CleanItem> = build_quick_clean_specs()
        .iter()
        .map(|spec| scan_quick_spec(spec, &policy))
        .collect();

    let total_size = items.iter().map(|item| item.size_bytes).sum();
    let total_items = items
        .iter()
        .filter(|item| item.exists && item.size_bytes > 0)
        .count() as u64;

    Ok(ScanResult {
        items,
        total_size,
        total_items,
    })
}

/// 「重建图标缓存」修复动作的结果。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RebuildIconCacheResult {
    /// 本次删除掉的缓存字节数
    pub freed_bytes: u64,
    /// 成功删除的缓存文件数
    pub deleted_count: u32,
    /// 删除失败的文件（几乎都是被 Explorer 占用）
    pub skipped_files: Vec<String>,
    /// 本次是否重启了资源管理器（重启会让任务栏与桌面闪一下）
    pub explorer_restarted: bool,
}

/// 当前会话里的 explorer.exe 进程号（本进程内枚举，不起子进程、没有等待）。
/// 只认和自己同一个会话的：快速用户切换时别的登录会话里也有 explorer，那个不是用户当前的桌面。
fn shell_explorer_pids() -> Vec<u32> {
    use sysinfo::{Pid, ProcessRefreshKind, RefreshKind, System};

    let sys = System::new_with_specifics(
        RefreshKind::new().with_processes(ProcessRefreshKind::new()),
    );
    let self_session = sys
        .process(Pid::from_u32(std::process::id()))
        .and_then(|p| p.session_id());
    sys.processes()
        .iter()
        .filter(|(_, p)| p.name().eq_ignore_ascii_case("explorer.exe"))
        .filter(|(_, p)| {
            self_session.map_or(true, |s| p.session_id().map_or(true, |sid| sid == s))
        })
        .map(|(pid, _)| pid.as_u32())
        .collect()
}

/// 起一个子进程并等它结束，最多等 `timeout`；超时就结束它并返回 None。
/// 输入输出一律接空设备：子进程不继承本进程的标准句柄，Rust 也因此只把这三个空句柄
/// 传下去，不会把本进程其它可继承句柄（管道、监听等）一并带给子进程。
fn run_command_bounded(cmd: &mut std::process::Command, timeout: std::time::Duration) -> Option<bool> {
    let mut child = cmd
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    let deadline = std::time::Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status.success()),
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Err(_) => return None,
        }
    }
}

/// 起一个完全脱离本进程的子进程并立即返回（输入输出接空设备，不继承句柄）。
fn spawn_detached(cmd: &mut std::process::Command) -> std::io::Result<std::process::Child> {
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.spawn()
}

/// 结束 Explorer。最多等 5 秒，等不到也不再等（Explorer 没退成时缓存文件删不掉，会进 skipped 列表）。
#[cfg(windows)]
fn terminate_shell() {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    let mut cmd = Command::new("taskkill");
    cmd.args(["/F", "/IM", "explorer.exe"]).creation_flags(0x0800_0000);
    if run_command_bounded(&mut cmd, std::time::Duration::from_secs(5)).is_none() {
        log::warn!("[icon-cache] taskkill 5 秒内没有结束，不再等待");
    }
}

#[cfg(not(windows))]
fn terminate_shell() {
    let _ = run_command_bounded(
        std::process::Command::new("taskkill"),
        std::time::Duration::from_secs(5),
    );
}

/// 结束 Explorer 之前复制出来的桌面用户令牌（主令牌），Drop 时关闭句柄。
#[cfg(windows)]
struct ShellToken(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
impl Drop for ShellToken {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

/// 结束 Explorer 之前先把它的令牌复制一份出来。之后用这个令牌把 Explorer 拉回来，
/// 新的桌面才是用户自己的普通权限；直接从本进程 spawn 的话 Explorer 会继承管理员权限，
/// 任务栏、开始菜单都成了提权进程。任何一步拿不到都返回 None，调用方退回直接启动。
#[cfg(windows)]
fn capture_shell_token(pid: u32) -> Option<ShellToken> {
    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::Security::{
        DuplicateTokenEx, SecurityImpersonation, TOKEN_ASSIGN_PRIMARY, TOKEN_DUPLICATE,
        TOKEN_QUERY, TokenPrimary,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let mut token: HANDLE = std::ptr::null_mut();
        let access = TOKEN_QUERY | TOKEN_DUPLICATE | TOKEN_ASSIGN_PRIMARY;
        let opened = OpenProcessToken(process, access, &mut token);
        windows_sys::Win32::Foundation::CloseHandle(process);
        if opened == 0 {
            return None;
        }
        let mut primary: HANDLE = std::ptr::null_mut();
        let duplicated = DuplicateTokenEx(
            token,
            access,
            std::ptr::null(),
            SecurityImpersonation,
            TokenPrimary,
            &mut primary,
        );
        windows_sys::Win32::Foundation::CloseHandle(token);
        if duplicated == 0 {
            return None;
        }
        Some(ShellToken(primary))
    }
}

/// 把本进程令牌里的一项特权置为启用（提权令牌里默认是禁用的）。失败不报错：
/// 调用方随后照样会尝试创建进程，成不成以那一步为准。
#[cfg(windows)]
fn enable_privilege(name: &str) {
    use windows_sys::Win32::Foundation::{CloseHandle, LUID};
    use windows_sys::Win32::Security::{
        AdjustTokenPrivileges, LookupPrivilegeValueW, LUID_AND_ATTRIBUTES, SE_PRIVILEGE_ENABLED,
        TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    let name: Vec<u16> = format!("{name}\0").encode_utf16().collect();
    unsafe {
        let mut token = std::ptr::null_mut();
        if OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY,
            &mut token,
        ) == 0
        {
            return;
        }
        let mut luid = LUID {
            LowPart: 0,
            HighPart: 0,
        };
        if LookupPrivilegeValueW(std::ptr::null(), name.as_ptr(), &mut luid) != 0 {
            let privileges = TOKEN_PRIVILEGES {
                PrivilegeCount: 1,
                Privileges: [LUID_AND_ATTRIBUTES {
                    Luid: luid,
                    Attributes: SE_PRIVILEGE_ENABLED,
                }],
            };
            AdjustTokenPrivileges(
                token,
                0,
                &privileges,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            );
        }
        CloseHandle(token);
    }
}

/// 用桌面用户的令牌启动 Explorer，并确认它真的起来了。
/// 新 Explorer 拿到的是登录用户的环境与普通权限，且不继承本进程的任何句柄。
/// 任何一步失败都返回 false，由调用方退回直接启动。
#[cfg(windows)]
fn spawn_shell_unelevated(token: &ShellToken) -> bool {
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::Threading::{
        CreateProcessAsUserW, CREATE_UNICODE_ENVIRONMENT, PROCESS_INFORMATION, STARTUPINFOW,
    };

    // userenv：按令牌所属用户生成环境块（Explorer 该拿到登录用户的环境，而不是本进程的）
    #[link(name = "userenv")]
    extern "system" {
        fn CreateEnvironmentBlock(block: *mut *mut c_void, token: HANDLE, inherit: i32) -> i32;
        fn DestroyEnvironmentBlock(block: *mut c_void) -> i32;
    }

    // CreateProcessAsUser 需要这两项特权处于启用状态
    enable_privilege("SeIncreaseQuotaPrivilege");
    enable_privilege("SeAssignPrimaryTokenPrivilege");

    unsafe {
        let mut env: *mut c_void = std::ptr::null_mut();
        if CreateEnvironmentBlock(&mut env, token.0, 0) != 0 {
            log::warn!("[icon-cache] CreateEnvironmentBlock 失败，退回直接启动 Explorer");
            return false;
        }
        let mut cmdline: Vec<u16> = "explorer.exe\0".encode_utf16().collect();
        let mut startup: STARTUPINFOW = std::mem::zeroed();
        startup.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
        let mut process: PROCESS_INFORMATION = std::mem::zeroed();
        let created = CreateProcessAsUserW(
            token.0,
            std::ptr::null(),
            cmdline.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            CREATE_UNICODE_ENVIRONMENT,
            env,
            std::ptr::null(),
            &startup,
            &mut process,
        );
        let error = std::io::Error::last_os_error();
        DestroyEnvironmentBlock(env);
        if created == 0 {
            log::warn!("[icon-cache] 用桌面用户令牌启动 Explorer 失败: {error}，退回直接启动");
            return false;
        }
        CloseHandle(process.hProcess);
        CloseHandle(process.hThread);
    }

    // 确认真的起来了（最多 2 秒）：进程起了却立刻退出的情况必须走兜底，不能把桌面丢在那里
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    while std::time::Instant::now() < deadline {
        if !shell_explorer_pids().is_empty() {
            return true;
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
    log::warn!("[icon-cache] Explorer 2 秒内没有起来，退回直接启动");
    false
}

/// 优先用桌面用户令牌启动 Explorer；没有令牌或启动不成返回 false
#[cfg(windows)]
fn start_shell(token: &Option<ShellToken>) -> bool {
    token
        .as_ref()
        .map_or(false, |token| spawn_shell_unelevated(token))
}

#[cfg(not(windows))]
fn start_shell(_token: &Option<()>) -> bool {
    false
}

/// 让主线程把托盘图标摘掉，并等它做完（最多 3 秒）。必须赶在结束 Explorer 之前：
/// 不然新 Explorer 的 TaskbarCreated 仍会打到还活着的托盘窗口上（见 tray::detach_for_shell_restart）。
fn detach_tray_on_main_thread(app: &tauri::AppHandle) -> bool {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    let app_for_main = app.clone();
    // 等待方超时放弃后置位：主线程稍后才轮到这次派发时看到它就什么都不做，
    // 免得图标摘了却没人负责恢复
    let gave_up = Arc::new(AtomicBool::new(false));
    let gave_up_for_main = gave_up.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    let done = app
        .run_on_main_thread(move || {
            if gave_up_for_main.load(Ordering::SeqCst) {
                return;
            }
            crate::tray::detach_for_shell_restart(&app_for_main);
            let _ = tx.send(());
        })
        .map_err(|e| format!("没能派发到主线程: {e}"))
        .and_then(|_| {
            rx.recv_timeout(std::time::Duration::from_secs(3))
                .map_err(|e| format!("主线程 3 秒内没有回话: {e}"))
        });
    if let Err(e) = done {
        gave_up.store(true, Ordering::SeqCst);
        log::warn!("[icon-cache] 摘托盘图标没有完成: {e}");
        // 极小概率上「作废」没赶在派发执行之前：保险起见排一次恢复，
        // 托盘还在时它什么都不做（见 tray::reattach_on_main 开头的判断）
        crate::tray::schedule_reattach_after_shell_restart(app);
        return false;
    }
    true
}

/// 重建系统图标与缩略图缓存 —— 修复桌面 / 资源管理器里图标、快捷方式发糊。
///
/// # 为什么会糊
/// Windows 按若干固定档位（16/32/48/256…）把图标光栅化进 `iconcache_*.db`。
/// 缓存被清过一次却没干净重建时，Explorer 只能退回低档位的位图再按当前显示
/// 缩放放大，桌面图标与快捷方式就整片发虚。本机是自定义 124% 缩放
/// （LogPixels=119，非 96/120/144 这些标准档），对缓存里那一档的原始分辨率
/// 更敏感，所以更需要一次干净重画。
///
/// # 为什么必须重启 Explorer
/// 缓存文件常被 Explorer 持有句柄，不先退出就删不掉；就算删掉，Explorer 也不会
/// 主动重画已经显示出来的图标。流程因此是：退出 Explorer -> 删干净 -> 拉起来，
/// 让它按当前缩放从零重画一次。
///
/// # 副作用与红线
/// 任务栏与桌面会短暂消失约 1~2 秒（前端必须二次确认后再调用）。
/// 只删 `%LOCALAPPDATA%` 下的图标/缩略图缓存，**不改注册表、不改系统缩放、
/// 不新建系统服务、不碰任何端口**；Explorer 只在原本就在运行时才拉回来，
/// 用户本来就没运行 Explorer 的话不会替他启动。
///
/// # 线程与主界面
/// 整条链路都是阻塞等待，放在 spawn_blocking 线程上跑，不碰主线程。结束 Explorer 之前
/// 先让主线程把托盘图标摘掉，Explorer 回来、任务栏恢复应答后再加回去：新 Explorer 冷重建
/// 图标缓存期间任务栏线程长时间不泵消息，主线程这时去同步登记托盘就会整个卡住
/// （现场日志：主线程超过 10 秒没处理消息）。Explorer 用结束前复制的桌面用户令牌启动，
/// 不再以管理员权限运行。
#[tauri::command]
pub async fn rebuild_icon_cache(app: tauri::AppHandle) -> Result<RebuildIconCacheResult, String> {
    use std::sync::atomic::Ordering;

    // 同一时刻只允许一次重建：中间会摘托盘、结束 Explorer，重入会乱
    if ICON_CACHE_REBUILD_RUNNING.swap(true, Ordering::SeqCst) {
        return Err("正在重建图标缓存，请稍候".to_string());
    }
    let _reset_guard = RebuildRunningGuard;
    tauri::async_runtime::spawn_blocking(move || rebuild_icon_cache_blocking(&app))
        .await
        .map_err(|e| format!("重建任务调度失败: {e}"))?
}

/// 见 `rebuild_icon_cache`
static ICON_CACHE_REBUILD_RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 作用域结束（含 panic 展开）时把「重建进行中」清掉
struct RebuildRunningGuard;

impl Drop for RebuildRunningGuard {
    fn drop(&mut self) {
        ICON_CACHE_REBUILD_RUNNING.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

/// Explorer 重启窗口内为 true：图标提取命令见到它直接失败（fail fast）
static SHELL_RESTARTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Explorer 是否正被「重建图标缓存」结束 / 还没起来。
/// 这期间 shell 图标接口（系统图像列表、SHGetFileInfo）最坏会长时间不返回，
/// 图标提取命令据此直接返回空，不去碰它们（见 startup_manager::extract_icon_data_uri_at_size）。
pub(crate) fn shell_restarting() -> bool {
    SHELL_RESTARTING.load(std::sync::atomic::Ordering::SeqCst)
}

/// 作用域结束（含提前返回、panic 展开）时把 SHELL_RESTARTING 清掉
struct ShellRestartingGuard;

impl Drop for ShellRestartingGuard {
    fn drop(&mut self) {
        SHELL_RESTARTING.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

/// 重建系统图标与缩略图缓存的同步实现（由 `rebuild_icon_cache` 放到 spawn_blocking 线程上执行）
fn rebuild_icon_cache_blocking(app: &tauri::AppHandle) -> Result<RebuildIconCacheResult, String> {
    use std::process::Command;

    let local = get_local_app_data().ok_or_else(|| "无法获取本地应用数据目录".to_string())?;
    let explorer_dir = local.join("Microsoft").join("Windows").join("Explorer");
    if path_has_reparse_point(&explorer_dir) {
        return Err("图标缓存目录包含符号链接/联接点，已拒绝重建".to_string());
    }

    // 1) Explorer 还活着时先枚举目标；退出后再读目录会拿不到这些条目。
    let mut targets: Vec<PathBuf> = Vec::new();
    {
        let mut push = |p: PathBuf| {
            let is_plain_file = !path_has_reparse_point(&p)
                && fs::symlink_metadata(&p)
                    .map(|metadata| metadata.file_type().is_file())
                    .unwrap_or(false);
            if is_plain_file && !targets.contains(&p) {
                targets.push(p);
            }
        };
        push(local.join("IconCache.db"));
        push(local.join("IconCache.db.backup"));
        if let Ok(entries) = fs::read_dir(&explorer_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if is_reparse_point(&p)
                    || !fs::symlink_metadata(&p)
                        .map(|metadata| metadata.file_type().is_file())
                        .unwrap_or(false)
                {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if (name.starts_with("iconcache") || name.starts_with("thumbcache"))
                    && name.ends_with(".db")
                {
                    push(p);
                }
            }
        }
    }

    if targets.is_empty() {
        return Err("没有找到图标或缩略图缓存文件，无需重建".to_string());
    }

    // 2) 退出 Explorer 释放句柄。顺序不能乱：先留令牌、摘托盘，最后才结束 Explorer。
    let explorer_was_running = !shell_explorer_pids().is_empty();
    log::info!(
        "[icon-cache] 开始重建：{} 个缓存文件待删，Explorer 运行中={}",
        targets.len(),
        explorer_was_running
    );
    #[cfg(windows)]
    let shell_token = if explorer_was_running {
        shell_explorer_pids()
            .first()
            .and_then(|pid| capture_shell_token(*pid))
    } else {
        None
    };
    #[cfg(not(windows))]
    let shell_token: Option<()> = None;
    if explorer_was_running {
        // 摘托盘没有完成就不动 Explorer：宁可这次重建失败，也不让主界面卡死
        if !detach_tray_on_main_thread(app) {
            return Err("界面线程繁忙，暂时无法重建图标缓存，请稍后重试".to_string());
        }
        // 从这里到本函数返回，Explorer 处于「已结束 / 刚起来」状态：图标提取一律 fail fast
        SHELL_RESTARTING.store(true, std::sync::atomic::Ordering::SeqCst);
        let _shell_guard = ShellRestartingGuard;
        terminate_shell();
        // 等 Explorer 真的退出（它握着缓存文件的句柄，不退就删不掉）；最多等 3 秒
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while !shell_explorer_pids().is_empty() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        log::info!("[icon-cache] Explorer 已结束");
    }

    // 3) 删干净
    let mut freed = 0u64;
    let mut deleted_count = 0u32;
    let mut skipped: Vec<String> = Vec::new();
    for p in &targets {
        if is_reparse_point(p) || path_has_reparse_point(p) {
            skipped.push(format!("{}（符号链接/联接点已跳过）", p.to_string_lossy()));
            continue;
        }
        let size = get_file_size(p);
        match fs::remove_file(p) {
            Ok(_) => {
                freed += size;
                deleted_count += 1;
            }
            Err(e) => skipped.push(format!("{}（{e}）", p.to_string_lossy())),
        }
    }

    log::info!(
        "[icon-cache] 缓存已删除：{} 个，释放 {} 字节，跳过 {} 个",
        deleted_count,
        freed,
        skipped.len()
    );

    // 4) 把 Explorer 拉回来 —— 放在返回错误之前，保证任何失败路径都不会把
    //    用户的桌面丢在那里不启动。先试普通权限（桌面用户令牌），不成再直接启动。
    let mut explorer_restarted = false;
    if explorer_was_running {
        explorer_restarted = true;
        if shell_explorer_pids().is_empty() {
            let unelevated = start_shell(&shell_token);
            if !unelevated {
                if spawn_detached(&mut Command::new("explorer.exe")).is_err() {
                    let mut fallback = Command::new("cmd.exe");
                    fallback.args(["/c", "start", "", "explorer.exe"]);
                    let _ = spawn_detached(&mut fallback);
                }
            }
            log::info!(
                "[icon-cache] Explorer 已启动（{}）",
                if unelevated {
                    "普通权限"
                } else {
                    "回退：以本进程权限"
                }
            );
        }
        // 托盘图标等任务栏恢复应答后再回主线程加回来；等的过程在后台线程，不占主线程
        crate::tray::schedule_reattach_after_shell_restart(app);
    }

    if deleted_count == 0 {
        return Err(format!(
            "{} 个缓存文件全部被占用，未能删除；已保持原状。可稍后重试。",
            targets.len()
        ));
    }

    Ok(RebuildIconCacheResult {
        freed_bytes: freed,
        deleted_count,
        skipped_files: skipped,
        explorer_restarted,
    })
}

fn dedupe_item_ids(item_ids: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    item_ids
        .into_iter()
        .filter(|id| seen.insert(id.clone()))
        .collect()
}

fn clean_item_ids_with_specs(
    item_ids: Vec<String>,
    specs: &[QuickCleanSpec],
    policy: &CleanupPolicy,
) -> (u64, Vec<String>) {
    clean_item_ids_with_specs_filtered(item_ids, specs, policy, None, 0)
}

fn clean_item_ids_with_specs_filtered(
    item_ids: Vec<String>,
    specs: &[QuickCleanSpec],
    policy: &CleanupPolicy,
    min_age_secs: Option<u64>,
    now_ts: i64,
) -> (u64, Vec<String>) {
    let mut total_freed = 0u64;
    let mut all_skipped: Vec<String> = Vec::new();

    for id in dedupe_item_ids(item_ids) {
        let Some(spec) = specs.iter().find(|spec| spec.id == id) else {
            continue;
        };
        let (freed, skipped) = clean_quick_spec_filtered(spec, policy, min_age_secs, now_ts);
        total_freed += freed;
        all_skipped.extend(skipped);
    }
    (total_freed, all_skipped)
}

#[tauri::command]
pub async fn clean_storage_items(item_ids: Vec<String>) -> Result<CleanResult, String> {
    let policy = CleanupPolicy::from_system();
    let specs = build_quick_clean_specs();

    // 清理前预估：按勾选分类扫描白名单内文件数与字节数。
    let selected: Vec<&QuickCleanSpec> = dedupe_item_ids(item_ids.clone())
        .iter()
        .filter_map(|id| specs.iter().find(|spec| spec.id == *id))
        .collect();
    let estimated_bytes = selected
        .iter()
        .map(|spec| scan_quick_spec(spec, &policy).size_bytes)
        .sum::<u64>();
    let estimated_files = selected
        .iter()
        .map(|spec| scan_quick_spec(spec, &policy).estimated_files)
        .sum::<u64>();

    let (total_freed, all_skipped) = clean_item_ids_with_specs(item_ids, &specs, &policy);
    let skipped_count = all_skipped.len() as u64;
    let freed_files = estimated_files.saturating_sub(skipped_count);

    let message = if all_skipped.is_empty() {
        format_size_message(total_freed)
    } else {
        format!(
            "清理完成，释放 {}。跳过 {} 个被占用文件",
            format_size(total_freed),
            all_skipped.len()
        )
    };

    Ok(CleanResult {
        success: true,
        message,
        freed_bytes: total_freed,
        skipped_files: all_skipped,
        estimated_bytes,
        estimated_files,
        cleaned_bytes: total_freed,
        freed_files,
        skipped_count,
        failed_count: skipped_count,
    })
}

#[tauri::command]
pub async fn empty_recycle_bin_cmd() -> Result<CleanResult, String> {
    let (freed, skipped) =
        clean_recycle_bin_now().map_err(|error| format!("清空回收站失败: {}", error))?;
    let message = if freed == 0 && skipped.is_empty() {
        "回收站本来为空".to_string()
    } else if skipped.is_empty() {
        format!("回收站已清空，释放 {}", format_size(freed))
    } else {
        format!(
            "回收站清理完成，释放 {}；{}",
            format_size(freed),
            skipped.join("；")
        )
    };
    Ok(CleanResult {
        success: true,
        message,
        freed_bytes: freed,
        skipped_files: skipped,
        estimated_bytes: freed,
        estimated_files: 1,
        cleaned_bytes: freed,
        freed_files: 1,
        skipped_count: 0,
        failed_count: 0,
    })
}

fn format_size(bytes: u64) -> String {
    if bytes < 1024 {
        format!("{} B", bytes)
    } else if bytes < 1024 * 1024 {
        format!("{:.1} KB", bytes as f64 / 1024.0)
    } else if bytes < 1024 * 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    } else {
        format!("{:.2} GB", bytes as f64 / (1024.0 * 1024.0 * 1024.0))
    }
}

fn format_size_message(bytes: u64) -> String {
    if bytes == 0 {
        "没有需要清理的文件".to_string()
    } else {
        format!("清理完成，释放 {}", format_size(bytes))
    }
}

// ---------------------------------------------------------------------------
// 自动清理设置（定时 / 空闲 / 磁盘阈值）与占用进程查询
// ---------------------------------------------------------------------------

fn default_interval_minutes() -> u64 {
    60
}

/// 自动清理设置；仅允许安全分类白名单，默认关闭。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutoCleanSettings {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_interval_minutes")]
    pub interval_minutes: u64,
    /// 空闲多少分钟后才允许自动清理；0 表示不启用空闲条件。
    #[serde(default)]
    pub idle_minutes: u64,
    /// 可用空间低于该阈值（GB）才触发；0 表示不启用磁盘阈值条件。
    #[serde(default)]
    pub free_threshold_gb: f64,
    /// 允许自动清理的安全分类 id 白名单。
    #[serde(default)]
    pub safe_categories: Vec<String>,
}

impl Default for AutoCleanSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            interval_minutes: default_interval_minutes(),
            idle_minutes: 0,
            free_threshold_gb: 0.0,
            safe_categories: Vec::new(),
        }
    }
}

/// 纯判定：是否应触发一次自动清理。
///
/// 语义：
/// - 开关关闭 => false；
/// - 距上次运行不足间隔 => false；
/// - 启用空闲条件且当前空闲时长不足 => false；
/// - 启用磁盘阈值且可用空间仍高于阈值 => false；
/// - 其余情况 => true。
pub fn should_auto_clean(
    now_ts: i64,
    last_run_ts: i64,
    idle_secs: u64,
    free_gb: f64,
    settings: &AutoCleanSettings,
) -> bool {
    if !settings.enabled {
        return false;
    }
    let interval_secs = (settings.interval_minutes.max(1)) * 60;
    if now_ts.saturating_sub(last_run_ts) < interval_secs as i64 {
        return false;
    }
    if settings.idle_minutes > 0 && idle_secs < settings.idle_minutes * 60 {
        return false;
    }
    if settings.free_threshold_gb > 0.0 && free_gb > settings.free_threshold_gb {
        return false;
    }
    true
}

static AUTO_CLEAN_TEST_DIR: std::sync::OnceLock<std::sync::Mutex<Option<PathBuf>>> = std::sync::OnceLock::new();

fn auto_clean_dir() -> Option<PathBuf> {
    if let Some(dir) = AUTO_CLEAN_TEST_DIR
        .get_or_init(|| std::sync::Mutex::new(None))
        .lock()
        .unwrap()
        .clone()
    {
        return Some(dir);
    }
    dirs::data_dir().map(|dir| dir.join("LunathBox"))
}

fn auto_clean_settings_path() -> Option<PathBuf> {
    auto_clean_dir().map(|dir| dir.join("auto-clean-settings.json"))
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct AutoCleanState {
    #[serde(default)]
    last_run_ts: i64,
}

fn auto_clean_state_path() -> Option<PathBuf> {
    auto_clean_dir().map(|dir| dir.join("auto-clean-state.json"))
}

fn read_auto_clean_last_run() -> i64 {
    let Some(path) = auto_clean_state_path() else { return 0 };
    fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice::<AutoCleanState>(&b).ok())
        .map(|s| s.last_run_ts)
        .unwrap_or(0)
}

fn write_auto_clean_last_run(ts: i64) {
    let Some(path) = auto_clean_state_path() else { return };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string(&AutoCleanState { last_run_ts: ts }) {
        let tmp = path.with_extension("json.tmp");
        if fs::write(&tmp, json).is_ok() {
            let _ = fs::rename(&tmp, &path);
        }
    }
}

#[cfg(windows)]
#[repr(C)]
struct LastInputInfo {
    cb_size: u32,
    dw_time: u32,
}

#[cfg(windows)]
#[link(name = "user32")]
extern "system" {
    fn GetLastInputInfo(plii: *mut LastInputInfo) -> i32;
}

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn GetTickCount() -> u32;
}

#[cfg(windows)]
fn system_idle_seconds() -> u64 {
    let mut info = LastInputInfo {
        cb_size: std::mem::size_of::<LastInputInfo>() as u32,
        dw_time: 0,
    };
    unsafe {
        if GetLastInputInfo(&mut info) != 0 {
            return GetTickCount().wrapping_sub(info.dw_time) as u64 / 1000;
        }
    }
    0
}

#[cfg(not(windows))]
fn system_idle_seconds() -> u64 { 0 }

fn system_drive_free_gb() -> f64 {
    let disks = sysinfo::Disks::new_with_refreshed_list();
    let c_root = Path::new("C:\\");
    for d in disks.list() {
        if d.mount_point() == c_root {
            return d.available_space() as f64 / 1_000_000_000.0;
        }
    }
    disks
        .list()
        .first()
        .map(|d| d.available_space() as f64 / 1_000_000_000.0)
        .unwrap_or(0.0)
}

/// 过滤自动清理勾选项：只允许当前内置快速清理规格表中存在的安全 id。
pub fn select_auto_clean_ids(settings: &AutoCleanSettings, specs: &[QuickCleanSpec]) -> Vec<String> {
    settings
        .safe_categories
        .iter()
        .filter(|id| specs.iter().any(|s| s.id == id.as_str()))
        .cloned()
        .collect::<Vec<_>>()
}

#[derive(Debug, Clone, Serialize)]
pub struct AutoCleanTickResult {
    pub triggered: bool,
    pub freed_bytes: u64,
    pub skipped_count: u64,
    pub reason: String,
}

fn read_last_run_from_file(path: Option<&std::path::Path>) -> i64 {
    let Some(p) = path else { return 0 };
    fs::read(p)
        .ok()
        .and_then(|b| serde_json::from_slice::<AutoCleanState>(&b).ok())
        .map(|s| s.last_run_ts)
        .unwrap_or(0)
}

fn write_last_run_to_file(path: Option<&std::path::Path>, ts: i64) -> Result<(), String> {
    let Some(p) = path else { return Err("无法获取自动清理状态路径".to_string()) };
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string(&AutoCleanState { last_run_ts: ts }).map_err(|e| e.to_string())?;
    let tmp = p.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(|e| e.to_string())?;
    fs::rename(&tmp, p).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn run_auto_clean_tick_blocking() -> Result<AutoCleanTickResult, String> {
    let Some(path) = auto_clean_settings_path() else {
        return Err("无法获取应用数据目录".to_string());
    };
    let settings = match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice::<AutoCleanSettings>(&bytes)
            .map_err(|e| format!("自动清理设置解析失败: {e}"))?,
        Err(_) => AutoCleanSettings::default(),
    };
    let now_ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    run_auto_clean_tick_with(
        &settings,
        &build_quick_clean_specs(),
        &CleanupPolicy::from_system(),
        system_idle_seconds(),
        system_drive_free_gb(),
        now_ts,
        auto_clean_state_path().as_deref(),
    )
}

/// 可注入时钟与规格表的调度 tick：满足阈值时真删过期临时文件，跳过近期文件与受保护目录。
fn run_auto_clean_tick_with(
    settings: &AutoCleanSettings,
    specs: &[QuickCleanSpec],
    policy: &CleanupPolicy,
    idle_secs: u64,
    free_gb: f64,
    now_ts: i64,
    state_path: Option<&std::path::Path>,
) -> Result<AutoCleanTickResult, String> {
    let last_run = read_last_run_from_file(state_path);
    if !should_auto_clean(now_ts, last_run, idle_secs, free_gb, settings) {
        return Ok(AutoCleanTickResult {
            triggered: false,
            freed_bytes: 0,
            skipped_count: 0,
            reason: "未满足自动清理条件".to_string(),
        });
    }
    let ids = select_auto_clean_ids(settings, specs);
    if ids.is_empty() {
        return Ok(AutoCleanTickResult {
            triggered: false,
            freed_bytes: 0,
            skipped_count: 0,
            reason: "未选择安全自动清理分类".to_string(),
        });
    }
    let (freed, skipped) =
        clean_item_ids_with_specs_filtered(ids, specs, policy, Some(AUTO_CLEAN_MIN_FILE_AGE_SECS), now_ts);
    write_last_run_to_file(state_path, now_ts)?;
    Ok(AutoCleanTickResult {
        triggered: true,
        freed_bytes: freed,
        skipped_count: skipped.len() as u64,
        reason: "已按安全分类执行自动清理".to_string(),
    })
}

#[tauri::command]
pub async fn run_auto_clean_tick() -> Result<AutoCleanTickResult, String> {
    tauri::async_runtime::spawn_blocking(run_auto_clean_tick_blocking)
        .await
        .map_err(|e| format!("自动清理任务异常: {e}"))?
}

#[tauri::command]
pub async fn get_auto_clean_settings() -> Result<AutoCleanSettings, String> {
    let Some(path) = auto_clean_settings_path() else {
        return Ok(AutoCleanSettings::default());
    };
    let Ok(bytes) = fs::read(&path) else {
        return Ok(AutoCleanSettings::default());
    };
    serde_json::from_slice::<AutoCleanSettings>(&bytes)
        .map_err(|e| format!("自动清理设置解析失败: {e}"))
}

#[tauri::command]
pub async fn set_auto_clean_settings(settings: AutoCleanSettings) -> Result<(), String> {
    let Some(path) = auto_clean_settings_path() else {
        return Err("无法获取应用数据目录".to_string());
    };
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建设置目录失败: {e}"))?;
    }
    let serialized = serde_json::to_string_pretty(&settings)
        .map_err(|e| format!("序列化设置失败: {e}"))?;
    // 临时文件 + 原子替换，避免写入中断留下损坏 JSON。
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serialized).map_err(|e| format!("写入临时设置失败: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("替换设置文件失败: {e}"))?;
    Ok(())
}

/// 占用进程信息（由 Restart Manager 查询，或按 PID 兜底解析）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LockOwner {
    pub pid: u32,
    pub name: String,
    pub path: String,
}

#[cfg(windows)]
#[repr(C)]
struct RmUniqueProcess {
    dw_process_id: u32,
    dw_session_id: u32,
    system_time: [u16; 8],
}

#[cfg(windows)]
#[repr(C)]
struct RmProcessInfo {
    process: RmUniqueProcess,
    str_app_name: [u16; 256],
    str_service_short_name: [u16; 64],
    application_type: i32,
    app_status: u32,
    ts_session_id: u32,
    b_restartable: i32,
}

#[cfg(windows)]
#[link(name = "rstrtmgr")]
extern "system" {
    fn RmStartSession(
        p_session_handle: *mut u32,
        dw_flags: u32,
        str_session_key: *mut u16,
    ) -> i32;
    fn RmRegisterResources(
        p_session_handle: u32,
        n_files: u32,
        rgs_filenames: *const *const u16,
        n_applications: u32,
        rg_applications: *const std::ffi::c_void,
        n_services: u32,
        rgs_service_names: *const std::ffi::c_void,
    ) -> i32;
    fn RmGetList(
        p_session_handle: u32,
        pn_proc_info_needed: *mut u32,
        pn_proc_info: *mut u32,
        rg_affected_apps: *mut RmProcessInfo,
        lpdw_reboot_reasons: *mut u32,
    ) -> i32;
    fn RmEndSession(p_session_handle: u32) -> i32;
}

#[cfg(windows)]
fn wide_string(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn decode_utf16(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

#[cfg(windows)]
fn resolve_process_name(pid: u32, rm_name: &str) -> (String, String) {
    use sysinfo::{Pid, ProcessRefreshKind, RefreshKind, System};
    let sys = System::new_with_specifics(RefreshKind::new().with_processes(ProcessRefreshKind::new()));
    if let Some(proc) = sys.process(Pid::from_u32(pid)) {
        let name = proc.name().to_string();
        let exe = proc.exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
        if !name.is_empty() {
            return (name, exe);
        }
    }
    (rm_name.to_string(), String::new())
}

#[cfg(windows)]
struct RmSessionGuard(u32);

#[cfg(windows)]
impl Drop for RmSessionGuard {
    fn drop(&mut self) {
        unsafe { RmEndSession(self.0) };
    }
}

#[cfg(windows)]
fn lookup_locked_processes_blocking(paths: &[String]) -> Result<Vec<LockOwner>, String> {
    const MAX_PATHS: usize = 64;
    let paths: Vec<&str> = paths.iter().map(|p| p.as_str()).take(MAX_PATHS).collect();
    if paths.is_empty() {
        return Ok(Vec::new());
    }

    let mut handle: u32 = 0;
    let mut session_key = [0u16; 256];
    let start = unsafe { RmStartSession(&mut handle, 0, session_key.as_mut_ptr()) };
    if start != 0 {
        return Err(format!("Restart Manager 会话启动失败: {start}"));
    }
    let _session = RmSessionGuard(handle);

    let wide: Vec<Vec<u16>> = paths.iter().map(|p| wide_string(p)).collect();
    let ptrs: Vec<*const u16> = wide.iter().map(|w| w.as_ptr()).collect();

    let reg = unsafe {
        RmRegisterResources(
            handle,
            ptrs.len() as u32,
            ptrs.as_ptr(),
            0,
            std::ptr::null(),
            0,
            std::ptr::null(),
        )
    };
    if reg != 0 {
        return Err(format!("Restart Manager 注册资源失败: {reg}"));
    }

    let mut needed: u32 = 0;
    let mut count: u32 = 0;
    let mut reboot_reason: u32 = 0;
    let status = unsafe {
        RmGetList(
            handle,
            &mut needed,
            &mut count,
            std::ptr::null_mut(),
            &mut reboot_reason,
        )
    };
    if status != 234 && status != 0 {
        return Err(format!("Restart Manager 查询失败: {status}"));
    }

    let mut owners: Vec<LockOwner> = Vec::new();
    if needed == 0 {
        return Ok(owners);
    }
    let mut infos: Vec<RmProcessInfo> = Vec::with_capacity(needed as usize);
    infos.resize_with(needed as usize, || RmProcessInfo {
        process: RmUniqueProcess {
            dw_process_id: 0,
            dw_session_id: 0,
            system_time: [0; 8],
        },
        str_app_name: [0; 256],
        str_service_short_name: [0; 64],
        application_type: 0,
        app_status: 0,
        ts_session_id: 0,
        b_restartable: 0,
    });
    count = needed;
    let status = unsafe {
        RmGetList(
            handle,
            &mut needed,
            &mut count,
            infos.as_mut_ptr(),
            &mut reboot_reason,
        )
    };
    if status != 0 {
        return Err(format!("Restart Manager 读取占用进程失败: {status}"));
    }

    let mut seen = std::collections::HashSet::new();
    for info in &infos[..count as usize] {
        let pid = info.process.dw_process_id;
        if pid == 0 || !seen.insert(pid) {
            continue;
        }
        let rm_name = decode_utf16(&info.str_app_name);
        let (name, path) = resolve_process_name(pid, &rm_name);
        owners.push(LockOwner { pid, name, path });
    }
    Ok(owners)
}

#[cfg(not(windows))]
fn lookup_locked_processes_blocking(_paths: &[String]) -> Result<Vec<LockOwner>, String> {
    Ok(Vec::new())
}

/// 查询占用给定文件/目录的进程。仅查询，不结束任何进程。
#[tauri::command]
pub async fn lookup_locked_processes(paths: Vec<String>) -> Result<Vec<LockOwner>, String> {
    tauri::async_runtime::spawn_blocking(move || lookup_locked_processes_blocking(&paths))
        .await
        .map_err(|e| format!("占用进程查询失败: {e}"))?
}

/// 前端用户二次确认后结束指定进程（后端绝不自动调用）。
#[tauri::command]
pub async fn terminate_confirmed_processes(pids: Vec<u32>) -> Result<Vec<u32>, String> {
    use sysinfo::{Pid, ProcessRefreshKind, RefreshKind, System};
    let mut sys = System::new_with_specifics(RefreshKind::new().with_processes(ProcessRefreshKind::new()));
    sys.refresh_processes();
    let mut terminated = Vec::new();
    for pid in pids {
        if let Some(proc) = sys.process(Pid::from_u32(pid)) {
            if proc.kill() {
                terminated.push(pid);
            }
        }
    }
    Ok(terminated)
}

#[cfg(test)]
mod tests {
    #[test]
    fn deep_category_roots_are_in_cleanup_policy_whitelist() {
        let policy = crate::storage_scan::safety_constants::CleanupPolicy::from_system();
        if let Some(local) = std::env::var_os("LOCALAPPDATA").map(std::path::PathBuf::from) {
            assert!(policy.is_allowed_cleanup_file(&local.join("pnpm-cache").join("files").join("00").join("sample-index.json")));
            assert!(policy.is_allowed_cleanup_file(&local.join("CrashDumps").join("sample.dmp")));
            assert!(policy.is_allowed_cleanup_file(&local.join("Steam").join("htmlcache").join("data_0")));
        }
        if let Some(roaming) = std::env::var_os("APPDATA").map(std::path::PathBuf::from) {
            assert!(policy.is_allowed_cleanup_file(&roaming.join("Cursor").join("Cache").join("cache_1")));
            assert!(!crate::storage_clean::is_safe_ai_tool_cache_path(&roaming.join(".codex").join("auth.json")));
        }
    }    use super::*;
    use crate::storage_scan::safety_constants::test_support::{
        create_junction, remove_junction, TestLayout,
    };

    #[test]
    fn auto_clean_tick_respects_enabled_interval_and_safe_filter() {
        let tmp = std::env::temp_dir().join(format!("lb-autoclean-test-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        *AUTO_CLEAN_TEST_DIR.get_or_init(|| std::sync::Mutex::new(None)).lock().unwrap() = Some(tmp.clone());
        // 默认关闭 -> 不触发
        assert!(!run_auto_clean_tick_blocking().unwrap().triggered);
        let specs = build_quick_clean_specs();
        let valid_id = specs.first().unwrap().id.to_string();
        let settings = AutoCleanSettings {
            enabled: true,
            interval_minutes: 60,
            idle_minutes: 0,
            free_threshold_gb: 0.0,
            safe_categories: vec![valid_id.clone(), "../danger".to_string()],
        };
        set_auto_clean_settings_sync_for_test(&settings);
        let ids = select_auto_clean_ids(&settings, &specs);
        assert_eq!(ids, vec![valid_id.clone()]);
        write_auto_clean_last_run(4_000_000_000);
        // 刚运行过（距上次时间不足间隔）-> 不触发真实清理
        assert!(!run_auto_clean_tick_blocking().unwrap().triggered);
        assert_eq!(read_auto_clean_last_run(), 4_000_000_000);
        *AUTO_CLEAN_TEST_DIR.get().unwrap().lock().unwrap() = None;
        std::fs::remove_dir_all(&tmp).ok();
    }

    fn set_auto_clean_settings_sync_for_test(settings: &AutoCleanSettings) {
        let path = auto_clean_settings_path().unwrap();
        std::fs::write(path, serde_json::to_string(settings).unwrap()).unwrap();
    }

    fn test_spec(
        id: &'static str,
        root: PathBuf,
        patterns: &'static [&'static str],
    ) -> QuickCleanSpec {
        file_spec(
            id,
            "测试缓存",
            root.to_string_lossy().to_string(),
            false,
            1,
            "测试用明确缓存",
            "仅测试临时目录",
            vec![clean_target(root, patterns, true)],
        )
    }

    #[test]
    fn quick_specs_include_new_groups_and_no_whole_drive_thumbs_db() {
        let specs = build_quick_clean_specs();
        let ids: Vec<&str> = specs.iter().map(|spec| spec.id).collect();
        for expected in [
            "temp_user",
            "temp_system",
            "recycle_bin",
            "windows_internet_cache",
            "app_cache",
            "shader_cache",
            "dev_tool_cache",
            "wer_system",
        ] {
            assert!(ids.contains(&expected), "快速清理缺少分类: {}", expected);
        }
        assert!(!ids.contains(&"thumbs_db"), "不得保留整盘 Thumbs.db 清理入口");
        for spec in specs {
            assert!((1..=5).contains(&spec.risk_level));
            assert!(!spec.safety_note.is_empty());
            if spec.kind == QuickCleanKind::Files {
                assert!(!spec.targets.is_empty());
            }
        }
    }

    #[test]
    fn new_shader_cache_can_be_scanned_and_cleaned_without_unknown_files() {
        let layout = TestLayout::new("clean_shader");
        let policy = layout.policy();
        let cache_root = layout.local_app_data.join("D3DSCache");
        let settings_root = layout.local_app_data.join(r"NVIDIA\Settings");
        fs::create_dir_all(&cache_root).unwrap();
        fs::create_dir_all(&settings_root).unwrap();
        let shader = cache_root.join("shader.bin");
        let sensitive = cache_root.join("Login Data");
        let settings = settings_root.join("profile.json");
        fs::write(&shader, b"0123456789abcdef").unwrap();
        fs::write(&sensitive, b"keep-sensitive").unwrap();
        fs::write(&settings, b"keep-settings").unwrap();

        let spec = test_spec("shader_cache", cache_root.clone(), &["*"]);
        let item = scan_quick_spec(&spec, &policy);
        assert_eq!(item.size_bytes, 16);
        let (freed, _) = clean_quick_spec(&spec, &policy);
        assert_eq!(freed, 16);
        assert!(!shader.exists());
        assert!(sensitive.exists(), "缓存目录内的敏感文件名也不得误删");
        assert!(settings.exists(), "非白名单设置目录不得清理");
    }

    #[test]
    fn new_developer_cache_can_be_scanned_and_cleaned() {
        let layout = TestLayout::new("clean_dev");
        let policy = layout.policy();
        let cache_root = layout.local_app_data.join("npm-cache");
        fs::create_dir_all(&cache_root).unwrap();
        let package = cache_root.join("package.tgz");
        fs::write(&package, b"1234567890").unwrap();

        let spec = test_spec("dev_tool_cache", cache_root.clone(), &["*"]);
        assert_eq!(scan_quick_spec(&spec, &policy).size_bytes, 10);
        let (freed, skipped) = clean_quick_spec(&spec, &policy);
        assert_eq!(freed, 10);
        assert!(skipped.is_empty());
        assert!(!package.exists());
    }

    #[test]
    fn browser_cache_scan_and_clean_never_touch_core_data() {
        let layout = TestLayout::new("clean_browser");
        let policy = layout.policy();
        let profile = layout
            .local_app_data
            .join(r"Google\Chrome\User Data\Default");
        let cache_root = profile.join("Cache");
        fs::create_dir_all(&cache_root).unwrap();
        let cache_file = cache_root.join("cache.bin");
        let history_in_cache = cache_root.join("History");
        let login = profile.join("Login Data");
        let bookmarks = profile.join("Bookmarks");
        fs::write(&cache_file, b"1234567890").unwrap();
        fs::write(&history_in_cache, b"do-not-delete").unwrap();
        fs::write(&login, b"password-store").unwrap();
        fs::write(&bookmarks, b"bookmarks").unwrap();

        let roots = browser_cache_roots_from(
            Some(layout.local_app_data.as_path()),
            Some(layout.roaming_app_data.as_path()),
        );
        let cache_key = normalize_path_key(&cache_root).unwrap();
        assert!(roots
            .iter()
            .any(|root| normalize_path_key(root).as_deref() == Some(cache_key.as_str())));
        let spec = test_spec("browser_cache", cache_root.clone(), &["*"]);
        let item = scan_quick_spec(&spec, &policy);
        assert_eq!(item.size_bytes, 10);
        let (freed, _) = clean_quick_spec(&spec, &policy);
        assert_eq!(freed, 10);
        assert!(!cache_file.exists());
        assert!(history_in_cache.exists());
        assert!(login.exists());
        assert!(bookmarks.exists());
    }

    #[test]
    fn thumbnail_cleanup_only_deletes_thumbcache_files() {
        let layout = TestLayout::new("clean_thumbnail");
        let policy = layout.policy();
        let explorer = layout
            .local_app_data
            .join(r"Microsoft\Windows\Explorer");
        fs::create_dir_all(&explorer).unwrap();
        let thumb = explorer.join("thumbcache_256.db");
        let icon = explorer.join("iconcache_256.db");
        let notes = explorer.join("notes.txt");
        fs::write(&thumb, b"1234567890").unwrap();
        fs::write(&icon, b"12345678901234567890").unwrap();
        fs::write(&notes, b"123456789012345678901234567890").unwrap();

        let spec = test_spec(
            "thumbnail_cache",
            explorer.clone(),
            &["thumbcache_*.db"],
        );
        assert_eq!(scan_quick_spec(&spec, &policy).size_bytes, 10);
        let (freed, _) = clean_quick_spec(&spec, &policy);
        assert_eq!(freed, 10);
        assert!(!thumb.exists());
        assert!(icon.exists(), "常规清理不得删除 iconcache");
        assert!(notes.exists());
    }

    #[test]
    fn windows_logs_cleanup_excludes_cbs_and_non_log_files() {
        let layout = TestLayout::new("clean_logs");
        let policy = layout.policy();
        let logs = layout.system_root.join("Logs");
        let cbs = logs.join("CBS");
        fs::create_dir_all(&cbs).unwrap();
        let normal = logs.join("system.log");
        let cbs_log = cbs.join("cbs.log");
        let notes = logs.join("notes.txt");
        fs::write(&normal, b"12345").unwrap();
        fs::write(&cbs_log, b"1234567").unwrap();
        fs::write(&notes, b"123456789").unwrap();

        let spec = test_spec(
            "windows_logs",
            logs.clone(),
            &["*.log", "*.etl", "*.evtx"],
        );
        assert_eq!(scan_quick_spec(&spec, &policy).size_bytes, 5);
        let (freed, _) = clean_quick_spec(&spec, &policy);
        assert_eq!(freed, 5);
        assert!(!normal.exists());
        assert!(cbs_log.exists(), "CBS 保护目录不得清理");
        assert!(notes.exists(), "非日志扩展名不得清理");
    }

    #[test]
    fn crash_dump_cleanup_only_deletes_dmp_files() {
        let layout = TestLayout::new("clean_crash_dumps");
        let policy = layout.policy();
        let crash_dumps = layout.local_app_data.join("CrashDumps");
        fs::create_dir_all(&crash_dumps).unwrap();
        let dump = crash_dumps.join("app.dmp");
        let notes = crash_dumps.join("notes.txt");
        fs::write(&dump, b"12345").unwrap();
        fs::write(&notes, b"1234567").unwrap();

        let spec = test_spec("crash_dumps", crash_dumps.clone(), &["*.dmp"]);
        assert_eq!(scan_quick_spec(&spec, &policy).size_bytes, 5);
        let (freed, _) = clean_quick_spec(&spec, &policy);
        assert_eq!(freed, 5);
        assert!(!dump.exists());
        assert!(notes.exists(), "CrashDumps 内非 .dmp 文件不得清理");
    }

    #[test]
    fn reparse_points_are_not_followed_by_quick_scan_or_clean() {
        let layout = TestLayout::new("clean_reparse");
        let policy = layout.policy();
        let external = layout.root.join("external_quick");
        fs::create_dir_all(&external).unwrap();
        let victim = external.join("victim.bin");
        fs::write(&victim, vec![b'x'; 100]).unwrap();

        let root_link = layout.temp_root.join("root_link");
        assert!(create_junction(&root_link, &external), "创建根目录联接失败");
        let root_spec = test_spec("temp_user", root_link.clone(), &["*"]);
        assert_eq!(scan_quick_spec(&root_spec, &policy).size_bytes, 0);
        let (freed, _) = clean_quick_spec(&root_spec, &policy);
        assert_eq!(freed, 0);
        assert!(victim.exists());
        remove_junction(&root_link);

        let normal = layout.temp_root.join("safe.tmp");
        fs::write(&normal, b"12345678").unwrap();
        let child_link = layout.temp_root.join("child_link");
        assert!(create_junction(&child_link, &external), "创建子目录联接失败");
        let temp_spec = test_spec("temp_user", layout.temp_root.clone(), &["*"]);
        assert_eq!(scan_quick_spec(&temp_spec, &policy).size_bytes, 8);
        let (freed, _) = clean_quick_spec(&temp_spec, &policy);
        assert_eq!(freed, 8);
        assert!(!normal.exists());
        assert!(victim.exists(), "不得沿子目录联接删除外部文件");
        remove_junction(&child_link);
    }

    #[test]
    fn off_whitelist_directory_is_never_scanned_or_cleaned() {
        let layout = TestLayout::new("clean_off_whitelist");
        let policy = layout.policy();
        let documents = layout.user_profile.join("Documents");
        fs::create_dir_all(&documents).unwrap();
        let file = documents.join("unknown-large.bin");
        fs::write(&file, b"1234567890").unwrap();

        let spec = test_spec("temp_user", documents.clone(), &["*"]);
        assert_eq!(scan_quick_spec(&spec, &policy).size_bytes, 0);
        let (freed, _) = clean_quick_spec(&spec, &policy);
        assert_eq!(freed, 0);
        assert!(file.exists());
    }

    #[test]
    fn duplicate_item_ids_are_cleaned_once() {
        let layout = TestLayout::new("clean_duplicate_ids");
        let policy = layout.policy();
        let file = layout.temp_root.join("one.tmp");
        fs::write(&file, b"123456789012").unwrap();
        let spec = test_spec("temp_user", layout.temp_root.clone(), &["*"]);

        let ids = vec!["temp_user".to_string(), "temp_user".to_string()];
        assert_eq!(dedupe_item_ids(ids.clone()).len(), 1);
        let (freed, skipped) = clean_item_ids_with_specs(ids, &[spec], &policy);
        assert_eq!(freed, 12);
        assert!(skipped.is_empty());
        assert!(!file.exists());
    }

    #[test]
    fn recycle_cleanup_reports_post_clean_delta_and_remaining_items() {
        let mut readings = std::collections::VecDeque::from([100u64, 20u64]);
        let (freed, skipped) = run_recycle_cleanup_with(
            || readings.pop_front().unwrap_or(0),
            || Ok(()),
        )
        .unwrap();
        assert_eq!(freed, 80);
        assert_eq!(skipped.len(), 1);
        assert!(skipped[0].contains("回收站仍有"));
        assert!(readings.is_empty(), "清理后必须重新读取一次可见大小");
    }

    #[test]
    fn recycle_cleanup_failure_does_not_claim_freed_space() {
        let calls = std::cell::Cell::new(0);
        let result = run_recycle_cleanup_with(
            || {
                calls.set(calls.get() + 1);
                100
            },
            || Err("shell failed".to_string()),
        );
        assert!(result.is_err());
        assert_eq!(calls.get(), 1, "Shell 清空失败后不得再读取并伪造结果");
    }

    #[test]
    fn recycle_cleanup_handles_concurrent_growth_without_underflow() {
        let mut readings = std::collections::VecDeque::from([100u64, 140u64]);
        let (freed, skipped) = run_recycle_cleanup_with(
            || readings.pop_front().unwrap_or(0),
            || Ok(()),
        )
        .unwrap();
        assert_eq!(freed, 0);
        assert_eq!(skipped.len(), 1);
    }

    #[test]
    fn ai_tool_cache_path_safety_rejects_sensitive_paths() {
        let cases = [
            (r"C:\Users\me\AppData\Roaming\Code\Cache", true),
            (r"C:\Users\me\AppData\Roaming\Code\Code Cache", true),
            (r"C:\Users\me\AppData\Roaming\Code\CachedData", true),
            (r"C:\Users\me\AppData\Roaming\Code\GPUCache", true),
            (r"C:\Users\me\AppData\Roaming\Cursor\Code Cache", true),
            (r"C:\Users\me\AppData\Roaming\Claude\Cache", true),
            (r"C:\Users\me\AppData\Roaming\Trae\CachedData", true),
            (r"C:\Users\me\.codex", false),
            (r"C:\Users\me\AppData\Roaming\Claude\auth.json", false),
            (r"C:\Users\me\AppData\Roaming\Code\sessions", false),
            (r"C:\Users\me\AppData\Roaming\Code\projects", false),
            (r"C:\Users\me\AppData\Roaming\Code\history", false),
            (r"C:\Users\me\AppData\Roaming\Code\login data", false),
        ];
        for (p, expected) in cases {
            assert_eq!(is_safe_ai_tool_cache_path(Path::new(p)), expected, "{}", p);
        }
    }

    #[test]
    fn should_auto_clean_respects_switch_interval_idle_threshold() {
        let mut s = AutoCleanSettings {
            enabled: true,
            interval_minutes: 60,
            idle_minutes: 0,
            free_threshold_gb: 0.0,
            safe_categories: Vec::new(),
        };
        // 距上次运行不足间隔
        assert!(!should_auto_clean(1000, 1000, 0, 100.0, &s));
        assert!(should_auto_clean(1000 + 3600, 1000, 0, 100.0, &s));

        // 开关关闭
        s.enabled = false;
        assert!(!should_auto_clean(10000, 1000, 0, 100.0, &s));
        s.enabled = true;

        // 空闲条件
        s.idle_minutes = 10;
        assert!(!should_auto_clean(10000, 1000, 5 * 60, 100.0, &s));
        assert!(should_auto_clean(10000, 1000, 15 * 60, 100.0, &s));

        // 磁盘阈值条件
        s.free_threshold_gb = 20.0;
        assert!(!should_auto_clean(10000, 1000, 15 * 60, 30.0, &s));
        assert!(should_auto_clean(10000, 1000, 15 * 60, 10.0, &s));
    }

    #[test]
    fn ai_tool_cache_spec_is_registered() {
        let specs = build_quick_clean_specs();
        let ids: Vec<&str> = specs.iter().map(|spec| spec.id).collect();
        assert!(ids.contains(&"ai_tool_cache"));
        for spec in specs.iter().filter(|s| s.id == "ai_tool_cache") {
            assert!(!spec.targets.is_empty());
            assert!(!spec.safety_note.is_empty());
        }
    }

    #[test]
    fn five_requested_categories_have_matching_ids_and_unique_display_names() {
        let specs = build_quick_clean_specs();
        for id in ["ai_tool_cache", "launcher_cache", "package_manager_cache", "crash_dumps", "old_logs"] {
            assert!(specs.iter().any(|s| s.id == id), "缺少分类 id: {id}");
        }
        let mut names: std::collections::HashSet<&str> = std::collections::HashSet::new();
        for s in &specs {
            assert!(names.insert(s.name), "分类 display_name 重复: {}", s.name);
        }
    }

    #[test]
    fn ai_tool_cache_guard_blocks_credentials_sessions_and_non_cache_dirs() {
        assert!(is_safe_ai_tool_cache_path(Path::new("C:\\Users\\u\\AppData\\Roaming\\Code\\Cache")));
        assert!(is_safe_ai_tool_cache_path(Path::new("C:\\Users\\u\\AppData\\Roaming\\Cursor\\CachedData")));
        assert!(!is_safe_ai_tool_cache_path(Path::new("C:\\Users\\u\\.codex\\auth.json")));
        assert!(!is_safe_ai_tool_cache_path(Path::new("C:\\Users\\u\\AppData\\Roaming\\Code\\User")));
    }

    #[test]
    fn auto_clean_tick_deletes_old_files_skips_recent_and_protected_and_persists_state() {
        use std::fs::FileTimes;
        let now_real = std::time::SystemTime::now();
        let now_ts = now_real.duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
        let base = std::env::temp_dir().join(format!("lb-auto-sandbox-{}-{}", std::process::id(), now_ts));
        let sandbox = base.join("cache_sandbox");
        let protected_dir = base.join("protected_outside");
        fs::create_dir_all(&sandbox).unwrap();
        fs::create_dir_all(&protected_dir).unwrap();
        let old_file = sandbox.join("expired.tmp");
        let recent_file = sandbox.join("fresh.tmp");
        let cookie_file = sandbox.join("Cookies");
        let outside_file = protected_dir.join("untouched.tmp");
        for p in [&old_file, &recent_file, &cookie_file, &outside_file] {
            fs::write(p, b"0123456789abcdef").unwrap();
        }
        let f = fs::OpenOptions::new().write(true).open(&old_file).unwrap();
        let two_hours_ago = now_real - std::time::Duration::from_secs(7200);
        f.set_times(FileTimes::new().set_modified(two_hours_ago)).unwrap();
        drop(f);
        assert!(is_file_older_than(&old_file, 3600, now_ts));
        assert!(!is_file_older_than(&recent_file, 3600, now_ts));

        let policy = CleanupPolicy::from_system();
        let spec = QuickCleanSpec {
            id: "package_manager_cache",
            name: "测试沙箱缓存",
            path_label: sandbox.to_string_lossy().to_string(),
            requires_admin: false,
            risk_level: 2,
            description: "sandbox",
            safety_note: "sandbox",
            kind: QuickCleanKind::Files,
            targets: vec![clean_target(sandbox.clone(), &["*"], true)],
        };
        let specs = vec![spec];
        let settings = AutoCleanSettings {
            enabled: true,
            interval_minutes: 60,
            idle_minutes: 0,
            free_threshold_gb: 0.0,
            safe_categories: vec!["package_manager_cache".to_string(), "danger_unknown".to_string()],
        };
        let state_file = base.join("auto-clean-state.json");
        let r1 = run_auto_clean_tick_with(&settings, &specs, &policy, 999_999, 999.0, now_ts, Some(&state_file)).unwrap();
        assert!(r1.triggered);
        assert!(r1.freed_bytes >= 16);
        assert!(!old_file.exists(), "过期沙箱文件必须被真删");
        assert!(recent_file.exists(), "近 1 小时内写入的近期文件必须跳过");
        assert!(cookie_file.exists(), "敏感浏览器文件必须被安全策略跳过");
        assert!(outside_file.exists(), "目标规格之外的目录文件不得被触碰");
        assert_eq!(read_last_run_from_file(Some(&state_file)), now_ts);

        // 冷却期内不重复触发
        let r2 = run_auto_clean_tick_with(&settings, &specs, &policy, 999_999, 999.0, now_ts + 120, Some(&state_file)).unwrap();
        assert!(!r2.triggered);

        // 注入时钟前进 2 小时后，recent 文件也已过期 -> 被自动清理删除
        let r3 = run_auto_clean_tick_with(&settings, &specs, &policy, 999_999, 999.0, now_ts + 7200, Some(&state_file)).unwrap();
        assert!(r3.triggered);
        assert!(!recent_file.exists(), "时钟推进超过年龄阈值后近期文件应转为可清理");

        // 不满足阈值（空闲不足）时一个文件都不删
        fs::write(sandbox.join("later.tmp"), b"data").unwrap();
        let mut idle_strict = settings.clone();
        idle_strict.idle_minutes = 30;
        let r4 = run_auto_clean_tick_with(&idle_strict, &specs, &policy, 10, 999.0, now_ts + 20_000, Some(&state_file)).unwrap();
        assert!(!r4.triggered);
        assert!(sandbox.join("later.tmp").exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[cfg(windows)]
    #[test]
    fn restart_manager_reports_exclusive_lock_holder_pid_and_recovers_after_release() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = std::env::temp_dir().join(format!("lb-rm-lock-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file_path = dir.join("locked-by-me.bin");
        fs::write(&file_path, b"lock payload").unwrap();
        let paths = vec![file_path.to_string_lossy().to_string()];
        let my_pid = std::process::id();

        // dwShareMode = 0 独占句柄锁住文件
        let handle = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(&file_path)
            .expect("acquire exclusive lock");
        let mut found_pid = false;
        for _ in 0..4 {
            if let Ok(owners) = lookup_locked_processes_blocking(&paths) {
                if owners.iter().any(|o| o.pid == my_pid) {
                    found_pid = true;
                    break;
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
        assert!(found_pid, "Restart Manager 必须查到独占锁定文件的当前测试进程 PID {}", my_pid);
        drop(handle);
        std::thread::sleep(std::time::Duration::from_millis(300));
        let after = lookup_locked_processes_blocking(&paths).unwrap_or_default();
        assert!(!after.iter().any(|o| o.pid == my_pid), "释放独占句柄后不应再报本进程占用");
        let _ = fs::remove_dir_all(&dir);
    }
}
