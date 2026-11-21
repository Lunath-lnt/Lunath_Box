//! 自动守护：内部定时任务与失败重试、关键服务守护。
//!
//! 任务只有内置的几种（定时清理、服务巡检），不接受任意命令，
//! 避免这个模块变成任意脚本执行器。服务守护只会「启动」用户在名单里勾了自动拉起的服务，
//! 从不停止或改配置；每次动作都记进运行日志，失败按配置重试并报警。

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// 巡检线程节拍
const TICK_SEC: u64 = 20;
/// 运行日志上限
const LOG_MAX: usize = 200;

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
        .join("auto")
}

fn config_path() -> PathBuf {
    data_dir().join("config.json")
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub struct ServiceWatch {
    /// 服务名（服务管理器里的名称）
    pub name: String,
    /// 停止时是否自动拉起
    pub auto_start: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AutoConfig {
    pub enabled: bool,
    /// 失败重试次数（首次之外）
    pub retry_max: u32,
    /// 重试间隔（秒）
    pub retry_interval_sec: u64,
    /// 内置任务：定时清理
    pub watch_autoclean: bool,
    pub autoclean_every_min: u64,
    /// 内置任务：服务巡检
    pub watch_services: bool,
    pub service_every_sec: u64,
    /// 服务名单
    pub service_watch: Vec<ServiceWatch>,
}

impl Default for AutoConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            retry_max: 2,
            retry_interval_sec: 10,
            watch_autoclean: false,
            autoclean_every_min: 360,
            watch_services: true,
            service_every_sec: 120,
            service_watch: Vec::new(),
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobRun {
    /// autoclean | service_check | manual
    pub job: String,
    pub t: i64,
    pub ok: bool,
    /// 实际尝试次数
    pub attempts: u32,
    pub detail: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStatus {
    pub name: String,
    pub display_name: String,
    pub running: bool,
    pub disabled: bool,
    pub watched: bool,
    pub auto_start: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoState {
    pub config: AutoConfig,
    pub logs: Vec<JobRun>,
    pub services: Vec<ServiceStatus>,
    pub last_autoclean_at: i64,
    pub last_service_check_at: i64,
}

struct Inner {
    cfg: AutoConfig,
    logs: VecDeque<JobRun>,
    last_autoclean: i64,
    last_service_check: i64,
}

static INNER: Mutex<Option<Inner>> = Mutex::new(None);
static RUNNING: AtomicBool = AtomicBool::new(false);

fn load_config() -> AutoConfig {
    match std::fs::read_to_string(config_path()) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(_) => AutoConfig::default(),
    }
}

fn save_config(cfg: &AutoConfig) {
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

fn with_inner<R>(f: impl FnOnce(&mut Inner) -> R) -> R {
    let mut guard = INNER.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        *guard = Some(Inner {
            cfg: load_config(),
            logs: VecDeque::new(),
            last_autoclean: 0,
            last_service_check: 0,
        });
    }
    f(guard.as_mut().expect("auto state"))
}

// ====================== 服务 ======================

fn scan_services_blocking() -> Vec<ServiceStatus> {
    let list =
        tauri::async_runtime::block_on(crate::service_manager::scan_services()).unwrap_or_default();
    with_inner(|inner| {
        let watch: Vec<ServiceWatch> = inner.cfg.service_watch.clone();
        list.into_iter()
            .map(|s| {
                let w = watch.iter().find(|x| x.name.eq_ignore_ascii_case(&s.name));
                ServiceStatus {
                    name: s.name,
                    display_name: s.display_name,
                    running: s.is_running,
                    disabled: s.is_disabled,
                    watched: w.is_some(),
                    auto_start: w.map(|x| x.auto_start).unwrap_or(false),
                }
            })
            .collect()
    })
}

/// 启动一个服务。只做启动，不改启动类型、不停止任何服务。
fn start_service_blocking(name: &str) -> Result<String, String> {
    if name.trim().is_empty() {
        return Err("服务名不能为空".into());
    }
    let out = Command::new("sc")
        .args(["start", name])
        .creation_flags(0x0800_0000)
        .output()
        .map_err(|e| format!("调用 sc 失败: {e}"))?;
    let text =
        String::from_utf8_lossy(&out.stdout).to_string() + &String::from_utf8_lossy(&out.stderr);
    let lower = text.to_ascii_lowercase();
    if out.status.success() || lower.contains("running") || lower.contains("start_pending") {
        return Ok(format!("{name} 已启动"));
    }
    // 1056：实例已在运行
    if lower.contains("1056") {
        return Ok(format!("{name} 已经在运行"));
    }
    Err(format!("启动 {name} 失败：{}", text.trim()))
}

// ====================== 任务执行与重试 ======================

/// 带重试地跑一次任务；返回（是否成功，尝试次数，说明）。
fn run_with_retry(
    job: &str,
    mut action: impl FnMut() -> Result<String, String>,
) -> (bool, u32, String) {
    let (retry_max, interval) = with_inner(|inner| {
        (
            inner.cfg.retry_max.min(5),
            inner.cfg.retry_interval_sec.clamp(1, 120),
        )
    });
    let mut attempts = 0u32;
    let mut last_err;
    loop {
        attempts += 1;
        match action() {
            Ok(msg) => {
                let _ = job;
                return (true, attempts, msg);
            }
            Err(e) => {
                last_err = e;
                if attempts > retry_max {
                    return (false, attempts, last_err);
                }
                std::thread::sleep(Duration::from_secs(interval));
            }
        }
    }
}

fn push_log(job: &str, ok: bool, attempts: u32, detail: String) {
    with_inner(|inner| {
        inner.logs.push_back(JobRun {
            job: job.to_string(),
            t: now_ms(),
            ok,
            attempts,
            detail,
        });
        while inner.logs.len() > LOG_MAX {
            inner.logs.pop_front();
        }
    });
}

fn alert(app: &tauri::AppHandle, title: &str, detail: String, evidence: Vec<String>) {
    use tauri::Emitter;
    let _ = app.emit(
        "security-alert",
        serde_json::json!({
            "level": "warn",
            "kind": "guard",
            "title": title,
            "detail": detail,
            "evidence": evidence,
            "t": now_ms(),
        }),
    );
}

/// 定时清理任务：复用挂机守护里的清理实现，不另起一套删除逻辑。
fn run_autoclean(app: &tauri::AppHandle, manual: bool) -> Result<String, String> {
    let (ok, attempts, detail) = run_with_retry("autoclean", || {
        tauri::async_runtime::block_on(crate::guardkit::autoclean_run_now())
            .map(|log| format!("清理完成，回收 {} 字节", log.freed_bytes))
            .map_err(|e| e.to_string())
    });
    push_log(
        if manual { "manual" } else { "autoclean" },
        ok,
        attempts,
        detail.clone(),
    );
    if !ok {
        alert(
            app,
            "定时清理失败",
            format!("重试 {attempts} 次仍未成功：{detail}"),
            vec![format!("任务 autoclean，尝试 {attempts} 次")],
        );
        return Err(detail);
    }
    with_inner(|inner| inner.last_autoclean = now_ms());
    Ok(detail)
}

/// 服务巡检：名单里的服务停了，勾了自动拉起的就直接拉起，没勾的只提示。
fn run_service_check(app: &tauri::AppHandle, manual: bool) -> Result<String, String> {
    let (watched, auto_list) = with_inner(|inner| {
        (
            inner.cfg.service_watch.clone(),
            inner
                .cfg
                .service_watch
                .iter()
                .filter(|w| w.auto_start)
                .count(),
        )
    });
    if watched.is_empty() {
        push_log(
            if manual { "manual" } else { "service_check" },
            true,
            1,
            "名单为空，跳过".into(),
        );
        return Ok("服务名单为空".into());
    }
    let services = scan_services_blocking();
    let mut stopped: Vec<String> = Vec::new();
    let mut started: Vec<String> = Vec::new();
    let mut failed: Vec<String> = Vec::new();
    for w in &watched {
        let Some(s) = services
            .iter()
            .find(|s| s.name.eq_ignore_ascii_case(&w.name))
        else {
            continue;
        };
        if s.running {
            continue;
        }
        stopped.push(s.name.clone());
        if !w.auto_start {
            continue;
        }
        let (ok, attempts, detail) =
            run_with_retry("service_check", || start_service_blocking(&w.name));
        push_log(
            "service_check",
            ok,
            attempts,
            format!("{}：{}", w.name, detail),
        );
        if ok {
            started.push(s.name.clone());
        } else {
            failed.push(format!("{}：{}", s.name, detail));
        }
    }
    with_inner(|inner| inner.last_service_check = now_ms());
    let _ = auto_list;
    if !stopped.is_empty() {
        alert(
            app,
            "关键服务有变化",
            format!(
                "{} 个受守护的服务处于停止状态，已自动拉起 {} 个，失败 {} 个",
                stopped.len(),
                started.len(),
                failed.len()
            ),
            {
                let mut ev: Vec<String> = stopped.iter().take(6).cloned().collect();
                ev.extend(failed.iter().take(4).cloned());
                ev
            },
        );
    }
    let summary = format!(
        "巡检完成：停止 {}，已拉起 {}，失败 {}",
        stopped.len(),
        started.len(),
        failed.len()
    );
    push_log(
        if manual { "manual" } else { "service_check" },
        failed.is_empty(),
        1,
        summary.clone(),
    );
    Ok(summary)
}

// ====================== 后台线程 ======================

pub fn spawn(app: tauri::AppHandle) {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || loop {
        if !RUNNING.load(Ordering::SeqCst) {
            break;
        }
        std::thread::sleep(Duration::from_secs(TICK_SEC));
        let (enabled, autoclean_due, service_due) = with_inner(|inner| {
            let now = now_ms();
            let ac = inner.cfg.enabled
                && inner.cfg.watch_autoclean
                && now - inner.last_autoclean
                    >= (inner.cfg.autoclean_every_min.max(5) as i64) * 60_000;
            let sv = inner.cfg.enabled
                && inner.cfg.watch_services
                && now - inner.last_service_check
                    >= (inner.cfg.service_every_sec.max(30) as i64) * 1000;
            (inner.cfg.enabled, ac, sv)
        });
        if !enabled {
            continue;
        }
        if autoclean_due {
            let _ = run_autoclean(&app, false);
        }
        if service_due {
            let _ = run_service_check(&app, false);
        }
    });
}

pub fn stop() {
    RUNNING.store(false, Ordering::SeqCst);
}

// ====================== 命令 ======================

#[tauri::command]
pub fn auto_get_state() -> AutoState {
    let (cfg, logs, ac, sv) = with_inner(|inner| {
        (
            inner.cfg.clone(),
            inner
                .logs
                .iter()
                .rev()
                .take(50)
                .cloned()
                .collect::<Vec<_>>(),
            inner.last_autoclean,
            inner.last_service_check,
        )
    });
    AutoState {
        config: cfg,
        logs,
        services: scan_services_blocking(),
        last_autoclean_at: ac,
        last_service_check_at: sv,
    }
}

#[tauri::command]
pub fn auto_set_config(app: tauri::AppHandle, cfg: AutoConfig) -> AutoConfig {
    let mut cfg = cfg;
    cfg.retry_max = cfg.retry_max.min(5);
    cfg.retry_interval_sec = cfg.retry_interval_sec.clamp(1, 120);
    cfg.autoclean_every_min = cfg.autoclean_every_min.clamp(5, 24 * 60);
    cfg.service_every_sec = cfg.service_every_sec.clamp(30, 3600);
    cfg.service_watch = cfg
        .service_watch
        .into_iter()
        .map(|mut w| {
            w.name = w.name.trim().to_string();
            w
        })
        .filter(|w| !w.name.is_empty())
        .take(50)
        .collect();
    save_config(&cfg);
    with_inner(|inner| inner.cfg = cfg.clone());
    let _ = app;
    cfg
}

/// 手动跑一次任务：autoclean 或 service_check。
#[tauri::command]
pub async fn auto_run_job(app: tauri::AppHandle, job: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || match job.as_str() {
        "autoclean" => run_autoclean(&app, true),
        "service_check" => run_service_check(&app, true),
        other => Err(format!("未知任务：{other}")),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn auto_start_service(name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        run_with_retry("manual", || start_service_blocking(&name))
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|(ok, attempts, detail)| {
        if ok {
            Ok(format!("{detail}（尝试 {attempts} 次）"))
        } else {
            Err(detail)
        }
    })
}

use std::os::windows::process::CommandExt;
