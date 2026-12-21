//! 浏览器扩展桥接服务。
//!
//! 在 127.0.0.1 的固定端口上监听，接收浏览器扩展发来的 HTTP 下载请求，
//! 转交给内置的 NDM 式动态多线程下载引擎处理。
//! 只监听回环地址，外部无法访问。
//!
//! 另外承担两件事（都不需要前端再注册新的 Tauri 命令）：
//! - `/extension`：返回云端扩展包信息 + 本机安装情况 + 连接状态，
//!   供桌面端设置页与扩展弹窗共用同一份数据源；
//! - `/extension/download` + `/extension/reveal`：把扩展包下载到下载目录并打开所在文件夹。
//!   下载走普通单连接流式下载（不是多线程加速引擎），地址只允许来自服务器配置，
//!   绝不接受调用方自带的 URL —— 否则任何本地网页都能拿这个接口往磁盘写文件。

use axum::{
    extract::{Query, Request, State},
    http::{header, HeaderMap, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Json, Response},
    routing::{get, post},
    Router,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::AppHandle;
use tower_http::cors::{AllowOrigin, CorsLayer};

/// 固定监听端口（仅回环，供浏览器扩展发现）
pub static BRIDGE_PORT: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(5212);

/// 与共享扩展 1.2.2 相同的默认端口和自动回退范围。
pub const DEFAULT_BRIDGE_PORT: u16 = 5212;
pub const PORT_RANGE_END: u16 = 5232;

/// 端口候选公开契约：自定义端口只优先尝试一次，随后扫描完整默认范围。
pub fn port_candidates(custom: u16) -> Vec<u16> {
    let mut candidates = Vec::new();
    let mut push = |port: u16| {
        if !candidates.contains(&port) {
            candidates.push(port);
        }
    };
    if (1024..=65535).contains(&custom) {
        push(custom);
    }
    for port in DEFAULT_BRIDGE_PORT..=PORT_RANGE_END {
        push(port);
    }
    candidates
}

/// 与参考下载器一致：扩展只提交网络下载，不接受 file:// 等本机协议；
/// 复用加速器链路校验器：拒绝 URL 内嵌凭据与回环/私网/链路本地地址（SSRF，N02）。
fn valid_download_url(url: &str) -> bool {
    crate::downloader::validate_accel_download_url(url).is_ok()
}

/// 服务器还没放扩展配置时用的兜底包地址（同一台自建服务器，仍然受主机白名单约束）
const EXTENSION_FALLBACK_URL: &str =
    "https://box.lunath.cn/downloads/Lunath_Download_Expand-1.2.2.zip";
const EXTENSION_FALLBACK_VERSION: &str = crate::extension_pack::EXT_VERSION;

/// 云端扩展信息缓存时长：弹窗与设置页会反复问，别把服务器打爆
const EXTENSION_CACHE_TTL: Duration = Duration::from_secs(60);

#[derive(Clone)]
pub struct BridgeState {
    pub app: AppHandle,
}

static BRIDGE_RUNNING: LazyLock<std::sync::Arc<AtomicBool>> =
    LazyLock::new(|| std::sync::Arc::new(AtomicBool::new(false)));

/// 桥 serve 任务句柄：重启/退出前 abort 之，及时释放本进程的监听句柄
static BRIDGE_TASK: std::sync::OnceLock<tokio::task::AbortHandle> = std::sync::OnceLock::new();

/// 扩展最近一次心跳的时间戳（epoch 毫秒，0 = 从未心跳）
static LAST_EXTENSION_PING_MS: AtomicU64 = AtomicU64::new(0);
/// 心跳里扩展自报的桥接端口：和 BRIDGE_PORT 不一致说明扩展设置里的端口填错了
static LAST_EXTENSION_PING_PORT: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Deserialize)]
pub struct DownloadRequest {
    pub url: String,
    pub file_name: Option<String>,
    /// 扩展侧传入的保存目录（仅展示用，实际目录由应用设置决定，故不读取）
    #[allow(dead_code)]
    pub save_dir: Option<String>,
    pub max_segments: Option<i32>,
}

#[derive(Debug, Serialize)]
pub struct DownloadResponse {
    pub success: bool,
    pub task_id: String,
    /// 实际落盘文件名（去重后）
    pub file_name: String,
    /// 实际保存目录（应用内「下载位置」设置决定，扩展端只做展示）
    pub save_dir: String,
    pub error: Option<String>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

// ====================== 扩展信息 ======================

/// 云端扩展包信息（与服务器 /config/extension.json 同结构）
#[derive(Debug, Clone, Default, Serialize)]
pub struct ExtensionPackageInfo {
    pub version: String,
    pub url: String,
    pub sha256: String,
    pub size: u64,
    pub updated_at: String,
    pub notes: String,
}

/// 本机扩展安装情况
#[derive(Debug, Clone, Default, Serialize)]
pub struct ExtensionInstallInfo {
    /// 是否检测到扩展安装
    pub installed: bool,
    /// 已安装扩展的版本（读不到时留空）
    pub version: String,
    /// 已安装扩展所在目录
    pub path: String,
    /// 来源：local = 一键安装目录；browser = 浏览器扩展目录；
    /// browser:<浏览器名> = 浏览器配置（Secure Preferences）里的权威版本
    pub source: String,
}

/// 桥接看到的扩展整体状态
#[derive(Debug, Clone, Serialize)]
pub struct ExtensionBridgeInfo {
    pub running: bool,
    pub port: u16,
    pub app_version: String,
    /// 云端扩展信息是否可用（服务器还没放配置时为 false）
    pub available: bool,
    /// 云端最新扩展包信息，取不到时为 null
    pub package: Option<ExtensionPackageInfo>,
    /// 本机已安装扩展的情况
    pub installed: ExtensionInstallInfo,
    /// 扩展最近一次心跳距今毫秒（0 = 从未心跳）
    pub ping_age_ms: u64,
    /// 心跳里扩展自报的端口（与桌面端不一致说明扩展里的端口设置不对）
    pub ping_port: u16,
}

/// 下载结果（给桌面端界面显示用）
#[derive(Debug, Serialize)]
pub struct ExtensionDownloadResult {
    pub success: bool,
    /// 已下载文件的绝对路径
    pub path: String,
    /// 落盘文件名
    pub file_name: String,
    /// 实际大小（字节）
    pub size: u64,
    /// 实际算出的 sha256（小写十六进制）
    pub sha256: String,
    /// 与服务器声明的 sha256 是否一致
    pub verified: bool,
    /// 服务器声明的 sha256（服务器没给时为空，前端据此区分"没给校验值"和"校验不一致"）
    pub expected_sha256: String,
    /// 失败时的中文原因（成功时为空）
    pub error: Option<String>,
}

/// 一键安装脚本把扩展解压到 %LOCALAPPDATA%\LunathBox\Extension
fn extension_install_dir() -> PathBuf {
    dirs::data_local_dir()
        .map(|d| d.join("LunathBox").join("Extension"))
        .unwrap_or_else(|| PathBuf::from("LunathBox").join("Extension"))
}

/// 读 manifest.json，返回 (版本, 名称)
fn read_manifest(dir: &Path) -> Option<(String, String)> {
    let text = std::fs::read_to_string(dir.join("manifest.json")).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    let version = value
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let name = value
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    Some((version, name))
}

/// 是不是我们的扩展：名字里带 Lunath Box，或申请了桥接端口的主机权限
fn manifest_is_lunath(dir: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(dir.join("manifest.json")) else {
        return false;
    };
    text.contains("Lunath Box") || text.contains("127.0.0.1:5212")
}

fn manifest_info(dir: &Path, source: &str) -> Option<ExtensionInstallInfo> {
    if !manifest_is_lunath(dir) {
        return None;
    }
    let (version, _) = read_manifest(dir)?;
    Some(ExtensionInstallInfo {
        installed: true,
        version,
        path: dir.to_string_lossy().to_string(),
        source: source.to_string(),
    })
}

/// 浏览器扩展目录：Edge / Chrome / Brave 的各 Profile 下的 Extensions
fn browser_extension_dirs() -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    let Some(local) = dirs::data_local_dir() else {
        return out;
    };
    const BRANDS: [&str; 4] = [
        "Microsoft\\Edge\\User Data",
        "Google\\Chrome\\User Data",
        "BraveSoftware\\Brave-Browser\\User Data",
        "Vivaldi\\User Data",
    ];
    for brand in BRANDS {
        let base = local.join(brand);
        if !base.is_dir() {
            continue;
        }
        let mut profiles: Vec<PathBuf> = vec![base.join("Default")];
        if let Ok(entries) = std::fs::read_dir(&base) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with("Profile ") {
                    profiles.push(entry.path());
                }
            }
        }
        for profile in profiles {
            let ext_root = profile.join("Extensions");
            let Ok(entries) = std::fs::read_dir(&ext_root) else {
                continue;
            };
            for entry in entries.flatten() {
                let id_dir = entry.path();
                if !id_dir.is_dir() {
                    continue;
                }
                let Ok(versions) = std::fs::read_dir(&id_dir) else {
                    continue;
                };
                for version_entry in versions.flatten() {
                    let version_dir = version_entry.path();
                    if version_dir.is_dir() {
                        out.push(version_dir);
                    }
                }
            }
        }
    }
    out
}

/// 版本号拆成数字段（"1.10.0" → [1,10,0]，非数字段按 0），只用于比大小
fn version_segments(version: &str) -> Vec<u64> {
    version
        .trim()
        .trim_start_matches('v')
        .split('.')
        .map(|seg| {
            let digits: String = seg
                .trim()
                .chars()
                .take_while(|c| c.is_ascii_digit())
                .collect();
            digits.parse::<u64>().unwrap_or(0)
        })
        .collect()
}

/// 按数字段比较版本大小（1.10.0 > 1.9.0，字符串比较会判反）
fn cmp_version(a: &str, b: &str) -> std::cmp::Ordering {
    let x = version_segments(a);
    let y = version_segments(b);
    for i in 0..x.len().max(y.len()) {
        match x.get(i).unwrap_or(&0).cmp(y.get(i).unwrap_or(&0)) {
            std::cmp::Ordering::Equal => continue,
            other => return other,
        }
    }
    std::cmp::Ordering::Equal
}

/// 策略里的权威安装信息：先取「启用中版本最大」，否则「所有命中里版本最大」。
/// 浏览器的 Secure Preferences 里 manifest.version 才是真版本 —— 一键安装目录
/// （%LOCALAPPDATA%\LunathBox\Extension）是旧脚本解压的残留，永不更新；
/// 浏览器 Extensions 目录里还可能有多个历史版本子目录，都不能取"第一个命中"。
fn max_install_by_version(
    list: Vec<&crate::extension_policy::BrowserInstallState>,
) -> Option<&crate::extension_policy::BrowserInstallState> {
    list.into_iter()
        .max_by(|a, b| cmp_version(&a.version, &b.version))
}

fn policy_install_info() -> Option<ExtensionInstallInfo> {
    let status = crate::extension_policy::policy_status();
    let hits: Vec<&crate::extension_policy::BrowserInstallState> =
        status.browsers.iter().filter(|b| b.installed).collect();
    if hits.is_empty() {
        return None;
    }
    let enabled: Vec<&crate::extension_policy::BrowserInstallState> =
        hits.iter().copied().filter(|b| b.enabled).collect();
    let pick = if enabled.is_empty() {
        max_install_by_version(hits)
    } else {
        max_install_by_version(enabled)
    }?;
    Some(ExtensionInstallInfo {
        installed: true,
        version: pick.version.clone(),
        // 策略读的是浏览器配置，没法给出 crx 落盘路径：留空由前端自行展示
        path: String::new(),
        source: format!("browser:{}", pick.browser),
    })
}

/// 文件扫描兜底（策略完全没命中时才用）：一键安装目录 + 浏览器扩展目录，
/// 同样取版本最大者而不是第一个命中。
fn scan_install_info() -> Option<ExtensionInstallInfo> {
    let mut candidates: Vec<(PathBuf, &str)> = vec![(extension_install_dir(), "local")];
    for dir in browser_extension_dirs() {
        candidates.push((dir, "browser"));
    }
    let mut best: Option<ExtensionInstallInfo> = None;
    for (dir, source) in candidates {
        let Some(info) = manifest_info(&dir, source) else {
            continue;
        };
        let better = match &best {
            None => true,
            Some(cur) => cmp_version(&info.version, &cur.version) == std::cmp::Ordering::Greater,
        };
        if better {
            best = Some(info);
        }
    }
    best
}

/// 检测本机是否装了扩展：先读浏览器策略里的权威版本，读不到再退回文件扫描
fn detect_extension_install() -> ExtensionInstallInfo {
    policy_install_info()
        .or_else(scan_install_info)
        .unwrap_or_default()
}

/// 云端扩展信息的缓存槽：(取回时刻, 内容)
type ExtensionCacheSlot = Option<(Instant, Option<ExtensionPackageInfo>)>;
static EXTENSION_CACHE: LazyLock<Mutex<ExtensionCacheSlot>> = LazyLock::new(|| Mutex::new(None));

fn parse_package(text: &str) -> Option<ExtensionPackageInfo> {
    let value: Value = serde_json::from_str(text).ok()?;
    let version = value
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if version.is_empty() {
        return None;
    }
    let url = value
        .get("url")
        .and_then(|v| v.as_str())
        .unwrap_or(EXTENSION_FALLBACK_URL)
        .trim()
        .to_string();
    let sha256 = value
        .get("sha256")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let size = value.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
    let updated_at = value
        .get("updated_at")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let notes = value
        .get("notes")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    Some(ExtensionPackageInfo {
        version,
        url,
        sha256,
        size,
        updated_at,
        notes,
    })
}

/// 拉云端扩展信息（走统一的站点客户端，失败只返回 None，不往外抛原始错误）
async fn fetch_extension_package() -> Option<ExtensionPackageInfo> {
    {
        // 锁只在这一小段里持有：网络请求不能握在锁里，否则并发探测会互相堵住
        let cached = EXTENSION_CACHE.lock().ok().and_then(|guard| {
            guard
                .as_ref()
                .map(|(at, value)| (at.elapsed(), value.clone()))
        });
        if let Some((elapsed, value)) = cached {
            if elapsed < EXTENSION_CACHE_TTL {
                return value;
            }
        }
    }

    let fetched = match crate::site::fetch_text("extension", "/config/extension.json").await {
        Ok((text, _)) => parse_package(&text),
        Err(_) => None,
    };

    if let Ok(mut cache) = EXTENSION_CACHE.lock() {
        *cache = Some((Instant::now(), fetched.clone()));
    }
    fetched
}

/// 云端没有配置时用占位包兜底：地址仍然锁定在自建服务器上
fn fallback_package() -> ExtensionPackageInfo {
    ExtensionPackageInfo {
        version: EXTENSION_FALLBACK_VERSION.to_string(),
        url: EXTENSION_FALLBACK_URL.to_string(),
        sha256: String::new(),
        size: 0,
        updated_at: String::new(),
        notes: String::new(),
    }
}

/// 下载地址白名单：只允许自建服务器，避免这个接口被当成"任意 URL 下载器"。
/// BASES 不带尾斜杠，纯前缀匹配会被 https://box.lunath.cn.evil.com 绕过，
/// 所以后面必须紧跟 "/" 或行尾（查询串/路径都以 / 起头）。
fn url_allowed(url: &str) -> bool {
    // 基址都是不带尾斜杠的 https 前缀；要求「剩余部分以 "/" 开头」这一步是安全关键：
    // 没有它，https://box.lunath.cn.evil.com/x 会因为前缀命中而绕过白名单。
    // 同时它也把 https://box.lunath.cn:8445/... 这类非白名单端口挡在外面。
    crate::site::BASES
        .iter()
        .any(|base| url.starts_with(base) && url[base.len()..].starts_with('/'))
        // 备用口（1314）与主口同站同内容，按「主域 + 备用端口」再放行一次
        || crate::site::BASES
            .iter()
            .filter_map(|base| base.strip_prefix("https://"))
            .any(|host| {
                let with_port = format!("https://{}:1314", host);
                url.starts_with(&with_port) && url[with_port.len()..].starts_with('/')
            })
}

/// 从 URL 里取文件名。
///
/// 先把查询串/片段去掉，再百分号解码（服务器可能给 %2F 这种编码过的分隔符），
/// 然后只取最后一段路径，并滤掉路径分隔符和控制字符 —— 落盘时
/// dir.join(file_name) 绝不能被拼出目录外的路径。
fn file_name_from_url(url: &str) -> String {
    let without_query = url.split(['?', '#']).next().unwrap_or("").trim();

    // 百分号解码：解码失败就按原样处理（反正是要过滤的）
    let decoded = urlencoding::decode(without_query)
        .map(|c| c.into_owned())
        .unwrap_or_else(|_| without_query.to_string());

    let last = decoded.rsplit('/').next().unwrap_or("").trim();

    let cleaned: String = last
        .chars()
        .filter(|c| {
            !c.is_control()
                && *c != '/'
                && *c != '\\'
                && *c != ':'
                && *c != '*'
                && *c != '?'
                && *c != '"'
                && *c != '<'
                && *c != '>'
                && *c != '|'
        })
        .collect();

    // "." / ".." 这类相对路径段一律丢弃
    let cleaned = cleaned.trim_start_matches('.').trim().to_string();
    if cleaned.is_empty() {
        "LunathBox-Extension.zip".to_string()
    } else {
        cleaned
    }
}

/// 下载用的独立客户端：站点共享客户端的总超时只有 6 秒，下文件扛不住
fn download_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        // UA 里的版本号跟 Cargo 包版本走，避免发版后仍然对外自称 12.8
        let user_agent = format!(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) LunathBox/{}",
            env!("CARGO_PKG_VERSION")
        );
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(600))
            .user_agent(user_agent)
            .build()
            .expect("failed to build download client")
    })
}

/// 普通单连接流式下载（不走多线程加速引擎），落到系统下载目录
async fn download_to_downloads(
    url: &str,
    file_name: &str,
) -> Result<ExtensionDownloadResult, String> {
    if !url_allowed(url) {
        return Err("扩展包地址不在允许的服务器范围内".into());
    }

    let response = download_client()
        .get(url)
        .send()
        .await
        .map_err(|_| "网络不通，暂时连不上服务器".to_string())?;

    if !response.status().is_success() {
        return Err(format!(
            "服务器没有返回扩展包（{}）",
            response.status().as_u16()
        ));
    }

    let dir = dirs::download_dir().ok_or_else(|| "找不到系统下载目录".to_string())?;
    std::fs::create_dir_all(&dir).map_err(|_| "无法创建下载目录".to_string())?;
    // 目标重名时追加序号（下载(1).crx），不覆盖用户已有的同名文件
    let base = file_name.trim_end_matches('.').to_string();
    let stem = match base.rfind('.') {
        Some(i) => base[..i].to_string(),
        None => base.clone(),
    };
    let ext = match base.rfind('.') {
        Some(i) => base[i..].to_string(),
        None => String::new(),
    };
    let mut target_path = dir.join(file_name);
    let mut n = 1u32;
    while target_path.exists() {
        target_path = dir.join(format!("{}({}){}", stem, n, ext));
        n += 1;
    }
    let target = target_path.clone();
    let _used_name = target
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| file_name.to_string());

    let mut file = std::fs::File::create(&target).map_err(|_| "无法写入下载目录".to_string())?;
    let mut hasher = Sha256::new();
    let mut total: u64 = 0;
    let mut stream = response.bytes_stream();
    use futures_util::StreamExt;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| "下载中断".to_string())?;
        file.write_all(&chunk)
            .map_err(|_| "写入下载文件失败".to_string())?;
        hasher.update(&chunk);
        total += chunk.len() as u64;
    }
    file.sync_all()
        .map_err(|_| "写入下载文件失败".to_string())?;
    drop(file);

    let digest = format!("{:x}", hasher.finalize());
    Ok(ExtensionDownloadResult {
        success: true,
        path: target.to_string_lossy().to_string(),
        file_name: file_name.to_string(),
        size: total,
        sha256: digest,
        verified: false,
        // 由 handle_extension_download 拿云端声明值回填
        expected_sha256: String::new(),
        error: None,
    })
}

/// 在资源管理器里定位并选中文件
fn reveal_in_explorer(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        if !path.exists() {
            return Err("文件不存在".into());
        }
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{}\"", path.to_string_lossy()))
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|_| "无法打开所在文件夹".to_string())?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Err("仅支持 Windows".into())
    }
}

/// 读取用户自定义桥接端口（settings.json `bridge_port`）；未设置返回 0
pub fn read_custom_port(app: &AppHandle) -> u16 {
    crate::hotkey::read_settings_value(app, "bridge_port")
        .and_then(|v| v.as_u64())
        .filter(|p| (1024..=65535).contains(p))
        .map(|p| p as u16)
        .unwrap_or(0)
}

/// 设置自定义桥接端口（写 settings.json；重启应用后生效，
/// 扩展侧用「自动同步端口」探测新端口即可跟随）
pub fn write_custom_port(app: &AppHandle, port: u16) -> Result<(), String> {
    if !(1024..=65535).contains(&port) {
        return Err(format!("端口 {} 不在 1024-65535 范围", port));
    }
    crate::hotkey::save_settings_value(app, "bridge_port", serde_json::json!(port));
    Ok(())
}

/// 启动桥接服务：自定义端口优先；被占时与参考一致顺延扫描 5212–5232。
pub async fn start(app: AppHandle) -> Result<u16, String> {
    if BRIDGE_RUNNING.load(Ordering::SeqCst) {
        return Ok(current_port());
    }

    let candidates = port_candidates(read_custom_port(&app));
    let mut chosen = None;
    let mut last_err = String::new();
    for port in candidates {
        match tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
            Ok(listener) => {
                chosen = Some((port, listener));
                break;
            }
            Err(e) => {
                last_err = format!("绑定 127.0.0.1:{} 失败: {}", port, e);
                log::warn!("[Bridge] {last_err}，尝试下一个端口");
            }
        }
    }
    let Some((port, listener)) = chosen else {
        return Err(format!("找不到可用端口（5212-5232）：{last_err}"));
    };

    // 监听句柄禁止子进程继承：自重启（app.restart/restart_app）派生的新实例、
    // 监视器子进程等会继承旧监听句柄，旧实例退出后端口仍被"孤儿句柄"钉死
    // （netstat 归属滞留旧 PID、TCP 可连但无应答、新实例绑定报 WSAEADDRINUSE），
    // 桥起不来 → 扩展失联。清掉继承位后句柄只活在本进程，退出即释放。
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawSocket;
        unsafe {
            windows_sys::Win32::Foundation::SetHandleInformation(
                listener.as_raw_socket() as windows_sys::Win32::Foundation::HANDLE,
                windows_sys::Win32::Foundation::HANDLE_FLAG_INHERIT,
                0,
            );
        }
    }

    let state = BridgeState { app };
    let router = Router::new()
        .route("/download", post(handle_download))
        .route("/status", get(handle_status))
        .route("/version", get(handle_version))
        .route("/extension", get(handle_extension))
        .route("/extension/ping", get(handle_extension_ping))
        .route("/extension/config", get(handle_extension_config))
        .route("/extension/download", post(handle_extension_download))
        .route("/extension/reveal", get(handle_extension_reveal))
        .layer(cors_layer())
        .layer(middleware::from_fn(source_guard))
        .with_state(state);

    BRIDGE_PORT.store(port, Ordering::SeqCst);
    BRIDGE_RUNNING.store(true, Ordering::SeqCst);

    let running = BRIDGE_RUNNING.clone();
    let task = tokio::spawn(async move {
        log::info!("[Bridge] 浏览器扩展桥接服务启动于 127.0.0.1:{}", port);
        let _ = axum::serve(listener, router)
            .await
            .map_err(|e| log::error!("[Bridge] 服务结束: {}", e));
        running.store(false, Ordering::SeqCst);
        log::info!("[Bridge] 浏览器扩展桥接服务已停止");
    });
    let _ = BRIDGE_TASK.set(task.abort_handle());

    Ok(port)
}

/// 重启/退出前显式停桥：中止 serve 任务即释放本进程的监听句柄，
/// 配合上文的"句柄禁止继承"，保证新实例一定能重新绑定桥端口。
pub fn shutdown_for_restart() {
    if let Some(handle) = BRIDGE_TASK.get() {
        handle.abort();
    }
    BRIDGE_RUNNING.store(false, Ordering::SeqCst);
}

/// 当前桥接端口（含自定义端口后的实时值）
pub fn current_port() -> u16 {
    BRIDGE_PORT.load(Ordering::SeqCst)
}

/// 是否运行中
pub fn is_running() -> bool {
    BRIDGE_RUNNING.load(Ordering::SeqCst)
}

/// 前端读当前桥接端口（自定义端口后实时变化）
#[tauri::command]
pub fn bridge_get_port() -> u16 {
    current_port()
}

/// 前端设置自定义桥接端口（写 settings.json，重启应用生效；
/// 扩展侧用「自动同步端口」探测新端口即可跟随）
#[tauri::command]
pub fn bridge_set_port(app: tauri::AppHandle, port: u16) -> Result<(), String> {
    write_custom_port(&app, port)
}

async fn handle_download(
    State(state): State<BridgeState>,
    body: Json<DownloadRequest>,
) -> Result<Json<DownloadResponse>, (StatusCode, String)> {
    let req = body.0;

    if req.url.trim().is_empty() {
        return Err((StatusCode::BAD_REQUEST, "URL 不能为空".into()));
    }
    if !valid_download_url(&req.url) {
        return Err((StatusCode::BAD_REQUEST, "仅支持 http(s) 链接".into()));
    }

    match crate::download_accelerator::accel_start_impl(
        state.app,
        req.url,
        req.file_name,
        // 扩展端不允许指定保存目录：统一走应用内「下载位置」设置，
        // 否则任何本地网页都能借扩展之手把文件写到任意路径
        None,
        req.max_segments,
        "bridge",
    )
    .await
    {
        Ok(snap) => Ok(Json(DownloadResponse {
            success: true,
            file_name: snap.file_name.clone(),
            save_dir: snap.save_dir.clone(),
            task_id: snap.id,
            error: None,
        })),
        Err(e) => Ok(Json(DownloadResponse {
            success: false,
            file_name: String::new(),
            save_dir: String::new(),
            task_id: String::new(),
            error: Some(e),
        })),
    }
}

async fn handle_status() -> Json<BridgeStatus> {
    Json(BridgeStatus {
        running: is_running(),
        port: current_port(),
    })
}

#[derive(Serialize)]
pub struct BridgeStatus {
    pub running: bool,
    pub port: u16,
}

// 　浏览器扩展是 chrome-extension:// origin，向 127.0.0.1 发请求属于跨源，
// 没有 CORS 响应头会被浏览器直接拦掉（表现为"未检测到桌面端"，
// 但其实是 ERR_FAILED，不是桥接没启动）。
// 这里按来源放行跨源：服务只监听回环地址，外部网络无法访问。

/// 允许访问回环桥接的来源（Origin 头）：
/// - 已安装的浏览器扩展（`chrome-extension://<扩展ID>`，商店 ID 与机器推导 ID 同 scheme）；
/// - 桌面端自身 webview：Windows 生产 `http://tauri.localhost`，
///   macOS/Linux `tauri://localhost`，开发态 `http://127.0.0.1:3000`；
/// - 不带 Origin 头的本机原生进程调用（非浏览器发起）。
/// 其余 http/https 网页来源一律拒绝：回环桥接不应对任意网页暴露下载转发与本机信息。
fn origin_allowed(origin: &header::HeaderValue) -> bool {
    let Ok(origin) = origin.to_str() else {
        return false;
    };
    if origin.starts_with("chrome-extension://") {
        return true;
    }
    matches!(
        origin,
        "http://tauri.localhost" | "tauri://localhost" | "http://127.0.0.1:3000"
    )
}

/// 来源守卫：非允许的浏览器来源直接 403，请求不进入任何业务处理器。
async fn source_guard(headers: HeaderMap, request: Request, next: Next) -> Response {
    if let Some(origin) = headers.get(header::ORIGIN) {
        if !origin_allowed(origin) {
            return (StatusCode::FORBIDDEN, "bridge origin not allowed").into_response();
        }
    }
    next.run(request).await
}

fn cors_layer() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(
            |origin: &header::HeaderValue, _: &axum::http::request::Parts| origin_allowed(origin),
        ))
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers(vec![header::CONTENT_TYPE, header::ACCEPT])
        .max_age(Duration::from_secs(600))
}

/// 扩展用来确认桥接服务与桌面端版本
async fn handle_version() -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "running": is_running(),
        "port": current_port(),
        "app_version": env!("CARGO_PKG_VERSION"),
        // 供共享扩展（Lunath_Download_Expand）在多桥并存时区分产品：
        // 下载器侧返回 "LunathDownloadTool"，两侧同时运行时扩展优先走下载器
        "product": "LunathBox",
    }))
}

/// 共享扩展的接管开关同步（扩展每次下载前/每分钟拉一次）：
/// settings.json `extension_takeover_enabled`（缺省 true）。用户关闭接管后扩展立即停交。
async fn handle_extension_config(State(state): State<BridgeState>) -> Json<serde_json::Value> {
    let enabled = crate::hotkey::read_settings_value(&state.app, "extension_takeover_enabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    Json(serde_json::json!({
        "enabled": enabled,
        "app_version": env!("CARGO_PKG_VERSION"),
    }))
}

/// 扩展与桌面端共用的扩展信息：云端最新包 + 本机安装情况 + 连接状态
async fn handle_extension() -> Json<ExtensionBridgeInfo> {
    let cloud = fetch_extension_package().await;
    let package = cloud.clone().unwrap_or_else(fallback_package);
    let ping_ms = LAST_EXTENSION_PING_MS.load(Ordering::SeqCst);
    let ping_age_ms = if ping_ms == 0 {
        0
    } else {
        now_ms().saturating_sub(ping_ms)
    };
    Json(ExtensionBridgeInfo {
        running: is_running(),
        port: current_port(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        available: cloud.is_some(),
        package: Some(package),
        installed: detect_extension_install(),
        ping_age_ms,
        ping_port: LAST_EXTENSION_PING_PORT.load(Ordering::SeqCst) as u16,
    })
}

/// 扩展心跳：报告自己用的桥接端口，桌面端据此判断"端口不对"
#[derive(Debug, Deserialize)]
struct ExtensionPingQuery {
    #[serde(default)]
    port: Option<u16>,
}

async fn handle_extension_ping(Query(query): Query<ExtensionPingQuery>) -> Json<serde_json::Value> {
    LAST_EXTENSION_PING_MS.store(now_ms(), Ordering::SeqCst);
    LAST_EXTENSION_PING_PORT.store(
        u64::from(query.port.unwrap_or(current_port())),
        Ordering::SeqCst,
    );
    Json(serde_json::json!({
        "ok": true,
        "port": current_port(),
        "app_version": env!("CARGO_PKG_VERSION"),
    }))
}

/// 下载扩展包到系统下载目录。
/// 地址一律来自服务器配置（或内置占位），不接受调用方自带的 URL。
static EXT_DL_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// 校验刚下载到受管下载目录的扩展包；声明摘要不符时删除残包并把结果改为失败。
fn apply_extension_checksum(result: &mut ExtensionDownloadResult, expected_sha256: &str) {
    result.expected_sha256 = expected_sha256.to_string();
    if expected_sha256.is_empty() {
        return;
    }
    result.verified = result.sha256.eq_ignore_ascii_case(expected_sha256);
    if result.verified {
        return;
    }
    if !result.path.is_empty() {
        let _ = std::fs::remove_file(&result.path);
        result.path.clear();
    }
    result.success = false;
    result.error = Some("扩展包 SHA-256 校验失败，已删除不可信文件，请稍后重试。".to_string());
}

async fn handle_extension_download() -> Json<ExtensionDownloadResult> {
    // 下载落盘 → 校验 → 原子换名到一键安装目录：整段互斥，防止并发下载互相覆盖
    let _guard = EXT_DL_LOCK.lock().await;
    let cloud = fetch_extension_package().await;
    let package = cloud.clone().unwrap_or_else(fallback_package);
    let file_name = file_name_from_url(&package.url);

    match download_to_downloads(&package.url, &file_name).await {
        Ok(mut result) => {
            apply_extension_checksum(&mut result, &package.sha256);
            // 共享扩展安装走内嵌 extension_install_shared，不从云端下载包注册旧 CRX。
            Json(result)
        }
        Err(reason) => Json(ExtensionDownloadResult {
            success: false,
            path: String::new(),
            file_name,
            size: 0,
            sha256: String::new(),
            verified: false,
            expected_sha256: package.sha256.clone(),
            error: Some(reason),
        }),
    }
}

/// 打开已下载扩展包所在的文件夹（并选中它）
#[derive(Debug, Deserialize)]
struct ExtensionRevealQuery {
    path: String,
}

async fn handle_extension_reveal(
    Query(query): Query<ExtensionRevealQuery>,
) -> Json<serde_json::Value> {
    let path = PathBuf::from(query.path);
    // 只允许打开下载目录里的文件：这个接口不该被用来探任意路径
    let allowed = dirs::download_dir()
        .map(|dir| path.starts_with(dir))
        .unwrap_or(false);
    if !allowed {
        return Json(serde_json::json!({ "ok": false, "error": "只能打开下载目录里的文件" }));
    }
    match reveal_in_explorer(&path) {
        Ok(()) => Json(serde_json::json!({ "ok": true })),
        Err(reason) => Json(serde_json::json!({ "ok": false, "error": reason })),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 端口候选与共享扩展扫描顺序一致() {
        assert_eq!(port_candidates(0), (5212..=5232).collect::<Vec<_>>());
        let custom = port_candidates(5299);
        assert_eq!(custom[0], 5299);
        assert_eq!(&custom[1..4], &[5212, 5213, 5214]);
        assert_eq!(custom.len(), 22);
        // 自定义端口落在默认范围时不重复扫描。
        let inside = port_candidates(5215);
        assert_eq!(inside[0], 5215);
        assert_eq!(inside.len(), 21);
        assert!(!inside[1..].contains(&5215));
    }

    #[test]
    fn 下载地址只接受网络协议() {
        assert!(valid_download_url(" https://example.com/a.bin "));
        assert!(valid_download_url("HTTP://example.com/a.bin"));
        assert!(!valid_download_url("file:///C:/private.txt"));
        assert!(!valid_download_url("javascript:alert(1)"));
        assert!(!valid_download_url(""));
    }

    #[test]
    fn 解析正常的扩展配置() {
        let text = r#"{
            "version": "1.1.0",
            "url": "https://box.lunath.cn/downloads/LunathBox-Extension-1.1.0.crx",
            "sha256": "01BC69883B6F0D56EF3A20399437D86D1",
            "size": 9822,
            "updated_at": "2026-11-12",
            "notes": "说明"
        }"#;
        let pkg = parse_package(text).expect("应当解析成功");
        assert_eq!(pkg.version, "1.1.0");
        assert_eq!(pkg.size, 9822);
        assert_eq!(pkg.updated_at, "2026-11-12");
        // sha256 统一小写，方便和下载后算出的摘要比对
        assert_eq!(pkg.sha256, "01bc69883b6f0d56ef3a20399437d86d1");
    }

    #[test]
    fn 缺少版本号视为无效配置() {
        assert!(parse_package(r#"{"url":"https://box.lunath.cn/x.crx"}"#).is_none());
        assert!(parse_package(r#"{"version":"  "}"#).is_none());
        assert!(parse_package("not json").is_none());
    }

    #[test]
    fn 缺少地址时用占位包地址兜底() {
        let pkg = parse_package(r#"{"version":"1.1.0"}"#).expect("应当解析成功");
        assert_eq!(pkg.url, EXTENSION_FALLBACK_URL);
        assert_eq!(pkg.size, 0);
        assert!(pkg.sha256.is_empty());
    }

    #[test]
    fn 只允许自建服务器上的扩展包地址() {
        assert!(url_allowed(
            "https://box.lunath.cn/downloads/LunathBox-Extension-1.1.0.crx"
        ));
        // 备用口（1314）上的同类地址同样放行
        assert!(url_allowed("https://box.lunath.cn:1314/downloads/x.crx"));
        // 别的域名、非白名单端口、http 都不放行
        assert!(!url_allowed("https://example.com/x.crx"));
        assert!(!url_allowed("https://box.lunath.cn:9445/x.crx"));
        assert!(!url_allowed("http://box.lunath.cn:8445/x.crx"));
        assert!(!url_allowed(""));
        // 前缀伪装域名不得绕过：BASES 无尾斜杠，但要求剩余部分以 "/" 开头，
        // 所以 box.lunath.cn.evil.com 的剩余部分以 "." 开头，会被拒绝。
        assert!(!url_allowed("https://box.lunath.cn.evil.com/x.crx"));
    }

    #[test]
    fn 扩展摘要不符时返回失败并删除残包() {
        let path = std::env::temp_dir().join(format!(
            "lunathbox-extension-checksum-{}.zip",
            std::process::id()
        ));
        std::fs::write(&path, b"downloaded extension bytes").unwrap();
        let mut result = ExtensionDownloadResult {
            success: true,
            path: path.to_string_lossy().to_string(),
            file_name: "extension.zip".to_string(),
            size: 25,
            sha256: "a".repeat(64),
            verified: false,
            expected_sha256: String::new(),
            error: None,
        };
        apply_extension_checksum(&mut result, &"b".repeat(64));
        assert!(!result.success);
        assert!(!result.verified);
        assert!(result.path.is_empty());
        assert!(result.error.as_deref().unwrap_or("").contains("SHA-256"));
        assert!(!path.exists(), "校验失败的扩展包必须删除");

        std::fs::write(&path, b"verified bytes").unwrap();
        let mut ok = ExtensionDownloadResult {
            success: true,
            path: path.to_string_lossy().to_string(),
            file_name: "extension.zip".to_string(),
            size: 14,
            sha256: "c".repeat(64),
            verified: false,
            expected_sha256: String::new(),
            error: None,
        };
        apply_extension_checksum(&mut ok, &"C".repeat(64));
        assert!(ok.success);
        assert!(ok.verified);
        assert!(path.exists());
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn 从地址里取文件名并去掉危险字符() {
        assert_eq!(
            file_name_from_url("https://box.lunath.cn/downloads/LunathBox-Extension-1.1.0.crx"),
            "LunathBox-Extension-1.1.0.crx"
        );
        // 查询参数与片段不能混进文件名
        assert_eq!(
            file_name_from_url("https://box.lunath.cn/a/b.crx?x=1#y"),
            "b.crx"
        );
        // 路径穿越字符被过滤掉
        assert_eq!(
            file_name_from_url("https://box.lunath.cn/a/..%5C..%5Cevil.crx"),
            "evil.crx"
        );
        // 空名字有兜底
        assert_eq!(
            file_name_from_url("https://box.lunath.cn/"),
            "LunathBox-Extension.zip"
        );
    }

    #[test]
    fn 一键安装目录下的扩展能被识别() {
        let dir = std::env::temp_dir().join("lunath_ext_test_install");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("manifest.json"),
            r#"{"manifest_version":3,"name":"Lunath Box 下载加速器","version":"1.1.0"}"#,
        )
        .unwrap();

        assert!(manifest_is_lunath(&dir));
        let info = manifest_info(&dir, "local").expect("应当识别为已安装");
        assert!(info.installed);
        assert_eq!(info.version, "1.1.0");
        assert_eq!(info.source, "local");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn 版本比较按数字段而不是字符串() {
        assert_eq!(cmp_version("1.10.0", "1.9.0"), std::cmp::Ordering::Greater);
        assert_eq!(cmp_version("1.2.1", "1.2.1"), std::cmp::Ordering::Equal);
        assert_eq!(cmp_version("1.2.0", "1.2.1"), std::cmp::Ordering::Less);
        // 段数不同时缺位按 0 补，避免 "1.2" 和 "1.2.0" 被判成不同版本
        assert_eq!(cmp_version("1.2", "1.2.0"), std::cmp::Ordering::Equal);
    }

    #[test]
    fn 不是本项目的扩展不会被认出来() {
        let dir = std::env::temp_dir().join("lunath_ext_test_other");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("manifest.json"),
            r#"{"manifest_version":3,"name":"某个别的扩展","version":"9.9.9"}"#,
        )
        .unwrap();

        assert!(!manifest_is_lunath(&dir));
        assert!(manifest_info(&dir, "local").is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
