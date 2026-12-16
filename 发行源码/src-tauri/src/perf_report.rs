//! 游戏性能会话报告：需求 25（显卡驱动版本性能对比）与需求 30（游戏启动前后性能对比）。
//!
//! 口径：
//! - 采样线程 1 秒一拍 —— 1s 是 game_fps 显示统计窗口（FPS_DISPLAY_WINDOW_MS）的
//!   整数倍，二者同拍才不会被"读到上一拍 / 跳过一拍"丢样（见 SAMPLE_MS），
//!   帧率直接读 game_fps 的缓存值（取不到就是 null），
//!   CPU / 内存取自 sysinfo（CPU 与任务管理器同为全局占用，内存为系统已用 MB），
//!   温度为 sysinfo Components 里所有组件的最大值（没有可读传感器时 null），
//!   驱动版本取 NVAPI 的显示驱动版本（非 NVIDIA 或读取失败时为空串）。
//! - 聚合时 fps 为 null 的样本一律排除在均值之外；一条有效帧率样本都没有时
//!   avgFps / low1 / low01 返回 null，不拿 0 冒充。
//! - 「变化在误差范围内」的判定阈值是 ±3%，属于帧率测量噪声量级。
//!
//! 安全边界：
//! - 只读系统数据。唯一的写操作是自己的会话文件
//!   %LOCALAPPDATA%/LunathBox/perf/sessions.jsonl（每行一条，最多保留最近 200 条）。
//! - 不结束任何进程、不改任何系统设置；录制可随时停止，停止只影响本模块自己的线程。

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use sysinfo::{Components, CpuRefreshKind, System};

/// 采样间隔（毫秒）：取显示 FPS 统计窗口的整数倍（当前 500ms × 2 = 1s）。
/// game_fps 每 FPS_DISPLAY_WINDOW_MS 往原子量里发布一次读数，
/// 采样周期与它成整数倍关系，相位才只会缓慢漂移而不会"两次读到同一个读数、
/// 或者一整次发布被跳过"（原来写死 1000，窗口一改就悄悄失配）。
const SAMPLE_MS: u64 = crate::game_fps::FPS_DISPLAY_WINDOW_MS * 2;
/// 会话文件最多保留的条数
const SESSION_MAX: usize = 200;
/// 单个会话最多落在内存/磁盘上的样本数（1 秒一拍 = 1 小时），
/// sampleCount 仍记录实际采样总数，避免超长会话把文件撑爆
const SAMPLES_MAX: usize = 3600;
/// 允许的会话阶段
const STAGES: [&str; 3] = ["before", "during", "after"];
/// 判定「变化在误差范围内」的帧率百分比阈值
const NOISE_PCT: f32 = 3.0;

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
        .join("perf")
}

fn sessions_path() -> PathBuf {
    data_dir().join("sessions.jsonl")
}

/// 单个采样点
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PerfSample {
    /// 相对会话开始的毫秒数
    pub t: i64,
    pub fps: Option<u32>,
    pub low1: Option<u32>,
    pub low01: Option<u32>,
    /// 系统 CPU 占用（%）
    pub cpu: Option<f32>,
    /// 系统已用内存（MB）
    pub mem_mb: Option<f32>,
    /// 组件温度最大值（℃）
    pub temp_c: Option<f32>,
}

/// 一次性能会话
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PerfSession {
    pub id: String,
    pub name: String,
    /// 游戏名（前后对比按它配对）
    pub game: String,
    /// before | during | after
    pub stage: String,
    /// 开始时间（Unix 毫秒）
    pub started_at: i64,
    /// 结束时间（Unix 毫秒），录制中为 0
    pub ended_at: i64,
    pub duration_sec: u64,
    /// 驱动版本，例如 566.36；取不到为空串
    pub driver: String,
    /// 采样明细（最多 SAMPLES_MAX 条）
    pub samples: Vec<PerfSample>,
    /// 实际采样总数
    pub sample_count: usize,
    pub avg_fps: Option<f32>,
    pub low1: Option<f32>,
    pub low01: Option<f32>,
    pub cpu_avg: Option<f32>,
    pub mem_peak: Option<f32>,
    pub temp_max: Option<f32>,
    pub notes: String,
}

/// 按驱动版本分组的性能汇总
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DriverGroup {
    /// 驱动版本；无驱动信息时统一归到「未知」
    pub driver: String,
    /// 该驱动下的会话数
    pub sessions: usize,
    pub avg_fps: Option<f32>,
    pub low1: Option<f32>,
    pub low01: Option<f32>,
    /// 该驱动下的最好平均帧
    pub best_avg_fps: Option<f32>,
    /// 该驱动最后一次会话的开始时间（Unix 毫秒）
    pub last_at: i64,
}

/// 同一游戏「启动/加速前」与「加速中」的对比结论
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BeforeAfter {
    pub game: String,
    pub before: PerfSession,
    pub during: PerfSession,
    /// 平均帧变化（%，正数为提升）
    pub fps_delta: Option<f32>,
    /// 1% 低帧变化（%，正数为提升）
    pub low1_delta: Option<f32>,
    /// CPU 占用变化（百分点）
    pub cpu_delta: Option<f32>,
    /// 内存峰值变化（MB）
    pub mem_delta: Option<f32>,
    /// 中文一句话结论
    pub verdict: String,
}

/// 正在录制的会话摘要（供前端轮询）
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ActiveCapture {
    pub id: String,
    pub name: String,
    pub game: String,
    pub stage: String,
    pub started_at: i64,
    pub sample_count: usize,
}

/// 录制中的内部状态
struct Capture {
    id: String,
    name: String,
    game: String,
    stage: String,
    started_at: i64,
    driver: String,
    samples: VecDeque<PerfSample>,
    /// 实际采样总数（samples 可能被裁剪）
    total_samples: usize,
    stop: Arc<AtomicBool>,
}

impl Capture {
    fn push(&mut self, sample: PerfSample) {
        self.total_samples += 1;
        if self.samples.len() >= SAMPLES_MAX {
            self.samples.pop_front();
        }
        self.samples.push_back(sample);
    }
}

static ACTIVE: Mutex<Option<Capture>> = Mutex::new(None);

fn lock_active() -> MutexGuard<'static, Option<Capture>> {
    ACTIVE.lock().unwrap_or_else(|e| e.into_inner())
}

/// 取出正在录制的会话，并通知采样线程退出
fn take_active() -> Option<Capture> {
    let cap = lock_active().take();
    if let Some(c) = &cap {
        c.stop.store(true, Ordering::SeqCst);
    }
    cap
}

// ====================== 采样 ======================

/// 采样器：sysinfo 的 CPU 占用需要两次刷新之间有时间差，所以复用同一个 System
struct Sampler {
    sys: System,
    components: Components,
}

impl Sampler {
    fn new() -> Self {
        let mut sys = System::new();
        sys.refresh_cpu_specifics(CpuRefreshKind::everything());
        sys.refresh_memory();
        Self {
            sys,
            components: Components::new_with_refreshed_list(),
        }
    }

    fn sample(&mut self, t: i64) -> PerfSample {
        self.sys.refresh_cpu_specifics(CpuRefreshKind::everything());
        self.sys.refresh_memory();
        self.components.refresh_list();

        let cpu = {
            let v = self.sys.global_cpu_info().cpu_usage();
            if v.is_finite() {
                Some(round1(v))
            } else {
                None
            }
        };
        let mem_mb = {
            let bytes = self.sys.used_memory();
            if bytes > 0 {
                Some(round1(bytes as f32 / 1024.0 / 1024.0))
            } else {
                None
            }
        };
        // 组件温度取所有可读传感器的最大值；sysinfo 读不到时返回 NaN
        let mut temp_max: Option<f32> = None;
        for c in self.components.list() {
            let v = c.temperature();
            if v.is_finite() && v > 0.0 {
                temp_max = Some(match temp_max {
                    Some(m) => m.max(v),
                    None => v,
                });
            }
        }

        PerfSample {
            t,
            fps: crate::game_fps::get_cached_fps(),
            low1: crate::game_fps::get_cached_1low_fps(),
            low01: crate::game_fps::get_cached_01low_fps(),
            cpu,
            mem_mb,
            temp_c: temp_max.map(round1),
        }
    }
}

/// 驱动版本；非 NVIDIA 或读取失败返回空串
fn read_driver_version() -> String {
    match crate::nvapi::get_nvidia_driver_version() {
        Ok(info) if info.version != 0 => {
            format!("{}.{:02}", info.version / 100, info.version % 100)
        }
        _ => String::new(),
    }
}

fn spawn_sampler(id: String, stop: Arc<AtomicBool>, started_at: i64) {
    let _ = std::thread::spawn(move || {
        let mut sampler = Sampler::new();
        while !stop.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(SAMPLE_MS));
            if stop.load(Ordering::SeqCst) {
                break;
            }
            let sample = sampler.sample(now_ms() - started_at);
            let mut guard = lock_active();
            match guard.as_mut() {
                Some(cur) if cur.id == id => cur.push(sample),
                // 会话已被替换或停止，线程自行退出
                _ => break,
            }
        }
    });
}

// ====================== 聚合 ======================

fn round1(v: f32) -> f32 {
    (v * 10.0).round() / 10.0
}

fn mean(values: &[f32]) -> Option<f32> {
    if values.is_empty() {
        return None;
    }
    let sum: f32 = values.iter().sum();
    Some(round1(sum / values.len() as f32))
}

/// 聚合结果：(均值帧, low1, low01, CPU 均值, 内存峰值, 温度峰值)；每项无样本时为 None。
type PerfAggregates = (
    Option<f32>,
    Option<f32>,
    Option<f32>,
    Option<f32>,
    Option<f32>,
    Option<f32>,
);

/// 均值只统计有值的样本；一条都没有时返回 None
fn aggregate(samples: &[PerfSample]) -> PerfAggregates {
    let fps: Vec<f32> = samples
        .iter()
        .filter_map(|s| s.fps.map(|v| v as f32))
        .collect();
    let low1: Vec<f32> = samples
        .iter()
        .filter_map(|s| s.low1.map(|v| v as f32))
        .collect();
    let low01: Vec<f32> = samples
        .iter()
        .filter_map(|s| s.low01.map(|v| v as f32))
        .collect();
    let cpu: Vec<f32> = samples.iter().filter_map(|s| s.cpu).collect();
    let mem_peak = samples
        .iter()
        .filter_map(|s| s.mem_mb)
        .fold(None::<f32>, |acc, v| Some(acc.map_or(v, |m: f32| m.max(v))));
    let temp_max = samples
        .iter()
        .filter_map(|s| s.temp_c)
        .fold(None::<f32>, |acc, v| Some(acc.map_or(v, |m: f32| m.max(v))));
    (
        mean(&fps),
        mean(&low1),
        mean(&low01),
        mean(&cpu),
        mem_peak.map(round1),
        temp_max.map(round1),
    )
}

fn finalize(cap: Capture) -> PerfSession {
    let ended_at = now_ms();
    let samples: Vec<PerfSample> = cap.samples.into_iter().collect();
    let (avg_fps, low1, low01, cpu_avg, mem_peak, temp_max) = aggregate(&samples);
    let notes = if avg_fps.is_none() {
        "本次会话没有采到有效帧率（游戏可能未在前台或帧率监控未开启），CPU/内存/温度仍然有效"
            .to_string()
    } else {
        String::new()
    };
    PerfSession {
        id: cap.id,
        name: cap.name,
        game: cap.game,
        stage: cap.stage,
        started_at: cap.started_at,
        ended_at,
        duration_sec: ((ended_at - cap.started_at).max(0) as u64) / 1000,
        driver: cap.driver,
        samples,
        sample_count: cap.total_samples,
        avg_fps,
        low1,
        low01,
        cpu_avg,
        mem_peak,
        temp_max,
        notes,
    }
}

// ====================== 落盘 ======================

/// 读取全部会话；坏行直接跳过，不影响其余记录
fn load_sessions() -> Vec<PerfSession> {
    let file = match File::open(sessions_path()) {
        Ok(f) => f,
        Err(_) => return Vec::new(),
    };
    let mut list = Vec::new();
    for line in BufReader::new(file).lines() {
        let Ok(line) = line else { continue };
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if let Ok(s) = serde_json::from_str::<PerfSession>(line) {
            list.push(s);
        }
    }
    list
}

fn save_sessions(list: &[PerfSession]) -> Result<(), String> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建性能记录目录失败：{e}"))?;
    let mut buf = String::new();
    for s in list {
        let line = serde_json::to_string(s).map_err(|e| format!("序列化性能会话失败：{e}"))?;
        buf.push_str(&line);
        buf.push('\n');
    }
    let tmp = dir.join("sessions.jsonl.tmp");
    std::fs::write(&tmp, buf).map_err(|e| format!("写入性能记录失败：{e}"))?;
    std::fs::rename(&tmp, sessions_path()).map_err(|e| format!("替换性能记录文件失败：{e}"))
}

/// 追加一条会话并按开始时间保留最近 SESSION_MAX 条
fn persist_session(session: &PerfSession) -> Result<(), String> {
    let mut list = load_sessions();
    list.retain(|s| s.id != session.id);
    list.push(session.clone());
    list.sort_by_key(|a| a.started_at);
    if list.len() > SESSION_MAX {
        let drop = list.len() - SESSION_MAX;
        list.drain(0..drop);
    }
    save_sessions(&list)
}

fn emit_finished(app: &tauri::AppHandle, session: &PerfSession) {
    use tauri::Emitter;
    let _ = app.emit("perf-session-finished", session.clone());
}

// ====================== 命令 ======================

/// 开始一次性能会话；stage 只接受 before / during / after。
/// 已有会话在跑时先把旧会话停掉并写盘，不会静默丢弃数据。
#[tauri::command]
pub async fn perf_start(
    app: tauri::AppHandle,
    name: String,
    game: String,
    stage: String,
) -> Result<PerfSession, String> {
    let stage = stage.trim().to_ascii_lowercase();
    if !STAGES.contains(&stage.as_str()) {
        return Err(format!(
            "未知的会话阶段：{stage}（只支持 before / during / after）"
        ));
    }
    let game = game.trim().to_string();
    if game.is_empty() {
        return Err("游戏名不能为空".to_string());
    }
    let mut name = name.trim().to_string();
    if name.is_empty() {
        name = format!("{game} 性能会话");
    }

    if let Some(old) = take_active() {
        let session = finalize(old);
        if let Err(e) = persist_session(&session) {
            log::warn!("性能会话写盘失败：{e}");
        }
        emit_finished(&app, &session);
    }

    let driver = read_driver_version();
    let id = uuid::Uuid::new_v4().to_string();
    let started_at = now_ms();
    let stop = Arc::new(AtomicBool::new(false));

    let snapshot = PerfSession {
        id: id.clone(),
        name: name.clone(),
        game: game.clone(),
        stage: stage.clone(),
        started_at,
        ended_at: 0,
        duration_sec: 0,
        driver: driver.clone(),
        samples: Vec::new(),
        sample_count: 0,
        avg_fps: None,
        low1: None,
        low01: None,
        cpu_avg: None,
        mem_peak: None,
        temp_max: None,
        notes: "录制中".to_string(),
    };

    {
        let mut guard = lock_active();
        *guard = Some(Capture {
            id: id.clone(),
            name,
            game,
            stage,
            started_at,
            driver,
            samples: VecDeque::with_capacity(64),
            total_samples: 0,
            stop: Arc::clone(&stop),
        });
    }
    spawn_sampler(id, stop, started_at);
    Ok(snapshot)
}

/// 停止当前会话并写盘，返回聚合后的完整会话
#[tauri::command]
pub async fn perf_stop() -> Result<PerfSession, String> {
    let cap = take_active().ok_or_else(|| "当前没有正在进行的性能会话".to_string())?;
    let mut session = finalize(cap);
    if let Err(e) = persist_session(&session) {
        log::warn!("性能会话写盘失败：{e}");
        session.notes = format!("{}（写盘失败：{e}）", session.notes)
            .trim()
            .to_string();
    }
    Ok(session)
}

/// 历史会话，按开始时间倒序
#[tauri::command]
pub async fn perf_list(limit: Option<usize>) -> Result<Vec<PerfSession>, String> {
    let mut list = load_sessions();
    list.sort_by_key(|a| std::cmp::Reverse(a.started_at));
    let n = limit.unwrap_or(50).clamp(1, SESSION_MAX);
    list.truncate(n);
    Ok(list)
}

/// 删除一条会话；返回是否真的删掉了
#[tauri::command]
pub async fn perf_delete(id: String) -> Result<bool, String> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err("会话 id 不能为空".to_string());
    }
    if lock_active().as_ref().map(|c| c.id == id).unwrap_or(false) {
        return Err("该会话正在录制中，请先停止再删除".to_string());
    }
    let mut list = load_sessions();
    let before = list.len();
    list.retain(|s| s.id != id);
    if list.len() == before {
        return Ok(false);
    }
    save_sessions(&list)?;
    Ok(true)
}

/// 分组过程的累加器：只收有效值，最后再求均值
#[derive(Default)]
struct GroupAcc {
    sessions: usize,
    fps: Vec<f32>,
    low1: Vec<f32>,
    low01: Vec<f32>,
    best_avg_fps: Option<f32>,
    last_at: i64,
}

/// 按驱动版本分组对比；组的顺序按最后一次会话时间倒序
#[tauri::command]
pub async fn perf_driver_compare() -> Result<Vec<DriverGroup>, String> {
    let list = load_sessions();
    let mut acc: HashMap<String, GroupAcc> = HashMap::new();

    for s in &list {
        let key = if s.driver.trim().is_empty() {
            "未知".to_string()
        } else {
            s.driver.clone()
        };
        let a = acc.entry(key).or_default();
        a.sessions += 1;
        a.last_at = a.last_at.max(s.started_at);
        if let Some(v) = s.avg_fps {
            a.fps.push(v);
            a.best_avg_fps = Some(a.best_avg_fps.map_or(v, |m: f32| m.max(v)));
        }
        if let Some(v) = s.low1 {
            a.low1.push(v);
        }
        if let Some(v) = s.low01 {
            a.low01.push(v);
        }
    }

    let mut groups: Vec<DriverGroup> = acc
        .into_iter()
        .map(|(driver, a)| DriverGroup {
            driver,
            sessions: a.sessions,
            avg_fps: mean(&a.fps),
            low1: mean(&a.low1),
            low01: mean(&a.low01),
            best_avg_fps: a.best_avg_fps.map(round1),
            last_at: a.last_at,
        })
        .collect();

    // 同一时间戳的组按驱动版本号排序，保证结果稳定
    groups.sort_by(|a, b| {
        b.last_at
            .cmp(&a.last_at)
            .then_with(|| a.driver.cmp(&b.driver))
    });
    Ok(groups)
}

/// 同一游戏最近一条 before 与最近一条 during 的对比
#[tauri::command]
pub async fn perf_before_after(game: String) -> Result<Option<BeforeAfter>, String> {
    let game = game.trim().to_string();
    if game.is_empty() {
        return Err("游戏名不能为空".to_string());
    }
    let list = load_sessions();
    let latest = |stage: &str| {
        list.iter()
            .filter(|s| s.stage == stage && s.game.eq_ignore_ascii_case(&game))
            .max_by_key(|s| s.started_at)
            .cloned()
    };
    let (Some(before), Some(during)) = (latest("before"), latest("during")) else {
        return Ok(None);
    };

    let fps_delta = pct_delta(before.avg_fps, during.avg_fps);
    let low1_delta = pct_delta(before.low1, during.low1);
    let cpu_delta = abs_delta(before.cpu_avg, during.cpu_avg);
    let mem_delta = abs_delta(before.mem_peak, during.mem_peak);
    let verdict = build_verdict(fps_delta, low1_delta);

    Ok(Some(BeforeAfter {
        game,
        before,
        during,
        fps_delta,
        low1_delta,
        cpu_delta,
        mem_delta,
        verdict,
    }))
}

/// 相对变化（%）；基准缺失或为 0 时返回 None
fn pct_delta(from: Option<f32>, to: Option<f32>) -> Option<f32> {
    let (from, to) = (from?, to?);
    if from.abs() < f32::EPSILON {
        return None;
    }
    Some(round1((to - from) / from * 100.0))
}

/// 绝对变化（原单位：CPU 百分点 / 内存 MB）
fn abs_delta(from: Option<f32>, to: Option<f32>) -> Option<f32> {
    Some(round1(to? - from?))
}

fn build_verdict(fps_delta: Option<f32>, low1_delta: Option<f32>) -> String {
    match fps_delta {
        None => "缺少两侧的有效帧率数据，无法给出结论".to_string(),
        Some(d) if d.abs() < NOISE_PCT => {
            format!("变化在误差范围内（平均帧 {:+.1}%）", d)
        }
        Some(d) => {
            let dir = if d > 0.0 { "提升" } else { "下降" };
            let mut text = format!("加速后平均帧{} {:.0}%", dir, d.abs());
            match low1_delta {
                Some(l) => {
                    let dir = if l >= 0.0 { "提升" } else { "下降" };
                    text.push_str(&format!("，1% 低帧{} {:.0}%", dir, l.abs()));
                }
                None => text.push_str("，1% 低帧数据不足"),
            }
            text
        }
    }
}

/// 当前是否有会话在录制
#[tauri::command]
pub async fn perf_state() -> Result<Option<ActiveCapture>, String> {
    let guard = lock_active();
    Ok(guard.as_ref().map(|c| ActiveCapture {
        id: c.id.clone(),
        name: c.name.clone(),
        game: c.game.clone(),
        stage: c.stage.clone(),
        started_at: c.started_at,
        sample_count: c.total_samples,
    }))
}

/// 给远端指令用的单行摘要：最近一次性能会话的平均帧
pub fn perf_remote_summary_line() -> Result<String, String> {
    let list = load_sessions();
    match list.last() {
        Some(s) => match s.avg_fps {
            Some(f) => Ok(format!("最近一次会话《{}》平均帧 {:.0}", s.name, f)),
            None => Ok(format!("最近一次会话《{}》没有有效帧率", s.name)),
        },
        None => Ok("还没有性能会话记录".to_string()),
    }
}

// ====================== 聚合与结论自检 ======================

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(
        fps: Option<u32>,
        low1: Option<u32>,
        cpu: Option<f32>,
        mem: Option<f32>,
    ) -> PerfSample {
        PerfSample {
            t: 0,
            fps,
            low1,
            low01: low1.map(|v| v / 2),
            cpu,
            mem_mb: mem,
            temp_c: None,
        }
    }

    /// 没有有效帧率时不能编数字，六个聚合项都要是 None。
    #[test]
    fn aggregate_handles_empty_and_missing() {
        let e = aggregate(&[]);
        assert!(
            e.0.is_none()
                && e.1.is_none()
                && e.2.is_none()
                && e.3.is_none()
                && e.4.is_none()
                && e.5.is_none(),
            "空样本的六项聚合结果必须全是 None"
        );
        let only_cpu = aggregate(&[sample(None, None, Some(12.0), Some(100.0))]);
        assert!(only_cpu.0.is_none(), "没有帧率时平均帧必须是 None");
        assert!(only_cpu.3.is_some(), "有 CPU 采样时 CPU 均值必须有值");
    }

    #[test]
    fn aggregate_computes_from_valid_samples() {
        let list = [
            sample(Some(100), Some(80), Some(10.0), Some(200.0)),
            sample(Some(200), Some(120), Some(20.0), Some(400.0)),
            sample(None, None, None, None),
        ];
        let r = aggregate(&list);
        assert_eq!(r.0, Some(150.0), "平均帧应只算有效样本");
        assert_eq!(r.1, Some(100.0), "1% 低帧应只算有效样本");
        assert_eq!(r.3, Some(15.0));
        assert_eq!(r.4, Some(400.0), "内存峰值应取最大值");
    }

    /// 前后对比结论：噪声内不夸大，明显变化才下判断。
    #[test]
    fn verdict_reflects_change() {
        let noise = build_verdict(Some(0.5), Some(0.4));
        assert!(noise.contains("误差范围"), "小幅变化要说在误差内：{noise}");

        let up = build_verdict(Some(12.0), Some(8.0));
        assert!(up.contains("提升"), "上升要说提升：{up}");
        assert!(up.contains('+') || up.contains("12"), "要带上数字：{up}");

        let down = build_verdict(Some(-15.0), Some(-20.0));
        assert!(down.contains("下降"), "下降要说下降：{down}");

        let none = build_verdict(None, None);
        assert!(none.contains("无法给出结论"), "缺数据要直说：{none}");
    }
}
