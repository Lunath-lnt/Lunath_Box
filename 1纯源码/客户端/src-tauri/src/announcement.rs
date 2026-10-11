use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::RwLock;

const NOTICE_PATH: &str = "/config/notice.json";
const CACHE_FILE_NAME: &str = "announcement_cache.json";
const CONNECT_TIMEOUT_SECS: u64 = 3;
const REQUEST_TIMEOUT_SECS: u64 = 5;
const MEMORY_CACHE_TTL_SECS: u64 = 30;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Announcement {
    pub title: String,
    pub content: String,
    pub important: bool,
    pub create_time: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AnnouncementResponse {
    pub version: u32,
    pub announce_list: Vec<Announcement>,
    /// network / cache / none，供界面区分在线数据与兜底数据
    #[serde(default)]
    pub source: String,
    /// true 表示当前显示的是网络失败后的旧缓存
    #[serde(default)]
    pub stale: bool,
    /// 在线成功时实际用到的基址
    #[serde(default)]
    pub host: String,
    /// 在线成功时是否走了第二个基址
    #[serde(default)]
    pub fallback_used: bool,
    /// 数据抓取成功的 epoch 毫秒；缓存兜底时保留原抓取时间
    #[serde(default)]
    pub fetched_at_ms: u64,
    /// 网络失败原因；在线成功时为空
    #[serde(default)]
    pub error: String,
}

struct MemoryCache {
    data: Option<AnnouncementResponse>,
    fetched_at: Option<Instant>,
}

impl MemoryCache {
    fn new() -> Self {
        Self {
            data: None,
            fetched_at: None,
        }
    }

    fn get(&self) -> Option<AnnouncementResponse> {
        if let (Some(data), Some(fetched_at)) = (&self.data, self.fetched_at) {
            if fetched_at.elapsed() < Duration::from_secs(MEMORY_CACHE_TTL_SECS) {
                return Some(data.clone());
            }
        }
        None
    }

    fn set(&mut self, data: AnnouncementResponse) {
        self.data = Some(data);
        self.fetched_at = Some(Instant::now());
    }
}

static MEMORY_CACHE: OnceLock<Arc<RwLock<MemoryCache>>> = OnceLock::new();

fn get_memory_cache() -> Arc<RwLock<MemoryCache>> {
    MEMORY_CACHE
        .get_or_init(|| Arc::new(RwLock::new(MemoryCache::new())))
        .clone()
}

fn get_cache_path() -> Option<PathBuf> {
    dirs::cache_dir().map(|p| p.join("LunathBox").join(CACHE_FILE_NAME))
}

fn save_to_cache(data: &AnnouncementResponse) {
    if let Some(cache_path) = get_cache_path() {
        if let Some(parent) = cache_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(data) {
            let _ = fs::write(&cache_path, json);
        }
    }
}

fn load_from_cache() -> Option<AnnouncementResponse> {
    if let Some(cache_path) = get_cache_path() {
        if cache_path.exists() {
            if let Ok(content) = fs::read_to_string(&cache_path) {
                if let Ok(mut data) = serde_json::from_str::<AnnouncementResponse>(&content) {
                    if data.fetched_at_ms == 0 {
                        data.fetched_at_ms = fs::metadata(&cache_path)
                            .and_then(|m| m.modified())
                            .ok()
                            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                            .map(|d| d.as_millis() as u64)
                            .unwrap_or_default();
                    }
                    return Some(data);
                }
            }
        }
    }
    None
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub async fn fetch_announcements() -> Result<AnnouncementResponse, String> {
    let (text, host) = crate::site::fetch_text("notice", NOTICE_PATH).await?;

    let mut data: AnnouncementResponse =
        serde_json::from_str(&text).map_err(|e| format!("JSON parse error: {}", e))?;
    data.source = "network".to_string();
    data.stale = false;
    data.fallback_used = host != crate::site::BASES[0];
    data.host = host;
    data.fetched_at_ms = now_ms();
    data.error.clear();

    save_to_cache(&data);

    let cache = get_memory_cache();
    cache.write().await.set(data.clone());

    Ok(data)
}

#[tauri::command]
pub async fn get_announcements() -> AnnouncementResponse {
    {
        let cache = get_memory_cache();
        if let Some(data) = cache.read().await.get() {
            return data;
        };
    }

    match fetch_announcements().await {
        Ok(data) => data,
        Err(e) => {
            log::warn!("Failed to fetch announcements: {}, trying cache...", e);
            if let Some(mut data) = load_from_cache() {
                data.source = "cache".to_string();
                data.stale = true;
                data.host.clear();
                data.fallback_used = false;
                data.error = e;
                let cache = get_memory_cache();
                cache.write().await.set(data.clone());
                data
            } else {
                AnnouncementResponse {
                    source: "none".to_string(),
                    stale: false,
                    host: String::new(),
                    fallback_used: false,
                    fetched_at_ms: 0,
                    error: e,
                    ..AnnouncementResponse::default()
                }
            }
        }
    }
}

#[tauri::command]
pub async fn get_important_announcements() -> Vec<Announcement> {
    let announcements = get_announcements().await;
    announcements
        .announce_list
        .into_iter()
        .filter(|a| a.important)
        .collect()
}
