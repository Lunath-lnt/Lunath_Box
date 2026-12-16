//! 网络出口守护：需求 18（异常流量出口告警）与需求 24（后台偷跑带宽进程）。
//!
//! 做什么：
//! - 只读枚举 TCP / UDP 端点（GetExtendedTcpTable / GetExtendedUdpTable，与 security_center.rs 同源做法），
//!   按 PID 聚合成 ProcessNet：连接数、去重后的远端 IP:端口（前几个）、进程名与路径；
//!   再用 sysinfo 补上该进程的 CPU、内存与父进程名。系统总上下行速率取 sysinfo Networks
//!   两次刷新的字节差除以真实间隔。
//! - 按下面写明的规则打分，score >= 60 标 suspicious 并给中文 reason；每一条命中的加分项
//!   连同分值原样写进 reason，界面上能逐条复核，不做任何静默判定。
//!
//! 口径：
//! - 连接数 = TCP 非 LISTEN 端点 + 绑定在非回环地址上的 UDP 端点；TCP LISTEN 只算监听，不计入。
//!   UDP 表没有远端地址，所以 remoteTop 只列 TCP 的远端 IP:端口，UDP 端点只贡献连接数。
//! - cpu 用 sysinfo 的原始占用：100 表示占满一个核心，多核进程可以超过 100
//!   （与任务管理器按整机归一化的口径不同，这里不归一化，方便和 reason 里的数字对上）。
//! - downKbps / upKbps / thresholdKbps 字段名沿用 Kbps，实际单位是 KB/s（千字节每秒），
//!   与界面 (downKbps / 1024) 得到 MB/s 的显示口径一致。
//! - 签名判定只检查 PE 可选头里的「证书表」目录项是否存在（Authenticode 入口），
//!   不校验证书链、不查吊销状态，所以只作为加分项之一（+15），不单独定罪。
//!
//! 评分规则（命中一条就把 +N 与证据追加进 reason）：
//! | 条件 | 分值 | 说明 |
//! | --- | --- | --- |
//! | 连接数 >= 40 | +25 | 大量并发外连 |
//! | 连接数 >= 15 | +12 | |
//! | 有 >= 3 条连接却没有任何可见顶层窗口 | +15 | 无界面却在联网，常见于后台代理/挖矿 |
//! | 可执行文件位于临时目录 | +25 | %TEMP% / %TMP% / %LOCALAPPDATA%\Temp / \Windows\Temp |
//! | 由脚本宿主拉起 | +20 | wscript/cscript/powershell/pwsh/cmd/mshta/rundll32/regsvr32/node/python/wsl/bitsadmin/curl/certutil |
//! | CPU >= 25 且连接数 >= 5 | +15 | CPU 与网络同时高 |
//! | CPU >= 50 且连接数 >= 1 | +8 | |
//! | 可执行文件不含 Authenticode 证书表 | +15 | 只查证书表存在性 |
//! | 连接数 >= 5 且过半远端端口不是常见端口 | +10 | 常见端口 80/443/8080/8443/53/123/3478/3480/3074/19302/5223/5228/4433/27015 与 27000-27100 |
//! | 可执行文件位于系统目录（%SystemRoot%） | 直接归零 | 系统自带进程不参与嫌疑评分，避免误报 |
//! 本程序自身进程固定 0 分、不判可疑。
//!
//! 后台守护：
//! - net_guard_watch 打开 enabled 后启动后台线程（只启动一次，关掉开关后线程只是空转不采样），
//!   每 5 秒采样一次（采样本身要建立约 1 秒的差值窗口，实际间隔略长）；连续 3 次
//!   （下行 + 上行）超过 thresholdKbps 就发 tauri 事件，事件名 net-guard-alert，字段：
//!   { at, downKbps, upKbps, thresholdKbps, streak, processes[], reason, notes[] }，
//!   其中 processes[] 为当时的可疑进程 Top（含 pid/name/path/connCount/remoteTop/cpu/memMb/score/suspicious/reason）。
//!   发过一次后清零连击并进入 60 秒冷却，冷却期内不重复发同一个事件。
//!
//! 边界：
//! - 不封 IP、不改防火墙、不结束系统进程。唯一的处置动作是 net_guard_terminate，
//!   confirm 为假直接返回中文提示且不动手；为真也必须通过系统关键目录、自身进程与
//!   关键进程名三重拒绝，再走 OpenProcess + TerminateProcess（失败降级到 sysinfo）。
//! - 写操作只有自己的配置：%LOCALAPPDATA%/LunathBox/net_guard/config.json。

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use sysinfo::{Networks, Pid, ProcessRefreshKind, System};
use tauri::AppHandle;

/// 后台采样节拍（秒）
const WATCH_SEC: u64 = 5;
/// 连续多少次超阈值才告警
const ALERT_STREAK: u32 = 3;
/// 同类告警冷却（毫秒），避免每 5 秒刷屏
const ALERT_COOLDOWN_MS: i64 = 60_000;
/// 判定可疑的分数门槛
const SCORE_SUSPICIOUS: i32 = 60;
/// 快照最多返回多少个进程（前端只展示前 25 行）
const TOP_PROC: usize = 60;
/// 每个进程最多保留几个远端
const TOP_REMOTE: usize = 4;
/// 进程 CPU 两次刷新之间至少要间隔的毫秒数（sysinfo 的 CPU 差值窗口）
const CPU_MIN_GAP_MS: i64 = 300;
/// 网络两次采样之间至少要间隔的毫秒数
const NET_MIN_GAP_MS: i64 = 1000;
/// 签名结果缓存上限
const SIGN_CACHE_MAX: usize = 512;
/// 阈值允许范围（KB/s）
const THRESHOLD_MIN: u64 = 16;
const THRESHOLD_MAX: u64 = 10_000_000;

/// 脚本宿主：这些父进程拉起来的子进程，属于脚本投递的常见形态
const SCRIPT_HOSTS: [&str; 16] = [
    "wscript.exe",
    "cscript.exe",
    "powershell.exe",
    "pwsh.exe",
    "cmd.exe",
    "mshta.exe",
    "rundll32.exe",
    "regsvr32.exe",
    "node.exe",
    "python.exe",
    "pythonw.exe",
    "wsl.exe",
    "wslhost.exe",
    "bitsadmin.exe",
    "curl.exe",
    "certutil.exe",
];

/// 系统关键进程名：即使路径读不到也一律拒绝结束
const CRITICAL_NAMES: [&str; 12] = [
    "system",
    "system idle process",
    "registry",
    "memory compression",
    "smss.exe",
    "csrss.exe",
    "wininit.exe",
    "services.exe",
    "lsass.exe",
    "winlogon.exe",
    "svchost.exe",
    "dwm.exe",
];

/// 单个进程的网络画像（前端直接展示，字段名 camelCase）
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProcessNet {
    pub pid: u32,
    pub name: String,
    pub path: String,
    pub conn_count: usize,
    pub remote_top: Vec<String>,
    /// sysinfo 原始占用：100 = 占满一个核心，多核可超过 100
    pub cpu: f32,
    pub mem_mb: f32,
    pub score: i32,
    pub suspicious: bool,
    /// 命中哪些加分项，逐条可复核
    pub reason: String,
}

/// 一次采样的整机网络与进程画像
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NetGuardSnapshot {
    pub at: i64,
    /// 单位是 KB/s（千字节每秒），界面上除以 1024 显示 MB/s
    pub down_kbps: f64,
    pub up_kbps: f64,
    pub processes: Vec<ProcessNet>,
    pub notes: Vec<String>,
}

/// 守护配置：阈值与开关
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NetGuardConfig {
    pub enabled: bool,
    /// 超过它连续 ALERT_STREAK 次才告警，单位 KB/s
    pub threshold_kbps: u64,
    /// 只盯某个进程（可选）
    pub watch_pid: Option<u32>,
}

impl Default for NetGuardConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            threshold_kbps: 1024,
            watch_pid: None,
        }
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn data_dir() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("LunathBox")
        .join("net_guard")
}

fn config_path() -> PathBuf {
    data_dir().join("config.json")
}

fn load_config() -> NetGuardConfig {
    match std::fs::read_to_string(config_path()) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(_) => NetGuardConfig::default(),
    }
}

/// 配置落盘（原子替换）。失败只影响下次启动的开关状态，不 panic。
fn save_config(cfg: &NetGuardConfig) {
    let dir = data_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    if let Ok(text) = serde_json::to_string_pretty(cfg) {
        let tmp = dir.join("config.json.tmp");
        if std::fs::write(&tmp, text).is_ok() {
            let _ = std::fs::rename(&tmp, config_path());
        }
    }
}

// ====================== 共享状态 ======================

static CFG: Mutex<Option<NetGuardConfig>> = Mutex::new(None);
/// 后台线程只启动一次的闩
static WATCH_STARTED: AtomicBool = AtomicBool::new(false);
/// 连续超阈值计数
static STREAK: AtomicU32 = AtomicU32::new(0);
/// 上次告警时间（毫秒）
static LAST_ALERT_MS: AtomicI64 = AtomicI64::new(0);
/// 上次进程刷新时间（CPU 差值窗口）
static LAST_SYS_MS: AtomicI64 = AtomicI64::new(0);
/// 上次网络刷新时间（速率差值窗口）
static LAST_NET_MS: AtomicI64 = AtomicI64::new(0);

/// 常驻 sysinfo 进程表：只刷新进程（CPU 与内存都要两次刷新的差值）
static SYS: Mutex<Option<System>> = Mutex::new(None);
/// 常驻网络计数器：保存上一次的累计字节数
static NET: Mutex<Option<NetInner>> = Mutex::new(None);
/// PE 证书表存在性缓存：路径 -> Some(true/false)，None 表示读不到
static SIGN_CACHE: Mutex<BTreeMap<String, Option<bool>>> = Mutex::new(BTreeMap::new());

struct NetInner {
    nets: Networks,
    rx: u64,
    tx: u64,
}

fn with_cfg<R>(f: impl FnOnce(&mut NetGuardConfig) -> R) -> R {
    let mut guard = CFG.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        *guard = Some(load_config());
    }
    let mut fallback = NetGuardConfig::default();
    let cfg = match guard.as_mut() {
        Some(c) => c,
        None => &mut fallback,
    };
    f(cfg)
}

// ====================== 端点枚举 ======================

/// 一个端点：pid + 协议 + 远端（UDP 与 TCP LISTEN 没有远端）
struct Endpoint {
    pid: u32,
    /// "TCP" / "UDP"
    proto: &'static str,
    /// TCP 非 LISTEN 端点的远端 "IP:端口"；端口为 0 或 UDP 时为 None
    remote: Option<String>,
    /// 是否计入连接数
    counts: bool,
}

/// 按 PID 聚合的端点统计
#[derive(Default)]
struct EpAgg {
    /// 计入的连接数
    conn: usize,
    tcp: usize,
    udp: usize,
    /// 远端 -> 出现次数（去重前）
    remotes: BTreeMap<String, usize>,
}

fn group_endpoints(list: &[Endpoint]) -> BTreeMap<u32, EpAgg> {
    let mut map: BTreeMap<u32, EpAgg> = BTreeMap::new();
    for ep in list {
        if !ep.counts {
            continue;
        }
        let agg = map.entry(ep.pid).or_default();
        agg.conn += 1;
        if ep.proto == "UDP" {
            agg.udp += 1;
        } else {
            agg.tcp += 1;
        }
        if let Some(r) = &ep.remote {
            *agg.remotes.entry(r.clone()).or_insert(0) += 1;
        }
    }
    map
}

#[cfg(windows)]
fn fmt_ipv4(addr: u32) -> String {
    format!(
        "{}.{}.{}.{}",
        addr & 0xff,
        (addr >> 8) & 0xff,
        (addr >> 16) & 0xff,
        (addr >> 24) & 0xff
    )
}

#[cfg(windows)]
fn fmt_port(p: u32) -> u16 {
    (((p & 0xff) << 8) | ((p >> 8) & 0xff)) as u16
}

#[cfg(windows)]
fn fmt_ipv6(b: &[u8; 16]) -> String {
    let mut parts: Vec<String> = Vec::with_capacity(8);
    for i in 0..8 {
        let v = ((b[i * 2] as u16) << 8) | b[i * 2 + 1] as u16;
        parts.push(format!("{v:x}"));
    }
    parts.join(":")
}

#[cfg(windows)]
fn is_loopback4(addr: u32) -> bool {
    addr & 0xff == 127
}

#[cfg(windows)]
fn is_loopback6(b: &[u8; 16]) -> bool {
    b.iter().take(15).all(|v| *v == 0) && b[15] == 1
}

/// 读一张 IP Helper 表（先问大小再取数据），失败返回空表，不 panic。
#[cfg(windows)]
unsafe fn read_raw(af: u32, tcp: bool) -> Vec<u8> {
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetExtendedTcpTable, GetExtendedUdpTable, TCP_TABLE_OWNER_PID_ALL, UDP_TABLE_OWNER_PID,
    };
    let mut size: u32 = 0;
    if tcp {
        GetExtendedTcpTable(
            std::ptr::null_mut(),
            &mut size,
            0,
            af,
            TCP_TABLE_OWNER_PID_ALL,
            0,
        );
    } else {
        GetExtendedUdpTable(
            std::ptr::null_mut(),
            &mut size,
            0,
            af,
            UDP_TABLE_OWNER_PID,
            0,
        );
    }
    if size == 0 {
        return Vec::new();
    }
    let mut buf: Vec<u8> = vec![0u8; size as usize];
    let rc = if tcp {
        GetExtendedTcpTable(
            buf.as_mut_ptr() as *mut _,
            &mut size,
            0,
            af,
            TCP_TABLE_OWNER_PID_ALL,
            0,
        )
    } else {
        GetExtendedUdpTable(
            buf.as_mut_ptr() as *mut _,
            &mut size,
            0,
            af,
            UDP_TABLE_OWNER_PID,
            0,
        )
    };
    if rc != 0 {
        return Vec::new();
    }
    buf.truncate(size as usize);
    buf
}

#[cfg(windows)]
unsafe fn parse_tcp4(buf: &[u8], out: &mut Vec<Endpoint>) {
    use windows_sys::Win32::NetworkManagement::IpHelper::MIB_TCPROW_OWNER_PID;
    if buf.len() < 4 {
        return;
    }
    let n = *(buf.as_ptr() as *const u32) as usize;
    let row = std::mem::size_of::<MIB_TCPROW_OWNER_PID>();
    if 4 + n * row > buf.len() {
        return;
    }
    let base = buf.as_ptr().add(4) as *const MIB_TCPROW_OWNER_PID;
    for i in 0..n {
        let r = &*base.add(i);
        // dwState == 2 是 LISTEN，只监听不传输，不计入连接数
        let counts = r.dwState != 2;
        let port = fmt_port(r.dwRemotePort);
        out.push(Endpoint {
            pid: r.dwOwningPid,
            proto: "TCP",
            remote: if counts && port != 0 {
                Some(format!("{}:{}", fmt_ipv4(r.dwRemoteAddr), port))
            } else {
                None
            },
            counts,
        });
    }
}

#[cfg(windows)]
unsafe fn parse_udp4(buf: &[u8], out: &mut Vec<Endpoint>) {
    use windows_sys::Win32::NetworkManagement::IpHelper::MIB_UDPROW_OWNER_PID;
    if buf.len() < 4 {
        return;
    }
    let n = *(buf.as_ptr() as *const u32) as usize;
    let row = std::mem::size_of::<MIB_UDPROW_OWNER_PID>();
    if 4 + n * row > buf.len() {
        return;
    }
    let base = buf.as_ptr().add(4) as *const MIB_UDPROW_OWNER_PID;
    for i in 0..n {
        let r = &*base.add(i);
        out.push(Endpoint {
            pid: r.dwOwningPid,
            proto: "UDP",
            remote: None,
            // 回环 UDP 是本机自己跟自己说话，不计入对外端点
            counts: !is_loopback4(r.dwLocalAddr),
        });
    }
}

#[cfg(windows)]
unsafe fn parse_tcp6(buf: &[u8], out: &mut Vec<Endpoint>) {
    use windows_sys::Win32::NetworkManagement::IpHelper::MIB_TCP6ROW_OWNER_PID;
    if buf.len() < 4 {
        return;
    }
    let n = *(buf.as_ptr() as *const u32) as usize;
    let row = std::mem::size_of::<MIB_TCP6ROW_OWNER_PID>();
    if 4 + n * row > buf.len() {
        return;
    }
    let base = buf.as_ptr().add(4) as *const MIB_TCP6ROW_OWNER_PID;
    for i in 0..n {
        let r = &*base.add(i);
        let counts = r.dwState != 2;
        let port = fmt_port(r.dwRemotePort);
        out.push(Endpoint {
            pid: r.dwOwningPid,
            proto: "TCP",
            remote: if counts && port != 0 {
                Some(format!("[{}]:{}", fmt_ipv6(&r.ucRemoteAddr), port))
            } else {
                None
            },
            counts,
        });
    }
}

#[cfg(windows)]
unsafe fn parse_udp6(buf: &[u8], out: &mut Vec<Endpoint>) {
    use windows_sys::Win32::NetworkManagement::IpHelper::MIB_UDP6ROW_OWNER_PID;
    if buf.len() < 4 {
        return;
    }
    let n = *(buf.as_ptr() as *const u32) as usize;
    let row = std::mem::size_of::<MIB_UDP6ROW_OWNER_PID>();
    if 4 + n * row > buf.len() {
        return;
    }
    let base = buf.as_ptr().add(4) as *const MIB_UDP6ROW_OWNER_PID;
    for i in 0..n {
        let r = &*base.add(i);
        out.push(Endpoint {
            pid: r.dwOwningPid,
            proto: "UDP",
            remote: None,
            counts: !is_loopback6(&r.ucLocalAddr),
        });
    }
}

/// 枚举 IPv4 / IPv6 的 TCP 与 UDP 端点。任一张表读失败只是少一部分数据。
#[cfg(windows)]
fn read_endpoints() -> Vec<Endpoint> {
    const AF_INET: u32 = 2;
    const AF_INET6: u32 = 23;
    let mut out: Vec<Endpoint> = Vec::new();
    unsafe {
        let t4 = read_raw(AF_INET, true);
        parse_tcp4(&t4, &mut out);
        let u4 = read_raw(AF_INET, false);
        parse_udp4(&u4, &mut out);
        let t6 = read_raw(AF_INET6, true);
        parse_tcp6(&t6, &mut out);
        let u6 = read_raw(AF_INET6, false);
        parse_udp6(&u6, &mut out);
    }
    out
}

#[cfg(not(windows))]
fn read_endpoints() -> Vec<Endpoint> {
    Vec::new()
}

/// 有可见顶层窗口的 PID 集合（工具窗、消息窗不算「有界面」）
#[cfg(windows)]
fn pids_with_visible_window() -> HashSet<u32> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowLongW, GetWindowThreadProcessId, IsWindowVisible, GWL_EXSTYLE,
        WS_EX_TOOLWINDOW,
    };

    unsafe extern "system" fn callback(hwnd: *mut std::ffi::c_void, lparam: isize) -> i32 {
        let out = &mut *(lparam as *mut Vec<u32>);
        if hwnd.is_null() || IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        if GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW != 0 {
            return 1;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid as *mut u32);
        if pid != 0 {
            out.push(pid);
        }
        1
    }

    let mut list: Vec<u32> = Vec::new();
    unsafe {
        EnumWindows(Some(callback), &mut list as *mut _ as isize);
    }
    list.into_iter().collect()
}

#[cfg(not(windows))]
fn pids_with_visible_window() -> HashSet<u32> {
    HashSet::new()
}

// ====================== sysinfo 采样 ======================

/// 刷新常驻进程表并按需等够 CPU 差值窗口。持锁期间只睡到补足最小间隔，不会长时间阻塞。
fn with_sys<R>(f: impl FnOnce(&System) -> R) -> R {
    let mut guard = SYS.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        let mut sys = System::new();
        // 打底：进程 CPU 占用是两次刷新之间的差值，第一次刷新单独用没有意义
        sys.refresh_processes_specifics(ProcessRefreshKind::everything());
        std::thread::sleep(Duration::from_millis(CPU_MIN_GAP_MS as u64));
        *guard = Some(sys);
    } else {
        let gap = now_ms() - LAST_SYS_MS.load(Ordering::SeqCst);
        if gap < CPU_MIN_GAP_MS {
            std::thread::sleep(Duration::from_millis((CPU_MIN_GAP_MS - gap) as u64));
        }
    }
    let mut fallback = System::new();
    let sys = match guard.as_mut() {
        Some(s) => s,
        None => &mut fallback,
    };
    sys.refresh_processes_specifics(ProcessRefreshKind::everything());
    LAST_SYS_MS.store(now_ms(), Ordering::SeqCst);
    f(sys)
}

fn sum_net(nets: &Networks) -> (u64, u64) {
    let mut rx = 0u64;
    let mut tx = 0u64;
    for n in nets.list().values() {
        rx = rx.saturating_add(n.received());
        tx = tx.saturating_add(n.transmitted());
    }
    (rx, tx)
}

/// 系统总上下行速率（KB/s）：两次刷新的累计字节差 / 真实间隔。
/// 返回 (下行, 上行, 口径说明)；说明非空时表示本次速率要额外解释。
fn net_rate() -> (f64, f64, String) {
    let need_init = NET.lock().unwrap_or_else(|e| e.into_inner()).is_none();
    if need_init {
        let mut nets = Networks::new_with_refreshed_list();
        nets.refresh();
        let (rx, tx) = sum_net(&nets);
        let mut guard = NET.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            *guard = Some(NetInner { nets, rx, tx });
            LAST_NET_MS.store(now_ms(), Ordering::SeqCst);
        }
    }
    // 不持锁补时，避免另一个调用者被挡在睡眠里
    loop {
        let gap = now_ms() - LAST_NET_MS.load(Ordering::SeqCst);
        if gap >= NET_MIN_GAP_MS {
            break;
        }
        std::thread::sleep(Duration::from_millis((NET_MIN_GAP_MS - gap) as u64));
    }
    let mut guard = NET.lock().unwrap_or_else(|e| e.into_inner());
    let inner = match guard.as_mut() {
        Some(i) => i,
        None => return (0.0, 0.0, "网络采样状态不可用，本次速率按 0 计".to_string()),
    };
    let now = now_ms();
    inner.nets.refresh();
    let (rx, tx) = sum_net(&inner.nets);
    let last = LAST_NET_MS.swap(now, Ordering::SeqCst);
    let secs = ((now - last).max(0) as f64) / 1000.0;
    let d_rx = rx.saturating_sub(inner.rx);
    let d_tx = tx.saturating_sub(inner.tx);
    inner.rx = rx;
    inner.tx = tx;
    if secs < 0.2 {
        return (
            0.0,
            0.0,
            "两次网络采样间隔过短，本次速率按 0 计".to_string(),
        );
    }
    let down = d_rx as f64 / secs / 1024.0;
    let up = d_tx as f64 / secs / 1024.0;
    let note = if secs > 30.0 {
        format!("距上次网络采样 {secs:.0} 秒，本次速率为该区间的平均值")
    } else {
        String::new()
    };
    (down, up, note)
}

// ====================== 路径与签名检查 ======================

fn temp_dirs() -> Vec<String> {
    let mut v: Vec<String> = Vec::new();
    for key in ["TEMP", "TMP"] {
        if let Ok(s) = std::env::var(key) {
            let s = s.trim().to_ascii_lowercase();
            if !s.is_empty() {
                v.push(s);
            }
        }
    }
    if let Ok(root) = std::env::var("SystemRoot") {
        v.push(format!("{}\\temp", root.trim().to_ascii_lowercase()));
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        v.push(format!("{}\\temp", local.trim().to_ascii_lowercase()));
    }
    v.sort();
    v.dedup();
    v
}

/// 是否位于临时目录：先看路径里有没有 \Temp\ / \Tmp\ 段，再比对环境变量给出的根目录
fn in_temp_dir(path_lower: &str, dirs: &[String]) -> bool {
    if path_lower.contains("\\temp\\") || path_lower.contains("\\tmp\\") {
        return true;
    }
    dirs.iter()
        .any(|d| !d.is_empty() && path_lower.starts_with(d.as_str()))
}

fn system_root_lower() -> String {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
    let mut s = root.trim().to_ascii_lowercase();
    if !s.ends_with('\\') {
        s.push('\\');
    }
    s
}

fn rd_u16(b: &[u8], off: usize) -> Option<u16> {
    let s = b.get(off..off + 2)?;
    Some(u16::from_le_bytes([s[0], s[1]]))
}

fn rd_u32(b: &[u8], off: usize) -> Option<u32> {
    let s = b.get(off..off + 4)?;
    Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

/// 读 PE 头判断是否有 Authenticode 证书表（IMAGE_DIRECTORY_ENTRY_SECURITY 的 Size > 0）。
/// 只读文件前 4KB，不解析证书内容；读不到（权限/非 PE）返回 None。
fn pe_has_cert_table(path: &str) -> Option<bool> {
    use std::io::Read;
    let mut f = std::fs::File::open(path).ok()?;
    let mut buf = vec![0u8; 4096];
    let n = f.read(&mut buf).ok()?;
    let b = &buf[..n];
    if b.len() < 64 || b.get(0..2)? != [0x4d, 0x55] {
        return None;
    }
    let lfanew = rd_u32(b, 0x3c)? as usize;
    if b.get(lfanew..lfanew + 4)? != [0x50, 0x45, 0x00, 0x00] {
        return None;
    }
    let opt = lfanew + 24;
    let magic = rd_u16(b, opt)?;
    // PE32 与 PE32+ 的 DataDirectory 位置不同
    let (dirs_off, dirs_count_off) = match magic {
        0x10b => (opt + 96, opt + 92),
        0x20b => (opt + 112, opt + 108),
        _ => return None,
    };
    let count = rd_u32(b, dirs_count_off)?;
    if count < 5 {
        return Some(false);
    }
    // 目录项 4 是证书表：VirtualAddress(4) + Size(4)
    let size = rd_u32(b, dirs_off + 4 * 8 + 4)?;
    Some(size > 0)
}

fn cert_table_cached(path: &str) -> Option<bool> {
    if path.trim().is_empty() {
        return None;
    }
    let key = path.to_ascii_lowercase();
    {
        let guard = SIGN_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(v) = guard.get(&key) {
            return *v;
        }
    }
    let v = pe_has_cert_table(path);
    let mut guard = SIGN_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if guard.len() >= SIGN_CACHE_MAX {
        guard.clear();
    }
    guard.insert(key, v);
    v
}

// ====================== 评分 ======================

/// 常见端口：命中这些端口的对外连接不算「非典型出口」
fn is_common_port(port: u16) -> bool {
    matches!(
        port,
        80 | 443 | 8080 | 8443 | 53 | 123 | 3074 | 3478 | 3480 | 4433 | 5223 | 5228 | 19302 | 27015
    ) || (27000..=27100).contains(&port)
}

/// 从 "IP:端口" 或 "[IPv6]:端口" 里取端口；取不到按 0 处理
fn port_of(remote: &str) -> u16 {
    remote
        .rsplit(':')
        .next()
        .and_then(|p| p.parse::<u16>().ok())
        .unwrap_or(0)
}

/// 父进程是否是脚本宿主
fn is_script_host(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    SCRIPT_HOSTS.contains(&n.as_str())
}

fn is_critical_name(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    CRITICAL_NAMES.contains(&n.as_str())
}

/// 评分上下文：一次快照/一次处置共用，避免重复枚举窗口与环境变量
struct JudgeCtx {
    temp_dirs: Vec<String>,
    system_root: String,
    visible_pids: HashSet<u32>,
    self_pid: u32,
    self_exe: String,
}

fn build_ctx() -> JudgeCtx {
    JudgeCtx {
        temp_dirs: temp_dirs(),
        system_root: system_root_lower(),
        visible_pids: pids_with_visible_window(),
        self_pid: std::process::id(),
        self_exe: std::env::current_exe()
            .map(|p| p.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default(),
    }
}

/// 打分并生成中文理由。返回 (分数, 是否可疑, 理由)。
#[allow(clippy::too_many_arguments)]
fn judge(
    ctx: &JudgeCtx,
    pid: u32,
    name: &str,
    path: &str,
    conn_count: usize,
    remotes: &[String],
    cpu: f32,
    parent: &str,
) -> (i32, bool, String) {
    let path_lower = path.to_ascii_lowercase();
    if pid == ctx.self_pid || (!path_lower.is_empty() && path_lower == ctx.self_exe) {
        return (0, false, "本程序自身进程，不参与评分".to_string());
    }

    let mut score: i32 = 0;
    let mut items: Vec<String> = Vec::new();

    // 1) 连接规模
    if conn_count >= 40 {
        score += 25;
        items.push(format!("连接数 {conn_count} 条（≥40，+25）"));
    } else if conn_count >= 15 {
        score += 12;
        items.push(format!("连接数 {conn_count} 条（≥15，+12）"));
    }
    // 2) 没有可见窗口却在联网
    if conn_count >= 3 && !ctx.visible_pids.contains(&pid) {
        score += 15;
        items.push(format!(
            "有 {conn_count} 条对外连接但没有任何可见窗口（+15）"
        ));
    }
    // 3) 临时目录
    if !path_lower.is_empty() && in_temp_dir(&path_lower, &ctx.temp_dirs) {
        score += 25;
        items.push(format!("可执行文件位于临时目录：{path}（+25）"));
    }
    // 4) 脚本宿主拉起
    if !parent.is_empty() && is_script_host(parent) {
        score += 20;
        items.push(format!("由脚本宿主 {parent} 拉起（+20）"));
    }
    // 5) CPU 与网络同时高
    if cpu >= 25.0 && conn_count >= 5 {
        score += 15;
        items.push(format!(
            "CPU {cpu:.0}% 且连接 {conn_count} 条，CPU 与网络同时高（+15）"
        ));
    } else if cpu >= 50.0 && conn_count >= 1 {
        score += 8;
        items.push(format!("CPU {cpu:.0}%（+8）"));
    }
    // 6) 签名
    match cert_table_cached(path) {
        Some(true) => {}
        Some(false) => {
            score += 15;
            items.push("可执行文件不含 Authenticode 证书表，无法确认签名（+15）".to_string());
        }
        None => {
            if !path_lower.is_empty() {
                items.push("可执行文件读不到，跳过签名检查".to_string());
            }
        }
    }
    // 7) 远端端口是否非典型
    if conn_count >= 5 && !remotes.is_empty() {
        let odd = remotes
            .iter()
            .filter(|r| !is_common_port(port_of(r)))
            .count();
        if odd * 2 > remotes.len() {
            score += 10;
            items.push(format!(
                "{} 个远端里 {odd} 个不是常见端口（+10）",
                remotes.len()
            ));
        }
    }
    // 8) 系统目录：排查目标是第三方程序，系统关键进程不进入嫌疑名单
    // 原先只降 20 分，但「连接多 + 无窗口 + CPU 高 + 非常规端口」四项叠加能到 65 分，
    // 减 20 后仍余量很小，误报风险在边缘。这里改为直接归零，并在理由里说明。
    if !path_lower.is_empty() && path_lower.starts_with(&ctx.system_root) {
        return (
            0,
            false,
            format!(
                "位于系统关键目录（{path}），系统自带进程不参与嫌疑评分（已忽略 {} 项加分）",
                items.len()
            ),
        );
    }
    let _ = name;

    let suspicious = score >= SCORE_SUSPICIOUS;
    let mut reason = if items.is_empty() {
        "未命中任何加分项".to_string()
    } else {
        items.join("；")
    };
    reason.push_str(&format!(
        "；合计 {score} 分{}",
        if suspicious {
            format!("（≥{SCORE_SUSPICIOUS}，判为疑似偷跑带宽）")
        } else {
            format!("（未达 {SCORE_SUSPICIOUS} 分阈值）")
        }
    ));
    (score, suspicious, reason)
}

// ====================== 快照 ======================

/// 采一帧快照：端点聚合 + 进程指标 + 系统速率。
fn collect() -> NetGuardSnapshot {
    let mut notes: Vec<String> = Vec::new();
    let ctx = build_ctx();
    let endpoints = read_endpoints();
    if cfg!(windows) {
        if endpoints.is_empty() {
            notes.push(
                "没有读到任何 TCP/UDP 端点：要么确实没有对外连接，要么被安全软件拦了 IP Helper 表"
                    .to_string(),
            );
        }
    } else {
        notes.push("非 Windows 平台：只能给系统总速率，进程连接归属不可用".to_string());
    }

    let (down, up, rate_note) = net_rate();
    if !rate_note.is_empty() {
        notes.push(rate_note);
    }

    let groups = group_endpoints(&endpoints);
    let tcp_total: usize = groups.values().map(|a| a.tcp).sum();
    let udp_total: usize = groups.values().map(|a| a.udp).sum();

    let mut rows: Vec<ProcessNet> = with_sys(|sys| {
        let mut out: Vec<ProcessNet> = Vec::with_capacity(groups.len());
        for (pid, agg) in &groups {
            let proc = sys.process(Pid::from_u32(*pid));
            let name = proc.map(|p| p.name().to_string()).unwrap_or_else(|| {
                if *pid == 0 {
                    "System Idle".to_string()
                } else {
                    "未知进程".to_string()
                }
            });
            let path = proc
                .and_then(|p| p.exe())
                .map(|e| e.to_string_lossy().to_string())
                .unwrap_or_default();
            let cpu = proc.map(|p| p.cpu_usage()).unwrap_or(0.0);
            let mem_mb = proc
                .map(|p| p.memory() as f32 / 1024.0 / 1024.0)
                .unwrap_or(0.0);
            let parent = proc
                .and_then(|p| p.parent())
                .and_then(|pp| sys.process(pp))
                .map(|pp| pp.name().to_string())
                .unwrap_or_default();

            let mut sorted: Vec<(&String, &usize)> = agg.remotes.iter().collect();
            sorted.sort_by(|a, b| b.1.cmp(a.1).then_with(|| a.0.cmp(b.0)));
            let remote_top: Vec<String> = sorted
                .iter()
                .take(TOP_REMOTE)
                .map(|(k, _)| (*k).clone())
                .collect();

            let (score, suspicious, reason) = judge(
                &ctx,
                *pid,
                &name,
                &path,
                agg.conn,
                &remote_top,
                cpu,
                &parent,
            );
            out.push(ProcessNet {
                pid: *pid,
                name,
                path,
                conn_count: agg.conn,
                remote_top,
                cpu,
                mem_mb,
                score,
                suspicious,
                reason,
            });
        }
        out
    });

    let total_rows = rows.len();
    rows.sort_by(|a, b| {
        b.suspicious
            .cmp(&a.suspicious)
            .then_with(|| b.score.cmp(&a.score))
            .then_with(|| b.conn_count.cmp(&a.conn_count))
            .then_with(|| {
                a.name
                    .to_ascii_lowercase()
                    .cmp(&b.name.to_ascii_lowercase())
            })
    });
    rows.truncate(TOP_PROC);

    if total_rows > TOP_PROC {
        notes.push(format!(
            "共 {total_rows} 个进程有对外端点，按可疑度排序只返回前 {TOP_PROC} 个"
        ));
    }
    let suspicious_count = rows.iter().filter(|r| r.suspicious).count();
    notes.push(format!(
        "本次计入 {tcp_total} 个 TCP 端点、{udp_total} 个 UDP 端点，覆盖 {} 个进程，其中 {suspicious_count} 个评分 ≥ {SCORE_SUSPICIOUS}",
        total_rows
    ));
    notes.push(
        "连接数 = TCP 非 LISTEN 端点 + 非回环 UDP 端点；remoteTop 只列 TCP 远端（UDP 表无远端地址）；cpu 为 sysinfo 原始占用，100 = 占满一个核心"
            .to_string(),
    );
    notes.push(format!(
        "评分规则写在 net_guard.rs 文档注释里：连接多 / 无窗口却联网 / 临时目录 / 脚本宿主拉起 / CPU 与网络同时高 / 无签名 / 远端非常见端口 加分，系统关键目录 -20；合计 ≥ {SCORE_SUSPICIOUS} 判为疑似"
    ));

    NetGuardSnapshot {
        at: now_ms(),
        down_kbps: down,
        up_kbps: up,
        processes: rows,
        notes,
    }
}

// ====================== 结束进程 ======================

#[cfg(windows)]
fn terminate_by_handle(pid: u32) -> Result<(), String> {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError};
    use windows_sys::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
    unsafe {
        let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if handle.is_null() {
            let err = GetLastError();
            // 降级：OpenProcess 拿不到句柄时试 sysinfo（同权限下多数会一起失败，失败要如实报错）
            let mut sys = System::new();
            sys.refresh_processes_specifics(ProcessRefreshKind::everything());
            let killed = sys
                .process(Pid::from_u32(pid))
                .map(|p| p.kill())
                .unwrap_or(false);
            if killed {
                return Ok(());
            }
            return Err(format!(
                "OpenProcess 被拒绝（Windows 错误码 {err}），可能权限不足或进程已退出"
            ));
        }
        let ok = TerminateProcess(handle, 1);
        let err = GetLastError();
        CloseHandle(handle);
        if ok == 0 {
            return Err(format!("TerminateProcess 失败（Windows 错误码 {err}）"));
        }
        Ok(())
    }
}

#[cfg(not(windows))]
fn terminate_by_handle(_pid: u32) -> Result<(), String> {
    Err("结束进程仅支持 Windows".to_string())
}

fn process_alive(pid: u32) -> bool {
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessRefreshKind::everything());
    sys.process(Pid::from_u32(pid)).is_some()
}

/// 结束前先把理由算出来：返回 (进程名, 路径, 评分理由)
fn describe(pid: u32) -> Option<(String, String, String)> {
    let ctx = build_ctx();
    let endpoints = read_endpoints();
    let groups = group_endpoints(&endpoints);
    let agg = groups.get(&pid);
    let conn = agg.map(|a| a.conn).unwrap_or(0);
    let remote_top: Vec<String> = agg
        .map(|a| {
            let mut sorted: Vec<(&String, &usize)> = a.remotes.iter().collect();
            sorted.sort_by(|x, y| y.1.cmp(x.1).then_with(|| x.0.cmp(y.0)));
            sorted
                .iter()
                .take(TOP_REMOTE)
                .map(|(k, _)| (*k).clone())
                .collect()
        })
        .unwrap_or_default();
    with_sys(|sys| {
        let proc = sys.process(Pid::from_u32(pid))?;
        let name = proc.name().to_string();
        let path = proc
            .exe()
            .map(|e| e.to_string_lossy().to_string())
            .unwrap_or_default();
        let cpu = proc.cpu_usage();
        let parent = proc
            .parent()
            .and_then(|pp| sys.process(pp))
            .map(|pp| pp.name().to_string())
            .unwrap_or_default();
        let (_, _, reason) = judge(&ctx, pid, &name, &path, conn, &remote_top, cpu, &parent);
        Some((name, path, reason))
    })
}

fn terminate_blocking(pid: u32) -> Result<String, String> {
    if pid <= 4 {
        return Err(format!("拒绝结束内核/系统空闲进程（PID {pid}）"));
    }
    if pid == std::process::id() {
        return Err("拒绝结束本程序自身进程".to_string());
    }

    let Some((name, path, reason)) = describe(pid) else {
        return Err(format!("找不到 PID {pid}，它可能已经退出"));
    };
    let path_lower = path.to_ascii_lowercase();
    let self_exe = std::env::current_exe()
        .map(|p| p.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if (!path_lower.is_empty() && path_lower == self_exe) || is_critical_name(&name) {
        return Err(format!("拒绝结束系统关键进程 {name}（PID {pid}）"));
    }
    let root = system_root_lower();
    if !path_lower.is_empty() && path_lower.starts_with(&root) {
        return Err(format!(
            "拒绝结束系统关键目录下的进程：{name}（PID {pid}，路径 {path}）；Windows\\System32、SysWOW64、WinSxS 等系统目录一律不动"
        ));
    }

    terminate_by_handle(pid).map_err(|e| format!("结束 {name}（PID {pid}）失败：{e}"))?;
    std::thread::sleep(Duration::from_millis(200));
    let tail = if process_alive(pid) {
        "已发出结束请求，但进程仍在（可能被保护或有守护进程拉起），请刷新确认".to_string()
    } else {
        "进程已结束".to_string()
    };
    Ok(format!(
        "{tail}：{name}（PID {pid}）；路径 {}；结束前评分依据：{reason}",
        if path.is_empty() {
            "读不到".to_string()
        } else {
            path
        }
    ))
}

// ====================== 后台线程 ======================

/// 只启动一次：关闭开关后线程仍会跑，但只是空转不采样（避免反复停启造成重复告警）。
fn start_watch_if_needed(app: &AppHandle) {
    if WATCH_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(WATCH_SEC));
        let (enabled, threshold) = with_cfg(|c| (c.enabled, c.threshold_kbps));
        if !enabled {
            continue;
        }
        let snap = collect();
        let total = snap.down_kbps + snap.up_kbps;
        if total > threshold as f64 {
            let streak = STREAK.fetch_add(1, Ordering::SeqCst) + 1;
            if streak >= ALERT_STREAK {
                maybe_alert(&app, &snap, total, threshold, streak);
            }
        } else {
            STREAK.store(0, Ordering::SeqCst);
        }
    });
}

/// 发 net-guard-alert：字段见文件头文档注释。冷却期内直接跳过，连击清零。
fn maybe_alert(app: &AppHandle, snap: &NetGuardSnapshot, total: f64, threshold: u64, streak: u32) {
    use tauri::Emitter;
    let now = now_ms();
    if now - LAST_ALERT_MS.load(Ordering::SeqCst) < ALERT_COOLDOWN_MS {
        return;
    }
    LAST_ALERT_MS.store(now, Ordering::SeqCst);
    STREAK.store(0, Ordering::SeqCst);

    let mut picks: Vec<&ProcessNet> = snap
        .processes
        .iter()
        .filter(|p| p.suspicious)
        .take(8)
        .collect();
    let has_suspicious = !picks.is_empty();
    if !has_suspicious {
        picks = snap.processes.iter().take(5).collect();
    }
    let processes: Vec<serde_json::Value> = picks
        .iter()
        .filter_map(|p| serde_json::to_value(p).ok())
        .collect();
    let named: Vec<String> = picks
        .iter()
        .take(3)
        .map(|p| format!("{}（PID {}，{} 分）", p.name, p.pid, p.score))
        .collect();
    let mut reason = if has_suspicious {
        format!(
            "系统上下行合计 {total:.0} KB/s，连续 {streak} 次超过阈值 {threshold} KB/s；当时最可疑的进程：{}",
            named.join("、")
        )
    } else {
        format!(
            "系统上下行合计 {total:.0} KB/s，连续 {streak} 次超过阈值 {threshold} KB/s；本轮没有评分 ≥ {SCORE_SUSPICIOUS} 的进程，可能是系统更新/云盘/浏览器等正常流量，请人工确认"
        )
    };
    let watch_pid = with_cfg(|c| c.watch_pid);
    if let Some(wp) = watch_pid {
        let hit = snap.processes.iter().find(|p| p.pid == wp);
        reason.push_str(&match hit {
            Some(p) => format!(
                "；你正在关注的 PID {wp}（{}）本次 {} 条连接、{} 分",
                p.name, p.conn_count, p.score
            ),
            None => format!("；你正在关注的 PID {wp} 本次没有对外端点"),
        });
    }

    log::warn!("[net_guard] 出口告警：{reason}");
    let _ = app.emit(
        "net-guard-alert",
        serde_json::json!({
            "at": now,
            "downKbps": snap.down_kbps,
            "upKbps": snap.up_kbps,
            "thresholdKbps": threshold,
            "streak": streak,
            "processes": processes,
            "reason": reason,
            "notes": snap.notes,
        }),
    );
}

// ====================== 命令 ======================

/// 采一帧快照：进程连接归属、CPU/内存、系统上下行速率与逐条中文理由。
/// 会顺带确保后台守护线程已就绪（配置里 enabled 为真时才有实际采样）。
#[tauri::command]
pub async fn net_guard_snapshot(app: AppHandle) -> Result<NetGuardSnapshot, String> {
    start_watch_if_needed(&app);
    tauri::async_runtime::spawn_blocking(collect)
        .await
        .map_err(|e| format!("采样线程失败：{e}"))
}

/// 读取当前配置；顺带确保后台守护线程已就绪。
#[tauri::command]
pub async fn net_guard_config(app: AppHandle) -> Result<NetGuardConfig, String> {
    start_watch_if_needed(&app);
    Ok(with_cfg(|c| c.clone()))
}

/// 写入配置并返回落盘后的结果。
/// - enabled：开关；threshold_kbps：告警阈值（KB/s，夹到 16..=10_000_000）；watch_pid：界面上盯着的 PID（传 0 表示清空，不传则保持不变）。
/// - 打开开关后后台线程每 5 秒采样，连续 3 次超阈值发 net-guard-alert。
#[tauri::command]
pub async fn net_guard_watch(
    app: AppHandle,
    enabled: Option<bool>,
    threshold_kbps: Option<u64>,
    watch_pid: Option<u32>,
) -> Result<NetGuardConfig, String> {
    let cfg = with_cfg(|c| {
        if let Some(e) = enabled {
            c.enabled = e;
        }
        if let Some(t) = threshold_kbps {
            c.threshold_kbps = t.clamp(THRESHOLD_MIN, THRESHOLD_MAX);
        }
        if let Some(p) = watch_pid {
            c.watch_pid = if p == 0 { None } else { Some(p) };
        }
        c.clone()
    });
    save_config(&cfg);
    start_watch_if_needed(&app);
    Ok(cfg)
}

/// 结束进程：必须 confirm=true（界面二次确认）。
/// confirm 为假只返回中文提示，不动手；为真也要先过自身进程、内核进程、关键进程名
/// 与系统关键目录（%SystemRoot%）四道拒绝，再走 OpenProcess + TerminateProcess。
#[tauri::command]
pub async fn net_guard_terminate(pid: u32, confirm: bool) -> Result<String, String> {
    if !confirm {
        return Ok(format!(
            "已取消：结束 PID {pid} 需要二次确认（confirm=true），本次没有执行任何操作"
        ));
    }
    tauri::async_runtime::spawn_blocking(move || terminate_blocking(pid))
        .await
        .map_err(|e| format!("结束进程线程失败：{e}"))?
}

/// 给远端指令用的单行摘要：只报当前评分最高的进程名与分数
/// 复用内部 collect（同步、不需要 AppHandle），只做一次采样取最高分，不动后台线程。
pub fn net_guard_remote_summary_line() -> Result<String, String> {
    let snap = collect();
    match snap.processes.iter().max_by_key(|p| p.score) {
        Some(p) => Ok(format!("当前评分最高：{}（{} 分）", p.name, p.score)),
        None => Ok("当前没有监测到对外连接".to_string()),
    }
}

// ====================== 评分规则自检 ======================

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx() -> JudgeCtx {
        JudgeCtx {
            temp_dirs: vec!["c:\\users\\test\\appdata\\local\\temp".to_string()],
            system_root: "c:\\windows".to_string(),
            visible_pids: HashSet::new(),
            self_pid: 4242,
            self_exe: "c:\\program files\\lunathbox\\lunathbox.exe".to_string(),
        }
    }

    /// 评分规则的两条底线：自身永远零分，系统进程必须降权。
    #[test]
    fn self_and_system_never_flagged() {
        let c0 = ctx();
        let (score, sus, _) = judge(
            &c0,
            4242,
            "lunathbox.exe",
            "d:\\any\\where.exe",
            900,
            &[],
            99.0,
            "",
        );
        assert_eq!(score, 0, "自身进程必须零分，实际 {score}");
        assert!(!sus, "自身进程不能被判可疑");

        let (score, sus, _) = judge(
            &c0,
            100,
            "svchost.exe",
            "c:\\windows\\system32\\svchost.exe",
            60,
            &[],
            5.0,
            "",
        );
        assert_eq!(score, 0, "系统进程必须归零，实际 {score}");
        assert!(!sus, "系统进程不能被判可疑");
    }

    /// 真正可疑的形态要能被抓出来，并给出可复核的理由。
    #[test]
    fn suspicious_shape_is_scored() {
        let c0 = ctx();
        let remotes = vec!["1.2.3.4:9001".to_string()];
        let (score, sus, why) = judge(
            &c0,
            1234,
            "upd.exe",
            "c:\\users\\test\\appdata\\local\\temp\\upd.exe",
            45,
            &remotes,
            40.0,
            "powershell.exe",
        );
        assert!(sus, "临时目录 + 大量连接 + 脚本宿主应判可疑，实际 {score}");
        assert!(why.contains("临时目录"), "理由要写明临时目录：{why}");
        assert!(why.contains("脚本宿主"), "理由要写明脚本宿主：{why}");
    }

    /// 普通后台程序不该被误判，理由为空时也要有一句说明。
    #[test]
    fn normal_process_not_flagged() {
        let c0 = ctx();
        let (score, sus, why) = judge(
            &c0,
            2000,
            "firefox.exe",
            "c:\\program files\\mozilla\\firefox.exe",
            2,
            &[],
            3.0,
            "explorer.exe",
        );
        assert!(!sus, "普通有窗口的程序不能被判可疑，实际 {score}");
        assert!(!why.is_empty(), "无论是否可疑都要有一句说明");
    }
}
