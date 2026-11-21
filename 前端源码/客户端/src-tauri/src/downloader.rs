use std::fs;
use std::fs::File;
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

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

/// 已下载待安装的更新包路径（进程内标记，退出时自动启动安装向导）
static PENDING_INSTALL: Mutex<Option<String>> = Mutex::new(None);

/// 取消下载标志：关闭静默更新时置位，下载循环据此中止
static CANCEL_DOWNLOAD: AtomicBool = AtomicBool::new(false);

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
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let url_wide: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();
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
        let _ = Command::new("xdg-open").arg(&url).spawn();
        let _ = Command::new("open").arg(&url).spawn();
    }
    Ok(())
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
        || file_name.contains(['/', '\\'])
    {
        return Err("Invalid download file name".to_string());
    }
    Ok(())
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

/// 写入真实下载流。长度、文件头和可选 SHA-256 全部通过后才发出 100%。
async fn write_download_stream<S, E, F>(
    mut stream: S,
    download_path: &std::path::Path,
    file_name: &str,
    total_size: u64,
    expected_size: Option<u64>,
    expected_sha256: Option<&str>,
    mut emit: F,
) -> Result<u64, String>
where
    S: Stream<Item = Result<Bytes, E>> + Unpin,
    E: std::fmt::Display,
    F: FnMut(DownloadProgress),
{
    let expected_sha256 = normalize_expected_sha256(expected_sha256)?;
    let mut file = File::create(download_path).map_err(|e| e.to_string())?;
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
            if CANCEL_DOWNLOAD.load(Ordering::SeqCst) {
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
    download_file_with_integrity(url, file_name, window, None, None).await
}

async fn download_file_with_integrity(
    url: String,
    file_name: String,
    window: Window,
    expected_size: Option<u64>,
    expected_sha256: Option<&str>,
) -> Result<String, String> {
    validate_download_request(&url, &file_name)?;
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
    let url = normalize_gitcode_url(&url);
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

    let download_path = match dirs::download_dir() {
        Some(mut path) => {
            path.push(&file_name);
            path
        }
        None => {
            let mut path = std::env::current_dir().map_err(|e| e.to_string())?;
            path.push(&file_name);
            path
        }
    };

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
    write_download_stream(
        response.bytes_stream(),
        &download_path,
        &file_name,
        total_size,
        expected_size,
        expected_sha256,
        move |progress| {
            if let Err(e) = window_for_progress.emit("download-progress", progress) {
                eprintln!("Failed to emit progress: {}", e);
            }
        },
    )
    .await?;

    Ok(download_path.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn open_installer(file_path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        // 不再走 `cmd /c start`：std 只给含空格的参数补引号，路径里的 & | ^ > " 等会原样
        // 进入 cmd 命令行被二次解析；而文件名有一部分来自服务端下发的更新资产，
        // 且本命令可被 WebView 直接调用 —— 等于把一次命令注入挂在"检查更新"上。
        crate::utils::shell_open::shell_open(&file_path)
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
        expected_size,
        expected_sha256.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn install_update(file_path: String, app_handle: AppHandle) -> Result<(), String> {
    launch_installer_sync(&file_path)?;

    std::thread::sleep(std::time::Duration::from_millis(500));

    app_handle.exit(0);

    Ok(())
}

/// 关闭静默更新时调用：置位取消标志，中止进行中的下载
#[tauri::command]
pub fn cancel_download() -> Result<(), String> {
    CANCEL_DOWNLOAD.store(true, Ordering::SeqCst);
    Ok(())
}

/// 开始新下载前调用：清除取消标志
#[tauri::command]
pub fn reset_download_cancel() -> Result<(), String> {
    CANCEL_DOWNLOAD.store(false, Ordering::SeqCst);
    Ok(())
}

/// 下载完成后由前端调用，登记待安装包路径（供关闭软件时自动启动安装向导）
#[tauri::command]
pub fn mark_pending_install(file_path: String) -> Result<(), String> {
    // 后端兜底：静默更新已关闭时不登记待安装，退出时不会自动启动安装向导
    if !auto_update_enabled() {
        return Err("Silent update disabled".to_string());
    }
    if !std::path::Path::new(&file_path).exists() {
        return Err(format!("Install file not found: {file_path}"));
    }
    *PENDING_INSTALL.lock().map_err(|e| e.to_string())? = Some(file_path);
    Ok(())
}

/// 用户点击"重启安装"、跳过或删除文件时清除待安装标记
#[tauri::command]
pub fn clear_pending_install() -> Result<(), String> {
    *PENDING_INSTALL.lock().map_err(|e| e.to_string())? = None;
    Ok(())
}

/// 供 RunEvent::ExitRequested 读取；取出并清除待安装包路径（进程即将退出）
pub fn take_pending_install() -> Option<String> {
    PENDING_INSTALL.lock().ok().and_then(|mut g| g.take())
}

#[tauri::command]
pub async fn delete_download_file(file_path: String) -> Result<(), String> {
    if std::path::Path::new(&file_path).exists() {
        fs::remove_file(&file_path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::time::Instant;

    /// 用到进程内全局状态（CANCEL_DOWNLOAD / PENDING_INSTALL）的用例统一拿锁并恢复原样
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
            ("https://example.com/Lunath.exe", ".."),
        ] {
            assert!(
                validate_download_request(url, name).is_err(),
                "应拒绝 {url} / {name}"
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
    #[test]
    fn cancel_and_reset_toggle_the_cancel_flag() {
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

        cancel_download().expect("取消应成功");
        assert!(CANCEL_DOWNLOAD.load(Ordering::SeqCst), "取消标志应被置位");

        reset_download_cancel().expect("重置应成功");
        assert!(
            !CANCEL_DOWNLOAD.load(Ordering::SeqCst),
            "再次重置应清除标志"
        );
    }

    /// 待安装标记：登记后可取出（取出即清除），clear 幂等清空
    #[test]
    fn pending_install_lifecycle_take_and_clear() {
        let _g = lock_state();
        let saved = PENDING_INSTALL
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        let _restore = Restore(Some(move || {
            *PENDING_INSTALL.lock().unwrap_or_else(|e| e.into_inner()) = saved;
        }));

        assert!(take_pending_install().is_none(), "初始应无待安装包");

        *PENDING_INSTALL.lock().unwrap_or_else(|e| e.into_inner()) =
            Some("C:/tmp/pkg.zip".to_string());
        assert_eq!(
            take_pending_install(),
            Some("C:/tmp/pkg.zip".to_string()),
            "应取回登记路径"
        );
        assert!(take_pending_install().is_none(), "取出即清除，不应重复给出");

        *PENDING_INSTALL.lock().unwrap_or_else(|e| e.into_inner()) =
            Some("C:/tmp/pkg2.zip".to_string());
        clear_pending_install().expect("清除应成功");
        assert!(take_pending_install().is_none(), "clear 后应清空");
    }

    /// 登记待安装：安装包不存在时报错且不落标记
    #[test]
    fn mark_pending_install_rejects_missing_file() {
        let _g = lock_state();
        let saved = PENDING_INSTALL
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        let _restore = Restore(Some(move || {
            *PENDING_INSTALL.lock().unwrap_or_else(|e| e.into_inner()) = saved;
        }));
        *PENDING_INSTALL.lock().unwrap_or_else(|e| e.into_inner()) = None;

        let dir = TempDir::new("mark");
        let missing = dir.path().join("no-such.zip");
        let err = mark_pending_install(missing.to_string_lossy().into_owned())
            .expect_err("不存在的安装包应被拒绝");
        if auto_update_enabled() {
            assert!(err.contains("not found"), "应说明文件不存在: {err}");
        } else {
            assert!(
                err.contains("Silent update disabled"),
                "静默更新关闭时应直接拒绝: {err}"
            );
        }
        assert!(take_pending_install().is_none(), "拒绝登记后不应留下标记");
    }

    /// 登记待安装：文件存在且静默更新开启时登记成功；静默更新关闭时拒绝（退出时不自动安装）
    #[test]
    fn mark_pending_install_registers_existing_file_when_auto_update_enabled() {
        let _g = lock_state();
        let saved = PENDING_INSTALL
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        let _restore = Restore(Some(move || {
            *PENDING_INSTALL.lock().unwrap_or_else(|e| e.into_inner()) = saved;
        }));
        *PENDING_INSTALL.lock().unwrap_or_else(|e| e.into_inner()) = None;

        let dir = TempDir::new("markok");
        let pkg = dir.path().join("pkg.zip");
        std::fs::write(&pkg, b"mz").expect("写入临时安装包应成功");
        let path = pkg.to_string_lossy().into_owned();

        if auto_update_enabled() {
            mark_pending_install(path.clone()).expect("存在文件时应登记成功");
            assert_eq!(take_pending_install(), Some(path));
        } else {
            let err = mark_pending_install(path).expect_err("静默更新关闭时应拒绝登记");
            assert!(
                err.contains("Silent update disabled"),
                "应给出明确原因: {err}"
            );
            assert!(take_pending_install().is_none());
        }
    }

    /// 删除下载文件：存在则删、不存在也幂等成功
    #[tokio::test]
    async fn delete_download_file_is_idempotent() {
        let dir = TempDir::new("del");
        let file = dir.path().join("pkg.zip");
        std::fs::write(&file, b"data").expect("写入临时文件应成功");
        let path = file.to_string_lossy().into_owned();

        delete_download_file(path.clone())
            .await
            .expect("删除应成功");
        assert!(!file.exists(), "文件应被删除");

        delete_download_file(path)
            .await
            .expect("删除不存在的文件应幂等成功");
    }
}
