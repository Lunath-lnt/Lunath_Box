// ============================================================================
// 垃圾文件分类定义(从 light-c-main 移植)
// 定义了各种可清理的垃圾文件类型及其扫描规则
// ============================================================================

use serde::{Deserialize, Serialize};

/// 垃圾文件分类枚举
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum JunkCategory {
    /// Windows临时文件 (%TEMP%, Windows\Temp)
    WindowsTemp,
    /// 系统缓存文件 (Prefetch, SoftwareDistribution等)
    SystemCache,
    /// 浏览器缓存 (Chrome, Edge, Firefox等)
    BrowserCache,
    /// 回收站
    RecycleBin,
    /// Windows更新缓存
    WindowsUpdate,
    /// Windows 传递优化缓存
    DeliveryOptimization,
    /// Microsoft Defender 防病毒非关键文件
    WindowsDefenderCache,
    /// 缩略图缓存
    ThumbnailCache,
    /// 日志文件
    LogFiles,
    /// 内存转储文件
    MemoryDump,
    /// 第三方应用缓存(Discord、Teams、网易云音乐等)
    ThirdPartyAppCache,
    /// 字体缓存
    FontCache,
    /// Windows错误报告
    WindowsErrorReports,
    /// Windows 网络/系统缓存 (INetCache、Windows\Caches)
    WindowsInternetCache,
    /// DirectX/NVIDIA/AMD/Intel 着色器缓存
    GraphicsShaderCache,
    /// 开发工具下载/构建缓存
    DeveloperToolCache,
    /// AI 工具可再生缓存（VS Code / Cursor / Claude / Codex 等编辑器缓存叶目录）
    AiToolCache,
    /// 游戏启动器网页与界面缓存（Steam / Epic / Battle.net）
    LauncherCache,
    /// 包管理器独立缓存（pnpm cache 与 store）
    PackageManagerCache,
    /// 用户崩溃转储 (%LOCALAPPDATA%\CrashDumps 的 *.dmp)
    CrashDumps,
    /// 临时目录旧日志 (*.log)
    OldLogs,
    /// Winapp2 社区规则条目(携带条目名,由 deep_scan 专用引擎扫描)
    Winapp2(String),
}

impl JunkCategory {
    /// 获取分类的中文显示名称
    pub fn display_name(&self) -> &str {
        match self {
            JunkCategory::WindowsTemp => "Windows临时文件",
            JunkCategory::SystemCache => "系统缓存",
            JunkCategory::BrowserCache => "浏览器缓存",
            JunkCategory::RecycleBin => "回收站",
            JunkCategory::WindowsUpdate => "Windows更新缓存",
            JunkCategory::DeliveryOptimization => "传递优化文件",
            JunkCategory::WindowsDefenderCache => "Microsoft Defender 防病毒",
            JunkCategory::ThumbnailCache => "缩略图缓存",
            JunkCategory::LogFiles => "日志文件",
            JunkCategory::MemoryDump => "内存转储文件",
            JunkCategory::ThirdPartyAppCache => "第三方应用缓存",
            JunkCategory::FontCache => "字体缓存",
            JunkCategory::WindowsErrorReports => "Windows错误报告",
            JunkCategory::WindowsInternetCache => "Windows 网络缓存",
            JunkCategory::GraphicsShaderCache => "图形着色器缓存",
            JunkCategory::DeveloperToolCache => "开发工具缓存",
            JunkCategory::AiToolCache => "AI 工具缓存",
            JunkCategory::LauncherCache => "启动器缓存",
            JunkCategory::PackageManagerCache => "包管理器缓存",
            JunkCategory::CrashDumps => "崩溃转储",
            JunkCategory::OldLogs => "旧日志",
            JunkCategory::Winapp2(name) => name.as_str(),
        }
    }

    /// 获取分类的描述信息
    pub fn description(&self) -> &str {
        match self {
            JunkCategory::WindowsTemp => "系统和应用程序产生的临时文件，可安全删除",
            JunkCategory::SystemCache => {
                "Windows 预读取缓存（仅 *.pf），删除后程序首次启动会稍慢"
            }
            JunkCategory::BrowserCache => {
                "仅清理 Chrome/Edge/Brave/Firefox/Opera/Vivaldi 的 Cache、Code Cache、GPUCache 等可再生缓存，不触碰书签、密码、Cookie、登录态、扩展和用户配置"
            }
            JunkCategory::RecycleBin => "已删除但未彻底清除的文件",
            JunkCategory::WindowsUpdate => "Windows更新下载的安装包缓存",
            JunkCategory::DeliveryOptimization => {
                "Windows 传递优化下载和分发过程中产生的可重建缓存"
            }
            JunkCategory::WindowsDefenderCache => {
                "Microsoft Defender 生成的非关键日志和临时文件，删除后会自动重建"
            }
            JunkCategory::ThumbnailCache => "文件夹中图片和视频的缩略图缓存",
            JunkCategory::LogFiles => {
                "Windows 组件运行日志（仅 .log/.etl/.evtx，排除 CBS 保护目录）"
            }
            JunkCategory::MemoryDump => {
                "Windows 与应用崩溃转储（MEMORY.DMP、Minidump、CrashDumps、LiveKernelReports），排查问题后可删除"
            }
            JunkCategory::ThirdPartyAppCache => {
                "仅清理 Discord、Slack、Teams、VS Code、Steam/Epic 网页缓存和音乐应用缓存等明确可再生目录，不含用户数据与聊天记录"
            }
            JunkCategory::FontCache => "Windows字体渲染缓存，删除后会自动重建",
            JunkCategory::WindowsErrorReports => {
                "Windows 错误报告的存档、待上报队列和临时报告，不包含其他用户文档"
            }
            JunkCategory::WindowsInternetCache => {
                "Windows 网络缓存（INetCache、Windows\\Caches），删除后自动重建，不含登录态和用户配置"
            }
            JunkCategory::GraphicsShaderCache => {
                "DirectX、NVIDIA、AMD、Intel 着色器缓存，仅限明确缓存目录；删除后游戏或应用首次启动会重新生成"
            }
            JunkCategory::DeveloperToolCache => {
                "npm、pip、NuGet、Go、Yarn 的可再下载或重建缓存，不含项目源码、依赖清单和安装目录"
            }
            JunkCategory::AiToolCache => {
                "VS Code、Cursor、Claude、Codex 等 AI/代码工具的 Cache、Code Cache、CachedData、GPUCache，不含登录态、凭据、会话或扩展数据"
            }
            JunkCategory::LauncherCache => {
                "Steam、Epic Games、Battle.net 启动器的网页界面缓存，删除后自动重建，不触碰游戏本体与存档"
            }
            JunkCategory::PackageManagerCache => {
                "pnpm-cache 与 pnpm store 包下载缓存，可在下次安装时自动下载重建，不触碰项目 node_modules"
            }
            JunkCategory::CrashDumps => {
                "当前用户应用崩溃转储 %LOCALAPPDATA%\\CrashDumps 下的 *.dmp 文件，排查崩溃后可删除"
            }
            JunkCategory::OldLogs => {
                "临时目录下的旧 .log 日志文件，不含系统关键配置与用户文档"
            }
            JunkCategory::Winapp2(_) => "来自 Winapp2 社区规则库的应用残留垃圾",
        }
    }

    /// 获取分类的风险等级 (1-5, 1最安全)
    pub fn risk_level(&self) -> u8 {
        match self {
            JunkCategory::WindowsTemp => 1,
            JunkCategory::ThumbnailCache => 1,
            JunkCategory::FontCache => 1,
            JunkCategory::BrowserCache => 2,
            JunkCategory::WindowsUpdate => 2,
            JunkCategory::DeliveryOptimization => 2,
            JunkCategory::WindowsDefenderCache => 2,
            JunkCategory::LogFiles => 2,
            JunkCategory::WindowsErrorReports => 2,
            JunkCategory::ThirdPartyAppCache => 2,
            JunkCategory::DeveloperToolCache => 2,
            JunkCategory::AiToolCache => 2,
            JunkCategory::LauncherCache => 1,
            JunkCategory::PackageManagerCache => 2,
            JunkCategory::CrashDumps => 3,
            JunkCategory::OldLogs => 1,
            JunkCategory::WindowsInternetCache => 1,
            JunkCategory::GraphicsShaderCache => 1,
            JunkCategory::RecycleBin => 3,
            JunkCategory::SystemCache => 2,
            JunkCategory::MemoryDump => 3,
            // Winapp2 条目的风险由 deep_scan 依据 Default/Warning 覆盖为 2 或 3
            JunkCategory::Winapp2(_) => 2,
        }
    }

    /// 获取该分类需要扫描的路径列表
    pub fn get_scan_paths(&self) -> Vec<ScanPath> {
        match self {
            JunkCategory::WindowsTemp => vec![
                ScanPath::env_path("TEMP", None),
                ScanPath::env_path("TMP", None),
                ScanPath::env_path("SYSTEMROOT", Some("Temp")),
            ],
            // 只清理 Windows 预读取 *.pf;网络缓存单独归类,避免路径和模式口径不一致。
            JunkCategory::SystemCache => vec![ScanPath::env_path("SYSTEMROOT", Some("Prefetch"))],
            JunkCategory::BrowserCache => browser_cache_scan_paths(),
            JunkCategory::RecycleBin => get_all_drive_letters()
                .into_iter()
                .map(|letter| ScanPath::fixed_path(&format!("{}:\\$Recycle.Bin", letter)))
                .collect(),
            JunkCategory::WindowsUpdate => vec![ScanPath::env_path(
                "SYSTEMROOT",
                Some("SoftwareDistribution\\Download"),
            )],
            JunkCategory::DeliveryOptimization => vec![
                // 新旧 Windows 版本使用不同服务账户目录,两个白名单根目录都只包含可重建缓存。
                ScanPath::env_path(
                    "SYSTEMROOT",
                    Some("SoftwareDistribution\\DeliveryOptimization"),
                ),
                ScanPath::env_path(
                    "SYSTEMROOT",
                    Some("ServiceProfiles\\NetworkService\\AppData\\Local\\Microsoft\\Windows\\DeliveryOptimization\\Cache"),
                ),
            ],
            JunkCategory::WindowsDefenderCache => vec![
                // Windows 清理向导的 Defender 项只指向这两个目录,不泛扫 Defender 数据根目录。
                ScanPath::env_path(
                    "PROGRAMDATA",
                    Some("Microsoft\\Windows Defender\\LocalCopy"),
                ),
                ScanPath::env_path(
                    "PROGRAMDATA",
                    Some("Microsoft\\Windows Defender\\Support"),
                ),
            ],
            JunkCategory::LogFiles => vec![ScanPath::env_path("SYSTEMROOT", Some("Logs"))],
            JunkCategory::MemoryDump => vec![
                ScanPath::env_path("SYSTEMROOT", Some("Minidump")),
                ScanPath::env_path("SYSTEMROOT", Some("MEMORY.DMP")),
                ScanPath::env_path("SYSTEMROOT", Some("LiveKernelReports")),
            ],
            JunkCategory::CrashDumps => {
                vec![ScanPath::env_path("LOCALAPPDATA", Some("CrashDumps"))]
            }
            JunkCategory::OldLogs => {
                vec![ScanPath::env_path("LOCALAPPDATA", Some("Temp"))]
            }
            JunkCategory::AiToolCache => vec![
                ScanPath::env_path("APPDATA", Some("Code\\Cache")),
                ScanPath::env_path("APPDATA", Some("Code\\Code Cache")),
                ScanPath::env_path("APPDATA", Some("Code\\CachedData")),
                ScanPath::env_path("APPDATA", Some("Code\\GPUCache")),
                ScanPath::env_path("APPDATA", Some("Cursor\\Cache")),
                ScanPath::env_path("APPDATA", Some("Cursor\\Code Cache")),
                ScanPath::env_path("APPDATA", Some("Cursor\\CachedData")),
                ScanPath::env_path("APPDATA", Some("Claude\\Cache")),
                ScanPath::env_path("APPDATA", Some("Claude\\Code Cache")),
            ],
            JunkCategory::LauncherCache => vec![
                ScanPath::env_path("LOCALAPPDATA", Some("Steam\\htmlcache")),
                ScanPath::env_path("LOCALAPPDATA", Some("EpicGamesLauncher\\Saved\\webcache")),
                ScanPath::env_path("LOCALAPPDATA", Some("Battle.net\\Cache")),
                ScanPath::env_path("APPDATA", Some("Battle.net\\Cache")),
            ],
            JunkCategory::PackageManagerCache => vec![
                ScanPath::env_path("LOCALAPPDATA", Some("pnpm-cache")),
                ScanPath::env_path("LOCALAPPDATA", Some("pnpm\\store")),
            ],
            JunkCategory::ThirdPartyAppCache => third_party_cache_scan_paths(),
            JunkCategory::FontCache => vec![ScanPath::env_path(
                "SYSTEMROOT",
                Some("ServiceProfiles\\LocalService\\AppData\\Local\\FontCache"),
            )],
            JunkCategory::WindowsErrorReports => vec![
                ScanPath::env_path(
                    "LOCALAPPDATA",
                    Some("Microsoft\\Windows\\WER\\ReportArchive"),
                ),
                ScanPath::env_path(
                    "LOCALAPPDATA",
                    Some("Microsoft\\Windows\\WER\\ReportQueue"),
                ),
                ScanPath::env_path(
                    "PROGRAMDATA",
                    Some("Microsoft\\Windows\\WER\\ReportArchive"),
                ),
                ScanPath::env_path(
                    "PROGRAMDATA",
                    Some("Microsoft\\Windows\\WER\\ReportQueue"),
                ),
                ScanPath::env_path("PROGRAMDATA", Some("Microsoft\\Windows\\WER\\Temp")),
            ],
            JunkCategory::WindowsInternetCache => vec![
                ScanPath::env_path("LOCALAPPDATA", Some("Microsoft\\Windows\\INetCache")),
                ScanPath::env_path("LOCALAPPDATA", Some("Microsoft\\Windows\\Caches")),
            ],
            JunkCategory::GraphicsShaderCache => graphics_shader_cache_scan_paths(),
            JunkCategory::DeveloperToolCache => developer_cache_scan_paths(),
            // 只清理当前用户的缩略图缓存,不扫描其他用户配置目录。
            JunkCategory::ThumbnailCache => vec![ScanPath::env_path(
                "LOCALAPPDATA",
                Some("Microsoft\\Windows\\Explorer"),
            )],
            // Winapp2 条目由 deep_scan 专用引擎扫描,不走静态路径配置
            JunkCategory::Winapp2(_) => Vec::new(),
        }
    }

    /// 获取该分类的文件过滤规则
    pub fn get_file_patterns(&self) -> Vec<&'static str> {
        match self {
            JunkCategory::WindowsTemp => vec!["*"],
            JunkCategory::SystemCache => vec!["*.pf"],
            JunkCategory::BrowserCache => vec!["*"],
            JunkCategory::RecycleBin => vec!["*"],
            JunkCategory::WindowsUpdate => vec!["*"],
            JunkCategory::DeliveryOptimization => vec!["*"],
            JunkCategory::WindowsDefenderCache => vec!["*"],
            // 只算缩略图缓存。**故意不含 iconcache_*.db**：
            // 清理端（storage_clean.rs 的 thumbnail_cache 分支）只删 thumbcache_*，
            // 扫描端要是把 iconcache 也算进来，界面就会虚报一段删不掉的可释放空间。
            // 而且常规清理里删图标缓存是危险的——Explorer 持有句柄删不干净、
            // 或删掉后没按当前缩放重建，桌面图标与快捷方式整片发糊（用户已反馈过）。
            // 图标缓存交给显式的「重建图标缓存」修复动作处理（storage_clean::rebuild_icon_cache），
            // 那条路径会先退出 Explorer 再删、删完拉起，保证按当前缩放干净重画。
            JunkCategory::ThumbnailCache => vec!["thumbcache_*.db"],
            JunkCategory::LogFiles => vec!["*.log", "*.etl", "*.evtx"],
            JunkCategory::MemoryDump => vec!["*.dmp", "MEMORY.DMP"],
            JunkCategory::ThirdPartyAppCache => vec!["*"],
            JunkCategory::FontCache => vec!["*"],
            JunkCategory::WindowsErrorReports => vec!["*"],
            JunkCategory::WindowsInternetCache => vec!["*"],
            JunkCategory::GraphicsShaderCache => vec!["*"],
            JunkCategory::DeveloperToolCache => vec!["*"],
            JunkCategory::AiToolCache => vec!["*"],
            JunkCategory::LauncherCache => vec!["*"],
            JunkCategory::PackageManagerCache => vec!["*"],
            JunkCategory::CrashDumps => vec!["*.dmp"],
            JunkCategory::OldLogs => vec!["*.log"],
            JunkCategory::Winapp2(_) => Vec::new(),
        }
    }

    /// 获取所有分类
    pub fn all() -> Vec<JunkCategory> {
        vec![
            JunkCategory::WindowsTemp,
            JunkCategory::SystemCache,
            JunkCategory::BrowserCache,
            JunkCategory::RecycleBin,
            JunkCategory::WindowsUpdate,
            JunkCategory::DeliveryOptimization,
            JunkCategory::WindowsDefenderCache,
            JunkCategory::ThumbnailCache,
            JunkCategory::LogFiles,
            JunkCategory::CrashDumps,
            JunkCategory::MemoryDump,
            JunkCategory::AiToolCache,
            JunkCategory::LauncherCache,
            JunkCategory::PackageManagerCache,
            JunkCategory::ThirdPartyAppCache,
            JunkCategory::OldLogs,
            JunkCategory::FontCache,
            JunkCategory::WindowsErrorReports,
            JunkCategory::WindowsInternetCache,
            JunkCategory::GraphicsShaderCache,
            JunkCategory::DeveloperToolCache,
        ]
    }
}

const CHROMIUM_CACHE_LEAVES: &[&str] = &[
    "Cache",
    "Code Cache",
    "GPUCache",
    "ShaderCache",
    "GrShaderCache",
    "GraphiteDawnCache",
    "DawnCache",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
];

fn scan_path_for_pattern(env_var: &str, pattern: &str) -> ScanPath {
    if pattern.contains('*') || pattern.contains('?') {
        ScanPath::glob_path(env_var, pattern)
    } else {
        ScanPath::env_path(env_var, Some(pattern))
    }
}

fn push_chromium_user_data_caches(paths: &mut Vec<ScanPath>, env_var: &str, user_data: &str) {
    for profile in ["Default", "Profile *", "Guest Profile", "System Profile"] {
        for leaf in CHROMIUM_CACHE_LEAVES {
            paths.push(scan_path_for_pattern(
                env_var,
                &format!("{}\\{}\\{}", user_data, profile, leaf),
            ));
        }
    }
    for leaf in ["ShaderCache", "GrShaderCache"] {
        paths.push(scan_path_for_pattern(
            env_var,
            &format!("{}\\{}", user_data, leaf),
        ));
    }
}

fn push_direct_profile_caches(paths: &mut Vec<ScanPath>, env_var: &str, profile_root: &str) {
    for leaf in CHROMIUM_CACHE_LEAVES {
        paths.push(scan_path_for_pattern(
            env_var,
            &format!("{}\\{}", profile_root, leaf),
        ));
    }
}

fn browser_cache_scan_paths() -> Vec<ScanPath> {
    let mut paths = Vec::new();
    for user_data in [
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
        push_chromium_user_data_caches(&mut paths, "LOCALAPPDATA", user_data);
    }
    for profile in [
        "Opera Software\\Opera Stable",
        "Opera Software\\Opera GX Stable",
    ] {
        push_direct_profile_caches(&mut paths, "APPDATA", profile);
        push_direct_profile_caches(&mut paths, "LOCALAPPDATA", profile);
    }
    for env_var in ["LOCALAPPDATA", "APPDATA"] {
        paths.push(scan_path_for_pattern(
            env_var,
            "Mozilla\\Firefox\\Profiles\\*\\cache2",
        ));
        paths.push(scan_path_for_pattern(
            env_var,
            "Mozilla\\Firefox\\Profiles\\*\\startupCache",
        ));
    }
    paths
}

fn push_app_caches(
    paths: &mut Vec<ScanPath>,
    env_var: &str,
    app_root: &str,
    leaves: &[&str],
) {
    for leaf in leaves {
        paths.push(scan_path_for_pattern(
            env_var,
            &format!("{}\\{}", app_root, leaf),
        ));
    }
}

fn third_party_cache_scan_paths() -> Vec<ScanPath> {
    let mut paths = Vec::new();
    let electron_leaves = [
        "Cache",
        "Code Cache",
        "GPUCache",
        "ShaderCache",
        "DawnCache",
        "DawnGraphiteCache",
        "GrShaderCache",
    ];
    for env_var in ["APPDATA", "LOCALAPPDATA"] {
        push_app_caches(&mut paths, env_var, "discord", &electron_leaves);
    }
    push_app_caches(&mut paths, "APPDATA", "Slack", &electron_leaves);
    push_app_caches(
        &mut paths,
        "APPDATA",
        "Microsoft\\Teams",
        &electron_leaves,
    );
    for (env_var, root) in [
        ("LOCALAPPDATA", "Netease\\CloudMusic\\Cache"),
        ("APPDATA", "Tencent\\QQMusic\\Cache"),
    ] {
        paths.push(scan_path_for_pattern(env_var, root));
    }
    paths
}

fn graphics_shader_cache_scan_paths() -> Vec<ScanPath> {
    let mut paths = Vec::new();
    for (env_var, sub) in [
        ("LOCALAPPDATA", "D3DSCache"),
        ("LOCALAPPDATA", "NVIDIA\\DXCache"),
        ("LOCALAPPDATA", "NVIDIA\\GLCache"),
        ("LOCALAPPDATA", "NVIDIA\\ComputeCache"),
        ("LOCALAPPDATA", "NVIDIA Corporation\\NV_Cache"),
        ("LOCALAPPDATA", "AMD\\DxCache"),
        ("LOCALAPPDATA", "AMD\\GLCache"),
        ("LOCALAPPDATA", "AMD\\DxcCache"),
        ("LOCALAPPDATA", "AMD\\VkCache"),
        ("LOCALAPPDATA", "Intel\\ShaderCache"),
        ("APPDATA", "NVIDIA\\ComputeCache"),
        ("PROGRAMDATA", "NVIDIA Corporation\\NV_Cache"),
        ("PROGRAMDATA", "Intel\\ShaderCache"),
        (
            "USERPROFILE",
            "AppData\\LocalLow\\NVIDIA\\DXCache",
        ),
        (
            "USERPROFILE",
            "AppData\\LocalLow\\NVIDIA\\PerDriverVersion\\DXCache",
        ),
        ("USERPROFILE", "AppData\\LocalLow\\AMD\\DxCache"),
        ("USERPROFILE", "AppData\\LocalLow\\Intel\\ShaderCache"),
    ] {
        paths.push(ScanPath::env_path(env_var, Some(sub)));
    }
    paths
}

fn developer_cache_scan_paths() -> Vec<ScanPath> {
    let mut paths = Vec::new();
    for (env_var, sub) in [
        ("LOCALAPPDATA", "npm-cache"),
        ("APPDATA", "npm-cache"),
        ("LOCALAPPDATA", "pip\\Cache"),
        ("LOCALAPPDATA", "NuGet\\v3-cache"),
        ("LOCALAPPDATA", "NuGet\\plugins-cache"),
        ("LOCALAPPDATA", "NuGet\\http-cache"),
        ("LOCALAPPDATA", "go-build"),
        ("LOCALAPPDATA", "Yarn\\Cache"),
        ("LOCALAPPDATA", "Yarn\\Berry\\cache"),
    ] {
        paths.push(ScanPath::env_path(env_var, Some(sub)));
    }
    paths
}

/// 获取当前系统中存在的驱动器盘符
fn get_all_drive_letters() -> Vec<char> {
    ('A'..='Z')
        .filter(|letter| {
            let path = std::path::PathBuf::from(format!("{}:\\", letter));
            path.exists() && path.is_dir()
        })
        .collect()
}

/// 扫描路径配置
#[derive(Debug, Clone)]
pub struct ScanPath {
    /// 路径类型
    pub path_type: PathType,
    /// 基础路径或环境变量名
    pub base: String,
    /// 子路径(可选)
    pub sub_path: Option<String>,
}

/// 路径类型
#[derive(Debug, Clone)]
pub enum PathType {
    /// 固定路径
    Fixed,
    /// 基于环境变量的路径
    EnvBased,
    /// 基于环境变量的通配符展开路径
    GlobExpand,
}

impl ScanPath {
    /// 创建固定路径
    pub fn fixed_path(path: &str) -> Self {
        ScanPath {
            path_type: PathType::Fixed,
            base: path.to_string(),
            sub_path: None,
        }
    }

    /// 创建基于环境变量的路径
    pub fn env_path(env_var: &str, sub_path: Option<&str>) -> Self {
        ScanPath {
            path_type: PathType::EnvBased,
            base: env_var.to_string(),
            sub_path: sub_path.map(|s| s.to_string()),
        }
    }

    /// 创建基于环境变量的通配符路径
    pub fn glob_path(env_var: &str, pattern: &str) -> Self {
        ScanPath {
            path_type: PathType::GlobExpand,
            base: env_var.to_string(),
            sub_path: Some(pattern.to_string()),
        }
    }

    /// 解析为实际路径
    pub fn resolve(&self) -> Option<std::path::PathBuf> {
        match &self.path_type {
            PathType::Fixed => {
                let path = std::path::PathBuf::from(&self.base);
                if path.exists() {
                    Some(path)
                } else {
                    log::debug!("扫描路径不存在，跳过: {:?}", path);
                    None
                }
            }
            PathType::EnvBased => std::env::var(&self.base).ok().and_then(|base_path| {
                let mut path = std::path::PathBuf::from(base_path);
                if let Some(sub) = &self.sub_path {
                    path.push(sub);
                }
                if path.exists() {
                    Some(path)
                } else {
                    log::debug!("扫描路径不存在，跳过: {:?}", path);
                    None
                }
            }),
            PathType::GlobExpand => None,
        }
    }

    /// 解析为实际路径列表
    pub fn resolve_all(&self) -> Vec<std::path::PathBuf> {
        match &self.path_type {
            PathType::Fixed | PathType::EnvBased => self.resolve().into_iter().collect(),
            PathType::GlobExpand => {
                let Some(pattern) = &self.sub_path else {
                    return Vec::new();
                };

                let Ok(base_path) = std::env::var(&self.base) else {
                    log::debug!("环境变量不存在，跳过 Glob 展开: {}", self.base);
                    return Vec::new();
                };

                let mut full_pattern = std::path::PathBuf::from(base_path);
                full_pattern.push(pattern);
                let pattern_string = full_pattern.to_string_lossy().to_string();

                let results: Vec<std::path::PathBuf> = match glob::glob(&pattern_string) {
                    Ok(paths) => paths
                        .filter_map(|entry| entry.ok())
                        .filter(|path| path.exists())
                        .collect(),
                    Err(err) => {
                        log::debug!("Glob 模式无效，跳过: {} ({})", pattern_string, err);
                        Vec::new()
                    }
                };

                log::debug!(
                    "Glob 展开 '{}' 得到 {} 个路径",
                    pattern_string,
                    results.len()
                );
                results
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scan_sub_paths(category: &JunkCategory) -> Vec<String> {
        category
            .get_scan_paths()
            .into_iter()
            .filter_map(|path| path.sub_path.or(Some(path.base)))
            .collect()
    }

    #[test]
    fn active_categories_include_new_safe_groups_and_drop_unsafe_legacy_groups() {
        let names: Vec<String> = JunkCategory::all()
            .into_iter()
            .map(|category| category.display_name().to_string())
            .collect();

        for expected in [
            "浏览器缓存",
            "Windows 网络缓存",
            "图形着色器缓存",
            "开发工具缓存",
            "Windows错误报告",
            "内存转储文件",
        ] {
            assert!(names.iter().any(|name| name == expected), "缺少分类: {}", expected);
        }
        for removed in ["旧版Windows安装", "安装程序临时文件", "剪贴板缓存"] {
            assert!(!names.iter().any(|name| name == removed), "危险分类应下线: {}", removed);
        }
    }

    #[test]
    fn five_new_categories_present_and_paths_disjoint_from_third_party_and_memory() {
        let names: Vec<String> = JunkCategory::all().iter().map(|c| c.display_name().to_string()).collect();
        for expected in ["AI 工具缓存", "启动器缓存", "包管理器缓存", "崩溃转储", "旧日志"] {
            assert!(names.contains(&expected.to_string()), "缺少专属分类: {}", expected);
        }
        let collect_paths = |cat: &JunkCategory| -> Vec<String> {
            cat.get_scan_paths().into_iter().map(|p| {
                let base = p.sub_path.unwrap_or(p.base);
                base.to_lowercase()
            }).collect()
        };
        let third: Vec<String> = collect_paths(&JunkCategory::ThirdPartyAppCache);
        assert!(!third.iter().any(|p| p.contains("code\\cache") || p.contains("steam\\htmlcache")), "第三方缓存仍与专属分类重叠: {:?}", third);
        for cat in [JunkCategory::AiToolCache, JunkCategory::LauncherCache, JunkCategory::CrashDumps] {
            for p in collect_paths(&cat) {
                assert!(!third.contains(&p), "与第三方缓存重叠: {}", p);
            }
        }
        let mem = collect_paths(&JunkCategory::MemoryDump);
        for p in collect_paths(&JunkCategory::CrashDumps) {
            assert!(!mem.contains(&p), "与内存转储重叠: {}", p);
        }
    }

    #[test]
    fn every_active_category_has_explicit_paths_and_patterns() {
        for category in JunkCategory::all() {
            assert!(
                !category.get_scan_paths().is_empty(),
                "{} 缺少扫描路径",
                category.display_name()
            );
            assert!(
                !category.get_file_patterns().is_empty(),
                "{} 缺少文件过滤模式",
                category.display_name()
            );
        }
    }

    #[test]
    fn browser_cache_paths_only_end_in_regenerable_cache_leaves() {
        let browser = JunkCategory::BrowserCache;
        for pattern in scan_sub_paths(&browser) {
            let lower = pattern.to_lowercase();
            for forbidden in [
                "bookmarks",
                "login data",
                "cookies",
                "indexeddb",
                "local storage",
                "session storage",
                "extensions",
                "user data\\default\\network",
            ] {
                assert!(
                    !lower.contains(forbidden),
                    "浏览器规则不应命中核心数据 {}: {}",
                    forbidden,
                    pattern
                );
            }
            let leaf = lower
                .rsplit(['\\', '/'])
                .next()
                .unwrap_or_default();
            assert!(
                CHROMIUM_CACHE_LEAVES
                    .iter()
                    .any(|allowed| allowed.eq_ignore_ascii_case(leaf))
                    || matches!(leaf, "cache2" | "startupcache"),
                "浏览器规则必须落在明确缓存目录: {}",
                pattern
            );
        }
    }

    #[test]
    fn graphics_and_developer_paths_are_explicit_allowlists() {
        let graphics = scan_sub_paths(&JunkCategory::GraphicsShaderCache)
            .join("|")
            .to_lowercase();
        for expected in [
            "d3dscache",
            "dxcache",
            "glcache",
            "dxccache",
            "vkcache",
            "intel\\shadercache",
        ] {
            assert!(graphics.contains(expected), "缺少图形缓存路径: {}", expected);
        }

        let dev = scan_sub_paths(&JunkCategory::DeveloperToolCache)
            .join("|")
            .to_lowercase();
        for expected in [
            "npm-cache",
            "pip\\cache",
            "nuget\\v3-cache",
            "nuget\\plugins-cache",
            "go-build",
            "yarn\\cache",
        ] {
            assert!(dev.contains(expected), "缺少开发缓存路径: {}", expected);
        }
        assert!(!graphics.contains('*'));
        assert!(!dev.contains('*'));
    }

    #[test]
    fn system_and_internet_cache_have_separate_paths_and_patterns() {
        let system_paths = scan_sub_paths(&JunkCategory::SystemCache);
        assert_eq!(system_paths.len(), 1);
        assert!(system_paths[0].to_lowercase().ends_with("prefetch"));
        assert_eq!(JunkCategory::SystemCache.get_file_patterns(), vec!["*.pf"]);

        let internet_paths = scan_sub_paths(&JunkCategory::WindowsInternetCache)
            .join("|")
            .to_lowercase();
        assert!(internet_paths.contains("inetcache"));
        assert!(internet_paths.contains("\\caches"));
    }

    #[test]
    fn thumbnail_cache_only_scans_current_user_explorer() {
        let paths = scan_sub_paths(&JunkCategory::ThumbnailCache);
        assert_eq!(paths.len(), 1);
        assert!(paths[0].to_lowercase().contains("microsoft\\windows\\explorer"));
        assert!(!paths[0].to_lowercase().contains("users\\*"));
        assert_eq!(
            JunkCategory::ThumbnailCache.get_file_patterns(),
            vec!["thumbcache_*.db"]
        );
    }
}
