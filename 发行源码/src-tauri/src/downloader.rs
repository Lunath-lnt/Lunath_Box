use std::ffi::OsString;
use std::fs;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use bytes::Bytes;
use futures_util::{Stream, StreamExt};
use reqwest::Client;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Window};

#[derive(Clone, serde::Serialize)]
struct DownloadProgress {
    progress: u64,
    total: u64,
    /// 已下载字节：服务端不给 Content-Length 时进度条无法算百分比，
    /// 前端靠这个字段显示「不确定进度 + 已下载 XX MB」，不再出现点了没反应。
    #[serde(default)]
    downloaded: u64,
}

/// 取消下载标志：关闭静默更新时置位，下载循环据此中止
static CANCEL_DOWNLOAD: AtomicBool = AtomicBool::new(false);
/// 是否存在正在执行的下载命令；取消命令据此等待旧任务真正收尾后再允许重试。
static DOWNLOAD_ACTIVE: AtomicBool = AtomicBool::new(false);

struct DownloadActivityGuard;

impl DownloadActivityGuard {
    fn enter() -> Self {
        DOWNLOAD_ACTIVE.store(true, Ordering::SeqCst);
        Self
    }
}

impl Drop for DownloadActivityGuard {
    fn drop(&mut self) {
        DOWNLOAD_ACTIVE.store(false, Ordering::SeqCst);
    }
}

/// 读取静默更新开关：读取 settings.json 中 lunathbox_auto_update，默认开启
pub fn auto_update_enabled() -> bool {
    let Some(config_dir) = dirs::config_dir() else {
        return true;
    };
    let settings_path = config_dir.join("LunathBox").join("settings.json");
    let Ok(content) = std::fs::read_to_string(&settings_path) else {
        return true;
    };
    // 去空格后匹配，兼容 compact/pretty 两种 JSON 写法
    let normalized: String = content.chars().filter(|c| !c.is_whitespace()).collect();
    if normalized.contains("\"lunathbox_auto_update\":false") {
        return false;
    }
    true
}

/// 使用系统 ShellExecuteW 在系统默认浏览器中打开指定 URL
#[tauri::command]
pub fn open_system_browser(url: String) -> Result<(), String> {
    let safe_url = validate_external_browser_url(&url)?;
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let url_wide: Vec<u16> = safe_url.encode_utf16().chain(std::iter::once(0)).collect();
        let verb: Vec<u16> = "open\0".encode_utf16().collect();

        // 使用 ShellExecuteW 调用系统默认浏览器，无需 cmd 中介
        let hinst = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                url_wide.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };

        // ShellExecuteW 返回值 <= 32 表示错误
        if hinst as isize <= 32 {
            return Err(format!("Failed to open url (error: {})", hinst as isize));
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        // 非 Windows 平台回退到 xdg-open / open
        let _ = Command::new("xdg-open").arg(&safe_url).spawn();
        let _ = Command::new("open").arg(&safe_url).spawn();
    }
    Ok(())
}

/// 外部浏览器入口只允许不带凭据的 http/https，拒绝 file、自定义协议和控制字符。
pub(crate) fn validate_external_browser_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(|ch| ch.is_control()) {
        return Err("External URL is empty or contains control characters".to_string());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| "Invalid external URL".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https")
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("External URL must use http(s) without embedded credentials".to_string());
    }
    Ok(parsed.as_str().to_string())
}

/// 等待文件完全落盘且可访问后再启动安装向导。
/// 刚下载完成后立刻打开可能被安全软件扫描占用或尚未完全刷入磁盘，
/// 这里轮询等待文件可被打开（闲放多轮重试），确保"点击重启"时一定按在真实安装包上。
pub fn wait_until_file_ready(file_path: &str) {
    const MAX_ATTEMPTS: u32 = 10;
    const RETRY_DELAY_MS: u64 = 300;
    for _ in 0..MAX_ATTEMPTS {
        // 尝试以读写方式独占打开以探测句柄是否已释放；成功后立即关闭
        match std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(file_path)
        {
            Ok(f) => {
                drop(f);
                return;
            }
            Err(_) => std::thread::sleep(std::time::Duration::from_millis(RETRY_DELAY_MS)),
        }
    }
}

/// 以 SW_SHOWNORMAL 方式异步启动安装向导，立即返回（不等待安装完成）
pub fn launch_installer_sync(file_path: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        // 先确保文件已落盘且句柄释放，避免启动时文件仍在被占用导致失败
        wait_until_file_ready(file_path);

        let file_path_wide: Vec<u16> = file_path.encode_utf16().chain(std::iter::once(0)).collect();
        let verb: Vec<u16> = "open\0".encode_utf16().collect();

        // 使用 ShellExecuteW 直接启动安装包，避免 cmd 中介弹出终端窗口
        let hinst = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                file_path_wide.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };

        // ShellExecuteW 返回值 <= 32 表示错误
        if hinst as isize <= 32 {
            return Err(format!(
                "Failed to launch installer (error: {})",
                hinst as isize
            ));
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        return Err("Only Windows is supported".to_string());
    }
    Ok(())
}

/// GitCode API 返回的 release 资产 URL 可能落在 test.gitcode.net 等
/// 在当前网络环境不可达的 CDN 域名上。统一替换为主站域名 gitcode.com，
/// 由其 302 重定向到可达的 file-cdn.gitcode.com 并生成签名链接。
/// reqwest 默认自动跟随重定向，因此替换后即可正常下载。
pub(crate) fn normalize_gitcode_url(url: &str) -> String {
    const GITCODE_CDN_HOSTS: [&str; 2] = ["test.gitcode.net", "download.gitcode.net"];
    let mut normalized = url.to_string();
    for host in GITCODE_CDN_HOSTS {
        normalized = normalized.replace(&format!("https://{host}/"), "https://gitcode.com/");
        normalized = normalized.replace(&format!("http://{host}/"), "https://gitcode.com/");
    }
    normalized
}

fn validate_download_request(url: &str, file_name: &str) -> Result<(), String> {
    let parsed = url::Url::parse(url).map_err(|_| "Invalid download URL".to_string())?;
    if parsed.scheme() != "https"
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("Download URL must be HTTPS without credentials".to_string());
    }
    if file_name.is_empty()
        || file_name == "."
        || file_name == ".."
        || file_name.contains(['/', '\\', ':', '\0'])
        || file_name
            .chars()
            .any(|c| c.is_control() || matches!(c, '<' | '>' | '"' | '|' | '?' | '*'))
    {
        return Err("Invalid download file name".to_string());
    }
    Ok(())
}

/// 加速器链路 URL 校验：仅允许 http/https、拒绝 URL 内嵌凭据、
/// 拒绝 loopback / 私网 / 链路本地 / 未指定地址（防借加速器探测内网与云元数据）。
/// 与 `validate_download_request` 的区别：加速器允许 http，且不校验文件名。
pub(crate) fn validate_accel_download_url(url: &str) -> Result<(), String> {
    let parsed = url::Url::parse(url.trim()).map_err(|_| "Invalid download URL".to_string())?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err("Download URL must be http(s)".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "Download URL host is missing".to_string())?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Download URL must not contain credentials".to_string());
    }
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        if ip_is_untrusted(&ip) {
            return Err(
                "Download URL must not point to a loopback/private/link-local address".to_string(),
            );
        }
    } else if host.eq_ignore_ascii_case("localhost") {
        return Err("Download URL must not point to localhost".to_string());
    }
    Ok(())
}

/// 判断 IP 是否为加速器不可信地址：回环、私网、链路本地、未指定。
fn ip_is_untrusted(ip: &std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            let o = v4.octets();
            o[0] == 127 // 127.0.0.0/8 loopback
            || o[0] == 10 // 10.0.0.0/8 private
            || (o[0] == 172 && (16..=31).contains(&o[1])) // 172.16.0.0/12 private
            || (o[0] == 192 && o[1] == 168) // 192.168.0.0/16 private
            || (o[0] == 169 && o[1] == 254) // 169.254.0.0/16 link-local
            || o[0] == 0 // 0.0.0.0/8 unspecified
        }
        std::net::IpAddr::V6(v6) => {
            let s = v6.segments();
            let all_zero = s.iter().all(|&x| x == 0);
            let loopback = s[0..7].iter().all(|&x| x == 0) && s[7] == 1;
            all_zero
                || loopback
                || (s[0] & 0xfc00) == 0xfc00 // fc00::/7 unique-local
                || (s[0] & 0xffc0) == 0xfe80 // fe80::/10 link-local
        }
    }
}

fn normalize_expected_sha256(value: Option<&str>) -> Result<Option<String>, String> {
    value
        .map(|hash| {
            if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("Invalid expected SHA-256".to_string());
            }
            Ok(hash.to_ascii_lowercase())
        })
        .transpose()
}

fn validate_installer_magic(file_name: &str, prefix: &[u8]) -> Result<(), String> {
    let lower_name = file_name.to_ascii_lowercase();
    let valid = if lower_name.ends_with(".exe") {
        prefix.starts_with(b"MZ")
    } else if lower_name.ends_with(".msi") {
        prefix.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1])
    } else {
        true
    };
    if valid {
        Ok(())
    } else {
        Err("Downloaded content is not a Windows installer".to_string())
    }
}

fn path_component_eq(left: Component<'_>, right: Component<'_>) -> bool {
    #[cfg(windows)]
    {
        left.as_os_str()
            .to_string_lossy()
            .eq_ignore_ascii_case(&right.as_os_str().to_string_lossy())
    }
    #[cfg(not(windows))]
    {
        left == right
    }
}

/// 规范化一个可能存在或尚不存在的路径；拒绝 `..`，避免缺失路径被错误拼到受管目录内。
fn canonicalize_maybe_missing(path: &Path) -> Result<PathBuf, String> {
    if path.as_os_str().is_empty() {
        return Err("路径不能为空".to_string());
    }
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map_err(|e| format!("无法获取当前目录: {e}"))?
            .join(path)
    };
    if !absolute.is_absolute() {
        return Err("路径无法解析为绝对路径，已拒绝".to_string());
    }
    if absolute
        .components()
        .any(|part| matches!(part, Component::ParentDir))
    {
        return Err("路径包含不安全的上级目录引用，已拒绝".to_string());
    }
    if let Ok(canonical) = fs::canonicalize(&absolute) {
        return Ok(canonical);
    }

    let mut current = absolute.as_path();
    let mut missing_tail: Vec<OsString> = Vec::new();
    loop {
        match fs::symlink_metadata(current) {
            Ok(_) => {
                let mut base = fs::canonicalize(current)
                    .map_err(|e| format!("路径规范化失败: {e}"))?;
                for name in missing_tail.iter().rev() {
                    base.push(name);
                }
                return Ok(base);
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let name = current
                    .file_name()
                    .ok_or_else(|| "路径不存在或无法访问".to_string())?;
                missing_tail.push(name.to_os_string());
                current = current
                    .parent()
                    .ok_or_else(|| "路径不存在或无法访问".to_string())?;
            }
            Err(error) => return Err(format!("路径不存在或无法访问: {error}")),
        }
    }
}

fn is_strictly_inside(candidate: &Path, root: &Path) -> bool {
    let candidate_parts: Vec<_> = candidate.components().collect();
    let root_parts: Vec<_> = root.components().collect();
    candidate_parts.len() > root_parts.len()
        && candidate_parts
            .iter()
            .zip(root_parts.iter())
            .all(|(left, right)| path_component_eq(*left, *right))
}

/// 同目录唯一 `.part` 临时文件；调用方必须用 create_new 打开，不能截断已有文件。
fn unique_part_path(dir: &Path, file_name: &str) -> PathBuf {
    crate::utils::fs_safe::unique_part_path(dir, file_name)
}

/// 校验全部通过后才把 `.part` 原子改名成不冲突的最终文件。
fn commit_unique_part(part: &Path, dir: &Path, file_name: &str) -> Result<PathBuf, String> {
    crate::utils::fs_safe::commit_unique_temp(part, dir, file_name)
        .map_err(|error| format!("无法保存下载文件: {error}"))
}

async fn write_and_commit_download_stream<S, E, F>(
    stream: S,
    dir: &Path,
    file_name: &str,
    total_size: u64,
    expected_size: Option<u64>,
    expected_sha256: Option<&str>,
    cancel_flag: Option<&AtomicBool>,
    emit: F,
) -> Result<PathBuf, String>
where
    S: Stream<Item = Result<Bytes, E>> + Unpin,
    E: std::fmt::Display,
    F: FnMut(DownloadProgress),
{
    fs::create_dir_all(dir).map_err(|e| format!("创建下载目录失败: {e}"))?;
    let part = unique_part_path(dir, file_name);
    write_download_stream(
        stream,
        &part,
        file_name,
        total_size,
        expected_size,
        expected_sha256,
        cancel_flag,
        emit,
    )
    .await?;
    commit_unique_part(&part, dir, file_name)
}

/// 写入真实下载流。长度、文件头和可选 SHA-256 全部通过后才发出 100%。
async fn write_download_stream<S, E, F>(
    mut stream: S,
    download_path: &Path,
    file_name: &str,
    total_size: u64,
    expected_size: Option<u64>,
    expected_sha256: Option<&str>,
    cancel_flag: Option<&AtomicBool>,
    mut emit: F,
) -> Result<u64, String>
where
    S: Stream<Item = Result<Bytes, E>> + Unpin,
    E: std::fmt::Display,
    F: FnMut(DownloadProgress),
{
    let expected_sha256 = normalize_expected_sha256(expected_sha256)?;
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(download_path)
        .map_err(|e| format!("无法创建唯一临时文件: {e}"))?;
    let result = async {
        let mut hasher = Sha256::new();
        let mut downloaded: u64 = 0;
        let mut last_emit = std::time::Instant::now()
            .checked_sub(std::time::Duration::from_millis(200))
            .unwrap_or_else(std::time::Instant::now);
        let mut last_emitted: u64 = u64::MAX;
        let mut last_data = std::time::Instant::now();
        let mut installer_prefix = Vec::with_capacity(8);
        let mut installer_checked = false;
        const STALL_LIMIT: std::time::Duration = std::time::Duration::from_secs(30);

        loop {
            if cancel_flag.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
                return Err("Download cancelled".to_string());
            }
            let next = tokio::time::timeout(std::time::Duration::from_secs(5), stream.next()).await;
            let chunk = match next {
                Err(_) => {
                    if last_data.elapsed() >= STALL_LIMIT {
                        return Err(format!(
                            "Download stalled: no data for {}s",
                            last_data.elapsed().as_secs()
                        ));
                    }
                    continue;
                }
                Ok(None) => break,
                Ok(Some(chunk)) => chunk.map_err(|e| e.to_string())?,
            };
            if !installer_checked {
                let remaining = 8_usize.saturating_sub(installer_prefix.len());
                installer_prefix.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
                let required = if file_name.to_ascii_lowercase().ends_with(".msi") {
                    8
                } else {
                    2
                };
                if installer_prefix.len() >= required {
                    validate_installer_magic(file_name, &installer_prefix)?;
                    installer_checked = true;
                }
            }
            file.write_all(&chunk).map_err(|e| e.to_string())?;
            hasher.update(&chunk);
            downloaded += chunk.len() as u64;
            last_data = std::time::Instant::now();

            // 尚未完成完整性校验时最多显示 99%，不能提前宣告下载完成。
            let progress = if total_size > 0 {
                downloaded
                    .checked_mul(100)
                    .and_then(|value| value.checked_div(total_size))
                    .unwrap_or(0)
                    .min(99)
            } else {
                0
            };
            let advanced = total_size == 0 || progress != last_emitted;
            if advanced && last_emit.elapsed().as_millis() >= 200 {
                last_emit = std::time::Instant::now();
                last_emitted = progress;
                emit(DownloadProgress {
                    progress,
                    total: total_size,
                    downloaded,
                });
            }
        }

        if !installer_checked {
            validate_installer_magic(file_name, &installer_prefix)?;
        }
        if total_size > 0 && downloaded != total_size {
            return Err(format!(
                "Download incomplete: expected {total_size} bytes, got {downloaded}"
            ));
        }
        if let Some(expected) = expected_size.filter(|size| *size > 0) {
            if downloaded != expected {
                return Err(format!(
                    "Download size mismatch: expected {expected} bytes, got {downloaded}"
                ));
            }
        }
        if let Some(expected) = expected_sha256 {
            let actual = hex::encode(hasher.finalize());
            if actual != expected {
                return Err("Download SHA-256 mismatch".to_string());
            }
        }
        file.sync_all().map_err(|e| e.to_string())?;
        emit(DownloadProgress {
            progress: 100,
            total: total_size,
            downloaded,
        });
        Ok(downloaded)
    }
    .await;

    if result.is_err() {
        drop(file);
        let _ = std::fs::remove_file(download_path);
    }
    result
}

#[tauri::command]
pub async fn download_file(
    url: String,
    file_name: String,
    window: Window,
) -> Result<String, String> {
    download_file_with_integrity(
        url,
        file_name,
        window,
        DownloadDestination::Downloads,
        None,
        None,
    )
    .await
}

#[derive(Clone, Copy)]
enum DownloadDestination {
    Downloads,
    UpdateCache,
}

const UPDATE_MULTI_MIN_BYTES: i64 = 4 * 1024 * 1024;

struct UpdateNoopEventSink;

impl nx_dl_engine::events::EventSink for UpdateNoopEventSink {
    fn emit(&self, _event: nx_dl_engine::events::EngineEvent) {}
}

fn update_acceleration_eligible(
    expected_size: Option<u64>,
    expected_sha256: Option<&str>,
) -> bool {
    expected_size.is_some_and(|size| size >= UPDATE_MULTI_MIN_BYTES as u64)
        && normalize_expected_sha256(expected_sha256)
            .ok()
            .flatten()
            .is_some()
}

fn update_segment_count(total_bytes: i64) -> i32 {
    if total_bytes < UPDATE_MULTI_MIN_BYTES {
        return 1;
    }
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(2)
        .clamp(2, 4) as i32
}

fn validate_completed_update_file(
    path: &Path,
    file_name: &str,
    expected_size: u64,
    expected_sha256: &str,
) -> Result<(), String> {
    let actual_size = fs::metadata(path)
        .map_err(|e| format!("无法读取更新包大小: {e}"))?
        .len();
    if actual_size != expected_size {
        return Err(format!(
            "Download size mismatch: expected {expected_size} bytes, got {actual_size}"
        ));
    }

    let mut file = File::open(path).map_err(|e| format!("无法读取更新包文件头: {e}"))?;
    let mut prefix = [0u8; 8];
    let read = file
        .read(&mut prefix)
        .map_err(|e| format!("读取更新包文件头失败: {e}"))?;
    validate_installer_magic(file_name, &prefix[..read])?;

    let actual_sha = sha256_file(path)?;
    if actual_sha != expected_sha256 {
        return Err("Download SHA-256 mismatch".to_string());
    }
    Ok(())
}

fn update_range_fallback(error: &nx_dl_engine::downloader::DownloadError) -> bool {
    matches!(
        error,
        nx_dl_engine::downloader::DownloadError::RangeNotSupported(_)
            | nx_dl_engine::downloader::DownloadError::RangeMisaligned(_)
            | nx_dl_engine::downloader::DownloadError::VersionChanged(_)
    )
}

async fn download_update_multithread_with_client<E>(
    client: nx_dl_engine::reqwest::Client,
    url: &str,
    file_name: &str,
    target_dir: &Path,
    expected_size: Option<u64>,
    expected_sha256: Option<&str>,
    emit: E,
) -> Result<Option<PathBuf>, String>
where
    E: Fn(DownloadProgress) + Send + Sync + 'static,
{
    if !update_acceleration_eligible(expected_size, expected_sha256) {
        return Ok(None);
    }
    let expected_size = expected_size.expect("eligibility guarantees expected size");
    let expected_sha256 = normalize_expected_sha256(expected_sha256)?
        .expect("eligibility guarantees normalized sha256");
    let spec = nx_dl_engine::downloader::RequestSpec::empty_get();
    let info = nx_dl_engine::downloader::resolve_file_info(&client, url, &spec)
        .await
        .map_err(|e| e.to_string())?;
    if info.total_bytes <= 0 {
        return Ok(None);
    }
    if info.total_bytes as u64 != expected_size {
        return Err(format!(
            "Download size mismatch: expected {expected_size} bytes, server declared {}",
            info.total_bytes
        ));
    }
    let segment_count = update_segment_count(info.total_bytes);
    if !info.supports_range
        || info.content_encoding_compressed
        || info.total_bytes < UPDATE_MULTI_MIN_BYTES
        || segment_count < 2
    {
        return Ok(None);
    }

    let attempt_id = uuid::Uuid::new_v4().to_string();
    let task_id = format!("update-{attempt_id}");
    let state_dir = target_dir.join(format!(".update-accel-{attempt_id}"));
    fs::create_dir_all(&state_dir).map_err(|e| format!("创建更新加速状态目录失败: {e}"))?;
    let db = match nx_dl_engine::db::Db::open(&state_dir).await {
        Ok(db) => db,
        Err(e) => {
            let _ = tokio::fs::remove_dir_all(&state_dir).await;
            return Err(format!("打开更新加速状态库失败: {e}"));
        }
    };
    let part = unique_part_path(target_dir, file_name);
    let nodes = nx_dl_engine::cdn::NodePool::single(client.clone());
    let cancel = tokio_util::sync::CancellationToken::new();
    let limiter = nx_dl_engine::speed_limiter::SpeedLimiter::new(0);
    let (progress_tx, mut progress_rx) =
        tokio::sync::mpsc::channel::<nx_dl_engine::downloader::ProgressUpdate>(256);

    let emit = Arc::new(emit);
    let emit_pump = emit.clone();
    let total_bytes = info.total_bytes as u64;
    let pump = tokio::spawn(async move {
        let mut last_emit = std::time::Instant::now()
            .checked_sub(std::time::Duration::from_secs(1))
            .unwrap_or_else(std::time::Instant::now);
        while let Some(update) = progress_rx.recv().await {
            let now = std::time::Instant::now();
            if now.duration_since(last_emit).as_millis() < 200 {
                continue;
            }
            last_emit = now;
            let downloaded = update.downloaded_bytes.max(0) as u64;
            let total = update.total_bytes.max(0) as u64;
            let total = if total > 0 { total } else { total_bytes };
            let progress = downloaded
                .saturating_mul(100)
                .checked_div(total)
                .unwrap_or(0)
                .min(99);
            emit_pump(DownloadProgress {
                progress,
                total,
                downloaded,
            });
        }
    });

    let cancel_watch = tokio::spawn({
        let token = cancel.clone();
        async move {
            while !token.is_cancelled() {
                if CANCEL_DOWNLOAD.load(Ordering::SeqCst) {
                    token.cancel();
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
        }
    });

    let result = nx_dl_engine::segment_coordinator::run_coordinated_download(
        &task_id,
        url,
        &part,
        info.total_bytes,
        false,
        segment_count,
        nodes,
        &db,
        &progress_tx,
        &cancel,
        &limiter,
        &spec,
        &UpdateNoopEventSink,
        &info.etag,
        &info.last_modified,
        nx_dl_engine::segment_coordinator::ReportScope::whole_task(),
        1,
        false,
        None,
    )
    .await;
    drop(progress_tx);
    cancel_watch.abort();
    let _ = pump.await;
    let _ = tokio::fs::remove_dir_all(&state_dir).await;

    match result {
        Ok(_) => {
            if let Err(error) =
                validate_completed_update_file(&part, file_name, expected_size, &expected_sha256)
            {
                let _ = tokio::fs::remove_file(&part).await;
                return Err(error);
            }
            emit(DownloadProgress {
                progress: 100,
                total: expected_size,
                downloaded: expected_size,
            });
            commit_unique_part(&part, target_dir, file_name).map(Some)
        }
        Err(error) if update_range_fallback(&error) => {
            let _ = tokio::fs::remove_file(&part).await;
            Ok(None)
        }
        Err(nx_dl_engine::downloader::DownloadError::Cancelled) => {
            let _ = tokio::fs::remove_file(&part).await;
            Err("Download cancelled".to_string())
        }
        Err(error) => {
            let _ = tokio::fs::remove_file(&part).await;
            Err(error.to_string())
        }
    }
}

async fn download_file_with_integrity(
    url: String,
    file_name: String,
    window: Window,
    destination: DownloadDestination,
    expected_size: Option<u64>,
    expected_sha256: Option<&str>,
) -> Result<String, String> {
    validate_download_request(&url, &file_name)?;
    let _active = DownloadActivityGuard::enter();
    let url = normalize_gitcode_url(&url);
    let target_dir = match destination {
        DownloadDestination::Downloads => resolve_download_dir()?,
        DownloadDestination::UpdateCache => resolve_update_cache_dir()?,
    };

    if matches!(destination, DownloadDestination::UpdateCache)
        && update_acceleration_eligible(expected_size, expected_sha256)
    {
        // 仅更新包在具备强校验与预期大小时走并发分段；无 SHA 的普通下载
        // 继续走单流，保留原有重定向安全校验。
        let sys_proxy = nx_dl_engine::proxy_config::ProxyConfig {
            mode: nx_dl_engine::proxy_config::ProxyMode::System,
            ..Default::default()
        };
        let accel_client = nx_dl_engine::downloader::build_client(&sys_proxy, "")
            .map_err(|e| format!("无法创建更新加速客户端: {e}"))?;
        let progress_window = window.clone();
        if let Some(final_path) = download_update_multithread_with_client(
            accel_client,
            &url,
            &file_name,
            &target_dir,
            expected_size,
            expected_sha256,
            move |progress| {
                if let Err(e) = progress_window.emit("download-progress", progress) {
                    eprintln!("Failed to emit update progress: {}", e);
                }
            },
        )
        .await?
        {
            return Ok(final_path.to_string_lossy().into_owned());
        }
        // Range 不支持/错位/版本变化时回到单流；清理进度显示由后续事件接管。
    }

    // 必须带 User-Agent：更新包实际落在第三方文件站 CDN 上，
    // 无 UA 的 GET 会被它直接回 405 Method Not Allowed（实测），
    // 表现为「点下载进度条闪一下就没动静」。连接超时兜住半死连接。
    let client = Client::builder()
        .user_agent(format!(
            "LunathBox/{} (Windows NT 10.0; Win64; x64)",
            env!("CARGO_PKG_VERSION")
        ))
        .connect_timeout(std::time::Duration::from_secs(15))
        .build()
        .unwrap_or_else(|_| Client::new());
    let response = client.get(&url).send().await.map_err(|e| e.to_string())?;
    // 重定向也不能降级到 HTTP 或跳转到带 URL 凭据的地址。
    validate_download_request(response.url().as_str(), &file_name)?;

    let total_size = response.content_length().unwrap_or(0);
    if let Some(expected) = expected_size.filter(|size| *size > 0) {
        if total_size > 0 && total_size != expected {
            return Err(format!(
                "Download size mismatch: expected {expected} bytes, server declared {total_size}"
            ));
        }
    }

    // 先检查 HTTP 状态码：非 2xx（限流 429 / 认证 401 / 5xx 等）直接失败，
    // 避免把 GitCode 返回的错误页/提示页当作安装包写盘导致 1KB 坏文件
    if !response.status().is_success() {
        return Err(format!(
            "Download failed (HTTP {}): {}",
            response.status().as_u16(),
            url
        ));
    }

    let window_for_progress = window.clone();
    let cancel_flag = matches!(destination, DownloadDestination::UpdateCache)
        .then_some(&CANCEL_DOWNLOAD);
    let final_path = write_and_commit_download_stream(
        response.bytes_stream(),
        &target_dir,
        &file_name,
        total_size,
        expected_size,
        expected_sha256,
        cancel_flag,
        move |progress| {
            if let Err(e) = window_for_progress.emit("download-progress", progress) {
                eprintln!("Failed to emit progress: {}", e);
            }
        },
    )
    .await?;

    Ok(final_path.to_string_lossy().into_owned())
}

/// 解析下载目录（OS「下载」文件夹；解析不到时退回进程当前目录）并规范化为绝对路径。
/// 目录缺失时先 create_dir_all，保证后续 canonicalize 可成功；供命令层做路径归属校验。
fn resolve_download_dir() -> Result<PathBuf, String> {
    let dir = match dirs::download_dir() {
        Some(p) => p,
        None => std::env::current_dir().map_err(|e| e.to_string())?,
    };
    fs::create_dir_all(&dir).map_err(|e| format!("创建下载目录失败: {e}"))?;
    fs::canonicalize(&dir).map_err(|e| format!("下载目录规范化失败: {e}"))
}

fn update_cache_dir_from(local_app_data: &Path) -> PathBuf {
    local_app_data.join("LunathBox").join("updates")
}

/// 应用专属更新缓存：`%LOCALAPPDATA%\LunathBox\updates`。
fn resolve_update_cache_dir() -> Result<PathBuf, String> {
    let local_app_data =
        dirs::data_local_dir().ok_or_else(|| "无法定位 %LOCALAPPDATA%".to_string())?;
    let dir = update_cache_dir_from(&local_app_data);
    fs::create_dir_all(&dir).map_err(|e| format!("创建更新缓存目录失败: {e}"))?;
    fs::canonicalize(&dir).map_err(|e| format!("更新缓存目录规范化失败: {e}"))
}

fn managed_roots() -> Result<Vec<PathBuf>, String> {
    let mut roots = Vec::new();
    let mut errors = Vec::new();
    match resolve_download_dir() {
        Ok(path) => roots.push(path),
        Err(error) => errors.push(error),
    }
    match resolve_update_cache_dir() {
        Ok(path) => roots.push(path),
        Err(error) => errors.push(error),
    }
    if roots.is_empty() {
        return Err(format!("无法解析受管下载目录: {}", errors.join("；")));
    }
    Ok(roots)
}

/// 统一归属校验：只允许 Downloads 与更新缓存内的路径，符号链接经 canonicalize 后判断。
fn ensure_path_in_managed_roots(
    file_path: &str,
    roots: &[PathBuf],
) -> Result<PathBuf, String> {
    let candidate = canonicalize_maybe_missing(Path::new(file_path))?;
    if roots
        .iter()
        .any(|root| is_strictly_inside(&candidate, root))
    {
        return Ok(candidate);
    }
    Err("路径不在 Downloads 或更新缓存目录内，已拒绝".to_string())
}

fn ensure_managed_existing_file(file_path: &str) -> Result<PathBuf, String> {
    let roots = managed_roots()?;
    let canonical = ensure_path_in_managed_roots(file_path, &roots)?;
    if !canonical.exists() {
        return Err(format!("Install file not found: {file_path}"));
    }
    if !canonical.is_file() {
        return Err("目标不是安装文件，已拒绝".to_string());
    }
    Ok(canonical)
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("无法读取安装包: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|e| format!("读取安装包失败: {e}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn validate_installer_for_launch_in_roots(
    file_path: &str,
    roots: &[PathBuf],
    expected_size: Option<u64>,
    expected_sha256: Option<&str>,
) -> Result<PathBuf, String> {
    let canonical = ensure_path_in_managed_roots(file_path, roots)?;
    if !canonical.exists() {
        return Err(format!("Install file not found: {file_path}"));
    }
    if !canonical.is_file() {
        return Err("目标不是安装文件，已拒绝".to_string());
    }

    let file_name = canonical
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "安装包文件名无效".to_string())?;
    let lower_name = file_name.to_ascii_lowercase();
    if !lower_name.ends_with(".exe") && !lower_name.ends_with(".msi") {
        return Err("更新文件不是受支持的安装包（.exe/.msi）".to_string());
    }

    let mut file = File::open(&canonical).map_err(|e| format!("无法打开安装包: {e}"))?;
    let mut prefix = [0u8; 8];
    let prefix_len = file
        .read(&mut prefix)
        .map_err(|e| format!("读取安装包文件头失败: {e}"))?;
    validate_installer_magic(file_name, &prefix[..prefix_len])?;

    let actual_size = fs::metadata(&canonical)
        .map_err(|e| format!("无法读取安装包大小: {e}"))?
        .len();
    if let Some(expected) = expected_size.filter(|size| *size > 0) {
        if actual_size != expected {
            return Err(format!(
                "安装包大小不匹配：期望 {expected} 字节，实际 {actual_size} 字节"
            ));
        }
    }
    if let Some(expected) = normalize_expected_sha256(expected_sha256)? {
        let actual = sha256_file(&canonical)?;
        if actual != expected {
            return Err("安装包 SHA-256 校验失败，已拒绝启动".to_string());
        }
    }
    Ok(canonical)
}

fn validate_installer_for_launch(
    file_path: &str,
    expected_size: Option<u64>,
    expected_sha256: Option<&str>,
) -> Result<PathBuf, String> {
    let roots = managed_roots()?;
    validate_installer_for_launch_in_roots(
        file_path,
        &roots,
        expected_size,
        expected_sha256,
    )
}

fn delete_managed_file_in_roots(file_path: &str, roots: &[PathBuf]) -> Result<(), String> {
    let canonical = ensure_path_in_managed_roots(file_path, roots)?;
    if !canonical.exists() {
        return Ok(());
    }
    if !canonical.is_file() {
        return Err("目标不是文件，已拒绝删除".to_string());
    }
    fs::remove_file(&canonical).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn open_installer(file_path: String) -> Result<(), String> {
    // 归属校验：仅允许打开 Downloads 或应用更新缓存内的安装包，拒绝任意路径
    let canonical = ensure_managed_existing_file(&file_path)?;
    let canonical_path = canonical.to_string_lossy().into_owned();
    #[cfg(target_os = "windows")]
    {
        // 不再走 `cmd /c start`：std 只给含空格的参数补引号，路径里的 & | ^ > " 等会原样
        // 进入 cmd 命令行被二次解析；而文件名有一部分来自服务端下发的更新资产，
        // 且本命令可被 WebView 直接调用 —— 等于把一次命令注入挂在"检查更新"上。
        crate::utils::shell_open::shell_open(&canonical_path)
    }
    #[cfg(not(target_os = "windows"))]
    {
        return Err("Only Windows is supported".to_string());
    }
}

#[tauri::command]
pub async fn download_update(
    url: String,
    file_name: String,
    silent: bool,
    window: Window,
    expected_size: Option<u64>,
    expected_sha256: Option<String>,
) -> Result<String, String> {
    // 静默自动下载时检查开关；用户手动点击下载始终允许
    if silent && !auto_update_enabled() {
        return Err("Silent update disabled".to_string());
    }
    download_file_with_integrity(
        url,
        file_name,
        window,
        DownloadDestination::UpdateCache,
        expected_size,
        expected_sha256.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn install_update(
    file_path: String,
    app_handle: AppHandle,
    expected_size: Option<u64>,
    expected_sha256: Option<String>,
) -> Result<(), String> {
    let validated = validate_installer_for_launch(
        &file_path,
        expected_size,
        expected_sha256.as_deref(),
    )?;
    let validated_path = validated.to_string_lossy().into_owned();
    launch_installer_sync(&validated_path)?;

    std::thread::sleep(std::time::Duration::from_millis(500));

    app_handle.exit(0);

    Ok(())
}

/// 关闭静默更新或点击“取消下载”时调用：置位取消标志，并等待旧任务真正收尾。
/// 这样可以避免旧任务尚未退出时重试先清掉取消标志，导致旧任务继续写盘。
#[tauri::command]
pub async fn cancel_download() -> Result<(), String> {
    CANCEL_DOWNLOAD.store(true, Ordering::SeqCst);
    for _ in 0..160 {
        if !DOWNLOAD_ACTIVE.load(Ordering::SeqCst) {
            return Ok(());
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    Err("取消请求已发送，但下载任务仍在收尾，请稍后重试".to_string())
}

/// 开始新下载前调用：清除取消标志
#[tauri::command]
pub fn reset_download_cancel() -> Result<(), String> {
    CANCEL_DOWNLOAD.store(false, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub async fn delete_download_file(file_path: String) -> Result<(), String> {
    let roots = managed_roots()?;
    delete_managed_file_in_roots(&file_path, &roots)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::sync::Mutex;
    use std::time::Instant;

    /// 用到进程内全局状态（CANCEL_DOWNLOAD）的用例统一拿锁并恢复原样
    static STATE_LOCK: Mutex<()> = Mutex::new(());
    static DIR_SEQ: AtomicUsize = AtomicUsize::new(0);

    fn lock_state() -> std::sync::MutexGuard<'static, ()> {
        STATE_LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 作用域结束（含 panic 展开）时执行一次恢复闭包
    struct Restore<F: FnOnce()>(Option<F>);
    impl<F: FnOnce()> Drop for Restore<F> {
        fn drop(&mut self) {
            if let Some(f) = self.0.take() {
                f();
            }
        }
    }

    /// 在 std::env::temp_dir() 下建独立子目录，测试结束自行清理
    struct TempDir(std::path::PathBuf);
    impl TempDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "lunathbox_downloader_test_{}_{}_{}",
                tag,
                std::process::id(),
                DIR_SEQ.fetch_add(1, Ordering::SeqCst)
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).expect("创建临时目录应成功");
            Self(dir)
        }
        fn path(&self) -> &std::path::Path {
            &self.0
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[tokio::test]
    async fn installer_stream_requires_matching_hash_before_completion() {
        let dir = TempDir::new("hash");
        let path = dir.path().join("Lunath.exe");
        let bytes = Bytes::from_static(b"MZ installer payload");
        let actual_hash = hex::encode(Sha256::digest(&bytes));
        let mut events = Vec::new();
        let written = write_download_stream(
            futures_util::stream::iter(vec![Ok::<Bytes, std::io::Error>(bytes.clone())]),
            &path,
            "Lunath.exe",
            bytes.len() as u64,
            Some(bytes.len() as u64),
            Some(&actual_hash),
            None,
            |event| events.push(event),
        )
        .await
        .expect("大小与 SHA-256 一致时应完成下载");
        assert_eq!(written, bytes.len() as u64);
        assert_eq!(events.last().map(|e| e.progress), Some(100));
        assert_eq!(std::fs::read(&path).expect("有效安装包应保留"), bytes);

        let bad_path = dir.path().join("Bad.exe");
        let mut bad_events = Vec::new();
        let err = write_download_stream(
            futures_util::stream::iter(vec![Ok::<Bytes, std::io::Error>(bytes.clone())]),
            &bad_path,
            "Bad.exe",
            bytes.len() as u64,
            Some(bytes.len() as u64),
            Some(&"0".repeat(64)),
            None,
            |event| bad_events.push(event),
        )
        .await
        .expect_err("哈希错误必须失败");
        assert!(err.contains("SHA-256"), "{err}");
        assert!(
            !bad_events.iter().any(|e| e.progress == 100),
            "校验失败不得发出 100%"
        );
        assert!(!bad_path.exists(), "哈希错误必须删除残包");
    }

    #[tokio::test]
    async fn installer_stream_rejects_html_and_incomplete_payloads() {
        let dir = TempDir::new("payload");
        let html_path = dir.path().join("Error.exe");
        let err = write_download_stream(
            futures_util::stream::iter(vec![Ok::<Bytes, std::io::Error>(Bytes::from_static(
                b"<!DOCTYPE html><title>error</title>",
            ))]),
            &html_path,
            "Error.exe",
            0,
            None,
            None,
            None,
            |_| {},
        )
        .await
        .expect_err("HTML 错误页不能作为 EXE 完成");
        assert!(err.contains("not a Windows installer"), "{err}");
        assert!(!html_path.exists());

        let truncated_path = dir.path().join("Short.exe");
        let err = write_download_stream(
            futures_util::stream::iter(vec![Ok::<Bytes, std::io::Error>(Bytes::from_static(
                b"MZshort",
            ))]),
            &truncated_path,
            "Short.exe",
            100,
            None,
            None,
            None,
            |_| {},
        )
        .await
        .expect_err("截断响应必须失败");
        assert!(err.contains("incomplete"), "{err}");
        assert!(!truncated_path.exists());
    }

    #[test]
    fn update_download_rejects_traversal_and_unsafe_urls() {
        assert!(validate_download_request("https://example.com/Lunath.exe", "Lunath.exe").is_ok());
        for (url, name) in [
            ("http://example.com/Lunath.exe", "Lunath.exe"),
            ("https://example.com/Lunath.exe", "../Lunath.exe"),
            ("https://example.com/Lunath.exe", "C:/temp/Lunath.exe"),
            ("https://example.com/Lunath.exe", "C:Lunath.exe"),
            ("https://example.com/Lunath.exe", "Lunath.exe:stream"),
            ("https://example.com/Lunath.exe", "Lunath?.exe"),
            ("https://example.com/Lunath.exe", ".."),
        ] {
            assert!(
                validate_download_request(url, name).is_err(),
                "应拒绝 {url} / {name}"
            );
        }
    }

    #[test]
    fn external_browser_urls_are_limited_to_http_and_https_without_credentials() {
        assert_eq!(
            validate_external_browser_url(" https://example.com/docs?q=1 ").unwrap(),
            "https://example.com/docs?q=1"
        );
        assert!(validate_external_browser_url("http://example.com/").is_ok());
        for url in [
            "file:///C:/Windows/System32/calc.exe",
            "ms-settings:privacy",
            "javascript:alert(1)",
            "mailto:test@example.com",
            "https://user:pass@example.com/",
            "https://example.com/a\nfile:///C:/secret",
            "//example.com/path",
            "",
        ] {
            assert!(
                validate_external_browser_url(url).is_err(),
                "应拒绝外部链接 {url:?}"
            );
        }
    }

    /// 不可达 CDN 域名统一改写到主站，由主站 302 到可达的签名链接
    #[test]
    fn normalize_gitcode_url_rewrites_unreachable_cdn_hosts() {
        assert_eq!(
            normalize_gitcode_url("https://test.gitcode.net/file/a.zip"),
            "https://gitcode.com/file/a.zip"
        );
        assert_eq!(
            normalize_gitcode_url("https://download.gitcode.net/file/a.zip"),
            "https://gitcode.com/file/a.zip"
        );
        // http 也统一升级到 https 主站
        assert_eq!(
            normalize_gitcode_url("http://test.gitcode.net/file/a.zip"),
            "https://gitcode.com/file/a.zip"
        );
        // 查询串（签名参数）原样保留
        assert_eq!(
            normalize_gitcode_url("https://download.gitcode.net/file/a.zip?token=xyz"),
            "https://gitcode.com/file/a.zip?token=xyz"
        );
    }

    /// 加速器链路：公网 http/https 放行，回环/私网/链路本地/凭据/localhost 拒绝
    #[test]
    fn accel_url_rejects_loopback_private_linklocal_and_credentials() {
        assert!(validate_accel_download_url("https://example.com/a.bin").is_ok());
        assert!(validate_accel_download_url("http://example.com/a.bin").is_ok());
        for url in [
            "http://127.0.0.1/a.bin",
            "http://127.1.2.3/a.bin",
            "http://10.1.2.3/a.bin",
            "http://172.16.0.1/a.bin",
            "http://172.31.9.9/a.bin",
            "http://192.168.1.5/a.bin",
            "http://169.254.169.254/latest/meta-data",
            "http://localhost/a.bin",
            "http://user:pass@example.com/a.bin",
            "file:///C:/private.txt",
            "javascript:alert(1)",
        ] {
            assert!(validate_accel_download_url(url).is_err(), "应拒绝 {url}");
        }
    }

    /// 其它 URL 不做任何改写（含路径里恰好带同名字符串的地址）
    #[test]
    fn normalize_gitcode_url_leaves_other_urls_untouched() {
        for url in [
            "https://gitcode.com/file/a.zip",
            "https://example.com/test.gitcode.net/x",
            "https://file-cdn.gitcode.com/file/a.zip?sign=1",
            "",
        ] {
            assert_eq!(normalize_gitcode_url(url), url, "{url} 不应被改写");
        }
    }

    /// 下载进度事件负载字段契约（前端按 progress/total/downloaded 读取）
    #[test]
    fn download_progress_payload_keeps_snake_case_field_names() {
        let v = serde_json::to_value(DownloadProgress {
            progress: 50,
            total: 200,
            downloaded: 100,
        })
        .expect("进度负载应可序列化");
        assert_eq!(v["progress"], 50);
        assert_eq!(v["total"], 200);
        assert_eq!(v["downloaded"], 100);
    }

    /// 文件已落盘时探测应立即返回，不空等
    #[test]
    fn wait_until_file_ready_returns_promptly_for_existing_file() {
        let dir = TempDir::new("ready");
        let file = dir.path().join("pkg.zip");
        std::fs::write(&file, b"payload").expect("写入临时文件应成功");

        let start = Instant::now();
        wait_until_file_ready(&file.to_string_lossy());
        assert!(
            start.elapsed().as_millis() < 1_000,
            "文件可打开时应立即返回，实际 {:?}",
            start.elapsed()
        );
    }

    /// 文件迟迟不可用时按有限次数重试后放弃返回，不无限阻塞
    #[test]
    fn wait_until_file_ready_gives_up_after_bounded_retries() {
        let dir = TempDir::new("notready");
        let missing = dir.path().join("never-exists.zip");

        let start = Instant::now();
        wait_until_file_ready(&missing.to_string_lossy());
        // 重试窗口为 10 次 × 300ms，最多约 3s
        assert!(
            start.elapsed().as_secs() < 10,
            "应在有限重试后返回，实际 {:?}",
            start.elapsed()
        );
    }

    /// 取消标志：置位后下载循环中止，重置后可开始新下载
    #[tokio::test]
    async fn cancel_and_reset_toggle_the_cancel_flag() {
        let _g = lock_state();
        let saved = CANCEL_DOWNLOAD.load(Ordering::SeqCst);
        let _restore = Restore(Some(move || {
            CANCEL_DOWNLOAD.store(saved, Ordering::SeqCst);
        }));

        reset_download_cancel().expect("重置应成功");
        assert!(
            !CANCEL_DOWNLOAD.load(Ordering::SeqCst),
            "重置后应可继续下载"
        );

        cancel_download().await.expect("取消应成功");
        assert!(CANCEL_DOWNLOAD.load(Ordering::SeqCst), "取消标志应被置位");

        reset_download_cancel().expect("重置应成功");
        assert!(
            !CANCEL_DOWNLOAD.load(Ordering::SeqCst),
            "再次重置应清除标志"
        );
    }

    #[tokio::test]
    async fn manual_download_ignores_update_cancel_flag() {
        let _g = lock_state();
        let saved = CANCEL_DOWNLOAD.load(Ordering::SeqCst);
        let _restore = Restore(Some(move || {
            CANCEL_DOWNLOAD.store(saved, Ordering::SeqCst);
        }));
        CANCEL_DOWNLOAD.store(true, Ordering::SeqCst);

        let dir = TempDir::new("manual-cancel");
        let manual_path = dir.path().join("manual.exe");
        let payload = Bytes::from_static(b"MZordinary manual download");
        write_download_stream(
            futures_util::stream::iter(vec![Ok::<Bytes, std::io::Error>(payload.clone())]),
            &manual_path,
            "manual.exe",
            payload.len() as u64,
            None,
            None,
            None,
            |_| {},
        )
        .await
        .expect("普通下载不应读取更新取消标志");
        assert_eq!(fs::read(&manual_path).unwrap(), payload);

        let update_path = dir.path().join("update.exe");
        let err = write_download_stream(
            futures_util::stream::iter(vec![Ok::<Bytes, std::io::Error>(payload.clone())]),
            &update_path,
            "update.exe",
            payload.len() as u64,
            None,
            None,
            Some(&CANCEL_DOWNLOAD),
            |_| {},
        )
        .await
        .expect_err("更新下载仍应响应取消");
        assert!(err.contains("cancelled"), "{err}");
        assert!(!update_path.exists());
    }

    fn canonical_roots(downloads: &Path, updates: &Path) -> Vec<PathBuf> {
        vec![
            fs::canonicalize(downloads).expect("Downloads 测试目录应可规范化"),
            fs::canonicalize(updates).expect("更新缓存测试目录应可规范化"),
        ]
    }

    fn part_files(dir: &Path) -> Vec<PathBuf> {
        fs::read_dir(dir)
            .expect("读取测试目录应成功")
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.extension().and_then(|ext| ext.to_str()) == Some("part"))
            .collect()
    }

    #[test]
    fn managed_path_ownership_accepts_only_downloads_and_update_cache() {
        let dir = TempDir::new("ownership");
        let downloads = dir.path().join("downloads");
        let updates = dir.path().join("updates");
        let other = dir.path().join("other");
        fs::create_dir_all(&downloads).unwrap();
        fs::create_dir_all(&updates).unwrap();
        fs::create_dir_all(&other).unwrap();
        fs::write(downloads.join("manual.exe"), b"MZmanual").unwrap();
        fs::write(updates.join("cached.exe"), b"MZcache").unwrap();
        fs::write(other.join("outside.exe"), b"MZoutside").unwrap();
        let roots = canonical_roots(&downloads, &updates);

        assert!(ensure_path_in_managed_roots(
            &downloads.join("manual.exe").to_string_lossy(),
            &roots
        )
        .is_ok());
        assert!(ensure_path_in_managed_roots(
            &updates.join("cached.exe").to_string_lossy(),
            &roots
        )
        .is_ok());
        assert!(ensure_path_in_managed_roots(
            &updates.join("not-created-yet.exe").to_string_lossy(),
            &roots
        )
        .is_ok());
        assert!(ensure_path_in_managed_roots(
            &other.join("outside.exe").to_string_lossy(),
            &roots
        )
        .is_err());
        assert!(ensure_path_in_managed_roots(
            &downloads.to_string_lossy(),
            &roots
        )
        .is_err());
        let traversal = format!("{}\\..\\other\\outside.exe", downloads.display());
        assert!(ensure_path_in_managed_roots(&traversal, &roots).is_err());
        assert!(ensure_path_in_managed_roots("C:relative.exe", &roots).is_err());
    }

    #[test]
    fn update_cache_path_is_local_appdata_lunathbox_updates() {
        let local = Path::new("C:/Users/Test/AppData/Local");
        let dir = update_cache_dir_from(local);
        assert_eq!(dir, local.join("LunathBox").join("updates"));
    }

    #[test]
    fn unique_part_paths_are_unique_siblings_and_target_names_do_not_collide() {
        let dir = TempDir::new("unique");
        let first_part = unique_part_path(dir.path(), "Lunath.exe");
        let second_part = unique_part_path(dir.path(), "Lunath.exe");
        assert_ne!(first_part, second_part);
        assert_eq!(first_part.parent(), Some(dir.path()));
        assert_eq!(first_part.extension().and_then(|ext| ext.to_str()), Some("part"));
        assert_eq!(second_part.extension().and_then(|ext| ext.to_str()), Some("part"));

        fs::write(dir.path().join("Lunath.exe"), b"one").unwrap();
        assert_eq!(
            crate::utils::fs_safe::unique_file_path(dir.path(), "Lunath.exe")
                .file_name()
                .unwrap(),
            "Lunath (1).exe"
        );
        fs::write(dir.path().join("Lunath (1).exe"), b"two").unwrap();
        assert_eq!(
            crate::utils::fs_safe::unique_file_path(dir.path(), "Lunath.exe")
                .file_name()
                .unwrap(),
            "Lunath (2).exe"
        );
    }

    #[tokio::test]
    async fn update_and_manual_downloads_use_unique_targets_without_touching_existing_files() {
        let dir = TempDir::new("downloads-safe");
        let downloads = dir.path().join("downloads");
        let updates = dir.path().join("updates");
        fs::create_dir_all(&downloads).unwrap();
        fs::create_dir_all(&updates).unwrap();
        fs::write(downloads.join("Lunath.exe"), b"USER-DOWNLOADS-ORIGINAL").unwrap();
        fs::write(updates.join("Lunath.exe"), b"OLD-CACHE-ORIGINAL").unwrap();

        let payload = Bytes::from_static(b"MZfresh update payload");
        let hash = hex::encode(Sha256::digest(&payload));
        let update_final = write_and_commit_download_stream(
            futures_util::stream::iter(vec![Ok::<Bytes, std::io::Error>(payload.clone())]),
            &updates,
            "Lunath.exe",
            payload.len() as u64,
            Some(payload.len() as u64),
            Some(&hash),
            Some(&CANCEL_DOWNLOAD),
            |_| {},
        )
        .await
        .expect("更新包应通过校验并保存为不冲突名称");
        assert_eq!(update_final.parent(), Some(updates.as_path()));
        assert_ne!(update_final.file_name().unwrap(), "Lunath.exe");
        assert_eq!(
            fs::read(downloads.join("Lunath.exe")).unwrap(),
            b"USER-DOWNLOADS-ORIGINAL",
            "更新下载绝不能触碰 Downloads 中同名文件"
        );
        assert_eq!(
            fs::read(updates.join("Lunath.exe")).unwrap(),
            b"OLD-CACHE-ORIGINAL",
            "已有缓存文件也不能被覆盖"
        );
        assert_eq!(fs::read(&update_final).unwrap(), payload);
        assert!(part_files(&updates).is_empty(), "改名后不应残留 .part");

        fs::write(downloads.join("manual.exe"), b"MANUAL-ORIGINAL").unwrap();
        let manual_payload = Bytes::from_static(b"MZmanual fresh payload");
        let manual_final = write_and_commit_download_stream(
            futures_util::stream::iter(vec![Ok::<Bytes, std::io::Error>(manual_payload.clone())]),
            &downloads,
            "manual.exe",
            manual_payload.len() as u64,
            None,
            None,
            None,
            |_| {},
        )
        .await
        .expect("普通下载应保存为不冲突名称");
        assert_eq!(manual_final.parent(), Some(downloads.as_path()));
        assert_ne!(manual_final.file_name().unwrap(), "manual.exe");
        assert_eq!(
            fs::read(downloads.join("manual.exe")).unwrap(),
            b"MANUAL-ORIGINAL",
            "普通下载也不得截断或覆盖同名文件"
        );
        assert_eq!(fs::read(&manual_final).unwrap(), manual_payload);
        assert!(part_files(&downloads).is_empty());
    }

    #[tokio::test]
    async fn failed_update_download_removes_only_its_part_and_preserves_cache() {
        let dir = TempDir::new("bad-update");
        fs::write(dir.path().join("Lunath.exe"), b"OLD-CACHE-ORIGINAL").unwrap();
        let payload = Bytes::from_static(b"MZbad hash payload");
        let err = write_and_commit_download_stream(
            futures_util::stream::iter(vec![Ok::<Bytes, std::io::Error>(payload.clone())]),
            dir.path(),
            "Lunath.exe",
            payload.len() as u64,
            Some(payload.len() as u64),
            Some(&"0".repeat(64)),
            None,
            |_| {},
        )
        .await
        .expect_err("SHA 不匹配必须失败");
        assert!(err.contains("SHA-256"), "{err}");
        assert_eq!(
            fs::read(dir.path().join("Lunath.exe")).unwrap(),
            b"OLD-CACHE-ORIGINAL"
        );
        assert!(part_files(dir.path()).is_empty());
    }

    #[test]
    fn installer_launch_validation_enforces_ownership_header_size_and_sha() {
        let dir = TempDir::new("launch-validation");
        let downloads = dir.path().join("downloads");
        let updates = dir.path().join("updates");
        let other = dir.path().join("other");
        fs::create_dir_all(&downloads).unwrap();
        fs::create_dir_all(&updates).unwrap();
        fs::create_dir_all(&other).unwrap();
        let roots = canonical_roots(&downloads, &updates);

        let good_bytes = b"MZ good installer payload";
        let good = updates.join("Lunath.exe");
        fs::write(&good, good_bytes).unwrap();
        let good_hash = hex::encode(Sha256::digest(good_bytes));
        let validated = validate_installer_for_launch_in_roots(
            &good.to_string_lossy(),
            &roots,
            Some(good_bytes.len() as u64),
            Some(&good_hash),
        )
        .expect("归属、文件头、大小、SHA 均正确时应允许启动");
        assert_eq!(validated, fs::canonicalize(&good).unwrap());

        let size_err = validate_installer_for_launch_in_roots(
            &good.to_string_lossy(),
            &roots,
            Some(good_bytes.len() as u64 + 1),
            Some(&good_hash),
        )
        .expect_err("大小不匹配应拒绝");
        assert!(size_err.contains("大小"), "{size_err}");

        let sha_err = validate_installer_for_launch_in_roots(
            &good.to_string_lossy(),
            &roots,
            Some(good_bytes.len() as u64),
            Some(&"0".repeat(64)),
        )
        .expect_err("SHA 不匹配应拒绝");
        assert!(sha_err.contains("SHA-256"), "{sha_err}");

        let bad_header = updates.join("Error.exe");
        fs::write(&bad_header, b"<!DOCTYPE html><title>error</title>").unwrap();
        let header_err = validate_installer_for_launch_in_roots(
            &bad_header.to_string_lossy(),
            &roots,
            None,
            None,
        )
        .expect_err("HTML 不能伪装成 EXE 启动");
        assert!(header_err.contains("not a Windows installer"), "{header_err}");

        let outside = other.join("outside.exe");
        fs::write(&outside, b"MZoutside").unwrap();
        let owner_err = validate_installer_for_launch_in_roots(
            &outside.to_string_lossy(),
            &roots,
            None,
            None,
        )
        .expect_err("受管目录外的文件应拒绝");
        assert!(owner_err.contains("Downloads"), "{owner_err}");

        let missing = updates.join("missing.exe");
        let missing_err = validate_installer_for_launch_in_roots(
            &missing.to_string_lossy(),
            &roots,
            None,
            None,
        )
        .expect_err("不存在的文件应拒绝");
        assert!(missing_err.contains("not found"), "{missing_err}");

        let wrong_ext = updates.join("Lunath.txt");
        fs::write(&wrong_ext, b"MZnot an installer name").unwrap();
        let ext_err = validate_installer_for_launch_in_roots(
            &wrong_ext.to_string_lossy(),
            &roots,
            None,
            None,
        )
        .expect_err("非 exe/msi 扩展名应拒绝");
        assert!(ext_err.contains("安装包"), "{ext_err}");

        let directory_target = updates.join("folder.exe");
        fs::create_dir_all(&directory_target).unwrap();
        let dir_err = validate_installer_for_launch_in_roots(
            &directory_target.to_string_lossy(),
            &roots,
            None,
            None,
        )
        .expect_err("目录不能伪装成安装包");
        assert!(dir_err.contains("不是安装文件"), "{dir_err}");
    }

    #[test]
    fn managed_delete_is_owner_scoped_and_idempotent() {
        let dir = TempDir::new("delete-safe");
        let downloads = dir.path().join("downloads");
        let updates = dir.path().join("updates");
        let other = dir.path().join("other");
        fs::create_dir_all(&downloads).unwrap();
        fs::create_dir_all(&updates).unwrap();
        fs::create_dir_all(&other).unwrap();
        let roots = canonical_roots(&downloads, &updates);

        let download_file = downloads.join("manual.exe");
        fs::write(&download_file, b"MZmanual").unwrap();
        delete_managed_file_in_roots(&download_file.to_string_lossy(), &roots)
            .expect("受管目录内文件应可删除");
        assert!(!download_file.exists());
        delete_managed_file_in_roots(&download_file.to_string_lossy(), &roots)
            .expect("不存在时仍应幂等成功");

        let cache_file = updates.join("cached.exe");
        fs::write(&cache_file, b"MZcache").unwrap();
        delete_managed_file_in_roots(&cache_file.to_string_lossy(), &roots)
            .expect("更新缓存文件应可删除");
        assert!(!cache_file.exists());

        let outside = other.join("outside.exe");
        fs::write(&outside, b"MZoutside").unwrap();
        assert!(
            delete_managed_file_in_roots(&outside.to_string_lossy(), &roots).is_err(),
            "受管目录外文件必须拒绝"
        );
        assert!(outside.exists());
    }

    #[test]
    fn update_acceleration_requires_size_and_sha256() {
        let sha = "a".repeat(64);
        assert!(update_acceleration_eligible(
            Some(UPDATE_MULTI_MIN_BYTES as u64),
            Some(&sha)
        ));
        assert!(!update_acceleration_eligible(
            Some(UPDATE_MULTI_MIN_BYTES as u64 - 1),
            Some(&sha)
        ));
        assert!(!update_acceleration_eligible(
            Some(UPDATE_MULTI_MIN_BYTES as u64),
            None
        ));
        assert!(!update_acceleration_eligible(
            Some(UPDATE_MULTI_MIN_BYTES as u64),
            Some("not-a-sha")
        ));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn update_multithread_download_verifies_and_commits_file() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let len = UPDATE_MULTI_MIN_BYTES as usize + 137;
        let mut payload = vec![0x5Au8; len];
        payload[..2].copy_from_slice(b"MZ");
        let payload = Arc::new(payload);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_payload = payload.clone();
        let server = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let payload = server_payload.clone();
                tokio::spawn(async move {
                    let mut request = vec![0u8; 16 * 1024];
                    let Ok(read) = socket.read(&mut request).await else {
                        return;
                    };
                    let text = String::from_utf8_lossy(&request[..read]);
                    let method = text
                        .lines()
                        .next()
                        .unwrap_or("")
                        .split_whitespace()
                        .next()
                        .unwrap_or("");
                    let range = text.lines().find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        if name.eq_ignore_ascii_case("range") {
                            value.trim().strip_prefix("bytes=")
                        } else {
                            None
                        }
                    });
                    let total = payload.len();
                    let (start, end) = if let Some(spec) = range {
                        let (start_raw, end_raw) = spec.split_once('-').unwrap_or(("0", ""));
                        let start = if start_raw.is_empty() {
                            0
                        } else {
                            start_raw.parse::<usize>().unwrap_or(0)
                        };
                        let end = if end_raw.is_empty() {
                            total.saturating_sub(1)
                        } else {
                            end_raw
                                .parse::<usize>()
                                .unwrap_or(total.saturating_sub(1))
                                .min(total.saturating_sub(1))
                        };
                        (start, end)
                    } else {
                        (0, total.saturating_sub(1))
                    };
                    if start > end || start >= total {
                        let _ = socket
                            .write_all(
                                b"HTTP/1.1 416 Range Not Satisfiable\r\nConnection: close\r\n\r\n",
                            )
                            .await;
                        return;
                    }
                    let body = &payload[start..=end];
                    let status = if range.is_some() {
                        "206 Partial Content"
                    } else {
                        "200 OK"
                    };
                    let mut headers = format!(
                        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nETag: \"update-test\"\r\nConnection: close\r\n",
                        body.len()
                    );
                    if range.is_some() {
                        headers.push_str(&format!(
                            "Content-Range: bytes {start}-{end}/{total}\r\n"
                        ));
                    }
                    headers.push_str("\r\n");
                    let _ = socket.write_all(headers.as_bytes()).await;
                    if method != "HEAD" {
                        let _ = socket.write_all(body).await;
                    }
                });
            }
        });

        let dir = TempDir::new("multithread_update");
        let expected_sha = hex::encode(Sha256::digest(payload.as_slice()));
        let client = nx_dl_engine::downloader::build_client(
            &nx_dl_engine::proxy_config::ProxyConfig::default(),
            "",
        )
        .unwrap();
        let progress_seen = Arc::new(Mutex::new(Vec::<u64>::new()));
        let progress_sink = progress_seen.clone();
        let url = format!("http://{addr}/Lunath.exe");
        let final_path = download_update_multithread_with_client(
            client,
            &url,
            "Lunath.exe",
            dir.path(),
            Some(payload.len() as u64),
            Some(&expected_sha),
            move |progress| progress_sink.lock().unwrap().push(progress.progress),
        )
        .await
        .expect("多段更新下载应收敛成功")
        .expect("满足大小、Range 和 SHA 条件时应走多段");

        assert_eq!(std::fs::read(&final_path).unwrap(), payload.as_slice());
        assert_eq!(progress_seen.lock().unwrap().last().copied(), Some(100));
        let entries: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .collect();
        assert!(
            !entries
                .iter()
                .any(|entry| entry.file_name().to_string_lossy().starts_with(".update-accel-")),
            "更新加速状态目录应已清理"
        );
        assert!(
            !entries
                .iter()
                .any(|entry| entry.file_name().to_string_lossy().ends_with(".part")),
            "完成提交后不应遗留 .part"
        );
        server.abort();
    }
}
