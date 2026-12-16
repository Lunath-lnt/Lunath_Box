//! 证据链报告：需求 19 —— 把体检、监控、安全三类现场数据汇总成一份带时间线与分节哈希的报告，
//! 可导出文本留档。
//!
//! 口径：
//! - 体检类取自 syscheck 的分项结论（开机耗时、内存频率、显卡链路、GPU 调度、MPO、USB 省电、
//!   电池、DNS、刷新率），逐项并行调用；拿不到的那一项只记进 notes，不影响整份报告。
//! - 监控类取自 monitor_center 的告警历史与最近一次采样摘要（采样点、系统概况）。
//! - 安全类取自 security_center 的端口对外监听（非回环的 TCP LISTEN 与 UDP 端点）、启动项与
//!   Hosts 防篡改差异，以及 monitor_center 的新进程判定里 verdict = suspect 的可疑进程。
//! - 每类做成一节 EvidenceSection：节内容就是 section.summary（多行正文），hash = SHA-256(summary)，
//!   因此 JSON 里的正文与哈希一一对应，留档后可直接复核。
//! - 时间线 EvidenceEvent 按时间升序排列，kind 取 check / monitor / security / process 四类之一。
//!
//! 安全边界：
//! - 全过程只读系统数据：不结束进程、不改系统设置、不删除任何原始证据（包括往期报告文件）。
//! - 唯一的写操作是自己的报告目录 %LOCALAPPDATA%\LunathBox\evidence\（<id>.json、<id>.txt、index.json）。
//! - 进入报告的所有文本先过一遍脱敏：命中 password / token / secret / api_key / private_key /
//!   credential / authorization 等凭据特征的部分只保留特征之前的内容，余下写明已隐去；
//!   报告里不出现任何口令、密钥与凭据内容。

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EvidenceEvent {
    pub t: i64,
    /// check | monitor | security | process
    pub kind: String,
    pub title: String,
    pub detail: String,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EvidenceSection {
    pub name: String,
    pub summary: String,
    pub hash: String,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EvidenceReport {
    pub id: String,
    pub built_at: i64,
    pub timeline: Vec<EvidenceEvent>,
    pub sections: Vec<EvidenceSection>,
    pub notes: Vec<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EvidenceMeta {
    pub id: String,
    pub built_at: i64,
    pub events: usize,
    pub sections: usize,
    pub path: String,
}

// ====================== 常量 ======================

/// index.json 最多保留的条数（只裁剪索引，往期报告文件一律不删）
const INDEX_MAX: usize = 200;
/// evidence_list 不传 limit 时返回的条数
const LIST_DEFAULT: usize = 50;
/// 单节正文最多写入的行数
const SECTION_LINES_MAX: usize = 80;
/// 单行最长字符数
const LINE_MAX: usize = 300;
/// 时间线最多保留的事件数（超出丢弃最早的，并在 notes 里说明）
const EVENTS_MAX: usize = 500;
/// 对外监听端口最多逐条列出的数量
const EXPOSED_MAX: usize = 20;
/// 最多纳入报告的监控告警条数
const ALERT_MAX: usize = 50;
/// 最多纳入报告的新进程条数
const PROC_MAX: usize = 50;

/// 体检类一次要跑的九项
type CheckJob = (
    &'static str,
    fn() -> Result<crate::syscheck::Verdict, String>,
);

// ====================== 小工具 ======================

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
        .join("evidence")
}

fn index_path() -> PathBuf {
    data_dir().join("index.json")
}

fn report_json_path(id: &str) -> PathBuf {
    data_dir().join(format!("{id}.json"))
}

fn report_txt_path(id: &str) -> PathBuf {
    data_dir().join(format!("{id}.txt"))
}

fn sha256_hex(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    format!("{:x}", hasher.finalize())
}

fn clip(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut out: String = text.chars().take(max).collect();
    out.push('…');
    out
}

/// 凭据脱敏：命中特征词就只保留特征之前的内容。
/// 用 to_ascii_lowercase 做匹配，保证下标与原串字节对齐（不会切坏多字节字符）。
fn redact(input: &str) -> String {
    const MARKERS: [&str; 12] = [
        "password",
        "passwd",
        "pwd=",
        "token",
        "secret",
        "api_key",
        "apikey",
        "access_key",
        "private_key",
        "credential",
        "authorization",
        "-----begin",
    ];
    let low = input.to_ascii_lowercase();
    let mut cut: Option<usize> = None;
    for m in MARKERS {
        if let Some(p) = low.find(m) {
            cut = Some(match cut {
                Some(c) => c.min(p),
                None => p,
            });
        }
    }
    match cut {
        Some(p) => {
            let head: String = input[..p].chars().take(120).collect();
            format!("{head}【此处含凭据类字段，已隐去】")
        }
        None => input.to_string(),
    }
}

fn fmt_time(ms: i64) -> String {
    use chrono::{Local, TimeZone};
    match Local.timestamp_millis_opt(ms).single() {
        Some(dt) => dt.format("%Y-%m-%d %H:%M:%S").to_string(),
        None => ms.to_string(),
    }
}

fn num(v: Option<f64>, unit: &str) -> String {
    match v {
        Some(x) if x.is_finite() => format!("{x:.1}{unit}"),
        _ => "无数据".to_string(),
    }
}

fn new_id() -> String {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    let tail = uuid::Uuid::new_v4().simple().to_string();
    let short: String = tail.chars().take(8).collect();
    format!("ev-{stamp}-{short}")
}

/// 只接受字母数字与 - _ ：既挡住路径穿越，也保证文件名可控
fn normalize_id(raw: &str) -> Result<String, String> {
    let id = raw.trim();
    if id.is_empty() {
        return Err("报告编号不能为空".to_string());
    }
    if id.len() > 64 {
        return Err("报告编号过长（最多 64 个字符）".to_string());
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(format!("报告编号不合法：{id}"));
    }
    Ok(id.to_string())
}

fn write_atomic(path: &Path, text: &str) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建证据目录失败：{e}"))?;
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写入证据文件失败：{e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("替换证据文件失败：{e}"))
}

// ====================== 索引 ======================

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct EvidenceIndex {
    items: Vec<EvidenceMeta>,
}

/// 索引坏了不当致命错误：返回空索引，报告文件本身仍在磁盘上
fn read_index() -> EvidenceIndex {
    std::fs::read_to_string(index_path())
        .ok()
        .and_then(|t| serde_json::from_str::<EvidenceIndex>(&t).ok())
        .unwrap_or_default()
}

/// 追加一条索引并按时间保留最近 INDEX_MAX 条；只动索引，不删任何报告文件
fn update_index(meta: EvidenceMeta) -> Result<(), String> {
    let mut index = read_index();
    index.items.retain(|m| m.id != meta.id);
    index.items.push(meta);
    index.items.sort_by_key(|a| a.built_at);
    if index.items.len() > INDEX_MAX {
        let drop = index.items.len() - INDEX_MAX;
        index.items.drain(0..drop);
    }
    let text =
        serde_json::to_string_pretty(&index).map_err(|e| format!("序列化证据索引失败：{e}"))?;
    write_atomic(&index_path(), &text)
}

// ====================== 分节草稿 ======================

/// 一节证据的草稿：正文先攒着，最后由 finish 统一算哈希
struct Draft {
    name: String,
    header: String,
    lines: Vec<String>,
    dropped: usize,
    events: Vec<EvidenceEvent>,
}

impl Draft {
    fn new(name: &str) -> Self {
        Self {
            name: name.to_string(),
            header: String::new(),
            lines: Vec::new(),
            dropped: 0,
            events: Vec::new(),
        }
    }

    fn head(&mut self, text: impl Into<String>) {
        let text: String = text.into();
        self.header = redact(&clip(&text, LINE_MAX));
    }

    fn line(&mut self, text: impl Into<String>) {
        if self.lines.len() >= SECTION_LINES_MAX {
            self.dropped += 1;
            return;
        }
        let text: String = text.into();
        self.lines.push(redact(&clip(&text, LINE_MAX)));
    }

    fn event(&mut self, t: i64, kind: &str, title: impl Into<String>, detail: impl Into<String>) {
        let title: String = title.into();
        let detail: String = detail.into();
        self.events.push(EvidenceEvent {
            t,
            kind: kind.to_string(),
            title: redact(&clip(&title, 120)),
            detail: redact(&clip(&detail, LINE_MAX)),
        });
    }

    /// 节正文即哈希对象：正文一变，哈希必变
    fn finish(self) -> (EvidenceSection, Vec<EvidenceEvent>) {
        let mut body = String::new();
        body.push_str(&format!("【{}】{}\n", self.name, self.header));
        if self.lines.is_empty() {
            body.push_str("（本节没有可写入的内容）\n");
        } else {
            body.push_str(&self.lines.join("\n"));
            body.push('\n');
        }
        if self.dropped > 0 {
            body.push_str(&format!("……另有 {} 行因单节长度上限未写入\n", self.dropped));
        }
        let hash = sha256_hex(&body);
        (
            EvidenceSection {
                name: self.name,
                summary: body,
                hash,
            },
            self.events,
        )
    }
}

// ====================== 采集：体检类 ======================

fn collect_check(built_at: i64, notes: &mut Vec<String>) -> Draft {
    let jobs: Vec<CheckJob> = vec![
        ("开机耗时", || {
            crate::syscheck::syscheck_boot().map(|r| r.verdict)
        }),
        ("内存频率", || {
            crate::syscheck::syscheck_memory().map(|r| r.verdict)
        }),
        ("显卡链路", || {
            crate::syscheck::syscheck_gpu_link().map(|r| r.verdict)
        }),
        ("GPU 调度", || {
            crate::syscheck::syscheck_hags().map(|r| r.verdict)
        }),
        ("MPO", || crate::syscheck::syscheck_mpo().map(|r| r.verdict)),
        ("USB 省电", || {
            crate::syscheck::syscheck_usb().map(|r| r.verdict)
        }),
        ("电池", || {
            crate::syscheck::syscheck_battery().map(|r| r.verdict)
        }),
        ("DNS", || crate::syscheck::syscheck_dns().map(|r| r.verdict)),
        ("刷新率", || {
            crate::syscheck::syscheck_refresh().map(|r| r.verdict)
        }),
    ];
    let total = jobs.len();
    // 各项内部是 WMI / 事件日志 / PowerShell，串行会把耗时叠起来，这里并发跑
    let results: Vec<(&str, Result<crate::syscheck::Verdict, String>)> =
        std::thread::scope(|scope| {
            let handles: Vec<_> = jobs
                .into_iter()
                .map(|(title, job)| scope.spawn(move || (title, job())))
                .collect();
            handles
                .into_iter()
                .map(|h| match h.join() {
                    Ok(v) => v,
                    Err(_) => ("体检项", Err("体检采集线程异常结束".to_string())),
                })
                .collect()
        });

    let mut draft = Draft::new("体检类");
    let (mut got, mut ok, mut warn, mut bad, mut miss) = (0usize, 0usize, 0usize, 0usize, 0usize);
    for (title, res) in results {
        match res {
            Ok(v) => {
                got += 1;
                match v.level.as_str() {
                    "ok" => ok += 1,
                    "warn" => warn += 1,
                    "bad" => bad += 1,
                    _ => {}
                }
                draft.line(format!("[{}] {}", v.level, title));
                draft.line(format!("    结论：{}", v.summary));
                if !v.advice.is_empty() {
                    draft.line(format!("    建议：{}", v.advice));
                }
                draft.event(
                    built_at,
                    "check",
                    title,
                    format!("{} {} {}", v.level, v.summary, v.advice),
                );
            }
            Err(e) => {
                miss += 1;
                notes.push(format!("体检项「{title}」本次没取到：{}", clip(&e, 120)));
            }
        }
    }
    draft.head(format!(
        "{got}/{total} 项取到结论：ok {ok}、warn {warn}、bad {bad}，{miss} 项未取到"
    ));
    draft
}

// ====================== 采集：监控类 ======================

fn collect_monitor() -> Draft {
    let mut draft = Draft::new("监控类");
    let snap = crate::monitor_center::monitor_snapshot();
    let s = &snap.sample;
    if s.t > 0 {
        draft.line(format!(
            "最近采样 {}：CPU {}、内存 {}、CPU 温度 {}、GPU 温度 {}、GPU 占用 {}",
            fmt_time(s.t),
            num(s.cpu, "%"),
            num(s.mem_pct, "%"),
            num(s.cpu_temp, "°C"),
            num(s.gpu_temp, "°C"),
            num(s.gpu_usage, "%"),
        ));
        draft.line(format!(
            "    网络 下行 {} / 上行 {}；磁盘 读 {} / 写 {}；TCP 重传 {}；IP 丢弃 {}",
            num(s.net_down, " MB/s"),
            num(s.net_up, " MB/s"),
            num(s.disk_read, " MB/s"),
            num(s.disk_write, " MB/s"),
            num(s.tcp_retrans, "%"),
            num(s.ip_discards, " 包/秒"),
        ));
    } else {
        draft.line("监控中心本次没有采样点（后台巡检可能未启动），采样摘要为空。");
    }
    draft.line(format!(
        "系统概况：总内存 {:.1} GB，已用 {:.1} GB，逻辑核心 {}，已开机 {} 分钟",
        snap.total_mem_gb,
        snap.used_mem_gb,
        snap.cpu_cores,
        snap.uptime_sec / 60
    ));

    let alerts = crate::monitor_center::monitor_alerts(ALERT_MAX);
    draft.line(format!(
        "告警历史：最近 {} 条（level 由监控中心按阈值判定）",
        alerts.len()
    ));
    for a in &alerts {
        draft.line(format!(
            "[{}] {} {} —— {}",
            a.level,
            fmt_time(a.t),
            a.kind,
            a.title
        ));
        if !a.detail.is_empty() {
            draft.line(format!("    {}", a.detail));
        }
        if !a.evidence.is_empty() {
            draft.line(format!("    依据：{}", a.evidence.join("；")));
        }
        draft.event(
            a.t,
            "monitor",
            format!("监控告警：{}", a.title),
            format!("{} {} {}", a.level, a.kind, a.detail),
        );
    }
    draft.head(format!(
        "采样点 {} 个，告警 {} 条",
        if s.t > 0 { 1 } else { 0 },
        alerts.len()
    ));
    draft
}

// ====================== 采集：安全类 ======================

fn collect_security(built_at: i64, notes: &mut Vec<String>) -> Draft {
    let mut draft = Draft::new("安全类");
    let mut parts: Vec<String> = Vec::new();

    // 1 端口对外监听
    match crate::security_center::sec_scan_ports() {
        Ok(rows) => {
            let exposed: Vec<&crate::security_center::PortRow> = rows
                .iter()
                .filter(|r| r.exposed && (r.state == "LISTEN" || r.state == "UDP"))
                .collect();
            draft.line(format!(
                "对外监听端口：{} 个（本次共读到 {} 个网络端点，含回环与已建立连接）",
                exposed.len(),
                rows.len()
            ));
            for r in exposed.iter().take(EXPOSED_MAX) {
                draft.line(format!(
                    "    {} {} {} ← {}（PID {}）",
                    r.proto, r.local, r.state, r.process, r.pid
                ));
            }
            if exposed.len() > EXPOSED_MAX {
                draft.line(format!(
                    "    ……另有 {} 个未逐条列出",
                    exposed.len() - EXPOSED_MAX
                ));
            }
            parts.push(format!("监听端口 {}", exposed.len()));
            if !exposed.is_empty() {
                let top: Vec<String> = exposed
                    .iter()
                    .take(8)
                    .map(|r| format!("{} {}", r.local, r.process))
                    .collect();
                draft.event(
                    built_at,
                    "security",
                    "端口对外监听",
                    format!("{} 个非回环监听端点：{}", exposed.len(), top.join("、")),
                );
            }
        }
        Err(e) => notes.push(format!("端口扫描本次没取到：{}", clip(&e, 120))),
    }

    // 2 启动项与 Hosts 差异
    let tamper = crate::security_center::sec_tamper_state();
    draft.line(format!(
        "启动项 {} 条；Hosts {} 行（SHA-256 {}）",
        tamper.entries.len(),
        tamper.hosts_lines,
        tamper.hosts_sha256
    ));
    if tamper.has_baseline {
        draft.line(format!(
            "基线时间 {}，相对基线共 {} 处改动",
            fmt_time(tamper.baseline_at),
            tamper.changes.len()
        ));
    } else {
        draft.line("还没有启动项 / Hosts 基线，本次只记录当前状态，给不出差异。");
        notes.push("security_center 尚未建立启动项 / Hosts 基线，报告里没有差异结论。".to_string());
    }
    parts.push(format!("启动项/Hosts 改动 {}", tamper.changes.len()));
    for c in &tamper.changes {
        draft.line(format!(
            "[{}] {} {}｜{}{}",
            c.kind,
            c.scope,
            c.target,
            if c.suspicious { "可疑：" } else { "" },
            c.reason
        ));
        draft.event(
            built_at,
            "security",
            format!("安全变化：{} {}", c.scope, c.kind),
            format!("{}：{} → {} {}", c.target, c.before, c.after, c.reason),
        );
    }

    // 3 可疑进程（monitor_center 的新进程判定）
    let procs = crate::monitor_center::monitor_new_processes(PROC_MAX);
    let suspects: Vec<&crate::monitor_center::NewProc> =
        procs.iter().filter(|p| p.verdict == "suspect").collect();
    draft.line(format!(
        "新进程判定：本次纳入 {} 个，其中可疑 {} 个",
        procs.len(),
        suspects.len()
    ));
    parts.push(format!("可疑进程 {}", suspects.len()));
    for p in &suspects {
        draft.line(format!(
            "    {}（{}，PID {}，父进程 {} {}）",
            p.name,
            fmt_time(p.t),
            p.pid,
            p.parent,
            p.ppid
        ));
        if !p.exe.is_empty() {
            draft.line(format!("        路径：{}", p.exe));
        }
        if !p.reasons.is_empty() {
            draft.line(format!("        命中：{}", p.reasons.join("；")));
        }
        draft.event(
            p.t,
            "process",
            format!("可疑进程：{}", p.name),
            format!("PID {}｜{}｜{}", p.pid, p.exe, p.reasons.join("；")),
        );
    }

    draft.head(parts.join("，"));
    draft
}

fn collect_all(built_at: i64) -> (Vec<EvidenceSection>, Vec<EvidenceEvent>, Vec<String>) {
    let mut notes: Vec<String> = vec![
        "只读采集：不结束任何进程、不改任何系统设置、不删除任何原始证据。".to_string(),
        "全文已做凭据脱敏：命中 password / passwd / token / secret / api_key / private_key / credential / authorization 等特征的部分，只保留特征之前的内容。".to_string(),
        format!(
            "数据来源：syscheck 分项体检、monitor_center 告警与采样、security_center 端口 / 启动项 / Hosts、monitor_center 新进程判定（程序版本 {}）。",
            env!("CARGO_PKG_VERSION")
        ),
    ];

    let drafts = vec![
        collect_check(built_at, &mut notes),
        collect_monitor(),
        collect_security(built_at, &mut notes),
    ];

    let mut sections: Vec<EvidenceSection> = Vec::new();
    let mut events: Vec<EvidenceEvent> = Vec::new();
    for d in drafts {
        let (section, mut evs) = d.finish();
        sections.push(section);
        events.append(&mut evs);
    }
    events.sort_by_key(|a| a.t);
    if events.len() > EVENTS_MAX {
        let drop = events.len() - EVENTS_MAX;
        events.drain(0..drop);
        notes.push(format!(
            "时间线超过 {EVENTS_MAX} 条，已丢弃最早的 {drop} 条事件。"
        ));
    }
    (sections, events, notes)
}

// ====================== 落盘与渲染 ======================

fn render_txt(report: &EvidenceReport) -> String {
    let mut out = String::new();
    out.push_str("Lunath Box 证据链报告\n");
    out.push_str(&format!("报告编号：{}\n", report.id));
    out.push_str(&format!("生成时间：{}\n", fmt_time(report.built_at)));
    out.push_str(&format!("程序版本：{}\n", env!("CARGO_PKG_VERSION")));
    out.push_str(&format!(
        "时间线事件：{} 条    分节：{} 节\n",
        report.timeline.len(),
        report.sections.len()
    ));

    out.push_str("\n== 分节内容与哈希 ==\n");
    for s in &report.sections {
        out.push_str(&format!("\n【{}】SHA-256 {}\n", s.name, s.hash));
        out.push_str(&s.summary);
    }

    out.push_str("\n== 时间线（按时间升序）==\n");
    if report.timeline.is_empty() {
        out.push_str("（本次没有可记录的事件）\n");
    } else {
        for e in &report.timeline {
            out.push_str(&format!("[{}] ({}) {}\n", fmt_time(e.t), e.kind, e.title));
            if !e.detail.is_empty() {
                out.push_str(&format!("    {}\n", e.detail));
            }
        }
    }

    out.push_str("\n== 说明 ==\n");
    for n in &report.notes {
        out.push_str(&format!("- {n}\n"));
    }
    out
}

/// 写 <id>.json 与 <id>.txt 并维护 index.json，返回索引条目
fn persist(report: &EvidenceReport) -> Result<EvidenceMeta, String> {
    std::fs::create_dir_all(data_dir()).map_err(|e| format!("创建证据目录失败：{e}"))?;
    let json =
        serde_json::to_string_pretty(report).map_err(|e| format!("序列化证据报告失败：{e}"))?;
    write_atomic(&report_json_path(&report.id), &json)?;
    let txt = report_txt_path(&report.id);
    write_atomic(&txt, &render_txt(report))?;

    let meta = EvidenceMeta {
        id: report.id.clone(),
        built_at: report.built_at,
        events: report.timeline.len(),
        sections: report.sections.len(),
        path: txt.to_string_lossy().to_string(),
    };
    update_index(meta.clone())?;
    Ok(meta)
}

// ====================== 命令 ======================

/// 采集体检 / 监控 / 安全三类现场数据，生成一份带时间线与分节哈希的报告并落盘。
/// 三类数据各自独立采集：某一类拿不到时只写进 notes，报告照常生成。
#[tauri::command]
pub async fn evidence_build(app: AppHandle) -> Result<EvidenceReport, String> {
    use tauri::Emitter;
    let built_at = now_ms();
    let (sections, events, notes) =
        tauri::async_runtime::spawn_blocking(move || collect_all(built_at))
            .await
            .map_err(|e| format!("证据采集任务异常结束：{e}"))?;

    let report = EvidenceReport {
        id: new_id(),
        built_at,
        timeline: events,
        sections,
        notes,
    };
    let meta = persist(&report)?;
    let _ = app.emit("evidence-chain-built", meta);
    Ok(report)
}

/// 列出往期报告（按生成时间倒序），limit 缺省 50、上限 200。
#[tauri::command]
pub async fn evidence_list(limit: Option<usize>) -> Result<Vec<EvidenceMeta>, String> {
    let take = limit.unwrap_or(LIST_DEFAULT).clamp(1, INDEX_MAX);
    let mut items = read_index().items;
    items.sort_by_key(|a| std::cmp::Reverse(a.built_at));
    items.truncate(take);
    Ok(items)
}

/// 读回某一份报告（读不到就是错误，不返回空报告冒充成功）。
#[tauri::command]
pub async fn evidence_read(id: String) -> Result<EvidenceReport, String> {
    let id = normalize_id(&id)?;
    let text = std::fs::read_to_string(report_json_path(&id))
        .map_err(|_| format!("找不到证据链报告：{id}"))?;
    serde_json::from_str::<EvidenceReport>(&text).map_err(|e| format!("解析证据链报告失败：{e}"))
}

/// 导出文本留档：返回 <id>.txt 的完整路径；文件被外部删掉时会按 JSON 重新生成。
#[tauri::command]
pub async fn evidence_export(id: String) -> Result<String, String> {
    let id = normalize_id(&id)?;
    let txt = report_txt_path(&id);
    if !txt.exists() {
        let text = std::fs::read_to_string(report_json_path(&id))
            .map_err(|_| format!("找不到证据链报告：{id}"))?;
        let report: EvidenceReport =
            serde_json::from_str(&text).map_err(|e| format!("解析证据链报告失败：{e}"))?;
        write_atomic(&txt, &render_txt(&report))?;
    }
    Ok(txt.to_string_lossy().to_string())
}

// ====================== 脱敏与编号校验自检 ======================

#[cfg(test)]
mod tests {
    use super::*;

    /// 证据链报告会被导出留档，绝不能把凭据写进去。
    #[test]
    fn redact_strips_credentials() {
        for line in [
            "password=hunter2",
            "passwd: abc",
            "pwd=zzz",
            "token: eyJhbGciOi",
            "secret=xx",
            "api_key=AKIA",
            "apikey=1",
            "access_key=2",
            "private_key=3",
            "credential=4",
            "authorization: Bearer x",
            "-----BEGIN RSA PRIVATE KEY-----",
        ] {
            let out = redact(line);
            assert!(
                !out.contains("hunter2")
                    && !out.contains("abc")
                    && !out.contains("zzz")
                    && !out.contains("AKIA")
                    && !out.contains("BEGIN RSA"),
                "凭据必须被抹掉：{line} -> {out}"
            );
            assert!(out.contains("已隐去"), "要写明这里被隐去了：{out}");
        }
    }

    #[test]
    fn redact_keeps_clean_text() {
        let clean = "服务 wuauserv 正在运行，状态 running，启动类型 auto";
        let out = redact(clean);
        assert_eq!(out.trim(), clean, "正常文本不能被误伤");
    }

    /// 报告编号会拼进文件路径，必须挡住穿越。
    #[test]
    fn report_id_rejects_traversal() {
        assert!(normalize_id("20260715-120000").is_ok());
        assert!(normalize_id("").is_err());
        assert!(normalize_id("a/b").is_err());
        assert!(normalize_id("..").is_err());
        assert!(normalize_id("../etc").is_err());
        assert!(normalize_id("a\\b").is_err());
        assert!(normalize_id(&"x".repeat(65)).is_err());
        assert!(normalize_id(&"x".repeat(64)).is_ok());
    }
}
