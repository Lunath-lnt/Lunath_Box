//! 站点基址与拉取状态。
//!
//! 面向用户的域名是 box.lunath.cn；box.lunath.top 是同机并存的旧后缀，大陆递归偶发解析不到它，
//! 反过来 .cn 也可能被个别网络掐一次，所以两个都试：先 .cn，失败再 .top。
//! 每次拉取的成败都记下来，界面据此告诉用户"这是线上的还是兜底的"。
//! 以前拉取失败会静默退回内置列表或旧缓存，用户完全看不出区别 —— 公告和官方推荐"加了不显示"就是这么来的。
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{OnceLock, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const BASES: [&str; 2] = ["https://box.lunath.cn", "https://box.lunath.top"];

const CONNECT_TIMEOUT_SECS: u64 = 3;
const REQUEST_TIMEOUT_SECS: u64 = 6;

#[derive(Debug, Clone, Serialize)]
pub struct SourceStatus {
    pub name: String,
    pub ok: bool,
    /// 成功时实际用到的基址；失败时留空
    pub host: String,
    /// 本次成功走的是第二个基址（说明域名兜底真的救了一次）
    pub fallback_used: bool,
    /// 最近一次成功的 epoch 毫秒，界面自己按本地时区格式化
    pub last_ok_ms: u64,
    pub error: String,
}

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

fn record(name: &str, ok: bool, host: &str, fallback_used: bool, err: &str) {
    let mut map = match status_map().write() {
        Ok(m) => m,
        Err(_) => return,
    };
    let entry = map.entry(name.to_string()).or_insert_with(|| SourceStatus {
        name: name.to_string(),
        ok: false,
        host: String::new(),
        fallback_used: false,
        last_ok_ms: 0,
        error: String::new(),
    });
    entry.error = err.to_string();
    entry.ok = ok;
    if ok {
        entry.host = host.to_string();
        entry.fallback_used = fallback_used;
        entry.last_ok_ms = now_ms();
    } else {
        // 失败时按 SourceStatus 的约定清空当前基址，避免界面把上一次成功的 host 当成这次用的
        entry.host.clear();
        entry.fallback_used = false;
    }
}

/// 拉一个公开配置：按 BASES 顺序试，第一个成功就返回（正文, 用到的基址）。
pub async fn fetch_text(name: &str, path: &str) -> Result<(String, String), String> {
    let client = match reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS))
        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            record(
                name,
                false,
                "",
                false,
                &format!("HTTP 客户端创建失败: {}", e),
            );
            return Err(format!("Failed to create HTTP client: {}", e));
        }
    };

    let mut last_err = String::from("未尝试任何地址");
    for (i, base) in BASES.iter().enumerate() {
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
                record(name, true, base, i > 0, "");
                return Ok((text, base.to_string()));
            }
            Err(e) => last_err = format!("读取响应失败: {}", e),
        }
    }
    record(name, false, "", false, &last_err);
    Err(last_err)
}

/// 指向主域名的绝对地址（下载直链、页面入口这种只需要一个地方的场合）
pub fn primary(path: &str) -> String {
    format!("{}{}", BASES[0], path)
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
