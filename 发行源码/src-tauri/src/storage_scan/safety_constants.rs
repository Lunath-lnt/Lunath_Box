// ============================================================================
// 删除安全保护常量(delete_engine 共享)
// 从 light-c-main 移植,避免删除引擎各自维护不一致的保护列表
// ============================================================================

use std::fs;
use std::path::{Path, PathBuf};

/// 绝对禁止删除的路径前缀(小写, starts_with 匹配)
pub const PROTECTED_PATH_PREFIXES: &[&str] = &[
    "c:\\windows\\system32",
    "c:\\windows\\syswow64",
    "c:\\windows\\winsxs",
    "c:\\windows\\servicing",
    "c:\\windows\\assembly",
    "c:\\windows\\boot",
    "c:\\windows\\fonts",
    "c:\\windows\\inf",
    "c:\\windows\\microsoft.net",
    "c:\\windows\\security",
    "c:\\program files",
    "c:\\program files (x86)",
    "c:\\users\\default",
    "c:\\users\\public\\desktop",
    "c:\\programdata\\microsoft\\windows",
    "c:\\programdata\\microsoft\\windows defender",
    "c:\\recovery",
    "c:\\$recycle.bin",
];

/// 绝对禁止删除的文件名(小写, 精确匹配)
pub const PROTECTED_FILES: &[&str] = &[
    // Windows 核心系统文件
    "ntoskrnl.exe",
    "hal.dll",
    "ntdll.dll",
    "kernel32.dll",
    "kernelbase.dll",
    "user32.dll",
    "gdi32.dll",
    "advapi32.dll",
    "shell32.dll",
    "ole32.dll",
    "bootmgr",
    "bcd",
    "ntldr",
    "boot.ini",
    "pagefile.sys",
    "hiberfil.sys",
    "swapfile.sys",
    "desktop.ini",
    "ntuser.dat",
    "usrclass.dat",
    // 社交软件配置文件(防止误删导致数据丢失)
    "config.data",
    "accinfo.dat",
    "msg.db",
    "micromsg.db",
    "contact.db",
    "emotion.db",
    "favorite.db",
    "publicmsg.db",
    "nt_db",
    "nt_config",
];

/// 在 Windows 目录下禁止删除的扩展名(小写)
pub const PROTECTED_EXTENSIONS_IN_WINDOWS: &[&str] = &[
    "sys", "dll", "exe", "drv", "ocx", "cpl", "msi", "msp", "msu", "cat", "mum", "manifest",
];

/// 判断是否为清理向导明确允许重建的系统缓存子目录。
/// 这些目录位于受保护的系统根目录下,因此删除引擎必须只放行精确子路径,不能放宽整个父目录。
pub fn is_rebuildable_system_cache_path(path: &str) -> bool {
    let normalized = path.replace('/', "\\").to_ascii_lowercase();
    [
        "\\windows\\system32\\d3d_cache",
        "\\programdata\\microsoft\\windows defender\\localcopy",
        "\\programdata\\microsoft\\windows defender\\support",
    ]
    .iter()
    .any(|marker| {
        let Some(start) = normalized.find(marker) else {
            return false;
        };
        let suffix = &normalized[start + marker.len()..];
        let has_drive_root_boundary = start > 0 && normalized.as_bytes()[start - 1] == b':';
        // 必须同时匹配系统盘根目录和完整目录名,避免误放行嵌套伪造路径或 Support2。
        has_drive_root_boundary && (suffix.is_empty() || suffix.starts_with('\\'))
    })
}

/// 判断路径本身是否为重解析点(符号链接、目录联接、云占位等)。
///
/// 使用 `symlink_metadata`/文件属性检查,不会跟随链接。
pub(crate) fn is_reparse_point(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
        return fs::symlink_metadata(path)
            .map(|metadata| (metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0)
            .unwrap_or(false);
    }
    #[cfg(not(windows))]
    {
        fs::symlink_metadata(path)
            .map(|metadata| metadata.file_type().is_symlink())
            .unwrap_or(false)
    }
}

/// 路径自身或任一祖先为符号链接/联接点时返回 true。
pub(crate) fn path_has_reparse_point(path: &Path) -> bool {
    let mut current = Some(path);
    while let Some(candidate) = current {
        if is_reparse_point(candidate) {
            return true;
        }
        current = candidate.parent();
    }
    false
}

/// 目录树中是否含有任何重解析点。不会进入链接目标。
pub(crate) fn contains_reparse_point(path: &Path) -> bool {
    if is_reparse_point(path) {
        return true;
    }
    let Ok(metadata) = fs::symlink_metadata(path) else {
        return false;
    };
    if !metadata.file_type().is_dir() {
        return false;
    }
    let Ok(entries) = fs::read_dir(path) else {
        return false;
    };
    for entry in entries.flatten() {
        let child = entry.path();
        if is_reparse_point(&child) {
            return true;
        }
        if fs::symlink_metadata(&child)
            .map(|metadata| metadata.file_type().is_dir())
            .unwrap_or(false)
            && contains_reparse_point(&child)
        {
            return true;
        }
    }
    false
}

/// 将本地绝对 Windows 路径规范化为小写比较键。
///
/// 拒绝 UNC/设备路径、相对路径、`..` 穿越段、ADS 冒号和通配符。
/// 这里只做词法规范化,不调用 `canonicalize`,因此不会跟随重解析点。
pub(crate) fn normalize_path_key(path: &Path) -> Option<String> {
    let raw = path.to_string_lossy().replace('/', "\\");
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let raw = raw
        .strip_prefix("\\\\?\\")
        .or_else(|| raw.strip_prefix("\\\\.\\"))
        .unwrap_or(raw);
    let bytes = raw.as_bytes();
    if bytes.len() < 3
        || !bytes[0].is_ascii_alphabetic()
        || bytes[1] != b':'
        || bytes[2] != b'\\'
    {
        return None;
    }

    let mut parts: Vec<String> = Vec::new();
    for part in raw[3..].split('\\') {
        if part.is_empty() {
            continue;
        }
        if part == "."
            || part == ".."
            || part.contains(':')
            || part.contains('*')
            || part.contains('?')
            || part.ends_with('.')
            || part.ends_with(' ')
            || part.chars().any(|ch| ch.is_control())
        {
            return None;
        }
        parts.push(part.to_lowercase());
    }

    let drive = (bytes[0] as char).to_ascii_lowercase();
    if parts.is_empty() {
        Some(format!("{}:\\", drive))
    } else {
        Some(format!("{}:\\{}", drive, parts.join("\\")))
    }
}

fn key_parts(key: &str) -> Vec<&str> {
    if key.len() <= 3 {
        return Vec::new();
    }
    key[3..]
        .split('\\')
        .filter(|part| !part.is_empty())
        .collect()
}

fn relative_parts<'a>(key: &'a str, root: &str) -> Option<Vec<&'a str>> {
    if key == root {
        return Some(Vec::new());
    }
    let prefix = if root.ends_with('\\') {
        root.to_string()
    } else {
        format!("{}\\", root)
    };
    let rest = key.strip_prefix(&prefix)?;
    Some(rest.split('\\').filter(|part| !part.is_empty()).collect())
}

fn is_within_key(key: &str, root: &str) -> bool {
    relative_parts(key, root).is_some()
}

fn normalize_optional(path: Option<PathBuf>) -> Option<String> {
    path.and_then(|path| normalize_path_key(&path))
}

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn has_last_component(path: &Path, expected: &str) -> bool {
    path.file_name()
        .map(|name| name.to_string_lossy().eq_ignore_ascii_case(expected))
        .unwrap_or(false)
}

fn system_drive_root() -> Option<PathBuf> {
    let system_root = env_path("SystemRoot")
        .or_else(|| env_path("WINDIR"))
        .or_else(|| env_path("SystemDrive").map(|drive| drive.join("Windows")))?;
    let key = normalize_path_key(&system_root)?;
    Some(PathBuf::from(format!("{}:\\", key.chars().next()?)))
}

fn is_system_protected_key(key: &str) -> bool {
    let parts = key_parts(key);
    if parts.is_empty() {
        return true;
    }
    let first = parts[0];
    if matches!(
        first,
        "program files"
            | "program files (x86)"
            | "recovery"
            | "$recycle.bin"
            | "system volume information"
            | "windows.old"
            | "$windows.~bt"
            | "$windows.~ws"
    ) {
        return true;
    }
    if parts.len() == 1 && matches!(first, "windows" | "programdata" | "users") {
        return true;
    }
    if first == "windows" && parts.len() >= 2 {
        if matches!(
            parts[1],
            "system32"
                | "syswow64"
                | "winsxs"
                | "servicing"
                | "assembly"
                | "boot"
                | "fonts"
                | "inf"
                | "microsoft.net"
                | "security"
                | "installer"
        ) {
            return true;
        }
        if parts.len() >= 3 && parts[1] == "logs" && parts[2] == "cbs" {
            return true;
        }
    }
    if first == "programdata"
        && parts.len() >= 4
        && parts[1] == "microsoft"
        && parts[2] == "windows"
        && parts[3] == "defender"
    {
        return true;
    }
    if first == "users" && parts.len() == 2 {
        return true;
    }
    if first == "users" && parts.len() >= 2 && parts[1] == "default" {
        return true;
    }
    if first == "users"
        && parts.len() >= 4
        && parts[1] == "public"
        && parts[2] == "desktop"
    {
        return true;
    }
    false
}

fn is_sensitive_browser_file_name(name: &str) -> bool {
    matches!(
        name,
        "bookmarks"
            | "bookmarks.bak"
            | "cookies"
            | "cookies-journal"
            | "cookies.sqlite"
            | "login data"
            | "login data for account"
            | "web data"
            | "history"
            | "places.sqlite"
            | "logins.json"
            | "key3.db"
            | "key4.db"
            | "cert9.db"
            | "local state"
            | "preferences"
            | "secure preferences"
            | "extension cookies"
            | "network action predictor"
            | "top sites"
            | "visited links"
    )
}

const CHROMIUM_CACHE_LEAVES: &[&str] = &[
    "cache",
    "code cache",
    "gpucache",
    "shadercache",
    "grshadercache",
    "graphitedawncache",
    "dawncache",
    "dawngraphitecache",
    "dawnwebgpucache",
];

fn is_chromium_profile(component: &str) -> bool {
    matches!(component, "default" | "guest profile" | "system profile")
        || component.starts_with("profile ")
}

fn is_chromium_cache_tail(rel: &[&str]) -> bool {
    if rel.is_empty() {
        return false;
    }
    if matches!(rel[0], "shadercache" | "grshadercache") {
        return true;
    }
    rel.len() >= 2
        && is_chromium_profile(rel[0])
        && CHROMIUM_CACHE_LEAVES.contains(&rel[1])
}

fn is_firefox_cache_leaf(component: &str) -> bool {
    matches!(component, "cache2" | "startupcache")
}

fn join_root(root: &str, suffix: &str) -> String {
    format!("{}\\{}", root.trim_end_matches('\\'), suffix)
}

fn push_browser_roots(
    local_app_data: Option<&str>,
    roaming_app_data: Option<&str>,
    browser_bases: &mut Vec<String>,
    chromium_user_data_roots: &mut Vec<String>,
    opera_bases: &mut Vec<String>,
    firefox_profile_bases: &mut Vec<String>,
) {
    let local_browsers = [
        "google\\chrome",
        "google\\chrome beta",
        "google\\chrome dev",
        "google\\chrome sxs",
        "microsoft\\edge",
        "microsoft\\edge beta",
        "microsoft\\edge dev",
        "microsoft\\edge sxs",
        "bravesoftware\\brave-browser",
        "bravesoftware\\brave-browser-beta",
        "bravesoftware\\brave-browser-nightly",
        "bravesoftware\\brave-origin",
        "vivaldi",
        "chromium",
    ];
    if let Some(local) = local_app_data {
        for browser in local_browsers {
            let base = join_root(local, browser);
            browser_bases.push(base.clone());
            if !matches!(
                browser,
                "vivaldi" | "chromium"
            ) {
                chromium_user_data_roots.push(join_root(&base, "user data"));
            } else if browser == "vivaldi" || browser == "chromium" {
                chromium_user_data_roots.push(join_root(&base, "user data"));
            }
        }
        let opera = join_root(local, "opera software");
        browser_bases.push(opera.clone());
        opera_bases.push(opera);
        firefox_profile_bases.push(join_root(local, "mozilla\\firefox\\profiles"));
        browser_bases.push(join_root(local, "mozilla\\firefox"));
        browser_bases.push(join_root(local, "microsoft\\edgewebview"));
    }
    if let Some(roaming) = roaming_app_data {
        let opera = join_root(roaming, "opera software");
        browser_bases.push(opera.clone());
        opera_bases.push(opera);
        firefox_profile_bases.push(join_root(roaming, "mozilla\\firefox\\profiles"));
        browser_bases.push(join_root(roaming, "mozilla\\firefox"));
    }
}

fn push_unique_path(target: &mut Vec<String>, path: String) {
    if !target.contains(&path) {
        target.push(path);
    }
}

fn push_app_cache_roots(
    target: &mut Vec<String>,
    base: &str,
    app: &str,
    leaves: &[&str],
) {
    let app_root = join_root(base, app);
    for leaf in leaves {
        push_unique_path(target, join_root(&app_root, leaf));
    }
}

/// 浏览器缓存根(仅 Cache/Code Cache/GPUCache 等可再生目录)。
pub(crate) fn browser_cache_roots_from(
    local_app_data: Option<&Path>,
    roaming_app_data: Option<&Path>,
) -> Vec<PathBuf> {
    let mut chromium_roots: Vec<PathBuf> = Vec::new();
    let mut opera_bases: Vec<PathBuf> = Vec::new();
    let mut firefox_bases: Vec<PathBuf> = Vec::new();
    if let Some(local) = local_app_data {
        for browser in [
            "Google\\Chrome\\User Data",
            "Google\\Chrome Beta\\User Data",
            "Google\\Chrome Dev\\User Data",
            "Google\\Chrome SxS\\User Data",
            "Microsoft\\Edge\\User Data",
            "Microsoft\\Edge Beta\\User Data",
            "Microsoft\\Edge Dev\\User Data",
            "Microsoft\\Edge SxS\\User Data",
            "BraveSoftware\\Brave-Browser\\User Data",
            "BraveSoftware\\Brave-Browser-Beta\\User Data",
            "BraveSoftware\\Brave-Browser-Nightly\\User Data",
            "BraveSoftware\\Brave-Origin\\User Data",
            "Vivaldi\\User Data",
            "Chromium\\User Data",
        ] {
            chromium_roots.push(local.join(browser));
        }
        opera_bases.push(local.join("Opera Software"));
        firefox_bases.push(local.join("Mozilla\\Firefox\\Profiles"));
    }
    if let Some(roaming) = roaming_app_data {
        opera_bases.push(roaming.join("Opera Software"));
        firefox_bases.push(roaming.join("Mozilla\\Firefox\\Profiles"));
    }

    let mut roots: Vec<PathBuf> = Vec::new();
    let mut push_if_dir = |path: PathBuf| {
        if !path_has_reparse_point(&path)
            && fs::symlink_metadata(&path)
                .map(|metadata| metadata.file_type().is_dir())
                .unwrap_or(false)
            && !roots.iter().any(|existing| existing == &path)
        {
            roots.push(path);
        }
    };

    for user_data in &chromium_roots {
        if path_has_reparse_point(user_data) {
            continue;
        }
        for leaf in ["shadercache", "grshadercache"] {
            push_if_dir(user_data.join(leaf));
        }
        let Ok(entries) = fs::read_dir(user_data) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if is_reparse_point(&path) {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if !is_chromium_profile(&name) {
                continue;
            }
            if !fs::symlink_metadata(&path)
                .map(|metadata| metadata.file_type().is_dir())
                .unwrap_or(false)
            {
                continue;
            }
            for leaf in CHROMIUM_CACHE_LEAVES {
                push_if_dir(path.join(leaf));
            }
        }
    }
    for opera_base in &opera_bases {
        if path_has_reparse_point(opera_base) {
            continue;
        }
        let Ok(entries) = fs::read_dir(opera_base) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if is_reparse_point(&path) {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if !name.starts_with("opera")
                || !fs::symlink_metadata(&path)
                    .map(|metadata| metadata.file_type().is_dir())
                    .unwrap_or(false)
            {
                continue;
            }
            for leaf in CHROMIUM_CACHE_LEAVES {
                push_if_dir(path.join(leaf));
            }
        }
    }
    for firefox_base in &firefox_bases {
        if path_has_reparse_point(firefox_base) {
            continue;
        }
        let Ok(entries) = fs::read_dir(firefox_base) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if is_reparse_point(&path) {
                continue;
            }
            if !fs::symlink_metadata(&path)
                .map(|metadata| metadata.file_type().is_dir())
                .unwrap_or(false)
            {
                continue;
            }
            push_if_dir(path.join("cache2"));
            push_if_dir(path.join("startupCache"));
        }
    }

    roots
}

/// 图形驱动/Windows 着色器缓存根。
pub(crate) fn gpu_cache_roots_from(
    local_app_data: Option<&Path>,
    roaming_app_data: Option<&Path>,
    local_low: Option<&Path>,
    program_data: Option<&Path>,
) -> Vec<PathBuf> {
    let local = normalize_optional(local_app_data.map(PathBuf::from));
    let roaming = normalize_optional(roaming_app_data.map(PathBuf::from));
    let low = normalize_optional(local_low.map(PathBuf::from));
    let program = normalize_optional(program_data.map(PathBuf::from));
    let mut roots: Vec<String> = Vec::new();

    if let Some(local) = &local {
        for suffix in [
            "d3dscache",
            "nvidia\\dxcache",
            "nvidia\\glcache",
            "nvidia\\computecache",
            "nvidia corporation\\nv_cache",
            "amd\\dxcache",
            "amd\\glcache",
            "amd\\dxccache",
            "amd\\vkcache",
            "intel\\shadercache",
        ] {
            push_unique_path(&mut roots, join_root(local, suffix));
        }
    }
    if let Some(roaming) = &roaming {
        push_unique_path(&mut roots, join_root(roaming, "nvidia\\computecache"));
    }
    if let Some(low) = &low {
        for suffix in [
            "nvidia\\dxcache",
            "nvidia\\perdriverversion\\dxcache",
            "amd\\dxcache",
            "intel\\shadercache",
        ] {
            push_unique_path(&mut roots, join_root(low, suffix));
        }
    }
    if let Some(program) = &program {
        push_unique_path(&mut roots, join_root(program, "nvidia corporation\\nv_cache"));
        push_unique_path(&mut roots, join_root(program, "intel\\shadercache"));
    }
    roots.into_iter().map(PathBuf::from).collect()
}

/// 开发工具的可再生下载/构建缓存根。
pub(crate) fn developer_cache_roots_from(
    local_app_data: Option<&Path>,
    roaming_app_data: Option<&Path>,
) -> Vec<PathBuf> {
    let local = normalize_optional(local_app_data.map(PathBuf::from));
    let roaming = normalize_optional(roaming_app_data.map(PathBuf::from));
    let mut roots: Vec<String> = Vec::new();
    if let Some(local) = &local {
        for suffix in [
            "npm-cache",
            "pip\\cache",
            "nuget\\v3-cache",
            "nuget\\plugins-cache",
            "nuget\\http-cache",
            "go-build",
            "yarn\\cache",
            "yarn\\berry\\cache",
        ] {
            push_unique_path(&mut roots, join_root(local, suffix));
        }
    }
    if let Some(roaming) = &roaming {
        push_unique_path(&mut roots, join_root(roaming, "npm-cache"));
    }
    roots.into_iter().map(PathBuf::from).collect()
}

/// 常见第三方桌面应用的明确缓存子目录。
pub(crate) fn third_party_cache_roots_from(
    local_app_data: Option<&Path>,
    roaming_app_data: Option<&Path>,
) -> Vec<PathBuf> {
    let local = normalize_optional(local_app_data.map(PathBuf::from));
    let roaming = normalize_optional(roaming_app_data.map(PathBuf::from));
    let mut roots: Vec<String> = Vec::new();
    let electron_leaves = [
        "cache",
        "code cache",
        "gpucache",
        "shadercache",
        "dawncache",
        "dawngraphitecache",
        "grshadercache",
    ];
    let vscode_leaves = [
        "cache",
        "cacheddata",
        "cachedextensionvsixs",
        "code cache",
        "gpucache",
        "dawncache",
        "dawngraphitecache",
        "dawnwebgpucache",
        "grshadercache",
    ];
    for (base, apps) in [
        (local.as_deref(), vec!["discord"]),
        (roaming.as_deref(), vec!["discord", "slack", "microsoft\\teams"]),
    ] {
        let Some(base) = base else {
            continue;
        };
        for app in apps {
            push_app_cache_roots(&mut roots, base, app, &electron_leaves);
        }
    }
    if let Some(roaming) = &roaming {
        push_app_cache_roots(&mut roots, roaming, "code", &vscode_leaves);
    }
    if let Some(local) = &local {
        push_unique_path(&mut roots, join_root(local, "steam\\htmlcache"));
        push_unique_path(
            &mut roots,
            join_root(local, "epicgameslauncher\\saved\\webcache"),
        );
        push_unique_path(&mut roots, join_root(local, "netease\\cloudmusic\\cache"));
    }
    if let Some(roaming) = &roaming {
        push_unique_path(&mut roots, join_root(roaming, "tencent\\qqmusic\\cache"));
    }
    roots.into_iter().map(PathBuf::from).collect()
}

/// 清理路径策略。所有清理扫描/删除都以此为准,环境变量仅作为回退来源。
#[derive(Debug, Clone)]
pub(crate) struct CleanupPolicy {
    local_app_data: Option<String>,
    roaming_app_data: Option<String>,
    local_low: Option<String>,
    user_profile: Option<String>,
    program_data: Option<String>,
    system_root: Option<String>,
    temp_roots: Vec<String>,
    critical_user_roots: Vec<String>,
    browser_bases: Vec<String>,
    chromium_user_data_roots: Vec<String>,
    opera_bases: Vec<String>,
    firefox_profile_bases: Vec<String>,
    gpu_cache_roots: Vec<String>,
    developer_cache_roots: Vec<String>,
    third_party_cache_roots: Vec<String>,
}

impl CleanupPolicy {
    pub(crate) fn from_system() -> Self {
        let local_app_data = dirs::data_local_dir().or_else(|| env_path("LOCALAPPDATA"));
        let roaming_app_data = dirs::data_dir().or_else(|| env_path("APPDATA"));
        let user_profile = dirs::home_dir().or_else(|| env_path("USERPROFILE"));
        let local_low = local_app_data
            .as_ref()
            .and_then(|path| path.parent())
            .map(|path| path.join("LocalLow"))
            .or_else(|| {
                user_profile
                    .as_ref()
                    .map(|path| path.join("AppData").join("LocalLow"))
            });
        let program_data = env_path("ProgramData")
            .filter(|path| has_last_component(path, "programdata"))
            .or_else(|| system_drive_root().map(|root| root.join("ProgramData")));
        let system_root = env_path("SystemRoot")
            .into_iter()
            .chain(env_path("WINDIR"))
            .find(|path| has_last_component(path, "windows"))
            .or_else(|| system_drive_root().map(|root| root.join("Windows")));

        let critical_user_paths = [
            dirs::document_dir(),
            dirs::desktop_dir(),
            dirs::download_dir(),
            dirs::picture_dir(),
            dirs::audio_dir(),
            dirs::video_dir(),
            env_path("OneDrive"),
        ];
        let mut policy = Self::from_roots(
            local_app_data,
            roaming_app_data,
            local_low,
            user_profile,
            program_data,
            system_root,
            Vec::new(),
            critical_user_paths.into_iter().flatten().collect(),
        );

        let mut temps = Vec::new();
        for candidate in [env_path("TEMP"), env_path("TMP")] {
            let Some(key) = candidate.as_deref().and_then(|p| normalize_path_key(p)) else {
                continue;
            };
            if policy.is_plausible_temp_root_key(&key) && !temps.contains(&key) {
                temps.push(key);
            }
        }
        if let Some(system_root) = &policy.system_root {
            let key = format!("{}\\temp", system_root.trim_end_matches('\\'));
            if policy.is_plausible_temp_root_key(&key) && !temps.contains(&key) {
                temps.push(key);
            }
        }
        for root in crate::storage_clean::extra_cache_and_launcher_roots() {
            if let Some(key) = normalize_path_key(&root) {
                if !policy.developer_cache_roots.contains(&key) {
                    policy.developer_cache_roots.push(key);
                }
            }
        }
        policy.temp_roots = temps;
        policy
    }

    #[cfg(test)]
    pub(crate) fn for_tests(
        local_app_data: Option<PathBuf>,
        roaming_app_data: Option<PathBuf>,
        local_low: Option<PathBuf>,
        user_profile: Option<PathBuf>,
        program_data: Option<PathBuf>,
        system_root: Option<PathBuf>,
        temp_roots: Vec<PathBuf>,
        critical_user_roots: Vec<PathBuf>,
    ) -> Self {
        let mut policy = Self::from_roots(
            local_app_data,
            roaming_app_data,
            local_low,
            user_profile,
            program_data,
            system_root,
            temp_roots,
            critical_user_roots,
        );
        // 测试根目录由调用方显式提供,不再按系统目录过滤。
        policy.temp_roots = policy
            .temp_roots
            .into_iter()
            .filter(|root| !root.is_empty())
            .collect();
        policy
    }

    fn from_roots(
        local_app_data: Option<PathBuf>,
        roaming_app_data: Option<PathBuf>,
        local_low: Option<PathBuf>,
        user_profile: Option<PathBuf>,
        program_data: Option<PathBuf>,
        system_root: Option<PathBuf>,
        temp_roots: Vec<PathBuf>,
        critical_user_roots: Vec<PathBuf>,
    ) -> Self {
        let local_key = normalize_optional(local_app_data.clone());
        let roaming_key = normalize_optional(roaming_app_data.clone());
        let low_key = normalize_optional(local_low.clone());
        let profile_key = normalize_optional(user_profile.clone());
        let program_key = normalize_optional(program_data.clone());
        let system_key = normalize_optional(system_root.clone());
        let temp_keys = temp_roots
            .iter()
            .filter_map(|path| normalize_path_key(path))
            .collect();
        let critical_keys = critical_user_roots
            .iter()
            .filter_map(|path| normalize_path_key(path))
            .collect();

        let mut browser_bases = Vec::new();
        let mut chromium_user_data_roots = Vec::new();
        let mut opera_bases = Vec::new();
        let mut firefox_profile_bases = Vec::new();
        push_browser_roots(
            local_key.as_deref(),
            roaming_key.as_deref(),
            &mut browser_bases,
            &mut chromium_user_data_roots,
            &mut opera_bases,
            &mut firefox_profile_bases,
        );

        let gpu_cache_roots = gpu_cache_roots_from(
            local_app_data.as_deref(),
            roaming_app_data.as_deref(),
            local_low.as_deref(),
            program_data.as_deref(),
        )
        .iter()
        .filter_map(|path| normalize_path_key(path))
        .collect();
        let developer_cache_roots = developer_cache_roots_from(
            local_app_data.as_deref(),
            roaming_app_data.as_deref(),
        )
        .iter()
        .filter_map(|path| normalize_path_key(path))
        .collect();
        let third_party_cache_roots = third_party_cache_roots_from(
            local_app_data.as_deref(),
            roaming_app_data.as_deref(),
        )
        .iter()
        .filter_map(|path| normalize_path_key(path))
        .collect();

        CleanupPolicy {
            local_app_data: local_key,
            roaming_app_data: roaming_key,
            local_low: low_key,
            user_profile: profile_key,
            program_data: program_key,
            system_root: system_key,
            temp_roots: temp_keys,
            critical_user_roots: critical_keys,
            browser_bases,
            chromium_user_data_roots,
            opera_bases,
            firefox_profile_bases,
            gpu_cache_roots,
            developer_cache_roots,
            third_party_cache_roots,
        }
    }

    fn is_plausible_temp_root_key(&self, key: &str) -> bool {
        let Some(last) = key_parts(key).last().copied() else {
            return false;
        };
        if !matches!(last, "temp" | "tmp") {
            return false;
        }
        if is_system_protected_key(key) || self.is_user_critical_key(key) {
            return false;
        }
        if self
            .local_app_data
            .as_deref()
            .map(|root| key == root)
            .unwrap_or(false)
            || self
                .roaming_app_data
                .as_deref()
                .map(|root| key == root)
                .unwrap_or(false)
        {
            return false;
        }
        true
    }

    pub(crate) fn is_safe_temp_root(&self, path: &Path) -> bool {
        let Some(key) = normalize_path_key(path) else {
            return false;
        };
        self.temp_roots
            .iter()
            .any(|root| is_within_key(&key, root))
    }

    fn is_user_critical_key(&self, key: &str) -> bool {
        if self
            .user_profile
            .as_deref()
            .map(|root| key == root)
            .unwrap_or(false)
        {
            return true;
        }
        if self
            .local_app_data
            .as_deref()
            .map(|root| key == root)
            .unwrap_or(false)
            || self
                .roaming_app_data
                .as_deref()
                .map(|root| key == root)
                .unwrap_or(false)
            || self
                .local_low
                .as_deref()
                .map(|root| key == root)
                .unwrap_or(false)
        {
            return true;
        }
        if self
            .critical_user_roots
            .iter()
            .any(|root| is_within_key(key, root))
        {
            return true;
        }
        let parts = key_parts(key);
        if parts.first() == Some(&"users")
            && parts.len() >= 3
            && matches!(
                parts[2],
                "documents" | "desktop" | "downloads" | "pictures" | "music" | "videos" | "onedrive"
            )
        {
            return true;
        }
        if parts.first() == Some(&"users")
            && ((parts.len() == 3 && parts[2] == "appdata")
                || (parts.len() == 4
                    && parts[2] == "appdata"
                    && matches!(parts[3], "local" | "roaming" | "locallow")))
        {
            return true;
        }
        false
    }

    fn is_configured_system_protected_key(&self, key: &str) -> bool {
        let Some(system) = &self.system_root else {
            return false;
        };
        let Some(rel) = relative_parts(key, system) else {
            return false;
        };
        if rel.is_empty() {
            return true;
        }
        if rel[0] == "system32" && rel.len() >= 2 && rel[1] == "d3d_cache" {
            return false;
        }
        if matches!(
            rel[0],
            "system32"
                | "syswow64"
                | "winsxs"
                | "servicing"
                | "assembly"
                | "boot"
                | "fonts"
                | "inf"
                | "microsoft.net"
                | "security"
                | "installer"
        ) {
            return true;
        }
        rel.len() >= 2 && rel[0] == "logs" && rel[1] == "cbs"
    }

    fn is_configured_defender_protected_key(&self, key: &str) -> bool {
        let Some(program) = &self.program_data else {
            return false;
        };
        let Some(rel) = relative_parts(key, program) else {
            return false;
        };
        if rel.len() < 3
            || rel[0] != "microsoft"
            || rel[1] != "windows"
            || rel[2] != "defender"
        {
            return false;
        }
        if rel.len() == 3 {
            return true;
        }
        !matches!(rel[3], "localcopy" | "support")
    }

    fn is_browser_cache_path_key(&self, key: &str) -> bool {
        for root in &self.chromium_user_data_roots {
            if let Some(rel) = relative_parts(key, root) {
                if is_chromium_cache_tail(&rel) {
                    return true;
                }
            }
        }
        for opera_base in &self.opera_bases {
            if let Some(rel) = relative_parts(key, opera_base) {
                if rel.is_empty() {
                    continue;
                }
                let tail = if rel[0] == "_side_profiles" {
                    if rel.len() < 3 {
                        continue;
                    }
                    &rel[2..]
                } else {
                    if !rel[0].starts_with("opera") {
                        continue;
                    }
                    &rel[1..]
                };
                if !tail.is_empty() && CHROMIUM_CACHE_LEAVES.contains(&tail[0]) {
                    return true;
                }
            }
        }
        for firefox_base in &self.firefox_profile_bases {
            if let Some(rel) = relative_parts(key, firefox_base) {
                if rel.len() >= 2 && is_firefox_cache_leaf(rel[1]) {
                    return true;
                }
            }
        }
        false
    }

    fn is_browser_core_key(&self, key: &str) -> bool {
        if self.is_browser_cache_path_key(key) {
            let file_name = key.rsplit('\\').next().unwrap_or("");
            return is_sensitive_browser_file_name(file_name);
        }
        self.browser_bases
            .iter()
            .any(|root| is_within_key(key, root))
    }

    fn is_in_temp_roots(&self, key: &str, allow_root: bool) -> bool {
        self.temp_roots.iter().any(|root| {
            if key == root {
                allow_root
            } else {
                is_within_key(key, root)
            }
        })
    }

    fn is_gpu_cache_key(&self, key: &str) -> bool {
        self.gpu_cache_roots
            .iter()
            .any(|root| is_within_key(key, root))
    }

    fn is_developer_cache_key(&self, key: &str) -> bool {
        self.developer_cache_roots
            .iter()
            .any(|root| is_within_key(key, root))
    }

    fn is_third_party_cache_key(&self, key: &str) -> bool {
        self.third_party_cache_roots
            .iter()
            .any(|root| is_within_key(key, root))
    }

    fn is_wer_cache_key(&self, key: &str) -> bool {
        let Some(local) = &self.local_app_data else {
            return false;
        };
        let local_wer = join_root(local, "microsoft\\windows\\wer");
        if ["reportarchive", "reportqueue"]
            .iter()
            .any(|leaf| is_within_key(key, &join_root(&local_wer, leaf)))
        {
            return true;
        }
        if let Some(program) = &self.program_data {
            let program_wer = join_root(program, "microsoft\\windows\\wer");
            if ["reportarchive", "reportqueue", "temp"]
                .iter()
                .any(|leaf| is_within_key(key, &join_root(&program_wer, leaf)))
            {
                return true;
            }
        }
        false
    }

    fn is_system_cache_key(&self, key: &str, file_name: Option<&str>) -> bool {
        let Some(system) = &self.system_root else {
            return false;
        };
        let name = file_name.unwrap_or("");
        let prefetch = join_root(system, "prefetch");
        if is_within_key(key, &prefetch) {
            return name.ends_with(".pf");
        }
        let update = join_root(system, "softwaredistribution\\download");
        if is_within_key(key, &update) {
            return true;
        }
        let delivery = join_root(system, "softwaredistribution\\deliveryoptimization");
        if is_within_key(key, &delivery) {
            return true;
        }
        let delivery_cache = join_root(
            system,
            "serviceprofiles\\networkservice\\appdata\\local\\microsoft\\windows\\deliveryoptimization\\cache",
        );
        if is_within_key(key, &delivery_cache) {
            return true;
        }
        let font_cache = join_root(
            system,
            "serviceprofiles\\localservice\\appdata\\local\\fontcache",
        );
        if is_within_key(key, &font_cache) {
            return true;
        }
        let logs = join_root(system, "logs");
        if is_within_key(key, &logs) {
            return matches!(file_name, Some(name) if name.ends_with(".log") || name.ends_with(".etl") || name.ends_with(".evtx"));
        }
        let minidump = join_root(system, "minidump");
        if is_within_key(key, &minidump) {
            return name.ends_with(".dmp");
        }
        let live_kernel = join_root(system, "livekernelreports");
        if is_within_key(key, &live_kernel) {
            return name.ends_with(".dmp");
        }
        if key == &join_root(system, "memory.dmp") {
            return true;
        }
        if let Some(program) = &self.program_data {
            let defender = join_root(program, "microsoft\\windows defender");
            if is_within_key(key, &join_root(&defender, "localcopy"))
                || is_within_key(key, &join_root(&defender, "support"))
            {
                return true;
            }
        }
        false
    }

    fn is_internet_cache_key(&self, key: &str) -> bool {
        let Some(local) = &self.local_app_data else {
            return false;
        };
        let inetcache = join_root(local, "microsoft\\windows\\inetcache");
        let caches = join_root(local, "microsoft\\windows\\caches");
        is_within_key(key, &inetcache) || is_within_key(key, &caches)
    }

    fn is_crash_dump_key(&self, key: &str, file_name: &str) -> bool {
        let Some(local) = &self.local_app_data else {
            return false;
        };
        let crash_dumps = join_root(local, "crashdumps");
        is_within_key(key, &crash_dumps) && file_name.ends_with(".dmp")
    }

    fn is_crash_dump_scan_root_key(&self, key: &str) -> bool {
        let Some(local) = &self.local_app_data else {
            return false;
        };
        is_within_key(key, &join_root(local, "crashdumps"))
    }

    fn is_thumbnail_file_key(&self, key: &str, file_name: &str) -> bool {
        let Some(local) = &self.local_app_data else {
            return false;
        };
        let explorer = join_root(local, "microsoft\\windows\\explorer");
        is_within_key(key, &explorer)
            && file_name.starts_with("thumbcache_")
            && file_name.ends_with(".db")
    }

    fn is_thumbnail_scan_root_key(&self, key: &str) -> bool {
        let Some(local) = &self.local_app_data else {
            return false;
        };
        key == &join_root(local, "microsoft\\windows\\explorer")
    }

    fn is_scan_root_key(&self, key: &str) -> bool {
        if self.is_in_temp_roots(key, true)
            || self.is_wer_cache_key(key)
            || self.is_internet_cache_key(key)
            || self.is_crash_dump_scan_root_key(key)
            || self.is_browser_cache_path_key(key)
            || self.is_gpu_cache_key(key)
            || self.is_developer_cache_key(key)
            || self.is_third_party_cache_key(key)
            || self.is_thumbnail_scan_root_key(key)
        {
            return true;
        }
        let Some(system) = &self.system_root else {
            return false;
        };
        [
            "prefetch",
            "softwaredistribution\\download",
            "softwaredistribution\\deliveryoptimization",
            "serviceprofiles\\networkservice\\appdata\\local\\microsoft\\windows\\deliveryoptimization\\cache",
            "serviceprofiles\\localservice\\appdata\\local\\fontcache",
            "logs",
            "minidump",
            "livekernelreports",
        ]
        .iter()
        .any(|suffix| is_within_key(key, &join_root(system, suffix)))
            || (key == &join_root(system, "memory.dmp"))
            || self
                .program_data
                .as_deref()
                .map(|program| {
                    let defender = join_root(program, "microsoft\\windows defender");
                    is_within_key(key, &join_root(&defender, "localcopy"))
                        || is_within_key(key, &join_root(&defender, "support"))
                })
                .unwrap_or(false)
    }

    /// 系统/用户关键目录、浏览器核心配置和持久化 Profile 一律禁止进入普通清理。
    pub(crate) fn is_protected_cleanup_path(&self, path: &Path) -> bool {
        let Some(key) = normalize_path_key(path) else {
            return true;
        };
        if is_rebuildable_system_cache_path(&key) {
            return false;
        }
        if self.is_configured_system_protected_key(&key)
            || self.is_configured_defender_protected_key(&key)
            || is_system_protected_key(&key)
            || self.is_user_critical_key(&key)
            || self.is_browser_core_key(&key)
        {
            return true;
        }
        if let Some(local) = &self.local_app_data {
            let packages = join_root(local, "packages");
            if is_within_key(&key, &packages) {
                return true;
            }
            let windows = join_root(local, "microsoft\\windows");
            if is_within_key(&key, &join_root(&windows, "webcache"))
                || is_within_key(&key, &join_root(&windows, "clipboard"))
            {
                return true;
            }
        }
        if let Some(low) = &self.local_low {
            if is_within_key(&key, low) && !self.is_gpu_cache_key(&key) {
                return true;
            }
        }
        crate::storage_scan::scan_engine::is_persistent_app_profile_path(path)
    }

    pub(crate) fn is_allowed_cleanup_file(&self, path: &Path) -> bool {
        if is_reparse_point(path) {
            return false;
        }
        let Some(key) = normalize_path_key(path) else {
            return false;
        };
        if self.is_protected_cleanup_path(path) {
            return false;
        }
        let file_name = path
            .file_name()
            .map(|name| name.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if is_sensitive_browser_file_name(&file_name) {
            return false;
        }
        if self.is_thumbnail_file_key(&key, &file_name) {
            return true;
        }
        if self.is_in_temp_roots(&key, false) {
            return true;
        }
        if self.is_system_cache_key(&key, Some(&file_name)) {
            return true;
        }
        if self.is_crash_dump_key(&key, &file_name)
            || self.is_wer_cache_key(&key)
            || self.is_internet_cache_key(&key)
            || self.is_browser_cache_path_key(&key)
            || self.is_gpu_cache_key(&key)
            || self.is_developer_cache_key(&key)
            || self.is_third_party_cache_key(&key)
        {
            return true;
        }
        false
    }

    pub(crate) fn is_allowed_cleanup_directory(&self, path: &Path) -> bool {
        if is_reparse_point(path) || contains_reparse_point(path) {
            return false;
        }
        let Some(key) = normalize_path_key(path) else {
            return false;
        };
        if self.is_protected_cleanup_path(path) {
            return false;
        }
        let allowed_root = self.is_wer_cache_key(&key)
            || self.is_browser_cache_path_key(&key)
            || self.is_gpu_cache_key(&key)
            || self.is_developer_cache_key(&key)
            || self.is_third_party_cache_key(&key);
        if !allowed_root {
            return false;
        }
        self.directory_contains_only_allowed_files(path)
    }

    fn directory_contains_only_allowed_files(&self, dir: &Path) -> bool {
        let Ok(entries) = fs::read_dir(dir) else {
            return false;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if is_reparse_point(&path) {
                return false;
            }
            let Ok(metadata) = fs::symlink_metadata(&path) else {
                return false;
            };
            if metadata.file_type().is_dir() {
                if self.is_protected_cleanup_path(&path)
                    || !self.directory_contains_only_allowed_files(&path)
                {
                    return false;
                }
            } else if metadata.file_type().is_file() {
                if !self.is_allowed_cleanup_file(&path) {
                    return false;
                }
            } else {
                return false;
            }
        }
        true
    }

    pub(crate) fn is_allowed_winapp2_directory(
        &self,
        path: &Path,
        remove_self: bool,
    ) -> bool {
        if is_reparse_point(path) || path_has_reparse_point(path) {
            return false;
        }
        let Some(key) = normalize_path_key(path) else {
            return false;
        };
        if self.is_protected_cleanup_path(path) {
            return false;
        }
        if remove_self {
            self.is_allowed_cleanup_directory(path)
        } else {
            self.is_scan_root_key(&key)
        }
    }

    pub(crate) fn is_allowed_recycle_path(&self, path: &Path) -> bool {
        let Some(key) = normalize_path_key(path) else {
            return false;
        };
        let parts = key_parts(&key);
        parts.first() == Some(&"$recycle.bin")
    }
}

#[cfg(test)]
pub(crate) mod test_support {
    use super::*;

    pub(crate) struct TestLayout {
        pub root: PathBuf,
        pub local_app_data: PathBuf,
        pub roaming_app_data: PathBuf,
        pub local_low: PathBuf,
        pub user_profile: PathBuf,
        pub program_data: PathBuf,
        pub system_root: PathBuf,
        pub temp_root: PathBuf,
    }

    impl TestLayout {
        pub(crate) fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!(
                "lunathbox_storage_test_{}_{}",
                std::process::id(),
                name
            ));
            let _ = fs::remove_dir_all(&root);
            let local_app_data = root.join("LocalAppData");
            let roaming_app_data = root.join("Roaming");
            let local_low = root.join("LocalLow");
            let user_profile = root.join("Profile");
            let program_data = root.join("ProgramData");
            let system_root = root.join("Windows");
            let temp_root = root.join("Temp");
            for path in [
                &root,
                &local_app_data,
                &roaming_app_data,
                &local_low,
                &user_profile,
                &program_data,
                &system_root,
                &temp_root,
            ] {
                fs::create_dir_all(path).unwrap();
            }
            Self {
                root,
                local_app_data,
                roaming_app_data,
                local_low,
                user_profile,
                program_data,
                system_root,
                temp_root,
            }
        }

        pub(crate) fn policy(&self) -> CleanupPolicy {
            CleanupPolicy::for_tests(
                Some(self.local_app_data.clone()),
                Some(self.roaming_app_data.clone()),
                Some(self.local_low.clone()),
                Some(self.user_profile.clone()),
                Some(self.program_data.clone()),
                Some(self.system_root.clone()),
                vec![self.temp_root.clone()],
                vec![
                    self.user_profile.join("Documents"),
                    self.user_profile.join("Desktop"),
                    self.user_profile.join("Downloads"),
                ],
            )
        }
    }

    impl Drop for TestLayout {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    pub(crate) fn create_junction(link: &Path, target: &Path) -> bool {
        if let Some(parent) = link.parent() {
            let _ = fs::create_dir_all(parent);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let status = std::process::Command::new("cmd.exe")
                .args(["/C", "mklink", "/J"])
                .arg(link)
                .arg(target)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .creation_flags(0x0800_0000)
                .status();
            return status.map(|status| status.success()).unwrap_or(false);
        }
        #[cfg(unix)]
        {
            return std::os::unix::fs::symlink(target, link).is_ok();
        }
        #[cfg(not(any(windows, unix)))]
        {
            false
        }
    }

    pub(crate) fn remove_junction(link: &Path) {
        let _ = fs::remove_dir(link).or_else(|_| fs::remove_file(link));
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::TestLayout;
    use super::*;

    #[test]
    fn policy_rejects_system_user_and_browser_core_paths() {
        let layout = TestLayout::new("policy_reject");
        let policy = layout.policy();

        assert!(policy.is_protected_cleanup_path(Path::new(
            r"C:\Windows\System32\kernel32.dll"
        )));
        assert!(policy.is_protected_cleanup_path(Path::new(
            r"C:\Users\Alice\Documents\notes.txt"
        )));
        assert!(policy.is_protected_cleanup_path(
            &layout.user_profile.join("Documents").join("notes.txt")
        ));

        let login = layout
            .local_app_data
            .join(r"Google\Chrome\User Data\Default\Login Data");
        let bookmarks = layout
            .local_app_data
            .join(r"Google\Chrome\User Data\Default\Bookmarks");
        assert!(policy.is_protected_cleanup_path(&login));
        assert!(policy.is_protected_cleanup_path(&bookmarks));
        assert!(!policy.is_allowed_cleanup_file(&login));
        assert!(!policy.is_allowed_cleanup_file(&bookmarks));

        let cache_file = layout
            .local_app_data
            .join(r"Google\Chrome\User Data\Default\Cache\data_0");
        assert!(!policy.is_protected_cleanup_path(&cache_file));
        assert!(policy.is_allowed_cleanup_file(&cache_file));
    }

    #[test]
    fn policy_allows_new_safe_caches_and_rejects_unknown_files() {
        let layout = TestLayout::new("policy_allow");
        let policy = layout.policy();

        for path in [
            layout.local_app_data.join(r"D3DSCache\shader.bin"),
            layout.local_app_data.join(r"NVIDIA\DXCache\shader.bin"),
            layout.local_app_data.join(r"AMD\DxCache\shader.bin"),
            layout.local_app_data.join(r"Intel\ShaderCache\shader.bin"),
            layout.local_app_data.join(r"npm-cache\pkg.tgz"),
            layout.local_app_data.join(r"pip\Cache\wheel.whl"),
            layout.local_app_data.join(r"Microsoft\Windows\INetCache\data"),
            layout.local_low.join(r"NVIDIA\DXCache\shader.bin"),
        ] {
            assert!(
                policy.is_allowed_cleanup_file(&path),
                "应允许明确缓存路径: {:?}",
                path
            );
        }

        for path in [
            layout.local_app_data.join(r"RandomApp\state.db"),
            layout.local_app_data.join(r"NVIDIA\Settings\profile.json"),
            layout
                .local_app_data
                .join(r"Packages\Vendor.App\LocalCache\state.db"),
            layout
                .local_app_data
                .join(r"Microsoft\Windows\WebCache\WebCacheV01.dat"),
            layout
                .local_app_data
                .join(r"Microsoft\Windows\Clipboard\Pinned\clip.dat"),
            layout.local_low.join(r"SomeApp\state.db"),
            layout.user_profile.join(r"Documents\huge.bin"),
            layout.system_root.join(r"System32\driver.sys"),
        ] {
            assert!(
                !policy.is_allowed_cleanup_file(&path),
                "未知/关键路径必须拒绝: {:?}",
                path
            );
        }
        assert!(policy.is_protected_cleanup_path(Path::new(
            r"C:\Windows.old\Users\Alice\Documents\notes.txt"
        )));
    }

    #[test]
    fn policy_only_allows_thumbcache_in_explorer() {
        let layout = TestLayout::new("policy_thumbnail");
        let policy = layout.policy();
        let explorer = layout
            .local_app_data
            .join(r"Microsoft\Windows\Explorer");

        assert!(policy.is_allowed_cleanup_file(&explorer.join("thumbcache_256.db")));
        assert!(!policy.is_allowed_cleanup_file(&explorer.join("iconcache_256.db")));
        assert!(!policy.is_allowed_cleanup_file(&explorer.join("notes.txt")));
    }

    #[test]
    fn policy_limits_system_logs_and_prefetch_patterns() {
        let layout = TestLayout::new("policy_system");
        let policy = layout.policy();

        assert!(policy.is_allowed_cleanup_file(&layout.system_root.join(r"Prefetch\app.pf")));
        assert!(!policy.is_allowed_cleanup_file(&layout.system_root.join(r"Prefetch\app.exe")));
        assert!(policy.is_allowed_cleanup_file(&layout.system_root.join(r"Logs\system.log")));
        assert!(!policy.is_allowed_cleanup_file(&layout.system_root.join(r"Logs\notes.txt")));
        assert!(!policy.is_allowed_cleanup_file(
            &layout.system_root.join(r"Logs\CBS\cbs.log")
        ));
    }

    #[test]
    fn policy_limits_local_crash_dumps_to_dmp_files() {
        let layout = TestLayout::new("policy_crash_dumps");
        let policy = layout.policy();
        let crash_dumps = layout.local_app_data.join("CrashDumps");

        assert!(policy.is_allowed_cleanup_file(&crash_dumps.join("app.dmp")));
        assert!(!policy.is_allowed_cleanup_file(&crash_dumps.join("notes.txt")));
        assert!(!policy.is_allowed_cleanup_directory(&crash_dumps));
    }
}
