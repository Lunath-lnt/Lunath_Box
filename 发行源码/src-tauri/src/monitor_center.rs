//! 监控中心：统一采样、历史趋势与异常告警。
//!
//! 口径（界面上的口径提示与这里一致，避免把估算当事实）：
//! - 进程 CPU / 内存 / 磁盘读写取自 sysinfo；CPU 已按逻辑核心数归一化到 0-100，
//!   与任务管理器口径一致；磁盘读写取两次刷新之间的增量，单位 MB/s。
//! - 温度 / 风扇 / GPU 占用复用 overlay_panel 的硬件快照（数据源 LunathBoxMonitor），
//!   不另起第二套传感器采样；未装 PawnIO 时这些字段为 null，界面显示「不可用」。
//! - 网络用 Networks 的累计字节差值算系统总吞吐。按进程归属需要 ETW 内核会话，
//!   本模块不做，因此网络不提供进程排行，也不据此自动处置任何进程。
//! - 磁盘吞吐是所有进程读写增量之和（进程退出后其计数一并消失，因此是下限）；
//!   异常判定用滚动基线的稳健上界，不用固定阈值硬碰。
//!
//! 安全边界：
//! - 只读系统数据。唯一的写操作是自己的配置与历史文件，落在
//!   %LOCALAPPDATA%/LunathBox/monitor/。
//! - 不自动结束任何进程。自动重启只对用户逐项加入白名单的 exe 生效，
//!   并且拒绝系统目录（C:\Windows 下）的进程。

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::os::windows::process::CommandExt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use sysinfo::{
    CpuRefreshKind, Disks, MemoryRefreshKind, Networks, Pid, ProcessRefreshKind, RefreshKind,
    System,
};

/// 采样间隔（毫秒）
const SAMPLE_MS: u64 = 2000;
/// 实时环长度：2 秒 x 900 = 30 分钟
const RING: usize = 900;
/// 落盘历史的抽稀倍率：每 15 个采样点压一个（30 秒）
const PERSIST_EVERY: u64 = 15;
/// 落盘历史长度：30 秒 x 2880 = 24 小时
const HISTORY_MAX: usize = 2880;
/// 告警环长度
const ALERT_MAX: usize = 300;
/// 每个进程最多保留的内存轨迹点：2 秒 x 300 = 10 分钟
const PROC_TRACK: usize = 300;
/// 同类告警节流窗口（毫秒）
const ALERT_COOLDOWN_MS: i64 = 5 * 60 * 1000;
/// 实时进程榜长度
const PROC_TOP: usize = 60;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn data_dir() -> std::path::PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| std::path::PathBuf::from("."))
        .join("LunathBox")
        .join("monitor")
}

// ====================== 配置 ======================

/// 阈值配置。字段都有默认值，缺字段的旧配置也能读进来。
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MonitorConfig {
    /// 告警总开关（关掉后仍然采样、仍然画曲线，只是不做判定）
    pub alerts_enabled: bool,
    pub cpu_temp_warn: f64,
    pub cpu_temp_crit: f64,
    pub gpu_temp_warn: f64,
    pub gpu_temp_crit: f64,
    pub ssd_temp_warn: f64,
    pub mem_warn_pct: f64,
    /// 磁盘吞吐超过基线多少倍才判异常
    pub disk_io_factor: f64,
    /// 磁盘异常判定的绝对下限（MB/s），低于它不告警
    pub disk_io_floor_mbs: f64,
    pub net_up_warn_mbs: f64,
    pub net_down_warn_mbs: f64,
    /// TCP 重传率警戒（百分比）
    pub retrans_warn_pct: f64,
    /// IP 丢弃包警戒（包/秒）
    pub ip_discard_warn_pps: f64,
    /// 延迟监测：丢包率警戒（百分比）
    pub ping_loss_warn_pct: f64,
    /// 延迟监测：平均延迟警戒（毫秒）
    pub ping_avg_warn_ms: f64,
    /// 内存泄漏：窗口内至少涨这么多 MB 才判
    pub leak_min_growth_mb: f64,
    /// 内存泄漏：观察窗口至少多少分钟
    pub leak_min_minutes: f64,
    /// 磁盘剩余空间低于该百分比告警
    pub disk_free_warn_pct: f64,
    /// 自动重启（仅对白名单 exe 生效，默认关）
    pub auto_restart_enabled: bool,
    /// 自动重启白名单：进程名（不区分大小写）
    pub auto_restart_whitelist: Vec<String>,
}

impl Default for MonitorConfig {
    fn default() -> Self {
        Self {
            alerts_enabled: true,
            cpu_temp_warn: 85.0,
            cpu_temp_crit: 95.0,
            gpu_temp_warn: 83.0,
            gpu_temp_crit: 90.0,
            ssd_temp_warn: 65.0,
            mem_warn_pct: 90.0,
            disk_io_factor: 3.0,
            disk_io_floor_mbs: 20.0,
            net_up_warn_mbs: 5.0,
            net_down_warn_mbs: 50.0,
            retrans_warn_pct: 1.5,
            ip_discard_warn_pps: 100.0,
            ping_loss_warn_pct: 5.0,
            ping_avg_warn_ms: 120.0,
            leak_min_growth_mb: 200.0,
            leak_min_minutes: 10.0,
            disk_free_warn_pct: 8.0,
            auto_restart_enabled: false,
            auto_restart_whitelist: Vec::new(),
        }
    }
}

// ====================== 数据结构 ======================

/// 一个采样点。单位：百分比 / 摄氏度 / MB/s / 转每分钟。
#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Sample {
    /// Unix 毫秒
    pub t: i64,
    pub cpu: Option<f64>,
    pub mem_pct: Option<f64>,
    pub cpu_temp: Option<f64>,
    pub gpu_temp: Option<f64>,
    pub gpu_usage: Option<f64>,
    pub cpu_fan: Option<f64>,
    pub gpu_fan: Option<f64>,
    pub ssd_temp: Option<f64>,
    pub cpu_power: Option<f64>,
    pub gpu_power: Option<f64>,
    pub net_down: Option<f64>,
    pub net_up: Option<f64>,
    pub disk_read: Option<f64>,
    pub disk_write: Option<f64>,
    /// TCP 重传率（百分比，重传段数 / 发出段数）
    pub tcp_retrans: Option<f64>,
    /// IP 层丢弃包速率（包/秒）
    pub ip_discards: Option<f64>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcRow {
    pub pid: u32,
    pub name: String,
    pub exe: String,
    /// 已按逻辑核心数归一化，0-100
    pub cpu: f64,
    /// 归一化前的原始值，多核时可超过 100
    pub cpu_raw: f64,
    pub mem_mb: f64,
    pub disk_read_mbs: f64,
    pub disk_write_mbs: f64,
    pub start_time: u64,
    /// 父进程 PID 与进程名，新进程判定要用
    pub ppid: u32,
    pub parent: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskRow {
    pub name: String,
    pub mount: String,
    pub total_gb: f64,
    pub free_gb: f64,
    pub free_pct: f64,
    pub removable: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Alert {
    pub id: String,
    pub t: i64,
    /// info | warn | critical
    pub level: String,
    /// temp | fan | diskIo | diskSpace | memory | net | leak
    pub kind: String,
    pub title: String,
    pub detail: String,
    pub evidence: Vec<String>,
}

/// 内存泄漏嫌疑。判定条件：观察窗口足够长、增长量足够大、且轨迹基本单调不回落。
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeakFinding {
    pub pid: u32,
    pub name: String,
    pub exe: String,
    pub minutes: f64,
    pub growth_mb: f64,
    pub rate_mb_per_min: f64,
    /// 单调度：相邻点不下降的比例，1 表示一路只涨不跌
    pub monotonic: f64,
    pub current_mb: f64,
    pub samples: usize,
    /// 该进程是否在自动重启白名单里
    pub whitelisted: bool,
}

/// 实时看板一次返回的整包数据
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub sample: Sample,
    pub procs: Vec<ProcRow>,
    pub disks: Vec<DiskRow>,
    pub total_mem_gb: f64,
    pub used_mem_gb: f64,
    pub cpu_cores: usize,
    pub uptime_sec: u64,
    pub alerts: Vec<Alert>,
    pub config: MonitorConfig,
}

/// 新出现的进程。verdict：suspect 可疑、unknown 陌生、known 已在白名单。
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewProc {
    pub pid: u32,
    pub name: String,
    pub exe: String,
    pub t: i64,
    pub ppid: u32,
    pub parent: String,
    pub verdict: String,
    pub reasons: Vec<String>,
}

/// 新进程的可疑度判定。只看路径与父进程这类静态特征，不猜行为。
fn judge_new_process(row: &ProcRow, known: &[String]) -> (String, Vec<String>) {
    if known.iter().any(|k| k.eq_ignore_ascii_case(&row.name)) {
        return ("known".into(), Vec::new());
    }
    let mut reasons: Vec<String> = Vec::new();
    let exe = row.exe.to_ascii_lowercase();
    if exe.is_empty() {
        reasons.push("拿不到可执行文件路径".into());
    }
    for dir in [
        "\\appdata\\local\\temp",
        "\\windows\\temp",
        "\\downloads",
        "\\users\\public",
        "\\appdata\\roaming\\",
    ] {
        if exe.contains(dir) {
            reasons.push("可执行文件位于用户可写的临时或下载目录".into());
            break;
        }
    }
    let parent = row.parent.to_ascii_lowercase();
    const DOC_HOSTS: [&str; 10] = [
        "winword", "excel", "powerpnt", "outlook", "wps", "acrobat", "acrord32", "chrome",
        "msedge", "firefox",
    ];
    if DOC_HOSTS.iter().any(|h| parent.contains(h)) {
        reasons.push(format!(
            "由 {} 直接拉起，属于钓鱼文档或网页的常见手法",
            row.parent
        ));
    }
    const LOLBINS: [&str; 8] = [
        "powershell",
        "pwsh",
        "cmd",
        "wscript",
        "cscript",
        "mshta",
        "rundll32",
        "regsvr32",
    ];
    if LOLBINS
        .iter()
        .any(|h| row.name.to_ascii_lowercase().contains(h))
    {
        reasons.push("系统自带脚本解释器被启动".into());
    }
    let verdict = if reasons.is_empty() {
        "unknown"
    } else {
        "suspect"
    };
    (verdict.into(), reasons)
}

struct ProcTrack {
    name: String,
    exe: String,
    /// (时间毫秒, 内存 MB)
    pts: VecDeque<(i64, f64)>,
}

struct Inner {
    cfg: MonitorConfig,
    samples: VecDeque<Sample>,
    history: VecDeque<Sample>,
    procs: Vec<ProcRow>,
    disks: Vec<DiskRow>,
    track: HashMap<u32, ProcTrack>,
    alerts: VecDeque<Alert>,
    last_alert: HashMap<String, i64>,
    tick: u64,
    cpu_cores: usize,
    total_mem: u64,
    used_mem: u64,
    /// 连续高网络占用的采样点计数与起始时间
    net_high_since: Option<i64>,
    net_high_samples: u32,
    boot_ms: i64,
    /// 本轮已经见过的 PID，用于识别新进程
    seen: HashSet<u32>,
    /// 首轮只播种，不把开着的进程全报成新的
    first_tick: bool,
    /// 最近捕获到的新进程
    new_procs: VecDeque<NewProc>,
    /// 用户标记为已知的进程名（不区分大小写）
    known_names: Vec<String>,
    /// 上一轮累计计数：TCP（发出段数, 重传段数）与 IP（收包数, 丢弃数）
    prev_tcp: Option<(u64, u64)>,
    prev_ip: Option<(u64, u64)>,
    /// 连续超过重传阈值的采样点计数
    retrans_high_samples: u32,
    /// 连续超过延迟或丢包阈值的采样点计数
    ping_high_samples: u32,
}

impl Inner {
    fn new() -> Self {
        Self {
            cfg: load_config(),
            samples: VecDeque::new(),
            history: VecDeque::new(),
            procs: Vec::new(),
            disks: Vec::new(),
            track: HashMap::new(),
            alerts: VecDeque::new(),
            last_alert: HashMap::new(),
            tick: 0,
            cpu_cores: 1,
            total_mem: 0,
            used_mem: 0,
            net_high_since: None,
            net_high_samples: 0,
            boot_ms: now_ms(),
            seen: HashSet::new(),
            first_tick: true,
            new_procs: VecDeque::new(),
            known_names: load_known_names(),
            prev_tcp: None,
            prev_ip: None,
            retrans_high_samples: 0,
            ping_high_samples: 0,
        }
    }

    /// 同类告警节流：同一 kind+title 在冷却窗口内只报一次
    fn should_emit(&mut self, a: &Alert) -> bool {
        let key = format!("{}|{}", a.kind, a.title);
        let now = now_ms();
        if let Some(last) = self.last_alert.get(&key) {
            if now - *last < ALERT_COOLDOWN_MS {
                return false;
            }
        }
        self.last_alert.insert(key, now);
        if self.last_alert.len() > 200 {
            let cutoff = now - ALERT_COOLDOWN_MS * 4;
            self.last_alert.retain(|_, v| *v > cutoff);
        }
        true
    }

    fn push_alert(&mut self, a: Alert) {
        self.alerts.push_back(a);
        while self.alerts.len() > ALERT_MAX {
            self.alerts.pop_front();
        }
    }
}

static INNER: Mutex<Option<Inner>> = Mutex::new(None);
static RUNNING: AtomicBool = AtomicBool::new(false);

fn with_inner<R>(f: impl FnOnce(&mut Inner) -> R) -> R {
    let mut guard = INNER.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        *guard = Some(Inner::new());
    }
    f(guard.as_mut().expect("monitor state"))
}

// ====================== 配置与历史落盘 ======================

fn config_path() -> std::path::PathBuf {
    data_dir().join("config.json")
}

fn history_path() -> std::path::PathBuf {
    data_dir().join("history.json")
}

fn load_config() -> MonitorConfig {
    match std::fs::read_to_string(config_path()) {
        Ok(text) => serde_json::from_str::<MonitorConfig>(&text).unwrap_or_default(),
        Err(_) => MonitorConfig::default(),
    }
}

fn save_config(cfg: &MonitorConfig) {
    let dir = data_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    if let Ok(text) = serde_json::to_string_pretty(cfg) {
        // 先写临时文件再改名，避免写一半断电留下坏配置
        let tmp = dir.join("config.json.tmp");
        if std::fs::write(&tmp, text).is_ok() {
            let _ = std::fs::rename(&tmp, config_path());
        }
    }
}

/// TCP/IP 累计统计：((发出段, 重传段), (收包, 丢弃))。
type TcpIpCounters = (Option<(u64, u64)>, Option<(u64, u64)>);

/// 读 TCP 与 IP 的累计统计。返回 ((发出段, 重传段), (收包, 丢弃))。
fn read_tcp_ip_stats() -> TcpIpCounters {
    #[cfg(target_os = "windows")]
    unsafe {
        use windows_sys::Win32::NetworkManagement::IpHelper::{
            GetIpStatisticsEx, GetTcpStatisticsEx, MIB_IPSTATS_LH, MIB_TCPSTATS_LH,
        };
        const AF_INET: u32 = 2;
        let mut tcp: MIB_TCPSTATS_LH = std::mem::zeroed();
        let tcp_ok = GetTcpStatisticsEx(&mut tcp, AF_INET) == 0;
        let mut ip: MIB_IPSTATS_LH = std::mem::zeroed();
        let ip_ok = GetIpStatisticsEx(&mut ip, AF_INET) == 0;
        (
            if tcp_ok {
                Some((tcp.dwOutSegs as u64, tcp.dwRetransSegs as u64))
            } else {
                None
            },
            if ip_ok {
                Some((ip.dwInReceives as u64, ip.dwInDiscards as u64))
            } else {
                None
            },
        )
    }
    #[cfg(not(target_os = "windows"))]
    {
        (None, None)
    }
}

fn known_names_path() -> std::path::PathBuf {
    data_dir().join("proc_known.json")
}

fn load_known_names() -> Vec<String> {
    match std::fs::read_to_string(known_names_path()) {
        Ok(text) => serde_json::from_str::<Vec<String>>(&text).unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

fn save_known_names(names: &[String]) {
    if let Ok(text) = serde_json::to_string_pretty(names) {
        let _ = std::fs::write(known_names_path(), text);
    }
}

fn load_history() -> VecDeque<Sample> {
    match std::fs::read_to_string(history_path()) {
        Ok(text) => {
            let list: Vec<Sample> = serde_json::from_str(&text).unwrap_or_default();
            list.into_iter().take(HISTORY_MAX).collect()
        }
        Err(_) => VecDeque::new(),
    }
}

fn save_history(history: &VecDeque<Sample>) {
    let dir = data_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let list: Vec<&Sample> = history.iter().collect();
    if let Ok(text) = serde_json::to_string(&list) {
        let tmp = dir.join("history.json.tmp");
        if std::fs::write(&tmp, text).is_ok() {
            let _ = std::fs::rename(&tmp, history_path());
        }
    }
}

// ====================== 采样 ======================

/// 启动采样线程。重复调用是安全的，只会有一个线程在跑。
pub fn spawn(app: tauri::AppHandle) {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    with_inner(|inner| {
        crate::sampling::set_monitor_alerts_enabled(inner.cfg.alerts_enabled);
        inner.history = load_history();
    });
    std::thread::spawn(move || {
        let mut sys = System::new_with_specifics(
            RefreshKind::new()
                .with_cpu(CpuRefreshKind::everything())
                .with_memory(MemoryRefreshKind::everything())
                .with_processes(ProcessRefreshKind::everything()),
        );
        let mut disks = Disks::new_with_refreshed_list();
        let mut networks = Networks::new_with_refreshed_list();
        // 首轮只用来打底（CPU 与网络都要两次采样才有差值），不产生采样点
        sys.refresh_cpu_specifics(CpuRefreshKind::everything());
        sys.refresh_processes_specifics(ProcessRefreshKind::everything());
        networks.refresh();
        // 记录上一拍的真实时刻：窗口隐藏时会降频到 10s 一次，
        // 速率必须拿"真实间隔"当分母，用标称的 2s 会把磁盘/网络速率算高 5 倍
        let mut last_tick = std::time::Instant::now();
        let mut generation = crate::sampling::generation();
        crate::sampling::wait_for_change(&mut generation, Duration::from_millis(SAMPLE_MS));

        while RUNNING.load(Ordering::SeqCst) {
            let now = std::time::Instant::now();
            let elapsed_secs = now.duration_since(last_tick).as_secs_f64().max(0.5);
            last_tick = now;
            tick(&mut sys, &mut disks, &mut networks, &app, elapsed_secs);
            // 窗口隐藏（最小化/托盘）时降频采样：2s -> 10s。
            // 温度/占用历史照常落点，只是密度变疏；历史落盘 30s 一点不受影响，
            // 回到前台立即恢复 2s 密度。省下的是 sys 全量进程表刷新这块最大的 CPU/内存带宽。
            let interval = crate::sampling::monitor_poll_interval(
                crate::sampling::is_monitor_ui_active()
                    && crate::MAIN_WINDOW_VISIBLE.load(Ordering::SeqCst),
            );
            crate::sampling::wait_for_change(&mut generation, interval);
        }
    });
}

pub fn stop() {
    RUNNING.store(false, Ordering::SeqCst);
}

fn tick(
    sys: &mut System,
    disks: &mut Disks,
    networks: &mut Networks,
    app: &tauri::AppHandle,
    elapsed_secs: f64,
) {
    use tauri::Emitter;

    sys.refresh_memory();
    sys.refresh_cpu_specifics(CpuRefreshKind::everything());
    sys.refresh_processes_specifics(ProcessRefreshKind::everything());
    disks.refresh();
    networks.refresh();

    let cores = sys.cpus().len().max(1);
    let cpu = sys.global_cpu_info().cpu_usage() as f64;
    let total_mem = sys.total_memory();
    let used_mem = sys.used_memory();
    let mem_pct = if total_mem > 0 {
        used_mem as f64 * 100.0 / total_mem as f64
    } else {
        0.0
    };
    // 速率分母 = 与上一拍的真实间隔（降频时是 10s 而不是 2s）
    let secs = elapsed_secs.max(0.5);

    // 进程榜与磁盘增量
    let mut rows: Vec<ProcRow> = Vec::with_capacity(sys.processes().len());
    let mut live: HashSet<u32> = HashSet::with_capacity(sys.processes().len());
    let mut disk_read_bytes = 0u64;
    let mut disk_write_bytes = 0u64;
    for (pid, p) in sys.processes() {
        let usage = p.disk_usage();
        disk_read_bytes = disk_read_bytes.saturating_add(usage.read_bytes);
        disk_write_bytes = disk_write_bytes.saturating_add(usage.written_bytes);
        live.insert(pid.as_u32());
        rows.push(ProcRow {
            pid: pid.as_u32(),
            name: p.name().to_string(),
            exe: p
                .exe()
                .map(|e| e.to_string_lossy().to_string())
                .unwrap_or_default(),
            cpu: p.cpu_usage() as f64 / cores as f64,
            cpu_raw: p.cpu_usage() as f64,
            mem_mb: p.memory() as f64 / 1024.0 / 1024.0,
            disk_read_mbs: usage.read_bytes as f64 / 1024.0 / 1024.0 / secs,
            disk_write_mbs: usage.written_bytes as f64 / 1024.0 / 1024.0 / secs,
            start_time: p.start_time(),
            ppid: p.parent().map(|x| x.as_u32()).unwrap_or(0),
            parent: p
                .parent()
                .and_then(|pp| sys.process(pp))
                .map(|pp| pp.name().to_string())
                .unwrap_or_default(),
        });
    }
    rows.sort_by(|a, b| {
        b.cpu
            .partial_cmp(&a.cpu)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    rows.truncate(PROC_TOP);

    let disk_rows: Vec<DiskRow> = disks
        .list()
        .iter()
        .map(|d| {
            let total = d.total_space();
            let free = d.available_space();
            DiskRow {
                name: d.name().to_string_lossy().to_string(),
                mount: d.mount_point().to_string_lossy().to_string(),
                total_gb: total as f64 / 1024.0 / 1024.0 / 1024.0,
                free_gb: free as f64 / 1024.0 / 1024.0 / 1024.0,
                free_pct: if total > 0 {
                    free as f64 * 100.0 / total as f64
                } else {
                    0.0
                },
                removable: d.is_removable(),
            }
        })
        .collect();

    let mut rx = 0u64;
    let mut tx = 0u64;
    for n in networks.list().values() {
        rx = rx.saturating_add(n.received());
        tx = tx.saturating_add(n.transmitted());
    }
    let net_down = rx as f64 / 1024.0 / 1024.0 / secs;
    let net_up = tx as f64 / 1024.0 / 1024.0 / secs;
    let disk_read = disk_read_bytes as f64 / 1024.0 / 1024.0 / secs;
    let disk_write = disk_write_bytes as f64 / 1024.0 / 1024.0 / secs;
    let disk_io = disk_read + disk_write;

    // 温度 / 风扇 / GPU 走常驻轮询缓存，不重复采样
    // 托盘轮询缓存（start_hardware_poller 维护），拿不到就整包按不可用处理
    let snap = crate::overlay_panel::current_hover_snapshot().unwrap_or_default();

    // 延迟监测的快照（监测线程独立运行，这里只读一次表）
    let ping_snap =
        tauri::async_runtime::block_on(crate::ping_monitor::get_ping_monitor_snapshot());
    let (tcp_now, ip_now) = read_tcp_ip_stats();
    let mut sample = Sample {
        t: now_ms(),
        cpu: Some(cpu),
        mem_pct: Some(mem_pct),
        cpu_temp: snap.cpu_temp,
        gpu_temp: snap.gpu_temp,
        gpu_usage: snap.gpu_usage.map(|v| v as f64),
        cpu_fan: snap.cpu_fan_speed.map(|v| v as f64),
        gpu_fan: snap.gpu_fan_speed.map(|v| v as f64),
        ssd_temp: snap.ssd_temp,
        cpu_power: snap.cpu_power,
        gpu_power: snap.gpu_power.map(|v| v as f64),
        net_down: Some(net_down),
        net_up: Some(net_up),
        disk_read: Some(disk_read),
        disk_write: Some(disk_write),
        tcp_retrans: None,
        ip_discards: None,
    };

    let mut emitted: Vec<Alert> = Vec::new();
    let mut restart_pids: Vec<u32> = Vec::new();

    with_inner(|inner| {
        inner.cpu_cores = cores;
        inner.total_mem = total_mem;
        inner.used_mem = used_mem;
        inner.tick += 1;
        inner.procs = rows.clone();
        inner.disks = disk_rows.clone();
        // TCP 重传率与 IP 丢弃包速率：用累计计数差值算，首轮没有上一组数就留空
        if let (Some((out_segs, retrans)), Some((prev_out, prev_retrans))) =
            (tcp_now, inner.prev_tcp)
        {
            let d_out = out_segs.saturating_sub(prev_out);
            let d_retrans = retrans.saturating_sub(prev_retrans);
            sample.tcp_retrans = Some(if d_out > 0 {
                d_retrans as f64 * 100.0 / d_out as f64
            } else {
                0.0
            });
        }
        if let (Some((_, discards)), Some((_, prev_discards))) = (ip_now, inner.prev_ip) {
            let d_disc = discards.saturating_sub(prev_discards);
            sample.ip_discards = Some(d_disc as f64 / secs);
        }
        inner.prev_tcp = tcp_now;
        inner.prev_ip = ip_now;

        inner.samples.push_back(sample.clone());
        while inner.samples.len() > RING {
            inner.samples.pop_front();
        }

        // 新进程捕获：首轮只播种，之后每个新 PID 记一条
        if inner.first_tick {
            inner.seen = live.clone();
            inner.first_tick = false;
        } else {
            let known = inner.known_names.clone();
            let mut fresh: Vec<NewProc> = Vec::new();
            for row in rows.iter() {
                if !inner.seen.insert(row.pid) {
                    continue;
                }
                let (verdict, reasons) = judge_new_process(row, &known);
                fresh.push(NewProc {
                    pid: row.pid,
                    name: row.name.clone(),
                    exe: row.exe.clone(),
                    t: sample.t,
                    ppid: row.ppid,
                    parent: row.parent.clone(),
                    verdict,
                    reasons,
                });
            }
            for item in fresh {
                if item.verdict == "suspect" {
                    let parent = if item.parent.is_empty() {
                        "未知进程".to_string()
                    } else {
                        item.parent.clone()
                    };
                    let a = Alert {
                        id: format!("proc-{}-{}", item.pid, item.t),
                        t: item.t,
                        level: "warn".into(),
                        kind: "process".into(),
                        title: format!("新进程 {} 命中可疑特征", item.name),
                        detail: item.reasons.join("；"),
                        evidence: vec![
                            format!("PID {} 由 {} 拉起", item.pid, parent),
                            item.exe.clone(),
                        ],
                    };
                    if inner.should_emit(&a) {
                        inner.push_alert(a.clone());
                        emitted.push(a);
                    }
                }
                inner.new_procs.push_back(item);
                while inner.new_procs.len() > 200 {
                    inner.new_procs.pop_front();
                }
            }
            inner.seen.retain(|p| live.contains(p));
        }

        // 内存轨迹：只留还活着的进程
        inner.track.retain(|pid, _| live.contains(pid));
        for row in &rows {
            let entry = inner.track.entry(row.pid).or_insert_with(|| ProcTrack {
                name: row.name.clone(),
                exe: row.exe.clone(),
                pts: VecDeque::new(),
            });
            entry.name = row.name.clone();
            if !row.exe.is_empty() {
                entry.exe = row.exe.clone();
            }
            entry.pts.push_back((sample.t, row.mem_mb));
            while entry.pts.len() > PROC_TRACK {
                entry.pts.pop_front();
            }
        }

        if inner.cfg.alerts_enabled {
            let mut found: Vec<Alert> = Vec::new();
            detect_temps(&inner.cfg, &sample, &mut found);
            detect_memory(&inner.cfg, mem_pct, &mut found);
            detect_disk_io(&inner.cfg, &inner.samples, disk_io, &rows, &mut found);
            detect_disk_space(&inner.cfg, &disk_rows, &mut found);
            detect_net(inner, net_up, net_down, &rows, &mut found);
            detect_retrans(
                &inner.cfg,
                sample.tcp_retrans.unwrap_or(0.0),
                sample.ip_discards.unwrap_or(0.0),
                &mut inner.retrans_high_samples,
                &mut found,
            );
            detect_ping(
                &inner.cfg,
                &ping_snap,
                &mut inner.ping_high_samples,
                &mut found,
            );
            for a in found {
                if inner.should_emit(&a) {
                    inner.push_alert(a.clone());
                    emitted.push(a);
                }
            }
        }

        // 抽稀落盘：每 30 秒一个点，保留 24 小时
        if inner.tick % PERSIST_EVERY == 0 {
            let mut point = sample.clone();
            point.cpu_power = None;
            point.gpu_power = None;
            inner.history.push_back(point);
            while inner.history.len() > HISTORY_MAX {
                inner.history.pop_front();
            }
            let hist = inner.history.clone();
            std::thread::spawn(move || save_history(&hist));
        }

        // 泄漏检测；命中白名单且用户开了自动重启才动手
        for leak in collect_leaks(inner) {
            if leak.whitelisted && inner.cfg.auto_restart_enabled {
                let a = Alert {
                    id: format!("leak-{}-{}", leak.pid, now_ms()),
                    t: now_ms(),
                    level: "warn".into(),
                    kind: "leak".into(),
                    title: format!("{} 疑似内存泄漏，按白名单自动重启", leak.name),
                    detail: format!(
                        "{} 分钟内上涨 {:.0} MB（{:.1} MB/分钟），命中自动重启白名单",
                        leak.minutes, leak.growth_mb, leak.rate_mb_per_min
                    ),
                    evidence: vec![format!("PID {}", leak.pid), leak.exe.clone()],
                };
                if inner.should_emit(&a) {
                    inner.push_alert(a.clone());
                    emitted.push(a);
                }
                restart_pids.push(leak.pid);
            }
        }
    });

    for pid in restart_pids {
        let _ = restart_process_blocking(pid);
    }
    for a in emitted {
        let _ = app.emit("monitor-alert", a);
    }
}

// ====================== 告警判定 ======================

fn alert(level: &str, kind: &str, title: &str, detail: String, evidence: Vec<String>) -> Alert {
    Alert {
        id: format!("{}-{}", kind, now_ms()),
        t: now_ms(),
        level: level.into(),
        kind: kind.into(),
        title: title.into(),
        detail,
        evidence,
    }
}

fn detect_temps(cfg: &MonitorConfig, s: &Sample, out: &mut Vec<Alert>) {
    if let Some(t) = s.cpu_temp {
        if t >= cfg.cpu_temp_crit {
            out.push(alert(
                "critical",
                "temp",
                "CPU 温度过热",
                format!(
                    "CPU 温度 {:.0}C，已超过上限 {:.0}C，先看散热与后台占用",
                    t, cfg.cpu_temp_crit
                ),
                vec![
                    format!("CPU {:.0}C", t),
                    format!("CPU 风扇 {} rpm", s.cpu_fan.unwrap_or(0.0)),
                ],
            ));
        } else if t >= cfg.cpu_temp_warn {
            out.push(alert(
                "warn",
                "temp",
                "CPU 温度偏高",
                format!("CPU 温度 {:.0}C，超过警戒 {:.0}C", t, cfg.cpu_temp_warn),
                vec![format!("CPU {:.0}C", t)],
            ));
        }
        // 温度高且风扇读数明确为 0：可能停转；读不到转速时是 None，不误报
        if t >= cfg.cpu_temp_warn {
            if let Some(fan) = s.cpu_fan {
                if fan <= 0.5 {
                    out.push(alert(
                        "warn",
                        "fan",
                        "CPU 风扇没有转速",
                        format!(
                            "{:.0}C 时 CPU 风扇读数为 {:.0} rpm，检查风扇线材或转速控制",
                            t, fan
                        ),
                        vec![format!("CPU {:.0}C", t), format!("风扇 {:.0} rpm", fan)],
                    ));
                }
            }
        }
    }
    if let Some(t) = s.gpu_temp {
        if t >= cfg.gpu_temp_crit {
            out.push(alert(
                "critical",
                "temp",
                "显卡温度过热",
                format!("显卡温度 {:.0}C，已超过上限 {:.0}C", t, cfg.gpu_temp_crit),
                vec![format!("GPU {:.0}C", t)],
            ));
        } else if t >= cfg.gpu_temp_warn {
            out.push(alert(
                "warn",
                "temp",
                "显卡温度偏高",
                format!("显卡温度 {:.0}C，超过警戒 {:.0}C", t, cfg.gpu_temp_warn),
                vec![format!("GPU {:.0}C", t)],
            ));
        }
    }
    if let Some(t) = s.ssd_temp {
        if t >= cfg.ssd_temp_warn {
            out.push(alert(
                "warn",
                "temp",
                "硬盘温度偏高",
                format!(
                    "硬盘温度 {:.0}C，超过警戒 {:.0}C，长期高温会加速闪存磨损",
                    t, cfg.ssd_temp_warn
                ),
                vec![format!("SSD {:.0}C", t)],
            ));
        }
    }
}

fn detect_memory(cfg: &MonitorConfig, mem_pct: f64, out: &mut Vec<Alert>) {
    if mem_pct >= cfg.mem_warn_pct {
        out.push(alert(
            "warn",
            "memory",
            "内存占用过高",
            format!("物理内存已用 {:.0}%，继续涨下去系统会开始卡顿", mem_pct),
            vec![format!("{:.0}%", mem_pct)],
        ));
    }
}

/// 磁盘 I/O 异常波动：当前吞吐相对最近 30 分钟基线（去掉最近 1 分钟）的稳健上界。
fn detect_disk_io(
    cfg: &MonitorConfig,
    samples: &VecDeque<Sample>,
    current: f64,
    rows: &[ProcRow],
    out: &mut Vec<Alert>,
) {
    if current < cfg.disk_io_floor_mbs {
        return;
    }
    let n = samples.len();
    if n < 60 {
        return; // 不足 2 分钟，基线不可信
    }
    let skip = 30usize.min(n / 3);
    let baseline: Vec<f64> = samples
        .iter()
        .take(n - skip)
        .filter_map(|s| match (s.disk_read, s.disk_write) {
            (Some(r), Some(w)) => Some(r + w),
            _ => None,
        })
        .collect();
    if baseline.len() < 30 {
        return;
    }
    let mean = baseline.iter().sum::<f64>() / baseline.len() as f64;
    let var = baseline
        .iter()
        .map(|v| (v - mean) * (v - mean))
        .sum::<f64>()
        / baseline.len() as f64;
    let sd = var.sqrt();
    let limit = (mean + 3.0 * sd)
        .max(mean * cfg.disk_io_factor)
        .max(cfg.disk_io_floor_mbs);
    if current <= limit {
        return;
    }
    let mut top: Vec<ProcRow> = rows.to_vec();
    top.sort_by(|a, b| {
        let av = a.disk_read_mbs + a.disk_write_mbs;
        let bv = b.disk_read_mbs + b.disk_write_mbs;
        bv.partial_cmp(&av).unwrap_or(std::cmp::Ordering::Equal)
    });
    let evidence: Vec<String> = top
        .iter()
        .take(3)
        .filter(|r| r.disk_read_mbs + r.disk_write_mbs > 0.1)
        .map(|r| {
            format!(
                "{} 读 {:.1} / 写 {:.1} MB/s",
                r.name, r.disk_read_mbs, r.disk_write_mbs
            )
        })
        .collect();
    out.push(alert(
        "warn",
        "diskIo",
        "磁盘 I/O 异常波动",
        format!(
            "当前 {:.0} MB/s，近 30 分钟基线 {:.0} MB/s（上界 {:.0} MB/s）",
            current, mean, limit
        ),
        evidence,
    ));
}

/// 网络异常出口：连续高占用才报，避免一次系统更新就刷一条告警。
fn detect_net(inner: &mut Inner, up: f64, down: f64, rows: &[ProcRow], out: &mut Vec<Alert>) {
    let high = up >= inner.cfg.net_up_warn_mbs || down >= inner.cfg.net_down_warn_mbs;
    if !high {
        inner.net_high_since = None;
        inner.net_high_samples = 0;
        return;
    }
    if inner.net_high_since.is_none() {
        inner.net_high_since = Some(now_ms());
    }
    inner.net_high_samples += 1;
    // 连续 5 个采样点（10 秒）才算异常，瞬时峰值不算
    if inner.net_high_samples < 5 {
        return;
    }
    let dir = if up >= inner.cfg.net_up_warn_mbs {
        "上传"
    } else {
        "下载"
    };
    let mut top: Vec<ProcRow> = rows.to_vec();
    top.sort_by(|a, b| {
        let av = a.disk_read_mbs + a.disk_write_mbs;
        let bv = b.disk_read_mbs + b.disk_write_mbs;
        bv.partial_cmp(&av).unwrap_or(std::cmp::Ordering::Equal)
    });
    let evidence: Vec<String> = top
        .iter()
        .take(3)
        .map(|r| format!("{} CPU {:.1}% 内存 {:.0} MB", r.name, r.cpu, r.mem_mb))
        .collect();
    out.push(alert(
        "warn",
        "net",
        "网络出口持续高占用",
        format!(
            "{} 持续 {:.1} MB/s（下载 {:.1} / 上传 {:.1} MB/s）。按进程归属需要内核级抓包，这里只给系统总量与同时段占用最高的进程供你判断",
            dir,
            if up > down { up } else { down },
            down,
            up
        ),
        evidence,
    ));
}

/// 重传与丢包：连续 5 个采样点（10 秒）超标才报警，避免瞬时抖动刷屏。
fn detect_retrans(
    cfg: &MonitorConfig,
    retrans: f64,
    discards: f64,
    high: &mut u32,
    out: &mut Vec<Alert>,
) {
    let is_high = retrans >= cfg.retrans_warn_pct || discards >= cfg.ip_discard_warn_pps;
    if !is_high {
        *high = 0;
        return;
    }
    *high += 1;
    if *high < 5 {
        return;
    }
    let mut evidence = vec![format!("TCP 重传率 {:.2}%", retrans)];
    if discards > 0.0 {
        evidence.push(format!("IP 丢弃 {:.0} 包/秒", discards));
    }
    out.push(alert(
        "warn",
        "net",
        "网络重传或丢包偏高",
        format!(
            "连续 10 秒 TCP 重传率 {:.2}%（警戒 {:.2}%）。重传会直接表现为游戏里卡顿与瞬移，先换网线或换频段，再看网卡驱动与 TCP 参数",
            retrans, cfg.retrans_warn_pct
        ),
        evidence,
    ));
}

/// 延迟与丢包：读延迟监测的快照，连续 5 个采样点超标才报警。
/// 监测线程由延迟监测页启动，关掉页面它仍然在跑，所以这里能一直看着。
fn detect_ping(
    cfg: &MonitorConfig,
    snap: &crate::ping_monitor::PingMonitorSnapshot,
    high: &mut u32,
    out: &mut Vec<Alert>,
) {
    if !snap.running || snap.targets.is_empty() {
        *high = 0;
        return;
    }
    let bad: Vec<&crate::ping_monitor::PingTargetStatus> = snap
        .targets
        .iter()
        .filter(|t| {
            t.loss_percent >= cfg.ping_loss_warn_pct
                || (t.avg_ms > 0.0 && t.avg_ms >= cfg.ping_avg_warn_ms)
        })
        .collect();
    if bad.is_empty() {
        *high = 0;
        return;
    }
    *high += 1;
    if *high < 5 {
        return;
    }
    let evidence: Vec<String> = bad
        .iter()
        .take(4)
        .map(|t| {
            format!(
                "{} 平均 {:.0} ms，丢包 {:.0}%",
                t.name, t.avg_ms, t.loss_percent
            )
        })
        .collect();
    out.push(alert(
        "warn",
        "ping",
        "网络延迟或丢包偏高",
        format!(
            "连续 10 秒有 {} 个监测目标超标（丢包警戒 {:.0}%，平均延迟警戒 {:.0} ms），先看是不是在下载或后台更新",
            bad.len(),
            cfg.ping_loss_warn_pct,
            cfg.ping_avg_warn_ms
        ),
        evidence,
    ));
}

fn detect_disk_space(cfg: &MonitorConfig, disks: &[DiskRow], out: &mut Vec<Alert>) {
    for d in disks {
        if d.removable || d.total_gb < 1.0 {
            continue;
        }
        if d.free_pct < cfg.disk_free_warn_pct {
            out.push(alert(
                "warn",
                "diskSpace",
                "磁盘空间不足",
                format!(
                    "{} 剩余 {:.1} GB（{:.0}%），低于警戒线 {:.0}%",
                    d.mount, d.free_gb, d.free_pct, cfg.disk_free_warn_pct
                ),
                vec![format!("{} 可用 {:.1} GB", d.name, d.free_gb)],
            ));
        }
    }
}

/// 泄漏判定：窗口内增长足够大、单调度足够高、速率足够快。
fn collect_leaks(inner: &Inner) -> Vec<LeakFinding> {
    let cfg = &inner.cfg;
    let window_ms = (cfg.leak_min_minutes * 60_000.0) as i64;
    let now = now_ms();
    let mut out: Vec<LeakFinding> = Vec::new();
    for (pid, tr) in &inner.track {
        if tr.pts.len() < 10 {
            continue;
        }
        let first_t = tr.pts.front().map(|p| p.0).unwrap_or(now);
        if (now - first_t) as f64 / 60_000.0 < cfg.leak_min_minutes {
            continue;
        }
        let pts: Vec<(i64, f64)> = tr
            .pts
            .iter()
            .filter(|p| p.0 >= now - window_ms)
            .cloned()
            .collect();
        if pts.len() < 10 {
            continue;
        }
        let base = pts[0].1;
        let last = pts[pts.len() - 1].1;
        let growth = last - base;
        if growth < cfg.leak_min_growth_mb {
            continue;
        }
        let rises = pts.windows(2).filter(|w| w[1].1 >= w[0].1 - 0.5).count();
        let monotonic = rises as f64 / (pts.len() - 1) as f64;
        if monotonic < 0.85 {
            continue;
        }
        let span = (pts[pts.len() - 1].0 - pts[0].0) as f64 / 60_000.0;
        if span < cfg.leak_min_minutes {
            continue;
        }
        let name = tr.name.clone();
        let whitelisted = cfg
            .auto_restart_whitelist
            .iter()
            .any(|w| w.eq_ignore_ascii_case(&name));
        out.push(LeakFinding {
            pid: *pid,
            name,
            exe: tr.exe.clone(),
            minutes: span,
            growth_mb: growth,
            rate_mb_per_min: growth / span.max(0.01),
            monotonic,
            current_mb: last,
            samples: pts.len(),
            whitelisted,
        });
    }
    out.sort_by(|a, b| {
        b.growth_mb
            .partial_cmp(&a.growth_mb)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    out.truncate(20);
    out
}

// ====================== 进程重启 ======================

/// 是否属于禁止自动处置的系统进程
fn is_system_process(exe: &str) -> bool {
    if exe.is_empty() {
        return true;
    }
    let lower = exe.to_ascii_lowercase();
    let win = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    let win = win.to_ascii_lowercase();
    lower.starts_with(&win)
        || lower.contains("\\windows\\system32")
        || lower.contains("\\windows\\syswow64")
}

/// 结束并重新拉起一个进程。只用于内存泄漏处置，调用方必须先拿到用户确认或白名单。
pub fn restart_process_blocking(pid: u32) -> Result<String, String> {
    let sys = System::new_with_specifics(
        RefreshKind::new().with_processes(ProcessRefreshKind::everything()),
    );
    let (exe, args, name) = {
        let target = sys
            .process(Pid::from_u32(pid))
            .ok_or_else(|| "该进程已经不在了".to_string())?;
        let exe = target
            .exe()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        let mut args: Vec<String> = target.cmd().to_vec();
        if !args.is_empty() {
            args.remove(0);
        }
        (exe, args, target.name().to_string())
    };
    if exe.is_empty() {
        return Err("拿不到该进程的可执行文件路径，不能重启".into());
    }
    if is_system_process(&exe) {
        return Err("系统目录下的进程不参与自动处置，请手动处理".into());
    }
    let killed = sys
        .process(Pid::from_u32(pid))
        .map(|p| p.kill())
        .unwrap_or(false);
    if !killed {
        return Err("结束进程失败，可能权限不足".into());
    }
    std::thread::sleep(Duration::from_millis(600));
    let mut cmd = std::process::Command::new(&exe);
    cmd.args(&args);
    cmd.creation_flags(0x0800_0000);
    cmd.spawn()
        .map_err(|e| format!("重新拉起 {} 失败: {e}", exe))?;
    with_inner(|inner| {
        inner.track.remove(&pid);
    });
    Ok(format!("{} 已重启", name))
}

// ====================== 对外命令 ======================

#[tauri::command]
pub fn monitor_get_config() -> MonitorConfig {
    with_inner(|inner| inner.cfg.clone())
}

#[tauri::command]
pub fn monitor_set_config(cfg: MonitorConfig) -> MonitorConfig {
    let mut cfg = cfg;
    cfg.leak_min_minutes = cfg.leak_min_minutes.clamp(1.0, 240.0);
    cfg.leak_min_growth_mb = cfg.leak_min_growth_mb.clamp(20.0, 10_000.0);
    cfg.disk_io_factor = cfg.disk_io_factor.clamp(1.5, 50.0);
    cfg.auto_restart_whitelist = cfg
        .auto_restart_whitelist
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .take(50)
        .collect();
    save_config(&cfg);
    crate::sampling::set_monitor_alerts_enabled(cfg.alerts_enabled);
    with_inner(|inner| {
        inner.cfg = cfg.clone();
        inner.last_alert.clear();
    });
    cfg
}

#[tauri::command]
pub fn monitor_snapshot() -> Snapshot {
    with_inner(|inner| {
        let sample = inner.samples.back().cloned().unwrap_or_default();
        let procs = inner.procs.clone();
        Snapshot {
            sample,
            procs,
            disks: inner.disks.clone(),
            total_mem_gb: inner.total_mem as f64 / 1024.0 / 1024.0 / 1024.0,
            used_mem_gb: inner.used_mem as f64 / 1024.0 / 1024.0 / 1024.0,
            cpu_cores: inner.cpu_cores,
            uptime_sec: ((now_ms() - inner.boot_ms) as f64 / 1000.0) as u64,
            alerts: inner.alerts.iter().rev().take(30).cloned().collect(),
            config: inner.cfg.clone(),
        }
    })
}

#[tauri::command]
pub fn monitor_history(minutes: u32) -> Vec<Sample> {
    let minutes = minutes.clamp(1, 24 * 60);
    let cut = now_ms() - minutes as i64 * 60_000;
    with_inner(|inner| {
        // 30 分钟以内用 2 秒的原点，更长用 30 秒的落盘点
        let src = if minutes <= 30 {
            &inner.samples
        } else {
            &inner.history
        };
        src.iter().filter(|s| s.t >= cut).cloned().collect()
    })
}

/// 占用排行。by 取值：cpu | memory | diskRead | diskWrite | disk
#[tauri::command]
pub fn monitor_top_processes(by: String, limit: usize) -> Vec<ProcRow> {
    let limit = limit.clamp(1, 100);
    with_inner(|inner| {
        let mut rows = inner.procs.clone();
        match by.as_str() {
            "memory" => rows.sort_by(|a, b| {
                b.mem_mb
                    .partial_cmp(&a.mem_mb)
                    .unwrap_or(std::cmp::Ordering::Equal)
            }),
            "diskRead" => rows.sort_by(|a, b| {
                b.disk_read_mbs
                    .partial_cmp(&a.disk_read_mbs)
                    .unwrap_or(std::cmp::Ordering::Equal)
            }),
            "diskWrite" => rows.sort_by(|a, b| {
                b.disk_write_mbs
                    .partial_cmp(&a.disk_write_mbs)
                    .unwrap_or(std::cmp::Ordering::Equal)
            }),
            "disk" => rows.sort_by(|a, b| {
                (b.disk_read_mbs + b.disk_write_mbs)
                    .partial_cmp(&(a.disk_read_mbs + a.disk_write_mbs))
                    .unwrap_or(std::cmp::Ordering::Equal)
            }),
            _ => rows.sort_by(|a, b| {
                b.cpu
                    .partial_cmp(&a.cpu)
                    .unwrap_or(std::cmp::Ordering::Equal)
            }),
        }
        rows.truncate(limit);
        rows
    })
}

#[tauri::command]
pub fn monitor_new_processes(limit: usize) -> Vec<NewProc> {
    let limit = limit.clamp(1, 200);
    with_inner(|inner| inner.new_procs.iter().rev().take(limit).cloned().collect())
}

/// 风扇相关读数：Fan 为转速，Control 为风扇控制百分比。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FanRow {
    pub hardware: String,
    pub name: String,
    pub kind: String,
    pub value: f64,
    pub unit: String,
}

#[tauri::command]
pub fn monitor_fan_sensors() -> Vec<FanRow> {
    match crate::sensor::read_lhm_sensors() {
        Ok(resp) => resp
            .sensors
            .into_iter()
            .filter(|s| s.sensor_type == "Fan" || s.sensor_type == "Control")
            .map(|s| FanRow {
                hardware: s.hardware,
                name: s.name,
                kind: s.sensor_type,
                value: s.value,
                unit: s.unit.unwrap_or_default(),
            })
            .collect(),
        Err(_) => Vec::new(),
    }
}

#[tauri::command]
pub fn monitor_known_processes() -> Vec<String> {
    with_inner(|inner| inner.known_names.clone())
}

/// 把某个进程名加入已知名单：之后同名进程不再算新进程。
#[tauri::command]
pub fn monitor_ack_process(name: String) -> Vec<String> {
    let name = name.trim().to_string();
    with_inner(|inner| {
        if !name.is_empty()
            && !inner
                .known_names
                .iter()
                .any(|x| x.eq_ignore_ascii_case(&name))
        {
            inner.known_names.push(name.clone());
            save_known_names(&inner.known_names);
        }
        inner
            .new_procs
            .retain(|p| !p.name.eq_ignore_ascii_case(&name));
        inner.known_names.clone()
    })
}

/// 结束一个进程。只接受用户在前端二次确认后的调用，系统目录下的进程拒绝。
pub fn terminate_blocking(pid: u32) -> Result<String, String> {
    let sys = System::new_with_specifics(
        RefreshKind::new().with_processes(ProcessRefreshKind::everything()),
    );
    let target = sys
        .process(Pid::from_u32(pid))
        .ok_or_else(|| "该进程已经不在了".to_string())?;
    let exe = target
        .exe()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let name = target.name().to_string();
    if is_system_process(&exe) {
        return Err("系统目录下的进程不参与处置，请手动处理".into());
    }
    if !target.kill() {
        return Err("结束进程失败，可能权限不足".into());
    }
    with_inner(|inner| {
        inner.new_procs.retain(|p| p.pid != pid);
    });
    Ok(format!("{name} 已结束"))
}

#[tauri::command]
pub async fn monitor_terminate_process(pid: u32) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || terminate_blocking(pid))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn monitor_leaks() -> Vec<LeakFinding> {
    with_inner(|inner| collect_leaks(inner))
}

#[tauri::command]
pub fn monitor_alerts(limit: usize) -> Vec<Alert> {
    let limit = limit.clamp(1, ALERT_MAX);
    with_inner(|inner| inner.alerts.iter().rev().take(limit).cloned().collect())
}

#[tauri::command]
pub fn monitor_clear_alerts() {
    with_inner(|inner| {
        inner.alerts.clear();
        inner.last_alert.clear();
    });
}

/// 手动重启一个疑似泄漏的进程（界面二次确认后调用）
#[tauri::command]
pub async fn monitor_restart_process(pid: u32) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || restart_process_blocking(pid))
        .await
        .map_err(|e| e.to_string())?
}
/// 给远端指令用的单行状态：只报采样点数量与最近一次时间
pub fn monitor_remote_status_line() -> Result<String, String> {
    Ok(format!(
        "监控中心已就绪，历史采样 {} 条",
        load_history().len()
    ))
}
