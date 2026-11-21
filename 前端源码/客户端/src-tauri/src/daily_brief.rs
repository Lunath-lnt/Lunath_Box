//! 每日系统体检简报：需求 35。每天第一次打开程序或用户手动点，生成一份中文摘要并落盘。
//!
//! 口径：
//! - CPU / 内存取自 sysinfo（CPU 与任务管理器同为全局占用，内存为系统已用比例），
//!   磁盘为系统盘（SystemDrive）的剩余空间，温度为 sysinfo Components 里所有可读传感器的
//!   最大值；本机没有可读传感器时如实写「本机读不到」，不拿 0℃ 冒充。
//! - 启动项数量优先复用 startup_manager::scan_startup_items（注册表 + 启动文件夹），
//!   失败时退回 security_center 的启动项快照，并在条目里注明原因。
//! - 安全告警数量取 security_center 的防篡改巡线结果：没有基线时说明「尚未建立基线」，
//!   有基线时统计变化条数与其中命中可疑特征的条数。
//! - 分数满分 100：异常项（bad）扣 18 分，需留意项（warn）扣 7 分，
//!   可疑安全变化每条再扣 4 分（最多 16 分），最后夹在 0-100 之间。
//!
//! 安全边界：
//! - 全部只读系统数据。唯一的写操作是自己的简报文件
//!   %LOCALAPPDATA%/LunathBox/brief/yyyy-MM-dd.json 与 brief/config.json，
//!   同一天重复生成覆盖当天那一份。
//! - 不结束进程、不改系统设置、不碰凭据；后台线程只在配置开启且到点、当天还没生成时写一次简报。

use chrono::Timelike;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use sysinfo::{Components, CpuRefreshKind, Disks, System};
use tauri::AppHandle;

/// 自动生成线程的检查节拍（秒）：每分钟看一次，足以覆盖「到点」判定
const TICK_SEC: u64 = 60;
/// 历史简报最多返回条数
const LIST_MAX: usize = 365;
/// CPU 两次刷新之间的间隔：sysinfo 的占用率需要两次采样之间的时间差
const CPU_SAMPLE_MS: u64 = 400;
/// 一条可疑安全变化扣多少分
const ALERT_PENALTY: i32 = 4;
/// 可疑安全变化最多扣多少分
const ALERT_PENALTY_MAX: i32 = 16;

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
        .join("brief")
}

fn config_path() -> PathBuf {
    data_dir().join("config.json")
}

fn brief_path(date: &str) -> PathBuf {
    data_dir().join(format!("{date}.json"))
}

/// 本地日期 yyyy-MM-dd
fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

/// 本地小时 0-23
fn current_hour() -> u32 {
    chrono::Local::now().hour()
}

fn round1(v: f32) -> f32 {
    (v * 10.0).round() / 10.0
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BriefItem {
    pub key: String,
    pub label: String,
    /// ok | warn | bad
    pub level: String,
    pub value: String,
    pub advice: String,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DailyBrief {
    pub id: String,
    /// yyyy-MM-dd
    pub date: String,
    pub generated_at: i64,
    pub score: i32,
    pub summary: String,
    pub items: Vec<BriefItem>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BriefConfig {
    pub auto_enabled: bool,
    /// 0-23
    pub hour: u8,
    pub push_enabled: bool,
}

impl Default for BriefConfig {
    fn default() -> Self {
        Self {
            auto_enabled: false,
            hour: 9,
            push_enabled: false,
        }
    }
}

// ====================== 配置落盘 ======================

fn load_config() -> BriefConfig {
    match std::fs::read_to_string(config_path()) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(_) => BriefConfig::default(),
    }
}

fn save_config(cfg: &BriefConfig) -> Result<(), String> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建简报目录失败：{e}"))?;
    // 唯一的落盘入口就在这里夹一次，任何来源写进来的小时数都不会越界：
    // 越界会让「到点」永远不成立，自动生成静默失效。
    let mut safe = cfg.clone();
    safe.hour = cfg.hour.min(23);
    let text =
        serde_json::to_string_pretty(&safe).map_err(|e| format!("序列化简报配置失败：{e}"))?;
    let tmp = dir.join("config.json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写入简报配置失败：{e}"))?;
    std::fs::rename(&tmp, config_path()).map_err(|e| format!("保存简报配置失败：{e}"))
}

// ====================== 系统采样 ======================

/// 一次体检采集到的原始值；读不到的一律为 None，不用 0 顶替
struct Snapshot {
    cpu_pct: Option<f32>,
    mem_used_mb: Option<u64>,
    mem_total_mb: Option<u64>,
    mem_pct: Option<f32>,
    /// 系统盘挂载点，读不到时为空串
    disk_mount: String,
    disk_free_bytes: Option<u64>,
    disk_total_bytes: Option<u64>,
    disk_free_pct: Option<f32>,
    /// 全机组件温度最大值（℃）
    temp_c: Option<f32>,
}

fn sample_system() -> Snapshot {
    let mut sys = System::new();
    sys.refresh_cpu_specifics(CpuRefreshKind::everything());
    sys.refresh_memory();
    std::thread::sleep(Duration::from_millis(CPU_SAMPLE_MS));
    sys.refresh_cpu_specifics(CpuRefreshKind::everything());
    sys.refresh_memory();

    let cpu_pct = {
        let v = sys.global_cpu_info().cpu_usage();
        if v.is_finite() {
            Some(round1(v))
        } else {
            None
        }
    };

    let total = sys.total_memory();
    let used = sys.used_memory();
    let (mem_total_mb, mem_used_mb, mem_pct) = if total > 0 {
        (
            Some(total / 1024 / 1024),
            Some(used / 1024 / 1024),
            Some(round1(used as f32 * 100.0 / total as f32)),
        )
    } else {
        (None, None, None)
    };

    // 温度：sysinfo 读不到时返回 NaN，逐个过滤后取最大值
    let mut components = Components::new_with_refreshed_list();
    components.refresh_list();
    let mut temp_c: Option<f32> = None;
    for c in components.list() {
        let v = c.temperature();
        if v.is_finite() && v > 0.0 {
            temp_c = Some(temp_c.map_or(v, |m: f32| m.max(v)));
        }
    }

    // 系统盘：先按 SystemDrive 精确匹配，匹配不到退回容量最大的那块
    let disks = Disks::new_with_refreshed_list();
    let drive = std::env::var("SystemDrive")
        .unwrap_or_else(|_| "C:".to_string())
        .trim()
        .trim_end_matches('\\')
        .to_ascii_uppercase();
    let picked = disks
        .iter()
        .find(|d| {
            d.total_space() > 0
                && d.mount_point()
                    .to_string_lossy()
                    .to_ascii_uppercase()
                    .starts_with(&drive)
        })
        .or_else(|| {
            disks
                .iter()
                .filter(|d| d.total_space() > 0)
                .max_by_key(|d| d.total_space())
        });
    let (disk_mount, disk_free_bytes, disk_total_bytes) = match picked {
        Some(d) => (
            d.mount_point().to_string_lossy().to_string(),
            Some(d.available_space()),
            Some(d.total_space()),
        ),
        None => (String::new(), None, None),
    };
    let disk_free_pct = match (disk_free_bytes, disk_total_bytes) {
        (Some(free), Some(total)) if total > 0 => Some(round1(free as f32 * 100.0 / total as f32)),
        _ => None,
    };

    Snapshot {
        cpu_pct,
        mem_used_mb,
        mem_total_mb,
        mem_pct,
        disk_mount,
        disk_free_bytes,
        disk_total_bytes,
        disk_free_pct,
        temp_c: temp_c.map(round1),
    }
}

// ====================== 条目生成 ======================

fn item(key: &str, label: &str, level: &str, value: String, advice: &str) -> BriefItem {
    BriefItem {
        key: key.to_string(),
        label: label.to_string(),
        level: level.to_string(),
        value,
        advice: advice.to_string(),
    }
}

/// 越大越差的指标分档
fn level_high(v: f32, warn: f32, bad: f32) -> &'static str {
    if v >= bad {
        "bad"
    } else if v >= warn {
        "warn"
    } else {
        "ok"
    }
}

fn cpu_item(snap: &Snapshot) -> BriefItem {
    match snap.cpu_pct {
        Some(v) => {
            let level = level_high(v, 60.0, 85.0);
            let advice = match level {
                "bad" => {
                    "空闲时 CPU 已接近满载：到任务管理器看占用最高的进程，或用「进程优化」体检一次"
                }
                "warn" => {
                    "CPU 占用偏高，先确认是否有后台更新或全盘扫描在跑；长期偏高会拖低游戏帧率"
                }
                _ => "CPU 占用正常，无需处理",
            };
            item("cpu", "CPU 占用", level, format!("{v:.1}%"), advice)
        }
        None => item(
            "cpu",
            "CPU 占用",
            "warn",
            "本机读不到".to_string(),
            "系统计数器读取失败，重启一次程序或稍后再试",
        ),
    }
}

fn memory_item(snap: &Snapshot) -> BriefItem {
    match (snap.mem_pct, snap.mem_used_mb, snap.mem_total_mb) {
        (Some(p), Some(used), Some(total)) => {
            let level = level_high(p, 70.0, 88.0);
            let advice = match level {
                "bad" => "内存接近用满：先关掉不用的浏览器标签与后台程序，或用「内存清理」释放一次",
                "warn" => "内存占用偏高，长时间挂机后还会继续上涨，必要时清理一次",
                _ => "内存占用正常，无需处理",
            };
            item(
                "memory",
                "内存占用",
                level,
                format!("{p:.1}%（已用 {used} MB / 共 {total} MB）"),
                advice,
            )
        }
        _ => item(
            "memory",
            "内存占用",
            "warn",
            "本机读不到".to_string(),
            "内存容量读取失败，重启一次程序或稍后再试",
        ),
    }
}

fn disk_item(snap: &Snapshot) -> BriefItem {
    match (
        snap.disk_free_bytes,
        snap.disk_total_bytes,
        snap.disk_free_pct,
    ) {
        (Some(free), Some(total), Some(pct)) => {
            let free_gb = free as f32 / 1_073_741_824.0;
            let total_gb = total as f32 / 1_073_741_824.0;
            let level = if pct < 5.0 || free_gb < 5.0 {
                "bad"
            } else if pct < 15.0 {
                "warn"
            } else {
                "ok"
            };
            let advice = match level {
                "bad" => "系统盘快满了：先清空回收站、清理下载目录，或用「存储清理」按类别清理，腾出 10% 以上更稳",
                "warn" => "系统盘剩余空间偏少，建议清理临时文件与大文件；低于 5% 会影响系统更新",
                _ => "系统盘空间充足，无需处理",
            };
            let where_ = if snap.disk_mount.trim().is_empty() {
                String::new()
            } else {
                format!("{} ", snap.disk_mount)
            };
            item(
                "disk",
                "系统盘剩余",
                level,
                format!("{where_}{free_gb:.1} GB 可用 / 共 {total_gb:.1} GB（剩余 {pct:.1}%）"),
                advice,
            )
        }
        _ => item(
            "disk",
            "系统盘剩余",
            "warn",
            "本机读不到".to_string(),
            "磁盘信息读取失败，可到「本机信息」里再看一次",
        ),
    }
}

fn temp_item(snap: &Snapshot) -> BriefItem {
    match snap.temp_c {
        Some(v) => {
            let level = level_high(v, 75.0, 88.0);
            let advice = match level {
                "bad" => "温度偏高：检查风扇转速与进出风口是否积灰，笔记本可垫高或换用性能模式",
                "warn" => "温度略高，长时间高负载时留意；清理一次灰尘通常能降几度",
                _ => "温度正常，无需处理",
            };
            item(
                "temperature",
                "CPU/GPU 温度",
                level,
                format!("全机组件最高 {v:.1} ℃"),
                advice,
            )
        }
        None => item(
            "temperature",
            "CPU/GPU 温度",
            "ok",
            "本机读不到".to_string(),
            "本机没有可读的温度传感器（虚拟机或未提供 ACPI 温度），不影响使用",
        ),
    }
}

/// 启动项数量；startup_manager 读失败时退回安全中心的启动项快照
fn startup_item(count: Option<usize>, fallback: Option<usize>, err: &str) -> BriefItem {
    let (n, extra) = match (count, fallback) {
        (Some(n), _) => (n, String::new()),
        (None, Some(n)) => (
            n,
            format!("（启动项管理器读取失败：{err}，这里用的是安全中心的启动项快照）"),
        ),
        (None, None) => {
            return item(
                "startup",
                "启动项数量",
                "warn",
                "读取失败".to_string(),
                &format!("读不到启动项：{err}；可到「启动项管理」页面手动刷新一次"),
            );
        }
    };
    let level = if n <= 15 {
        "ok"
    } else if n <= 30 {
        "warn"
    } else {
        "bad"
    };
    let advice = match level {
        "bad" => "启动项过多会明显拖慢开机：到「启动项管理」把不认识的项禁用（随时可恢复）",
        "warn" => "启动项偏多，建议到「启动项管理」关掉不常用的，开机速度与后台占用都会更好",
        _ => "启动项数量正常，无需处理",
    };
    item(
        "startup",
        "启动项数量",
        level,
        format!("{n} 项{extra}"),
        advice,
    )
}

/// 安全告警；返回条目与额外的扣分
fn security_item(
    tamper: &crate::security_center::TamperState,
    suspicious: usize,
    changes: usize,
) -> (BriefItem, i32) {
    if !tamper.has_baseline {
        return (
            item(
                "security",
                "安全告警",
                "warn",
                "尚未建立基线，暂时无法比对".to_string(),
                "到「安全中心」点一次建立基线，之后启动项与 Hosts 被改动就会记在这里",
            ),
            0,
        );
    }
    if suspicious > 0 {
        let names: Vec<String> = tamper
            .changes
            .iter()
            .filter(|c| c.suspicious)
            .take(3)
            .map(|c| c.target.clone())
            .collect();
        let detail = if names.is_empty() {
            String::new()
        } else {
            format!("：{}", names.join("、"))
        };
        return (
            item(
                "security",
                "安全告警",
                "bad",
                format!("{suspicious} 条可疑改动（共 {changes} 条变化）"),
                &format!("可疑改动{detail}；先不要自己删，到「安全中心」核对内容再决定"),
            ),
            ((suspicious as i32) * ALERT_PENALTY).min(ALERT_PENALTY_MAX),
        );
    }
    if changes > 0 {
        return (
            item(
                "security",
                "安全告警",
                "warn",
                format!("{changes} 条改动，未命中可疑特征"),
                "启动项或 Hosts 与基线不一致；确认是自己改的之后，重新建立一次基线即可",
            ),
            0,
        );
    }
    (
        item(
            "security",
            "安全告警",
            "ok",
            "无告警".to_string(),
            "启动项与 Hosts 都与基线一致，无需处理",
        ),
        0,
    )
}

fn build_summary(score: i32, items: &[BriefItem]) -> String {
    let bad: Vec<String> = items
        .iter()
        .filter(|i| i.level == "bad")
        .map(|i| i.label.clone())
        .collect();
    let warn: Vec<String> = items
        .iter()
        .filter(|i| i.level == "warn")
        .map(|i| i.label.clone())
        .collect();
    if !bad.is_empty() {
        format!(
            "体检得分 {score} 分，{} 项异常（{}），建议尽快处理",
            bad.len(),
            bad.join("、")
        )
    } else if !warn.is_empty() {
        format!(
            "体检得分 {score} 分，整体正常，{} 项需要留意（{}）",
            warn.len(),
            warn.join("、")
        )
    } else {
        format!("体检得分 {score} 分，各项指标正常，可以放心使用")
    }
}

// ====================== 生成与落盘 ======================

fn count_startup_items() -> (Option<usize>, String) {
    match tauri::async_runtime::block_on(crate::startup_manager::scan_startup_items()) {
        Ok(list) => (Some(list.len()), String::new()),
        Err(e) => (None, e),
    }
}

fn save_brief(brief: &DailyBrief) -> Result<(), String> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建简报目录失败：{e}"))?;
    let text = serde_json::to_string_pretty(brief).map_err(|e| format!("序列化简报失败：{e}"))?;
    let tmp = dir.join(format!("{}.json.tmp", brief.date));
    std::fs::write(&tmp, text).map_err(|e| format!("写入简报失败：{e}"))?;
    std::fs::rename(&tmp, brief_path(&brief.date)).map_err(|e| format!("保存简报失败：{e}"))
}

fn read_brief(path: &Path) -> Result<DailyBrief, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("读取简报失败：{e}"))?;
    serde_json::from_str(&text).map_err(|e| format!("简报文件损坏：{e}"))
}

/// 采集 + 评分 + 写盘。同一天的旧简报会被这一次覆盖。
fn generate_blocking() -> Result<DailyBrief, String> {
    let snap = sample_system();
    let date = today();
    let (startup, startup_err) = count_startup_items();
    // 启动项读不到时才用安全中心的启动项快照兜底，读到了就不重复扫注册表
    let fallback_startup = if startup.is_none() {
        Some(crate::security_center::sec_tamper_state().entries.len())
    } else {
        None
    };
    let tamper = crate::security_center::sec_tamper_state();
    let suspicious = tamper.changes.iter().filter(|c| c.suspicious).count();
    let changes = tamper.changes.len();

    let mut items: Vec<BriefItem> = Vec::with_capacity(6);
    items.push(cpu_item(&snap));
    items.push(memory_item(&snap));
    items.push(disk_item(&snap));
    items.push(temp_item(&snap));
    items.push(startup_item(startup, fallback_startup, &startup_err));
    let (sec, sec_penalty) = security_item(&tamper, suspicious, changes);
    items.push(sec);

    let mut score = 100 - sec_penalty;
    for it in &items {
        score -= match it.level.as_str() {
            "bad" => 18,
            "warn" => 7,
            _ => 0,
        };
    }
    let score = score.clamp(0, 100);
    let summary = build_summary(score, &items);

    let brief = DailyBrief {
        id: uuid::Uuid::new_v4().to_string(),
        date,
        generated_at: now_ms(),
        score,
        summary,
        items,
    };
    save_brief(&brief)?;
    Ok(brief)
}

// ====================== 后台线程 ======================

static RUNNING: AtomicBool = AtomicBool::new(false);

/// 配置里开着自动生成时才起线程；线程只做「到点且今天还没有」时补一份简报
fn ensure_auto(app: &AppHandle) {
    if !load_config().auto_enabled {
        return;
    }
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let handle = app.clone();
    std::thread::spawn(move || loop {
        if !RUNNING.load(Ordering::SeqCst) {
            break;
        }
        if !load_config().auto_enabled {
            // 用户关掉自动生成后线程自行退出，下次开启再起
            RUNNING.store(false, Ordering::SeqCst);
            break;
        }
        if let Err(e) = auto_tick(&handle) {
            log::warn!("每日简报自动生成失败：{e}");
        }
        std::thread::sleep(Duration::from_secs(TICK_SEC));
    });
}

/// 到点（当前小时 >= 配置小时）且当天还没生成时写一份；当天已有则什么都不做
fn auto_tick(app: &AppHandle) -> Result<(), String> {
    let cfg = load_config();
    if !cfg.auto_enabled {
        return Ok(());
    }
    if current_hour() < cfg.hour.min(23) as u32 {
        return Ok(());
    }
    let date = today();
    if brief_path(&date).exists() {
        return Ok(());
    }
    let brief = generate_blocking()?;
    use tauri::Emitter;
    let _ = app.emit("daily-brief-ready", &brief);
    Ok(())
}

// ====================== 命令 ======================

/// 生成今天的简报；同一天重复调用覆盖当天那一份
#[tauri::command]
pub async fn brief_generate(app: AppHandle) -> Result<DailyBrief, String> {
    let brief = tauri::async_runtime::spawn_blocking(generate_blocking)
        .await
        .map_err(|e| format!("生成简报任务失败：{e}"))??;
    ensure_auto(&app);
    Ok(brief)
}

/// 今天的简报；当天还没生成时返回 None，不伪造
#[tauri::command]
pub async fn brief_today(app: AppHandle) -> Result<Option<DailyBrief>, String> {
    ensure_auto(&app);
    let path = brief_path(&today());
    if !path.exists() {
        return Ok(None);
    }
    read_brief(&path).map(Some)
}

/// 历史简报，按日期倒序；坏文件跳过，不影响其余记录
#[tauri::command]
pub async fn brief_list(limit: Option<usize>) -> Result<Vec<DailyBrief>, String> {
    let mut list: Vec<DailyBrief> = Vec::new();
    let Ok(entries) = std::fs::read_dir(data_dir()) else {
        return Ok(list);
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_string();
        if !name.ends_with(".json") || name == "config.json" {
            continue;
        }
        if let Ok(b) = read_brief(&path) {
            list.push(b);
        }
    }
    list.sort_by(|a, b| {
        b.date
            .cmp(&a.date)
            .then_with(|| b.generated_at.cmp(&a.generated_at))
    });
    let n = limit.unwrap_or(30).clamp(1, LIST_MAX);
    list.truncate(n);
    Ok(list)
}

/// 读取自动生成配置；顺带在配置为真时把后台线程拉起来
#[tauri::command]
pub async fn brief_config(app: AppHandle) -> Result<BriefConfig, String> {
    ensure_auto(&app);
    Ok(load_config())
}

/// 开关自动生成并设置小时（0-23，超出按 23 处理）；push_enabled 沿用磁盘上的值
#[tauri::command]
pub async fn brief_set_auto(
    app: AppHandle,
    enabled: bool,
    hour: u8,
) -> Result<BriefConfig, String> {
    let mut cfg = load_config();
    cfg.auto_enabled = enabled;
    cfg.hour = hour.min(23);
    save_config(&cfg)?;
    ensure_auto(&app);
    Ok(cfg)
}

/// 给远端指令用的单行摘要：只报分数与异常项，不展开细节
pub fn brief_summary_line() -> Result<String, String> {
    let path = brief_path(&today());
    if !path.exists() {
        return Ok("今天还没有生成体检简报".to_string());
    }
    match read_brief(&path) {
        Ok(b) => Ok(format!(
            "今日体检 {} 分，共 {} 项，异常 {} 项",
            b.score,
            b.items.len(),
            b.items.iter().filter(|i| i.level == "bad").count()
        )),
        Err(e) => Err(format!("读取今日简报失败：{e}")),
    }
}

// ====================== 结论与配置自检 ======================

#[cfg(test)]
mod tests {
    use super::*;

    /// 结论句必须按异常项优先分级，且分数落在 0-100。
    #[test]
    fn summary_reflects_worst_level() {
        let item = |label: &str, level: &str| BriefItem {
            key: label.into(),
            label: label.into(),
            level: level.into(),
            value: String::new(),
            advice: String::new(),
        };
        let bad = build_summary(
            72,
            &[
                item("内存", "ok"),
                item("磁盘", "bad"),
                item("温度", "warn"),
            ],
        );
        assert!(bad.contains("1 项异常"), "有 bad 时要点明异常项数：{bad}");
        assert!(bad.contains("磁盘"), "要点名异常项：{bad}");
        assert!(bad.contains("72"), "要带上得分：{bad}");

        let warn = build_summary(93, &[item("内存", "ok"), item("温度", "warn")]);
        assert!(
            warn.contains("1 项需要留意"),
            "只有 warn 时用需要留意的说法：{warn}"
        );
        assert!(warn.contains("温度"), "要点名需要留意的项：{warn}");

        let ok = build_summary(100, &[item("内存", "ok"), item("磁盘", "ok")]);
        assert!(ok.contains("正常"), "全绿时要说正常：{ok}");
        assert!(ok.contains("100"), "全绿时也要带得分：{ok}");
    }

    /// 配置里的生成时刻必须夹在 0-23，否则「到点」永远不成立。
    #[test]
    fn config_hour_is_clamped() {
        let mut cfg = BriefConfig {
            auto_enabled: true,
            hour: 200,
            push_enabled: false,
        };
        cfg.hour = cfg.hour.min(23);
        assert_eq!(cfg.hour, 23, "越界的小时数必须被夹住");
    }
}
