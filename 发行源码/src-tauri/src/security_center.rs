//! 安全中心：端口监听、启动项与 Hosts 防篡改、敏感文件基线。
//!
//! 只读系统数据。唯一的写操作是自己的基线文件，落在
//! %LOCALAPPDATA%/LunathBox/security/。本模块不做任何自动处置，
//! 发现变化只记录并报警，处置动作一概由用户在界面上确认后再执行。

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use winreg::enums::*;
use winreg::RegKey;

/// 后台巡检间隔
const WATCH_MS: u64 = 30_000;
/// 同类安全告警的冷却窗口
const ALERT_COOLDOWN_MS: i64 = 5 * 60 * 1000;
/// 敏感文件基线：单文件超过这个大小只记大小与时间，不算哈希
const HASH_MAX_BYTES: u64 = 8 * 1024 * 1024;
/// 敏感文件基线：最多记录多少个文件
const SENSITIVE_MAX_FILES: usize = 4000;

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
        .join("security")
}

fn baseline_path(name: &str) -> PathBuf {
    data_dir().join(format!("{name}.json"))
}

fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("建目录失败: {e}"))?;
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写基线失败: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("覆盖基线失败: {e}"))
}

fn read_json<T: for<'a> Deserialize<'a>>(path: &Path) -> Option<T> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

// ====================== 端口监听 ======================

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortRow {
    /// TCP 或 UDP
    pub proto: String,
    /// IPv4 或 IPv6
    pub family: String,
    pub local: String,
    pub remote: String,
    /// LISTEN / ESTABLISHED / UDP 等
    pub state: String,
    pub pid: u32,
    pub process: String,
    pub exe: String,
    /// 非回环地址上的监听端口，局域网或公网能连进来
    pub exposed: bool,
}

fn fmt_ipv4(addr: u32) -> String {
    format!(
        "{}.{}.{}.{}",
        addr & 0xff,
        (addr >> 8) & 0xff,
        (addr >> 16) & 0xff,
        (addr >> 24) & 0xff
    )
}

fn fmt_port(p: u32) -> u16 {
    (((p & 0xff) << 8) | ((p >> 8) & 0xff)) as u16
}

fn fmt_ipv6(b: &[u8; 16]) -> String {
    let mut parts: Vec<String> = Vec::with_capacity(8);
    for i in 0..8 {
        let v = ((b[i * 2] as u16) << 8) | b[i * 2 + 1] as u16;
        parts.push(format!("{v:x}"));
    }
    parts.join(":")
}

fn is_loopback4(addr: u32) -> bool {
    addr & 0xff == 127
}

fn is_loopback6(b: &[u8; 16]) -> bool {
    b.iter().take(15).all(|v| *v == 0) && b[15] == 1
}

fn tcp_state_name(s: u32) -> &'static str {
    match s {
        1 => "CLOSED",
        2 => "LISTEN",
        3 => "SYN_SENT",
        4 => "SYN_RECV",
        5 => "ESTABLISHED",
        6 => "FIN_WAIT1",
        7 => "FIN_WAIT2",
        8 => "CLOSE_WAIT",
        9 => "CLOSING",
        10 => "LAST_ACK",
        11 => "TIME_WAIT",
        12 => "DELETE_TCB",
        _ => "UNKNOWN",
    }
}

#[cfg(target_os = "windows")]
unsafe fn read_table(af: u32, tcp: bool) -> Vec<u8> {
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

#[cfg(target_os = "windows")]
unsafe fn parse_tcp4(buf: &[u8], out: &mut Vec<PortRow>) {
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
        let local_ip = r.dwLocalAddr;
        out.push(PortRow {
            proto: "TCP".into(),
            family: "IPv4".into(),
            local: format!("{}:{}", fmt_ipv4(local_ip), fmt_port(r.dwLocalPort)),
            remote: format!("{}:{}", fmt_ipv4(r.dwRemoteAddr), fmt_port(r.dwRemotePort)),
            state: tcp_state_name(r.dwState).into(),
            pid: r.dwOwningPid,
            process: String::new(),
            exe: String::new(),
            exposed: r.dwState == 2 && !is_loopback4(local_ip),
        });
    }
}

#[cfg(target_os = "windows")]
unsafe fn parse_udp4(buf: &[u8], out: &mut Vec<PortRow>) {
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
        let local_ip = r.dwLocalAddr;
        out.push(PortRow {
            proto: "UDP".into(),
            family: "IPv4".into(),
            local: format!("{}:{}", fmt_ipv4(local_ip), fmt_port(r.dwLocalPort)),
            remote: String::new(),
            state: "UDP".into(),
            pid: r.dwOwningPid,
            process: String::new(),
            exe: String::new(),
            exposed: !is_loopback4(local_ip),
        });
    }
}

#[cfg(target_os = "windows")]
unsafe fn parse_tcp6(buf: &[u8], out: &mut Vec<PortRow>) {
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
        out.push(PortRow {
            proto: "TCP".into(),
            family: "IPv6".into(),
            local: format!("[{}]:{}", fmt_ipv6(&r.ucLocalAddr), fmt_port(r.dwLocalPort)),
            remote: format!(
                "[{}]:{}",
                fmt_ipv6(&r.ucRemoteAddr),
                fmt_port(r.dwRemotePort)
            ),
            state: tcp_state_name(r.dwState).into(),
            pid: r.dwOwningPid,
            process: String::new(),
            exe: String::new(),
            exposed: r.dwState == 2 && !is_loopback6(&r.ucLocalAddr),
        });
    }
}

#[cfg(target_os = "windows")]
unsafe fn parse_udp6(buf: &[u8], out: &mut Vec<PortRow>) {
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
        out.push(PortRow {
            proto: "UDP".into(),
            family: "IPv6".into(),
            local: format!("[{}]:{}", fmt_ipv6(&r.ucLocalAddr), fmt_port(r.dwLocalPort)),
            remote: String::new(),
            state: "UDP".into(),
            pid: r.dwOwningPid,
            process: String::new(),
            exe: String::new(),
            exposed: !is_loopback6(&r.ucLocalAddr),
        });
    }
}

/// 列出所有 TCP 与 UDP 端点，并把每一行归属到进程。
#[tauri::command]
pub fn sec_scan_ports() -> Result<Vec<PortRow>, String> {
    #[cfg(target_os = "windows")]
    let mut rows: Vec<PortRow> = {
        const AF_INET: u32 = 2;
        const AF_INET6: u32 = 23;
        let mut out: Vec<PortRow> = Vec::new();
        unsafe {
            let t4 = read_table(AF_INET, true);
            parse_tcp4(&t4, &mut out);
            let u4 = read_table(AF_INET, false);
            parse_udp4(&u4, &mut out);
            let t6 = read_table(AF_INET6, true);
            parse_tcp6(&t6, &mut out);
            let u6 = read_table(AF_INET6, false);
            parse_udp6(&u6, &mut out);
        }
        out
    };
    #[cfg(not(target_os = "windows"))]
    let mut rows: Vec<PortRow> = Vec::new();

    // 进程名与路径：一次 sysinfo 快照就够，避免每行都开进程
    let mut sys = sysinfo::System::new();
    sys.refresh_processes_specifics(sysinfo::ProcessRefreshKind::everything());
    for row in rows.iter_mut() {
        if let Some(p) = sys.process(sysinfo::Pid::from_u32(row.pid)) {
            row.process = p.name().to_string();
            row.exe = p
                .exe()
                .map(|e| e.to_string_lossy().to_string())
                .unwrap_or_default();
        }
        if row.process.is_empty() {
            row.process = if row.pid == 0 {
                "System Idle".into()
            } else {
                "未知".into()
            };
        }
    }
    // 监听在前、对外可访问在前、端口升序
    rows.sort_by(|a, b| {
        let ka = (a.state != "LISTEN", !a.exposed, a.local.clone());
        let kb = (b.state != "LISTEN", !b.exposed, b.local.clone());
        ka.cmp(&kb)
    });
    Ok(rows)
}

// ====================== 启动项与 Hosts 防篡改 ======================

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub struct RunEntry {
    /// HKLM / HKCU
    pub hive: String,
    pub key: String,
    pub name: String,
    pub value: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TamperChange {
    /// added / removed / changed
    pub kind: String,
    /// run / hosts
    pub scope: String,
    pub target: String,
    pub before: String,
    pub after: String,
    pub suspicious: bool,
    pub reason: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TamperState {
    pub entries: Vec<RunEntry>,
    pub hosts_sha256: String,
    pub hosts_lines: usize,
    pub hosts_path: String,
    pub baseline_at: i64,
    pub has_baseline: bool,
    pub changes: Vec<TamperChange>,
}

const RUN_KEYS: [(&str, &str); 6] = [
    ("HKLM", "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run"),
    (
        "HKLM",
        "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce",
    ),
    (
        "HKLM",
        "SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run",
    ),
    (
        "HKLM",
        "SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\RunOnce",
    ),
    ("HKCU", "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run"),
    (
        "HKCU",
        "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce",
    ),
];

fn hosts_path() -> PathBuf {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    PathBuf::from(root)
        .join("System32")
        .join("drivers")
        .join("etc")
        .join("hosts")
}

fn read_hosts() -> (String, usize) {
    let path = hosts_path();
    let text = std::fs::read(&path).unwrap_or_default();
    let text = String::from_utf8_lossy(&text).to_string();
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    let hash = format!("{:x}", hasher.finalize());
    let lines = text
        .lines()
        .filter(|l| {
            let t = l.trim();
            !t.is_empty() && !t.starts_with('#')
        })
        .count();
    (hash, lines)
}

fn read_run_entries() -> Vec<RunEntry> {
    let mut out: Vec<RunEntry> = Vec::new();
    for (hive, path) in RUN_KEYS {
        let root = if hive == "HKLM" {
            RegKey::predef(HKEY_LOCAL_MACHINE)
        } else {
            RegKey::predef(HKEY_CURRENT_USER)
        };
        let Ok(key) = root.open_subkey_with_flags(path, KEY_READ) else {
            continue;
        };
        for item in key.enum_values() {
            let Ok((name, value)) = item else { continue };
            let text = match value.vtype {
                REG_SZ | REG_EXPAND_SZ => value.to_string(),
                _ => continue,
            };
            out.push(RunEntry {
                hive: hive.to_string(),
                key: path.to_string(),
                name,
                value: text,
            });
        }
    }
    out.sort();
    out
}

/// 启动项里的可疑特征：系统目录之外的可执行、脚本宿主、临时目录、编码命令。
fn judge_run_entry(entry: &RunEntry) -> (bool, String) {
    let v = entry.value.to_ascii_lowercase();
    let mut reasons: Vec<String> = Vec::new();
    let script_hosts = [
        "wscript",
        "cscript",
        "mshta",
        "regsvr32",
        "rundll32",
        "powershell",
        "cmd.exe",
        "curl",
        "bitsadmin",
    ];
    for h in script_hosts {
        if v.contains(h) {
            reasons.push(format!("借助脚本宿主或系统工具启动（{h}）"));
            break;
        }
    }
    for dir in [
        "\\appdata\\local\\temp",
        "\\windows\\temp",
        "\\downloads",
        "\\public\\",
        "\\programdata\\",
    ] {
        if v.contains(dir) {
            reasons.push("可执行文件位于用户可写的临时或公共目录".into());
            break;
        }
    }
    if v.contains("-enc") || v.contains("-encodedcommand") || v.contains("frombase64string") {
        reasons.push("命令行带编码载荷".into());
    }
    if v.contains("http://") || v.contains("https://") {
        reasons.push("启动项里直接出现网址".into());
    }
    let suspicious = !reasons.is_empty();
    (suspicious, reasons.join("；"))
}

/// 取当前启动项与 Hosts 状态，并与基线比对。
fn tamper_state() -> TamperState {
    let entries = read_run_entries();
    let (hosts_sha256, hosts_lines) = read_hosts();
    let path = baseline_path("autostart");
    let baseline: Option<Baseline> = read_json(&path);
    let mut changes: Vec<TamperChange> = Vec::new();
    let mut baseline_at = 0i64;
    let has_baseline = baseline.is_some();
    if let Some(b) = &baseline {
        baseline_at = b.at;
        let mut old: BTreeMap<String, String> = BTreeMap::new();
        for e in &b.entries {
            old.insert(format!("{}|{}|{}", e.hive, e.key, e.name), e.value.clone());
        }
        let mut now: BTreeMap<String, String> = BTreeMap::new();
        for e in &entries {
            now.insert(format!("{}|{}|{}", e.hive, e.key, e.name), e.value.clone());
        }
        for (k, v) in &now {
            match old.get(k) {
                None => {
                    let entry = entries
                        .iter()
                        .find(|e| format!("{}|{}|{}", e.hive, e.key, e.name) == *k);
                    let (suspicious, reason) =
                        entry.map(judge_run_entry).unwrap_or((false, String::new()));
                    changes.push(TamperChange {
                        kind: "added".into(),
                        scope: "run".into(),
                        target: k.clone(),
                        before: String::new(),
                        after: v.clone(),
                        suspicious,
                        reason,
                    });
                }
                Some(prev) if prev != v => {
                    let (suspicious, _) = entries
                        .iter()
                        .find(|e| format!("{}|{}|{}", e.hive, e.key, e.name) == *k)
                        .map(judge_run_entry)
                        .unwrap_or((true, String::new()));
                    changes.push(TamperChange {
                        kind: "changed".into(),
                        scope: "run".into(),
                        target: k.clone(),
                        before: prev.clone(),
                        after: v.clone(),
                        suspicious,
                        reason: "启动项内容被改写".into(),
                    });
                }
                _ => {}
            }
        }
        for (k, v) in &old {
            if !now.contains_key(k) {
                changes.push(TamperChange {
                    kind: "removed".into(),
                    scope: "run".into(),
                    target: k.clone(),
                    before: v.clone(),
                    after: String::new(),
                    suspicious: false,
                    reason: "启动项已被移除".into(),
                });
            }
        }
        if b.hosts_sha256 != hosts_sha256 {
            changes.push(TamperChange {
                kind: "changed".into(),
                scope: "hosts".into(),
                target: hosts_path().to_string_lossy().to_string(),
                before: format!(
                    "{} 行（{}）",
                    b.hosts_lines,
                    &b.hosts_sha256[..12.min(b.hosts_sha256.len())]
                ),
                after: format!(
                    "{} 行（{}）",
                    hosts_lines,
                    &hosts_sha256[..12.min(hosts_sha256.len())]
                ),
                suspicious: true,
                reason: "hosts 内容与基线不一致，可能被劫持或改写".into(),
            });
        }
    }
    TamperState {
        entries,
        hosts_sha256,
        hosts_lines,
        hosts_path: hosts_path().to_string_lossy().to_string(),
        baseline_at,
        has_baseline,
        changes,
    }
}

#[derive(Serialize, Deserialize)]
struct Baseline {
    at: i64,
    entries: Vec<RunEntry>,
    hosts_sha256: String,
    hosts_lines: usize,
}

/// 读取当前启动项、Hosts 与基线比对结果。
#[tauri::command]
pub fn sec_tamper_state() -> TamperState {
    tamper_state()
}

/// 把当前状态存成新基线并返回新状态。
#[tauri::command]
pub fn sec_tamper_baseline() -> Result<TamperState, String> {
    let entries = read_run_entries();
    let (hosts_sha256, hosts_lines) = read_hosts();
    let baseline = Baseline {
        at: now_ms(),
        entries,
        hosts_sha256,
        hosts_lines,
    };
    write_json(&baseline_path("autostart"), &baseline)?;
    Ok(tamper_state())
}

// ====================== 敏感文件基线 ======================

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SensitiveFile {
    pub path: String,
    pub size: u64,
    pub modified: i64,
    pub accessed: i64,
    /// 小于阈值的文件才有哈希，大文件为空串
    pub sha256: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SensitiveChange {
    pub kind: String,
    pub path: String,
    pub detail: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SensitiveState {
    pub files: Vec<SensitiveFile>,
    pub changes: Vec<SensitiveChange>,
    pub baseline_at: i64,
    pub has_baseline: bool,
    pub scanned: usize,
    pub truncated: bool,
}

/// 默认关注的敏感位置：密钥、凭据、钱包与浏览器凭据库。
fn sensitive_roots() -> Vec<PathBuf> {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let mut out: Vec<PathBuf> = vec![
        home.join(".ssh"),
        home.join(".gnupg"),
        home.join(".aws"),
        home.join(".kube"),
        home.join(".docker"),
        home.join(".config").join("gh"),
    ];
    if let Some(local) = dirs::data_local_dir() {
        for brand in [
            "Google\\Chrome\\User Data",
            "Microsoft\\Edge\\User Data",
            "BraveSoftware\\Brave-Browser\\User Data",
        ] {
            out.push(local.join(brand));
        }
    }
    if let Some(roaming) = dirs::config_dir() {
        for wallet in [
            "Exodus",
            "Electrum",
            "Ethereum",
            "Bitcoin",
            "Monero",
            "Ledger Live",
        ] {
            out.push(roaming.join(wallet));
        }
    }
    out
}

fn hash_file(path: &Path) -> String {
    let Ok(mut f) = std::fs::File::open(path) else {
        return String::new();
    };
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        match std::io::Read::read(&mut f, &mut buf) {
            Ok(0) => break,
            Ok(n) => hasher.update(&buf[..n]),
            Err(_) => return String::new(),
        }
    }
    format!("{:x}", hasher.finalize())
}

fn mtime_ms(t: std::io::Result<SystemTime>) -> i64 {
    t.ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 只看凭据类文件名，避免把整个浏览器目录都拉进来。
fn is_sensitive_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    const HITS: [&str; 22] = [
        "login data",
        "cookies",
        "web data",
        "key4.db",
        "key3.db",
        "logins.json",
        "signons.sqlite",
        "credential",
        "wallet",
        "keystore",
        "wallet.dat",
        "id_rsa",
        "id_ed25519",
        "id_ecdsa",
        "known_hosts",
        "credentials",
        "config.json",
        ".env",
        "token",
        "secret",
        "passwd",
        "shadow",
    ];
    HITS.iter().any(|h| lower.contains(h))
}

fn walk_sensitive(root: &Path, files: &mut Vec<SensitiveFile>, truncated: &mut bool) {
    let mut stack: Vec<(PathBuf, u32)> = vec![(root.to_path_buf(), 0)];
    while let Some((dir, depth)) = stack.pop() {
        if files.len() >= SENSITIVE_MAX_FILES {
            *truncated = true;
            return;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for e in entries.flatten() {
            let path = e.path();
            let Ok(meta) = e.metadata() else { continue };
            if meta.is_dir() {
                if depth < 4 {
                    stack.push((path, depth + 1));
                }
                continue;
            }
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            if !is_sensitive_name(&name) {
                continue;
            }
            files.push(SensitiveFile {
                path: path.to_string_lossy().to_string(),
                size: meta.len(),
                modified: mtime_ms(meta.modified()),
                accessed: mtime_ms(meta.accessed()),
                sha256: if meta.len() <= HASH_MAX_BYTES {
                    hash_file(&path)
                } else {
                    String::new()
                },
            });
            if files.len() >= SENSITIVE_MAX_FILES {
                *truncated = true;
                return;
            }
        }
    }
}

fn scan_sensitive() -> (Vec<SensitiveFile>, bool) {
    let mut files: Vec<SensitiveFile> = Vec::new();
    let mut truncated = false;
    for root in sensitive_roots() {
        if root.exists() {
            walk_sensitive(&root, &mut files, &mut truncated);
        }
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    (files, truncated)
}

fn sensitive_state() -> SensitiveState {
    let (files, truncated) = scan_sensitive();
    let path = baseline_path("sensitive");
    let baseline: Option<SensitiveBaseline> = read_json(&path);
    let mut changes: Vec<SensitiveChange> = Vec::new();
    let mut baseline_at = 0i64;
    let has_baseline = baseline.is_some();
    if let Some(b) = &baseline {
        baseline_at = b.at;
        let old: BTreeMap<&str, &SensitiveFile> =
            b.files.iter().map(|f| (f.path.as_str(), f)).collect();
        let now: BTreeMap<&str, &SensitiveFile> =
            files.iter().map(|f| (f.path.as_str(), f)).collect();
        for (p, f) in &now {
            match old.get(p) {
                None => changes.push(SensitiveChange {
                    kind: "added".into(),
                    path: (*p).to_string(),
                    detail: format!("新增 {} 字节", f.size),
                }),
                Some(prev) => {
                    if !f.sha256.is_empty() && !prev.sha256.is_empty() && f.sha256 != prev.sha256 {
                        changes.push(SensitiveChange {
                            kind: "changed".into(),
                            path: (*p).to_string(),
                            detail: "内容已变（哈希不一致）".into(),
                        });
                    } else if f.size != prev.size {
                        changes.push(SensitiveChange {
                            kind: "changed".into(),
                            path: (*p).to_string(),
                            detail: format!("大小由 {} 变为 {} 字节", prev.size, f.size),
                        });
                    } else if f.accessed > prev.accessed {
                        changes.push(SensitiveChange {
                            kind: "accessed".into(),
                            path: (*p).to_string(),
                            detail: "基线之后被读取过".into(),
                        });
                    }
                }
            }
        }
        for (p, f) in &old {
            if !now.contains_key(p) {
                changes.push(SensitiveChange {
                    kind: "removed".into(),
                    path: (*p).to_string(),
                    detail: format!("基线中的 {} 字节文件已不在", f.size),
                });
            }
        }
        changes.sort_by(|a, b| a.path.cmp(&b.path));
    }
    SensitiveState {
        scanned: files.len(),
        files,
        changes,
        baseline_at,
        has_baseline,
        truncated,
    }
}

#[derive(Serialize, Deserialize)]
struct SensitiveBaseline {
    at: i64,
    files: Vec<SensitiveFile>,
}

#[tauri::command]
pub fn sec_sensitive_state() -> SensitiveState {
    sensitive_state()
}

#[tauri::command]
pub fn sec_sensitive_baseline() -> Result<SensitiveState, String> {
    let (files, _) = scan_sensitive();
    let baseline = SensitiveBaseline {
        at: now_ms(),
        files,
    };
    write_json(&baseline_path("sensitive"), &baseline)?;
    Ok(sensitive_state())
}

// ====================== 后台巡检 ======================

static RUNNING: AtomicBool = AtomicBool::new(false);
static LAST_ALERT: Mutex<Option<i64>> = Mutex::new(None);

/// 启动后台巡检线程：只盯启动项与 Hosts 这类改动成本极低的项，
/// 变了就发一条安全告警事件，不自动回滚、不动任何系统设置。
pub fn spawn(app: tauri::AppHandle) {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        use tauri::Emitter;
        // 首轮先建基线（用户没建过就自动建一次，之后才谈得上变化）
        if read_json::<Baseline>(&baseline_path("autostart")).is_none() {
            let entries = read_run_entries();
            let (hosts_sha256, hosts_lines) = read_hosts();
            let _ = write_json(
                &baseline_path("autostart"),
                &Baseline {
                    at: now_ms(),
                    entries,
                    hosts_sha256,
                    hosts_lines,
                },
            );
        }
        loop {
            if !RUNNING.load(Ordering::SeqCst) {
                break;
            }
            std::thread::sleep(Duration::from_millis(WATCH_MS));
            let state = tamper_state();
            if state.changes.is_empty() {
                continue;
            }
            let now = now_ms();
            {
                let mut last = LAST_ALERT.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(prev) = *last {
                    if now - prev < ALERT_COOLDOWN_MS {
                        continue;
                    }
                }
                *last = Some(now);
            }
            let added = state.changes.iter().filter(|c| c.kind == "added").count();
            let removed = state.changes.iter().filter(|c| c.kind == "removed").count();
            let changed = state.changes.iter().filter(|c| c.kind == "changed").count();
            let evidence: Vec<String> = state
                .changes
                .iter()
                .take(4)
                .map(|c| {
                    format!(
                        "{} {} {}",
                        c.scope,
                        c.target,
                        if c.after.is_empty() {
                            "已删除"
                        } else {
                            "已变更"
                        }
                    )
                })
                .collect();
            let _ = app.emit(
                "security-alert",
                serde_json::json!({
                    "level": "warn",
                    "kind": "tamper",
                    "title": "启动项或 Hosts 被改动",
                    "detail": format!("新增 {added} 项、移除 {removed} 项、改写 {changed} 项，进安全中心核对"),
                    "evidence": evidence,
                    "t": now,
                }),
            );
        }
    });
}

pub fn stop() {
    RUNNING.store(false, Ordering::SeqCst);
}
