//! 站点基址与拉取状态。
//!
//! 全部连接统一走 lunath.top:8445，加密（HTTPS）连接。
//! 只用 8445 一个端口：服务器近期会迁移，443 不再作为兜底，避免迁移期两边状态不一致。
//! 界面只展示来源与成败，不暴露任何内部连接细节。
//!
//! 性能设计（v12.8.0）：
//! - 全局共享一个 reqwest::Client（连接池复用 TCP/TLS，避免每次请求重建握手）
//! - 开启 HTTP/2 多路复用（单连接并发多请求，头部压缩省流量）
//! - TCP_NODELAY + 连接池空闲保活（复用热连接，命中池时接近 0 延迟）
//! - 单端口直连，总超时 6s
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{OnceLock, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// 服务器基址清单（顺序即优先级）：全部走 HTTPS + 8445 备用口。
/// 域名切换指南（2026-11-14 起）：lunath.top 的 .top 注册商在境外，解析/请求不稳定。
/// 今晚若更换主域名：把新域名放在数组第一位，lunath.top 挪到第二位当兜底，
/// 同时服务器 nginx 站点 server_name 加上新域名并重签证书；客户端全部请求
/// （fetch_text / primary / 桥接白名单 url_allowed）都从这里取值，改这一处即可。
/// 注意：数组必须至少 1 项；域名不带尾斜杠；只允许 https。
pub const BASES: [&str; 2] = ["https://lunath.top:8445", "https://lunath.top:2053"];

#[derive(Debug, Clone, Serialize)]
pub struct SourceStatus {
    pub name: String,
    pub ok: bool,
    /// 成功时实际用到的基址；失败时留空
    pub host: String,
    /// 最近一次成功的 epoch 毫秒，界面自己按本地时区格式化
    pub last_ok_ms: u64,
    pub error: String,
}

/// 连接超时：8445 稳定链路 1.5s 内必然完成 TLS 握手
const CONNECT_TIMEOUT_SECS: u64 = 4;
/// 请求总超时
const REQUEST_TIMEOUT_SECS: u64 = 12;
/// 连接池空闲连接保活时间（期间复用同一 TCP/TLS 连接，免重复握手）
const POOL_IDLE_TIMEOUT_SECS: u64 = 90;

static STATUS: OnceLock<RwLock<HashMap<String, SourceStatus>>> = OnceLock::new();

fn status_map() -> &'static RwLock<HashMap<String, SourceStatus>> {
    STATUS.get_or_init(|| RwLock::new(HashMap::new()))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn record(name: &str, ok: bool, host: &str, err: &str) {
    let mut map = match status_map().write() {
        Ok(m) => m,
        Err(_) => return,
    };
    let entry = map.entry(name.to_string()).or_insert_with(|| SourceStatus {
        name: name.to_string(),
        ok: false,
        host: String::new(),
        last_ok_ms: 0,
        error: String::new(),
    });
    entry.error = err.to_string();
    entry.ok = ok;
    if ok {
        entry.host = host.to_string();
        entry.last_ok_ms = now_ms();
    } else {
        // 失败时按 SourceStatus 的约定清空当前基址，避免界面把上一次成功的 host 当成这次用的
        entry.host.clear();
    }
}

/// 全局共享 HTTP 客户端：连接池复用 + HTTP/2 + TCP_NODELAY。
/// reqwest 的 Client 内部自带连接池与 Arc，克隆免费，多任务并发安全。
pub fn http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS))
            .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
            .pool_idle_timeout(Duration::from_secs(POOL_IDLE_TIMEOUT_SECS))
            .pool_max_idle_per_host(8)
            .tcp_nodelay(true)
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
            .build()
            .expect("failed to build shared http client")
    })
}

/// 拉一个公开配置：走加密基址，成功就返回（正文, 用到的基址）。
pub async fn fetch_text(name: &str, path: &str) -> Result<(String, String), String> {
    let client = http_client();

    let mut last_err = String::from("未尝试任何地址");
    for base in BASES.iter() {
        let url = format!("{}{}", base, path);
        let resp = match client.get(&url).send().await {
            Ok(r) => r,
            Err(e) => {
                last_err = format!("{}", e);
                continue;
            }
        };
        if !resp.status().is_success() {
            last_err = format!("HTTP {}", resp.status().as_u16());
            continue;
        }
        match resp.text().await {
            Ok(text) => {
                record(name, true, base, "");
                return Ok((text, base.to_string()));
            }
            Err(e) => last_err = format!("读取响应失败: {}", e),
        }
    }
    record(name, false, "", &last_err);
    Err(last_err)
}

/// 更新接口专用链路：非 www 是源站直连 DNS，www 经 CDN。
/// 用非 www 解析出源站地址，再以 www 的 SNI/证书请求，避免 301 到不可达 CDN。
/// 不硬编码服务器 IP、不关闭证书校验，也不修改用户 DNS。
async fn fetch_update_text(path: &str) -> Result<(String, String), String> {
    let mut last_err = String::from("未尝试任何更新地址");
    for port in [8445, 2053] {
        let addrs = match tokio::net::lookup_host(("lunath.top", port)).await {
            Ok(iter) => iter.collect::<Vec<_>>(),
            Err(error) => {
                last_err = format!("解析更新源站失败: {error}");
                continue;
            }
        };
        for addr in addrs {
            let client = match reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS))
                .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
                .pool_idle_timeout(Duration::from_secs(POOL_IDLE_TIMEOUT_SECS))
                .tcp_nodelay(true)
                .user_agent("LunathBox/13.1.0 update-check")
                .resolve("www.lunath.top", addr)
                .build()
            {
                Ok(client) => client,
                Err(error) => {
                    last_err = format!("创建更新客户端失败: {error}");
                    continue;
                }
            };
            let base = format!("https://www.lunath.top:{port}");
            let url = format!("{base}{path}");
            let resp = match client.get(&url).send().await {
                Ok(resp) => resp,
                Err(error) => {
                    last_err = format!("{error}");
                    continue;
                }
            };
            if !resp.status().is_success() {
                last_err = format!("HTTP {}", resp.status().as_u16());
                continue;
            }
            match resp.text().await {
                Ok(text) => {
                    record("update", true, &base, "");
                    return Ok((text, base));
                }
                Err(error) => last_err = format!("读取更新响应失败: {error}"),
            }
        }
    }
    record("update", false, "", &last_err);
    Err(last_err)
}

fn valid_update_path(path: &str) -> bool {
    if matches!(path, "/api/releases/latest" | "/api/releases") {
        return true;
    }
    let Some(tag) = path.strip_prefix("/api/releases/tags/") else {
        return false;
    };
    !tag.is_empty()
        && tag.len() <= 160
        && tag
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-._~%".contains(c))
}

/// 桌面端更新接口：固定本站域名，由 Rust 原生 HTTP 栈处理超时、TLS 与重定向。
/// 不再依赖 WebView fetch 权限、CORS 或本机预览服务器。
#[tauri::command]
pub async fn fetch_update_api(path: String) -> Result<String, String> {
    if !valid_update_path(&path) {
        return Err("更新接口路径不受允许".to_string());
    }
    match fetch_update_text(&path).await {
        Ok((text, host)) => {
            log::info!("[update] 更新接口读取成功 host={host} path={path}");
            Ok(text)
        }
        Err(error) => {
            log::warn!("[update] 更新接口读取失败 path={path}: {error}");
            Err(error)
        }
    }
}

#[tauri::command]
pub fn remote_sources() -> Vec<SourceStatus> {
    let mut list: Vec<SourceStatus> = match status_map().read() {
        Ok(m) => m.values().cloned().collect(),
        Err(_) => return Vec::new(),
    };
    list.sort_by(|a, b| a.name.cmp(&b.name));
    list
}

#[cfg(test)]
mod tests {
    use super::valid_update_path;

    #[test]
    fn update_paths_are_limited_to_release_api() {
        assert!(valid_update_path("/api/releases/latest"));
        assert!(valid_update_path("/api/releases"));
        assert!(valid_update_path("/api/releases/tags/v13.1.0%2Bbuild"));
        for invalid in [
            "",
            "/config/site.json",
            "/api/releases/tags/",
            "/api/releases/tags/v13.1.0/other",
            "/api/releases/tags/v13.1.0?x=1",
        ] {
            assert!(!valid_update_path(invalid), "{invalid}");
        }
    }

    #[tokio::test]
    async fn live_update_api_when_requested() {
        if std::env::var("LUNATH_LIVE_UPDATE_TEST").as_deref() != Ok("1") {
            return;
        }
        let (text, host) = super::fetch_update_text("/api/releases/latest")
            .await
            .expect("live update API must be reachable through the pinned origin");
        let value: serde_json::Value = serde_json::from_str(&text).expect("valid release JSON");
        assert!(value.get("tag_name").and_then(|v| v.as_str()).is_some());
        println!("LIVE_UPDATE_OK host={host} tag={}", value["tag_name"]);
    }
}
