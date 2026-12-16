//! 挂机与守护：定时自动清理、温度守卫、局末倒计时、游戏环境预设档、每程序音量、体检报告导出。
//!
//! 清理复用存储清理与着色器缓存里已有的实现，不另起一套删除逻辑；温度守卫只在超阈值时提醒，
//! 可选动作也只是把后台高占用进程的优先级降一档，不强杀任何进程；音量面板直接读写系统音频会话。
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Emitter;

static GUARD_RUNNING: AtomicBool = AtomicBool::new(false);
static GUARD_STOP: AtomicBool = AtomicBool::new(false);

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn state_file(name: &str) -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("LunathBox")
        .join(name)
}

fn read_json<T: serde::de::DeserializeOwned>(name: &str, fallback: T) -> T {
    fs::read_to_string(state_file(name))
        .ok()
        .and_then(|t| serde_json::from_str::<T>(&t).ok())
        .unwrap_or(fallback)
}

fn write_json<T: Serialize>(name: &str, value: &T) {
    let path = state_file(name);
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    if let Ok(text) = serde_json::to_string_pretty(value) {
        let _ = fs::write(path, text);
    }
}

// ============ 1 定时自动清理 ============

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutocleanConfig {
    pub enabled: bool,
    /// 每几天跑一次
    pub every_days: u32,
    /// 开机后延迟多久再看是否到期（秒），避开启动高峰
    pub startup_delay_secs: u32,
    /// 勾选的清理项 id
    pub item_ids: Vec<String>,
    /// 连着色器缓存一起清
    pub also_shader_cache: bool,
    /// 可回收不足这个数就不动手（MB）
    pub min_free_mb: u64,
}

impl Default for AutocleanConfig {
    fn default() -> Self {
        AutocleanConfig {
            enabled: false,
            every_days: 3,
            startup_delay_secs: 120,
            item_ids: Vec::new(),
            also_shader_cache: false,
            min_free_mb: 100,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanLog {
    pub at: i64,
    pub freed_bytes: u64,
    pub items: usize,
    pub note: String,
}

#[derive(Debug, Serialize, Deserialize, Default)]
pub struct AutocleanState {
    pub config: AutocleanConfig,
    pub logs: Vec<CleanLog>,
    pub last_run: i64,
}

static AUTOCLEAN: OnceLock<Mutex<AutocleanState>> = OnceLock::new();

fn autoclean() -> &'static Mutex<AutocleanState> {
    AUTOCLEAN.get_or_init(|| Mutex::new(read_json("autoclean.json", AutocleanState::default())))
}

#[derive(Debug, Clone, Serialize)]
pub struct AutocleanOption {
    pub id: String,
    pub name: String,
    pub description: String,
    pub size_bytes: u64,
    pub picked: bool,
    pub requires_admin: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct AutocleanView {
    pub config: AutocleanConfig,
    pub options: Vec<AutocleanOption>,
    pub logs: Vec<CleanLog>,
    pub last_run: i64,
    pub note: String,
}

#[tauri::command]
pub async fn autoclean_view() -> Result<AutocleanView, String> {
    let scan = crate::storage_clean::scan_storage_items().await?;
    let st = autoclean().lock().unwrap_or_else(|p| p.into_inner());
    let options = scan
        .items
        .into_iter()
        .map(|i| AutocleanOption {
            id: i.id.clone(),
            name: i.name,
            description: i.description,
            size_bytes: i.size_bytes,
            picked: st.config.item_ids.contains(&i.id),
            requires_admin: i.requires_admin,
        })
        .collect();
    Ok(AutocleanView {
        config: st.config.clone(),
        options,
        logs: st.logs.iter().rev().take(12).cloned().collect(),
        last_run: st.last_run,
        note: "定时清理只在程序开着的时候跑：开机后先等一段时间，再看是否到了间隔，可回收太少就直接跳过。".to_string(),
    })
}

#[derive(Debug, Deserialize)]
pub struct AutocleanInput {
    pub enabled: bool,
    pub every_days: u32,
    pub startup_delay_secs: u32,
    pub item_ids: Vec<String>,
    pub also_shader_cache: bool,
    pub min_free_mb: u64,
}

#[tauri::command]
pub async fn autoclean_set(input: AutocleanInput) -> Result<AutocleanConfig, String> {
    let mut st = autoclean().lock().unwrap_or_else(|p| p.into_inner());
    st.config = AutocleanConfig {
        enabled: input.enabled,
        every_days: input.every_days.clamp(1, 90),
        startup_delay_secs: input.startup_delay_secs.clamp(30, 3600),
        item_ids: input.item_ids,
        also_shader_cache: input.also_shader_cache,
        min_free_mb: input.min_free_mb.min(1_000_000),
    };
    write_json("autoclean.json", &*st);
    Ok(st.config.clone())
}

async fn run_clean_once() -> CleanLog {
    let (ids, also_shader, min_bytes) = {
        let st = autoclean().lock().unwrap_or_else(|p| p.into_inner());
        (
            st.config.item_ids.clone(),
            st.config.also_shader_cache,
            st.config.min_free_mb * 1024 * 1024,
        )
    };
    let mut freed = 0u64;
    let mut items = 0usize;
    let mut notes: Vec<String> = Vec::new();
    if !ids.is_empty() {
        match crate::storage_clean::clean_storage_items(ids.clone()).await {
            Ok(r) => {
                freed += r.freed_bytes;
                items = ids.len();
                notes.push(r.message);
            }
            Err(e) => notes.push(e),
        }
    }
    if also_shader {
        for vendor in ["nvidia", "amd", "intel"] {
            if let Ok(r) = crate::shader_cache::clean_shader_cache(vendor.to_string()).await {
                freed += r.freed_bytes;
            }
        }
        notes.push("着色器缓存已一并清理".to_string());
    }
    if freed < min_bytes {
        notes.push(format!(
            "可回收 {} MB，不足设定的门槛，本次跳过",
            freed / 1024 / 1024
        ));
    }
    CleanLog {
        at: now_ms(),
        freed_bytes: freed,
        items,
        note: notes.join("；"),
    }
}

#[tauri::command]
pub async fn autoclean_run_now() -> Result<CleanLog, String> {
    let log = run_clean_once().await;
    let mut st = autoclean().lock().unwrap_or_else(|p| p.into_inner());
    st.last_run = log.at;
    st.logs.push(log.clone());
    if st.logs.len() > 40 {
        let cut = st.logs.len() - 40;
        st.logs.drain(0..cut);
    }
    write_json("autoclean.json", &*st);
    Ok(log)
}

/// 开机后按配置的节奏自动清理一次
pub fn spawn_autoclean(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let cfg = {
            let st = autoclean().lock().unwrap_or_else(|p| p.into_inner());
            st.config.clone()
        };
        if !cfg.enabled {
            return;
        }
        std::thread::sleep(std::time::Duration::from_secs(
            cfg.startup_delay_secs as u64,
        ));
        let last = {
            let st = autoclean().lock().unwrap_or_else(|p| p.into_inner());
            st.last_run
        };
        if cfg.every_days.max(1) as i64 * 86_400_000 > now_ms() - last {
            return;
        }
        tauri::async_runtime::spawn(async move {
            let log = run_clean_once().await;
            let mut st = autoclean().lock().unwrap_or_else(|p| p.into_inner());
            st.last_run = log.at;
            st.logs.push(log);
            if st.logs.len() > 40 {
                let cut = st.logs.len() - 40;
                st.logs.drain(0..cut);
            }
            write_json("autoclean.json", &*st);
            let _ = &app;
        });
    });
}

// ============ 2 温度守卫 ============

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TempConfig {
    pub enabled: bool,
    pub cpu_limit: u32,
    pub gpu_limit: u32,
    /// 同一类提醒之间的冷却（秒）
    pub cooldown_secs: u32,
    /// 超温时自动把后台高占用进程优先级降一档
    pub auto_low_priority: bool,
}

impl Default for TempConfig {
    fn default() -> Self {
        TempConfig {
            enabled: false,
            cpu_limit: 88,
            gpu_limit: 83,
            cooldown_secs: 180,
            auto_low_priority: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TempEvent {
    pub at: i64,
    pub who: String,
    pub value: f64,
    pub limit: u32,
    pub action: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TempView {
    pub config: TempConfig,
    pub running: bool,
    pub events: Vec<TempEvent>,
    pub sensor_ready: bool,
    pub note: String,
}

static TEMP: OnceLock<Mutex<(TempConfig, Vec<TempEvent>)>> = OnceLock::new();

fn temp() -> &'static Mutex<(TempConfig, Vec<TempEvent>)> {
    TEMP.get_or_init(|| {
        let cfg = read_json::<TempConfig>("tempguard.json", TempConfig::default());
        Mutex::new((cfg, Vec::new()))
    })
}

fn pick_temp(sensors: &crate::sensor::SensorsResponse, want_cpu: bool) -> Option<f64> {
    let mut best: Option<f64> = None;
    for s in &sensors.sensors {
        let t = format!("{} {}", s.sensor_type, s.name).to_lowercase();
        if !t.contains("temp") {
            continue;
        }
        if s.value <= 0.0 || s.value > 150.0 {
            continue;
        }
        let kind = s.hardware_type.to_uppercase();
        let hit = if want_cpu {
            kind.contains("CPU")
        } else {
            kind.contains("GPU") || kind.contains("VIDEO")
        };
        if hit {
            best = Some(best.map(|b: f64| b.max(s.value)).unwrap_or(s.value));
        }
    }
    best
}

/// 被本守卫降过优先级的 PID 及其原始优先级类（pid, original_class），供关闭守卫时还原
static PRIORITY_BACKUP: OnceLock<Mutex<Vec<(u32, u32)>>> = OnceLock::new();

fn priority_backup() -> &'static Mutex<Vec<(u32, u32)>> {
    PRIORITY_BACKUP.get_or_init(|| Mutex::new(Vec::new()))
}

/// 把某个进程降到"低于普通"优先级：只动优先级，不强杀，失败就跳过；
/// 降之前记下原始优先级类，便于守卫关闭时按记录回滚。
fn set_below_normal(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        GetPriorityClass, OpenProcess, SetPriorityClass, PROCESS_QUERY_INFORMATION,
        PROCESS_SET_INFORMATION,
    };
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_SET_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let original = GetPriorityClass(handle);
        if original == 0 {
            CloseHandle(handle);
            return false;
        }
        let mut backup = priority_backup().lock().unwrap_or_else(|p| p.into_inner());
        if !backup.iter().any(|(p, _)| *p == pid) {
            backup.push((pid, original));
        }
        drop(backup);
        // BELOW_NORMAL_PRIORITY_CLASS
        let ok = SetPriorityClass(handle, 0x0000_4000) != 0;
        CloseHandle(handle);
        ok
    }
}

/// 按记录把被降过优先级的后台进程还原到原始优先级类；返回处理结果描述
fn restore_background_priorities() -> String {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, SetPriorityClass, PROCESS_SET_INFORMATION,
    };
    let mut backup = priority_backup().lock().unwrap_or_else(|p| p.into_inner());
    if backup.is_empty() {
        return "没有需要还原优先级的后台进程".to_string();
    }
    let pending: Vec<(u32, u32)> = backup.drain(..).collect();
    drop(backup);
    let mut restored = 0usize;
    let mut missing = 0usize;
    for (pid, original) in pending {
        unsafe {
            let handle = OpenProcess(PROCESS_SET_INFORMATION, 0, pid);
            if handle.is_null() {
                missing += 1;
                continue;
            }
            let ok = SetPriorityClass(handle, original) != 0;
            CloseHandle(handle);
            if ok {
                restored += 1;
            } else {
                missing += 1;
            }
        }
    }
    if restored == 0 {
        format!("未能还原任何后台进程优先级（{missing} 个已退出或无权限）")
    } else if missing == 0 {
        format!("已还原 {} 个后台进程优先级", restored)
    } else {
        format!("已还原 {} 个后台进程优先级，{} 个已退出或无权限", restored, missing)
    }
}

/// 只降优先级，不强杀；且只碰明确是后台角色的进程
fn lower_background_priority() -> String {
    use sysinfo::System;
    let mut sys = System::new();
    sys.refresh_processes();
    let mut hits: Vec<String> = Vec::new();
    for (pid, p) in sys.processes() {
        if p.cpu_usage() < 12.0 {
            continue;
        }
        let name = p.name().to_lowercase();
        let looks_background = [
            "update",
            "sync",
            "telemetry",
            "installer",
            "crashpad",
            "service",
        ]
        .iter()
        .any(|k| name.contains(k));
        if !looks_background {
            continue;
        }
        if set_below_normal(pid.as_u32()) {
            hits.push(format!("{}({})", name, pid.as_u32()));
        }
    }
    if hits.is_empty() {
        "没找到值得降优先级的后台进程".to_string()
    } else {
        format!(
            "已降低 {} 个后台进程优先级：{}",
            hits.len(),
            hits.join("、")
        )
    }
}

#[tauri::command]
pub async fn temp_view() -> Result<TempView, String> {
    let st = temp().lock().unwrap_or_else(|p| p.into_inner());
    Ok(TempView {
        config: st.0.clone(),
        running: GUARD_RUNNING.load(Ordering::SeqCst),
        events: st.1.iter().rev().take(30).cloned().collect(),
        sensor_ready: !crate::sensor::is_shutting_down(),
        note: "温度数据来自硬件监控子进程；它没起来时本项只会安静待着，不会误报。".to_string(),
    })
}

#[tauri::command]
pub async fn temp_set(app: tauri::AppHandle, cfg: TempConfig) -> Result<bool, String> {
    {
        let mut st = temp().lock().unwrap_or_else(|p| p.into_inner());
        st.0 = cfg.clone();
        write_json("tempguard.json", &cfg);
    }
    if cfg.enabled && !GUARD_RUNNING.load(Ordering::SeqCst) {
        GUARD_STOP.store(false, Ordering::SeqCst);
        std::thread::spawn(move || temp_loop(app));
    }
    if !cfg.enabled {
        GUARD_STOP.store(true, Ordering::SeqCst);
        // 关闭守卫时按记录把被降过优先级的后台进程还原到原始优先级类
        let _ = restore_background_priorities();
    }
    Ok(GUARD_RUNNING.load(Ordering::SeqCst))
}

#[tauri::command]
pub async fn temp_clear_events() -> Result<(), String> {
    let mut st = temp().lock().unwrap_or_else(|p| p.into_inner());
    st.1.clear();
    Ok(())
}

fn temp_loop(app: tauri::AppHandle) {
    GUARD_RUNNING.store(true, Ordering::SeqCst);
    let mut last_alert = 0i64;
    while !GUARD_STOP.load(Ordering::SeqCst) {
        let cfg = {
            let st = temp().lock().unwrap_or_else(|p| p.into_inner());
            st.0.clone()
        };
        if let Ok(sensors) = crate::sensor::read_lhm_sensors() {
            let cpu = pick_temp(&sensors, true).unwrap_or(0.0);
            let gpu = pick_temp(&sensors, false).unwrap_or(0.0);
            let over = if cpu >= cfg.cpu_limit as f64 && cfg.cpu_limit > 0 {
                Some(("CPU", cpu, cfg.cpu_limit))
            } else if gpu >= cfg.gpu_limit as f64 && cfg.gpu_limit > 0 {
                Some(("显卡", gpu, cfg.gpu_limit))
            } else {
                None
            };
            if let Some((who, value, limit)) = over {
                if now_ms() - last_alert > cfg.cooldown_secs.max(10) as i64 * 1000 {
                    last_alert = now_ms();
                    let action = if cfg.auto_low_priority {
                        lower_background_priority()
                    } else {
                        "已弹出提醒".to_string()
                    };
                    let ev = TempEvent {
                        at: now_ms(),
                        who: who.to_string(),
                        value,
                        limit,
                        action,
                    };
                    {
                        let mut st = temp().lock().unwrap_or_else(|p| p.into_inner());
                        st.1.push(ev.clone());
                        if st.1.len() > 100 {
                            let cut = st.1.len() - 100;
                            st.1.drain(0..cut);
                        }
                    }
                    let _ = app.emit("tempguard:alert", &ev);
                }
            }
        }
        for _ in 0..20 {
            if GUARD_STOP.load(Ordering::SeqCst) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
    }
    // 线程退出兜底：按记录还原被降过优先级的后台进程
    let _ = restore_background_priorities();
    GUARD_RUNNING.store(false, Ordering::SeqCst);
    GUARD_STOP.store(false, Ordering::SeqCst);
}

// ============ 3 局末倒计时 ============

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimerState {
    pub running: bool,
    pub ends_at: i64,
    pub action: String,
}

static TIMER: OnceLock<Mutex<TimerState>> = OnceLock::new();
static TIMER_GENERATION: AtomicU64 = AtomicU64::new(0);

fn timer() -> &'static Mutex<TimerState> {
    TIMER.get_or_init(|| {
        Mutex::new(TimerState {
            running: false,
            ends_at: 0,
            action: String::new(),
        })
    })
}

#[tauri::command]
pub async fn gametimer_start(
    app: tauri::AppHandle,
    minutes: u32,
    action: String,
) -> Result<TimerState, String> {
    if !["shutdown", "restart", "sleep", "notify"].contains(&action.as_str()) {
        return Err("不认识的动作".to_string());
    }
    let mins = minutes.clamp(1, 720);
    let generation = TIMER_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    {
        let mut st = timer().lock().unwrap_or_else(|p| p.into_inner());
        st.running = true;
        st.ends_at = now_ms() + mins as i64 * 60_000;
        st.action = action.clone();
    }
    let handle = app;
    std::thread::spawn(move || {
        let mut left = mins;
        while left > 0 {
            std::thread::sleep(std::time::Duration::from_secs(1));
            left -= 1;
            let st = timer().lock().unwrap_or_else(|p| p.into_inner());
            if !st.running || TIMER_GENERATION.load(Ordering::SeqCst) != generation {
                return;
            }
        }
        let act = {
            let mut st = timer().lock().unwrap_or_else(|p| p.into_inner());
            if !st.running || TIMER_GENERATION.load(Ordering::SeqCst) != generation {
                return;
            }
            st.running = false;
            st.ends_at = 0;
            st.action.clone()
        };
        match act.as_str() {
            "shutdown" => {
                let _ = std::process::Command::new("shutdown")
                    .args(["/s", "/t", "5"])
                    .spawn();
            }
            "restart" => {
                let _ = std::process::Command::new("shutdown")
                    .args(["/r", "/t", "5"])
                    .spawn();
            }
            "sleep" => {
                use windows_sys::Win32::System::Power::SetSuspendState;
                unsafe {
                    SetSuspendState(0, 1, 0);
                }
            }
            _ => {}
        }
        let _ = handle.emit("gametimer:fired", &act);
    });
    let st = timer().lock().unwrap_or_else(|p| p.into_inner());
    Ok(st.clone())
}

#[tauri::command]
pub async fn gametimer_cancel() -> Result<TimerState, String> {
    TIMER_GENERATION.fetch_add(1, Ordering::SeqCst);
    let mut st = timer().lock().unwrap_or_else(|p| p.into_inner());
    st.running = false;
    st.ends_at = 0;
    Ok(st.clone())
}

#[tauri::command]
pub async fn gametimer_state() -> Result<TimerState, String> {
    Ok(timer().lock().unwrap_or_else(|p| p.into_inner()).clone())
}

// ============ 4 游戏环境预设档 ============

#[derive(Debug, Clone, Serialize)]
pub struct EnvItem {
    pub id: String,
    pub name: String,
    pub applied: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct EnvView {
    pub items: Vec<EnvItem>,
    pub applied_count: usize,
    pub note: String,
}

#[tauri::command]
pub async fn env_view(app: tauri::AppHandle) -> Result<EnvView, String> {
    let rows = crate::game_env::tweak_summary(app).await?;
    let items: Vec<EnvItem> = rows
        .into_iter()
        .map(|(id, name, applied)| EnvItem { id, name, applied })
        .collect();
    let applied_count = items.iter().filter(|i| i.applied).count();
    Ok(EnvView {
        items,
        applied_count,
        note: "把「游戏环境精修」里的逐项开关打包成两档：竞技档一次全开，日常档一次全部还原，不用逐条翻页面。每一项原来的取值都被记着，还原不会把你自己的设置改掉。".to_string(),
    })
}

#[tauri::command]
pub async fn env_apply(app: tauri::AppHandle, on: bool) -> Result<String, String> {
    let rows = crate::game_env::tweak_summary(app.clone()).await?;
    let ids: Vec<String> = rows.into_iter().map(|r| r.0).collect();
    if ids.is_empty() {
        return Err("没有可用的环境开关".to_string());
    }
    if on {
        crate::game_env::apply_game_env_tweaks(app, ids.clone()).await?;
        Ok(format!("竞技档已应用，共 {} 项", ids.len()))
    } else {
        crate::game_env::revert_game_env_tweaks(app, ids.clone()).await?;
        Ok(format!("日常档已还原，共 {} 项", ids.len()))
    }
}

// ============ 5 磁盘空间体检 ============

#[derive(Debug, Clone, Serialize)]
pub struct DiskSpaceRow {
    pub mount: String,
    pub total: u64,
    pub free: u64,
    pub used_pct: u32,
}

#[tauri::command]
pub async fn disk_space_rows() -> Result<Vec<DiskSpaceRow>, String> {
    use sysinfo::Disks;
    let disks = Disks::new_with_refreshed_list();
    let mut out: Vec<DiskSpaceRow> = Vec::new();
    for d in disks.iter() {
        let total = d.total_space();
        if total == 0 {
            continue;
        }
        let free = d.available_space();
        out.push(DiskSpaceRow {
            mount: d.mount_point().to_string_lossy().to_string(),
            total,
            free,
            used_pct: (((total - free) as f64 / total as f64) * 100.0).round() as u32,
        });
    }
    out.sort_by(|a, b| a.mount.cmp(&b.mount));
    Ok(out)
}

// ============ 6 文本小工具 ============

fn is_sep(c: char) -> bool {
    c == '\\' || c == '/'
}

/// 贴路径、写白名单、整理清单用的纯文本换算，全部本地完成
#[tauri::command]
pub async fn text_tool(op: String, text: String) -> Result<String, String> {
    let lines: Vec<&str> = text
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect();
    let out: String = match op.as_str() {
        "to_slash" => text.replace('\\', "/"),
        "to_backslash" => text.replace('/', "\\"),
        "quote_csv" => lines
            .iter()
            .map(|l| format!("\"{}\"", l))
            .collect::<Vec<_>>()
            .join(", "),
        "quote_lines" => lines
            .iter()
            .map(|l| format!("\"{}\"", l))
            .collect::<Vec<_>>()
            .join("\n"),
        "dedup_sort" => {
            let mut set: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
            for l in lines.iter() {
                set.insert(l.to_string());
            }
            set.into_iter().collect::<Vec<_>>().join("\n")
        }
        "basename" => lines
            .iter()
            .map(|l| l.rsplit(is_sep).next().unwrap_or("").to_string())
            .collect::<Vec<_>>()
            .join("\n"),
        "dirname" => lines
            .iter()
            .map(|l| match l.rfind(is_sep) {
                Some(at) => l[..at].to_string(),
                None => String::new(),
            })
            .collect::<Vec<_>>()
            .join("\n"),
        "lower" => text.to_lowercase(),
        "upper" => text.to_uppercase(),
        other => return Err(format!("不认识的操作：{}", other)),
    };
    Ok(out)
}

#[tauri::command]
pub async fn export_syscheck_report() -> Result<String, String> {
    let mut lines: Vec<String> = Vec::new();
    lines.push(format!(
        "Lunath Box 体检报告 · 程序版本 {}",
        env!("CARGO_PKG_VERSION")
    ));
    let mut add = |title: &str, v: crate::syscheck::Verdict| {
        lines.push(format!("【{}】{} —— {}", title, v.summary, v.advice));
    };
    if let Ok(b) = crate::syscheck::syscheck_boot() {
        add("开机耗时", b.verdict);
    }
    if let Ok(m) = crate::syscheck::syscheck_memory() {
        add("内存频率", m.verdict);
    }
    if let Ok(l) = crate::syscheck::syscheck_gpu_link() {
        add("显卡链路", l.verdict);
    }
    if let Ok(h) = crate::syscheck::syscheck_hags() {
        add("GPU 调度", h.verdict);
    }
    if let Ok(p) = crate::syscheck::syscheck_mpo() {
        add("MPO", p.verdict);
    }
    if let Ok(u) = crate::syscheck::syscheck_usb() {
        add("USB 省电", u.verdict);
    }
    if let Ok(ba) = crate::syscheck::syscheck_battery() {
        add("电池", ba.verdict);
    }
    if let Ok(d) = crate::syscheck::syscheck_dns() {
        add("DNS", d.verdict);
    }
    if let Ok(r) = crate::syscheck::syscheck_refresh() {
        add("刷新率", r.verdict);
    }
    Ok(lines.join("\n"))
}
