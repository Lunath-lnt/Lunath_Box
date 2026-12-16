//! 网络延迟监测：每个目标一条线程并发 ICMP 采样，互不阻塞，
//! 保留最近 120 个点供前端画曲线，并给出平均/最小/最大/抖动/丢包。
//!
//! ICMP 复用 game_ping 的 win32_ping，不额外引入依赖。慢目标（超时要等 3 秒）
//! 只会拖慢自己那条线程的采样节奏，其它目标照常每 600ms 一个点。

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

/// 环形序列长度
pub const MAX_SAMPLES: usize = 120;
/// 单个目标的采样间隔
pub const POLL_INTERVAL_MS: u64 = 600;
/// 同时监测的目标上限
pub const MAX_TARGETS: usize = 8;

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PingTargetInput {
    pub id: String,
    pub name: String,
    pub host: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PingTargetStatus {
    pub id: String,
    pub name: String,
    pub host: String,
    /// 已解析到的 IPv4，未解析成功为 None
    pub resolved_ip: Option<String>,
    pub last_latency_ms: Option<f64>,
    pub avg_ms: f64,
    pub min_ms: f64,
    pub max_ms: f64,
    /// 相邻成功样本差值的平均，即抖动
    pub jitter_ms: f64,
    pub sent: u64,
    pub lost: u64,
    pub loss_percent: f64,
    /// 旧 -> 新，null 表示丢包
    pub series: Vec<Option<f64>>,
    pub error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PingMonitorSnapshot {
    pub running: bool,
    pub interval_ms: u64,
    pub max_samples: usize,
    pub targets: Vec<PingTargetStatus>,
}

struct TargetData {
    name: String,
    host: String,
    series: VecDeque<Option<f64>>,
    latencies: Vec<f64>,
    sent: u64,
    lost: u64,
    resolved_ip: Option<String>,
    error: Option<String>,
}

impl TargetData {
    fn new(name: String, host: String) -> Self {
        Self {
            name,
            host,
            series: VecDeque::with_capacity(MAX_SAMPLES),
            latencies: Vec::new(),
            sent: 0,
            lost: 0,
            resolved_ip: None,
            error: None,
        }
    }

    fn record(&mut self, latency: Option<f64>) {
        self.sent += 1;
        match latency {
            Some(v) => {
                self.latencies.push(v);
                if self.latencies.len() > MAX_SAMPLES {
                    self.latencies.remove(0);
                }
            }
            None => self.lost += 1,
        }
        if self.series.len() >= MAX_SAMPLES {
            self.series.pop_front();
        }
        self.series.push_back(latency);
    }

    fn to_status(&self, id: &str) -> PingTargetStatus {
        let ok: Vec<f64> = self.latencies.clone();
        let avg = if ok.is_empty() {
            0.0
        } else {
            ok.iter().sum::<f64>() / ok.len() as f64
        };
        let min = ok.iter().cloned().fold(f64::INFINITY, f64::min);
        let max = ok.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
        let mut jitter = 0.0;
        if ok.len() >= 2 {
            let diffs: Vec<f64> = ok.windows(2).map(|w| (w[1] - w[0]).abs()).collect();
            jitter = diffs.iter().sum::<f64>() / diffs.len() as f64;
        }
        let loss_percent = if self.sent == 0 {
            0.0
        } else {
            self.lost as f64 * 100.0 / self.sent as f64
        };

        PingTargetStatus {
            id: id.to_string(),
            name: self.name.clone(),
            host: self.host.clone(),
            resolved_ip: self.resolved_ip.clone(),
            last_latency_ms: self.series.back().copied().flatten(),
            avg_ms: avg,
            min_ms: if ok.is_empty() { 0.0 } else { min },
            max_ms: if ok.is_empty() { 0.0 } else { max },
            jitter_ms: jitter,
            sent: self.sent,
            lost: self.lost,
            loss_percent,
            series: self.series.iter().copied().collect(),
            error: self.error.clone(),
        }
    }
}

#[tauri::command]
pub async fn start_ping_monitor(targets: Vec<PingTargetInput>) -> Result<(), String> {
    imp::start(targets)
}

#[tauri::command]
pub async fn stop_ping_monitor() -> Result<(), String> {
    imp::stop()
}

#[tauri::command]
pub async fn get_ping_monitor_snapshot() -> PingMonitorSnapshot {
    imp::snapshot()
}

/// 单个目标的一次性探测，用于「添加监测目标」时的连通性测试
#[tauri::command]
pub async fn ping_monitor_probe(host: String) -> Result<f64, String> {
    let host = host.trim().to_string();
    if host.is_empty() {
        return Err("地址不能为空".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || imp::probe_once(&host))
        .await
        .map_err(|e| format!("探测线程异常: {e}"))?
}

pub fn shutdown() {
    let _ = imp::stop();
}

#[cfg(windows)]
mod imp {
    use std::net::{SocketAddr, ToSocketAddrs};
    use std::time::{Duration, Instant};

    use super::{
        PingMonitorSnapshot, PingTargetInput, PingTargetStatus, TargetData, MAX_SAMPLES,
        MAX_TARGETS, POLL_INTERVAL_MS,
    };
    use crate::game_ping::win32_ping;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Mutex, OnceLock};
    use std::thread::JoinHandle;

    static RUNNING: AtomicBool = AtomicBool::new(false);
    /// 代号：start 时自增，旧线程发现代号不符就自行退出，避免污染新一轮数据
    static GENERATION: AtomicU64 = AtomicU64::new(0);

    fn table() -> &'static Mutex<HashMap<String, TargetData>> {
        static TABLE: OnceLock<Mutex<HashMap<String, TargetData>>> = OnceLock::new();
        TABLE.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn threads() -> &'static Mutex<Vec<JoinHandle<()>>> {
        static THREADS: OnceLock<Mutex<Vec<JoinHandle<()>>>> = OnceLock::new();
        THREADS.get_or_init(|| Mutex::new(Vec::new()))
    }

    /// 先解析一次：区分「域名解析失败」和「超时/不可达」
    fn resolve(host: &str) -> Option<String> {
        let with_port = format!("{}:0", host);
        let addrs: Vec<SocketAddr> = with_port.to_socket_addrs().ok()?.collect();
        addrs.iter().find_map(|a| {
            if let SocketAddr::V4(v4) = a {
                Some(v4.ip().to_string())
            } else {
                None
            }
        })
    }

    pub fn start(targets: Vec<PingTargetInput>) -> Result<(), String> {
        if RUNNING.load(Ordering::SeqCst) {
            return Ok(());
        }
        if targets.is_empty() {
            return Err("没有可监测的目标".to_string());
        }
        let list: Vec<PingTargetInput> = targets.into_iter().take(MAX_TARGETS).collect();

        // 回收上一轮已退出的线程
        if let Ok(mut pool) = threads().lock() {
            pool.retain(|h| !h.is_finished());
        }

        let fresh: HashMap<String, TargetData> = list
            .iter()
            .map(|t| {
                (
                    t.id.clone(),
                    TargetData::new(t.name.clone(), t.host.clone()),
                )
            })
            .collect();
        if fresh.len() != list.len() {
            return Err("监测目标 ID 重复".to_string());
        }
        *table().lock().map_err(|_| "状态锁异常".to_string())? = fresh;

        let gen = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
        RUNNING.store(true, Ordering::SeqCst);

        for t in list {
            let handle = std::thread::spawn(move || {
                // 解析放在线程里做，避免 start 卡住 IPC
                let ip = resolve(&t.host);
                if let Ok(mut map) = table().lock() {
                    if let Some(d) = map.get_mut(&t.id) {
                        d.resolved_ip = ip.clone();
                        if ip.is_none() {
                            d.error = Some("域名解析失败".to_string());
                        }
                    }
                }
                if ip.is_none() {
                    // 仍然按周期补空点，让曲线知道这一段是丢包
                    loop {
                        if !RUNNING.load(Ordering::SeqCst)
                            || GENERATION.load(Ordering::SeqCst) != gen
                        {
                            break;
                        }
                        if let Ok(mut map) = table().lock() {
                            if let Some(d) = map.get_mut(&t.id) {
                                d.record(None);
                            }
                        }
                        for _ in 0..(POLL_INTERVAL_MS / 50) {
                            if !RUNNING.load(Ordering::SeqCst) {
                                break;
                            }
                            std::thread::sleep(Duration::from_millis(50));
                        }
                    }
                    return;
                }

                loop {
                    if !RUNNING.load(Ordering::SeqCst) || GENERATION.load(Ordering::SeqCst) != gen {
                        break;
                    }
                    let started = Instant::now();
                    let ms = win32_ping::ping_host(&t.host).map(|v| v as f64);
                    if let Ok(mut map) = table().lock() {
                        if let Some(d) = map.get_mut(&t.id) {
                            d.record(ms);
                            if ms.is_none() && d.error.is_none() {
                                d.error = Some("超时或不可达（ICMP 可能被拦截）".to_string());
                            }
                            if ms.is_some() {
                                d.error = None;
                            }
                        }
                    }
                    // 扣除本轮耗时，保持整体节奏接近 POLL_INTERVAL_MS
                    let spent = started.elapsed().as_millis() as u64;
                    let mut left = POLL_INTERVAL_MS.saturating_sub(spent);
                    while left > 0 {
                        if !RUNNING.load(Ordering::SeqCst) {
                            break;
                        }
                        let step = left.min(50);
                        std::thread::sleep(Duration::from_millis(step));
                        left -= step;
                    }
                }
            });
            if let Ok(mut pool) = threads().lock() {
                pool.push(handle);
            }
        }
        Ok(())
    }

    pub fn stop() -> Result<(), String> {
        RUNNING.store(false, Ordering::SeqCst);
        Ok(())
    }

    pub fn snapshot() -> PingMonitorSnapshot {
        let running = RUNNING.load(Ordering::SeqCst);
        let mut targets: Vec<PingTargetStatus> = match table().lock() {
            Ok(map) => map.iter().map(|(id, d)| d.to_status(id)).collect(),
            Err(_) => Vec::new(),
        };
        targets.sort_by(|a, b| a.id.cmp(&b.id));
        PingMonitorSnapshot {
            running,
            interval_ms: POLL_INTERVAL_MS,
            max_samples: MAX_SAMPLES,
            targets,
        }
    }

    pub fn probe_once(host: &str) -> Result<f64, String> {
        if resolve(host).is_none() {
            return Err("域名解析失败".to_string());
        }
        win32_ping::ping_host(host)
            .map(|v| v as f64)
            .ok_or_else(|| "超时或不可达（ICMP 可能被拦截）".to_string())
    }
}

#[cfg(not(windows))]
mod imp {
    use super::{PingMonitorSnapshot, PingTargetInput, MAX_SAMPLES, POLL_INTERVAL_MS};

    pub fn start(_targets: Vec<PingTargetInput>) -> Result<(), String> {
        Err("网络延迟监测仅支持 Windows".to_string())
    }

    pub fn stop() -> Result<(), String> {
        Ok(())
    }

    pub fn snapshot() -> PingMonitorSnapshot {
        PingMonitorSnapshot {
            running: false,
            interval_ms: POLL_INTERVAL_MS,
            max_samples: MAX_SAMPLES,
            targets: Vec::new(),
        }
    }

    pub fn probe_once(_host: &str) -> Result<f64, String> {
        Err("网络延迟监测仅支持 Windows".to_string())
    }
}
