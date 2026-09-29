//! 启动进程优化模块（本项目自研）
//!
//! 与「游戏进程优化」不同，本模块面向任意程序：用户指定一个目录或 exe，
//! 该程序启动时自动应用一整套高优先级配置，退出后自动还原。
//!
//! 可配置项（各自独立开关）：
//! - CPU 优先级（SetPriorityClass）
//! - CPU 亲和性（SetProcessAffinityMask）
//! - 磁盘 I/O 优先级
//! - 内存优先级
//! - GPU 调度优先级
//! - 关闭能效模式 EcoQoS（避免被系统降频调度）
//!
//! 「永久增强」通过 IFEO 的 PerfOptions 写入注册表，使 CPU / IO 优先级在
//! 进程创建瞬间由系统直接应用，重启后依然有效；取消勾选即清除。
//!
//! 后台每 3 秒轮询一次进程列表：检测到目标启动即应用，目标退出即重置状态。
//! 配置持久化到 `app.store("startup_process_optimize.json")`。

use std::collections::HashMap;
use std::panic;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sysinfo::System;
use tauri_plugin_store::StoreExt;
use winreg::enums::*;
use winreg::RegKey;

use crate::game_process_optimize::PriorityLevel;
use crate::optimization;

const STORE_FILE: &str = "startup_process_optimize.json";
const POLL_INTERVAL_SECS: u64 = 3;

// ─── 数据结构 ───

/// 单条启动优化配置
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct StartupOptimizeEntry {
    pub id: String,
    pub name: String,
    /// exe 完整路径（展示与启动用）
    #[serde(default)]
    pub exe_path: String,
    /// 进程名（不含 .exe，用于匹配运行中的进程）
    #[serde(default)]
    pub process_name: String,
    /// 是否参与自动优化
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// 永久增强：写入 IFEO，重启后仍生效
    #[serde(default)]
    pub permanent: bool,
    #[serde(default)]
    pub priority: PriorityLevel,
    /// 亲和性掩码；None 或 0 = 全部核心（排除 E 核）
    #[serde(default)]
    pub affinity_mask: Option<u64>,
    #[serde(default = "default_true")]
    pub boost_io: bool,
    #[serde(default = "default_true")]
    pub boost_gpu: bool,
    #[serde(default = "default_true")]
    pub boost_memory: bool,
    #[serde(default = "default_true")]
    pub disable_eco: bool,
}

fn default_true() -> bool {
    true
}

/// 选择文件/目录后的返回项
#[derive(Serialize, Clone)]
pub struct StartupExeInfo {
    pub path: String,
    pub process_name: String,
    pub name: String,
}

/// 单条配置的运行状态
#[derive(Serialize, Clone, Default)]
pub struct StartupStatus {
    pub id: String,
    pub running: bool,
    /// 本轮运行中是否已成功应用过优化
    pub applied: bool,
    pub pids: Vec<u32>,
    pub last_apply: Option<String>,
}

// ─── 全局状态 ───

static ENTRIES: Mutex<Option<Vec<StartupOptimizeEntry>>> = Mutex::new(None);
static GENERATION: AtomicU64 = AtomicU64::new(0);
static LOOP_RUNNING: AtomicBool = AtomicBool::new(false);
static STATUS: Mutex<Option<HashMap<String, StartupStatus>>> = Mutex::new(None);

// ─── 配置存取 ───

fn get_entries() -> Vec<StartupOptimizeEntry> {
    ENTRIES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .unwrap_or_default()
}

async fn load_persisted(app: &tauri::AppHandle) -> Vec<StartupOptimizeEntry> {
    match app.store(STORE_FILE) {
        Ok(store) => match store.get("config") {
            Some(value) => serde_json::from_value::<Vec<StartupOptimizeEntry>>(value).unwrap_or_default(),
            None => Vec::new(),
        },
        Err(e) => {
            log::warn!("[启动进程优化] 读取配置失败: {}", e);
            Vec::new()
        }
    }
}

async fn save_persisted(app: &tauri::AppHandle, entries: &[StartupOptimizeEntry]) {
    match app.store(STORE_FILE) {
        Ok(store) => {
            store.set("config", serde_json::to_value(entries).unwrap_or_default());
            if let Err(e) = store.save() {
                log::error!("[启动进程优化] 保存配置失败: {}", e);
            }
        }
        Err(e) => log::error!("[启动进程优化] 打开存储失败: {}", e),
    }
}

// ─── 进程名匹配 ───

fn strip_exe_suffix(name: &str) -> &str {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".exe") {
        &name[..name.len() - 4]
    } else {
        name
    }
}

fn find_pids_by_name(system: &System, process_name: &str) -> Vec<u32> {
    let want = strip_exe_suffix(process_name);
    if want.is_empty() {
        return Vec::new();
    }
    let mut pids = Vec::new();
    for (_, process) in system.processes() {
        if strip_exe_suffix(&process.name().to_string()).eq_ignore_ascii_case(want) {
            pids.push(process.pid().as_u32());
        }
    }
    pids
}

// ─── 优先级映射 ───

fn priority_to_class(level: PriorityLevel) -> u32 {
    match level {
        PriorityLevel::Idle => 0x0000_0040,
        PriorityLevel::BelowNormal => 0x0000_4000,
        PriorityLevel::Normal => 0x0000_0020,
        PriorityLevel::AboveNormal => 0x0000_8000,
        PriorityLevel::High => 0x0000_0080,
        PriorityLevel::Realtime => 0x0000_0100,
    }
}

/// PerfOptions CpuPriorityClass（1=低 … 6=实时）
fn priority_to_cpu_class(level: PriorityLevel) -> u32 {
    match level {
        PriorityLevel::Idle => 1,
        PriorityLevel::BelowNormal => 2,
        PriorityLevel::Normal => 3,
        PriorityLevel::AboveNormal => 4,
        PriorityLevel::High => 5,
        PriorityLevel::Realtime => 6,
    }
}

/// PerfOptions IoPriority（1=高，2=正常，3=低）
fn priority_to_io_priority(level: PriorityLevel) -> u32 {
    match level {
        PriorityLevel::Idle | PriorityLevel::BelowNormal => 3,
        PriorityLevel::Normal | PriorityLevel::AboveNormal => 2,
        PriorityLevel::High | PriorityLevel::Realtime => 1,
    }
}

fn resolve_affinity_mask(mask: Option<u64>) -> u64 {
    match mask {
        Some(m) if m > 0 => m,
        _ => {
            let num_cores = thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
            let all: u64 = if num_cores >= 64 { u64::MAX } else { (1u64 << num_cores) - 1 };
            let e_mask = crate::anticheat::get_e_core_mask();
            if e_mask != 0 {
                all & !e_mask
            } else {
                all
            }
        }
    }
}

// ─── 应用 / 还原 ───

/// 对单个进程应用该条目的全部优化项，返回是否有任意一项成功
fn apply_entry_to_pid(entry: &StartupOptimizeEntry, pid: u32) -> bool {
    let mut any = false;

    if optimization::set_process_priority_class(pid, priority_to_class(entry.priority)) {
        any = true;
    }
    if optimization::set_process_affinity(pid, resolve_affinity_mask(entry.affinity_mask)) {
        any = true;
    }
    if entry.boost_io {
        // 1 = 高优先级（视磁盘负载优先调度）
        if optimization::set_process_io_priority(pid, 1) {
            any = true;
        }
    }
    if entry.boost_memory {
        // 5 = 内存优先级最高档
        if optimization::set_process_memory_priority(pid, 5) {
            any = true;
        }
    }
    if entry.boost_gpu {
        // 1 = 高优先级 GPU 调度
        if optimization::set_process_gpu_priority(pid, 1) {
            any = true;
        }
    }
    if entry.disable_eco {
        // false = 关闭 EcoQoS，避免被系统当作后台任务降频
        if optimization::set_process_eco_qos(pid, false) {
            any = true;
        }
    }
    any
}

/// 还原单个进程：恢复普通优先级与全核心亲和性，重新启用 EcoQoS
fn restore_entry_on_pid(entry: &StartupOptimizeEntry, pid: u32) {
    let _ = optimization::set_process_priority_class(pid, priority_to_class(PriorityLevel::Normal));
    let full = {
        let num_cores = thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
        if num_cores >= 64 { u64::MAX } else { (1u64 << num_cores) - 1 }
    };
    let _ = optimization::set_process_affinity(pid, full);
    let _ = optimization::set_process_io_priority(pid, 2);
    let _ = optimization::set_process_memory_priority(pid, 2);
    let _ = optimization::set_process_gpu_priority(pid, 2);
    if entry.disable_eco {
        let _ = optimization::set_process_eco_qos(pid, true);
    }
}

// ─── IFEO（永久增强） ───

/// 归一化 IFEO 目标文件名：小写 + 补 .exe，并校验它能安全地作为注册表键名使用。
///
/// 进程名来自界面输入框（手动添加 / 从运行中进程导入），旧实现把它直接拼进
/// HKLM 的 IFEO 键路径，`foo\bar` 这类值会在 IFEO 下多开一层子键；
/// 另外 `foo` 与 `foo.exe` 归一化后本是同一个键，旧实现按原始字符串建 map，
/// 两条记录会各写各的、并且关闭其中一条时把另一条的注册表值一起删掉。
fn ifeo_exe_name(process_name: &str) -> Option<String> {
    let trimmed = process_name.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return None;
    }
    if trimmed
        .chars()
        .any(|c| matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control())
    {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    Some(if lower.ends_with(".exe") {
        lower
    } else {
        format!("{}.exe", lower)
    })
}

fn ifeo_path(process_name: &str) -> Option<String> {
    let exe = ifeo_exe_name(process_name)?;
    Some(format!(
        r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\{}\PerfOptions",
        exe
    ))
}

fn apply_ifeo(process_name: &str, level: PriorityLevel) -> Result<(), String> {
    let path = ifeo_path(process_name).ok_or_else(|| format!("进程名不能写入注册表键: {}", process_name))?;
    let (key, _) = RegKey::predef(HKEY_LOCAL_MACHINE)
        .create_subkey(&path)
        .map_err(|e| format!("创建 IFEO 键失败 ({}): {}", process_name, e))?;
    key.set_value("CpuPriorityClass", &priority_to_cpu_class(level))
        .map_err(|e| format!("写入 CpuPriorityClass 失败: {}", e))?;
    key.set_value("IoPriority", &priority_to_io_priority(level))
        .map_err(|e| format!("写入 IoPriority 失败: {}", e))?;
    Ok(())
}

fn remove_ifeo(process_name: &str) {
    let Some(path) = ifeo_path(process_name) else { return };
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let emptied = if let Ok(key) = hklm.open_subkey_with_flags(&path, KEY_ALL_ACCESS) {
        let _ = key.delete_value("CpuPriorityClass");
        let _ = key.delete_value("IoPriority");
        key.enum_values().next().is_none() && key.enum_keys().next().is_none()
    } else {
        false
    };
    // 旧实现只删这两个值，把空的 PerfOptions 键永久留在 HKLM 里堆积。
    // 这里只回收自己创建的、已经空的 PerfOptions 子键；上一层的 <foo.exe> 键
    // 可能还存有用户自己设置的 Debugger / 兼容性标志，绝不能连带删除。
    if emptied {
        if let Some(parent_path) = path.rsplit_once('\\').map(|(p, _)| p) {
            if let Ok(parent) = hklm.open_subkey_with_flags(parent_path, KEY_ALL_ACCESS) {
                let _ = parent.delete_subkey("PerfOptions");
            }
        }
    }
}

fn ifeo_is_applied(process_name: &str) -> bool {
    let Some(path) = ifeo_path(process_name) else { return false };
    if let Ok(key) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(&path) {
        if let Ok(v) = key.get_value::<u32, _>("CpuPriorityClass") {
            return v > 0;
        }
    }
    false
}

/// 同步 IFEO 与配置差异：新增/变更写入，关闭/删除清除
fn sync_ifeo(new: &[StartupOptimizeEntry], old: &[StartupOptimizeEntry]) {
    let collect = |list: &[StartupOptimizeEntry]| {
        let mut map: HashMap<String, PriorityLevel> = HashMap::new();
        for e in list {
            if !e.permanent {
                continue;
            }
            match ifeo_exe_name(&e.process_name) {
                Some(name) => {
                    // 键用归一化后的 exe 名：foo 与 foo.exe 从此是同一条
                    if let Some(prev) = map.insert(name.clone(), e.priority) {
                        log::warn!(
                            "[启动进程优化] {} 存在重复的永久配置，后一条生效: {:?} -> {:?}",
                            name,
                            prev,
                            e.priority
                        );
                    }
                }
                None => {
                    if !e.process_name.trim().is_empty() {
                        log::warn!("[启动进程优化] 进程名不适合写 IFEO，已跳过: {}", e.process_name);
                    }
                }
            }
        }
        map
    };
    let old_map = collect(old);
    let new_map = collect(new);

    for (name, level) in &new_map {
        if old_map.get(name) != Some(level) {
            if !optimization::is_admin() {
                log::info!("[启动进程优化] 非管理员，跳过 IFEO 写入: {}", name);
                continue;
            }
            match apply_ifeo(name, *level) {
                Ok(()) => log::info!("[启动进程优化] 已写入 IFEO: {}", name),
                Err(e) => log::warn!("[启动进程优化] IFEO 写入失败 {}: {}", name, e),
            }
        }
    }
    for name in old_map.keys() {
        if !new_map.contains_key(name) {
            remove_ifeo(name);
            log::info!("[启动进程优化] 已清除 IFEO: {}", name);
        }
    }
}

// ─── 状态 ───

fn update_status(id: &str, running: bool, applied: bool, pids: Vec<u32>) {
    let mut lock = STATUS.lock().unwrap_or_else(|e| e.into_inner());
    let map = lock.get_or_insert_with(HashMap::new);
    let entry = map.entry(id.to_string()).or_default();
    entry.id = id.to_string();
    entry.running = running;
    entry.applied = applied;
    entry.pids = pids;
    if running && applied {
        entry.last_apply = Some(chrono::Local::now().to_rfc3339());
    }
}

// ─── 后台监控 ───

fn monitor_loop(generation: u64) {
    let mut system = System::new();
    let mut running_map: HashMap<String, bool> = HashMap::new();

    loop {
        if GENERATION.load(Ordering::Relaxed) != generation {
            break;
        }
        thread::sleep(Duration::from_secs(POLL_INTERVAL_SECS));
        if GENERATION.load(Ordering::Relaxed) != generation {
            break;
        }

        let entries: Vec<StartupOptimizeEntry> =
            get_entries().into_iter().filter(|e| e.enabled).collect();
        if entries.is_empty() {
            continue;
        }

        system.refresh_processes();

        for entry in &entries {
            let pids = find_pids_by_name(&system, &entry.process_name);
            let is_running = !pids.is_empty();
            let was_running = running_map.get(&entry.id).copied().unwrap_or(false);

            if is_running && !was_running {
                let mut applied = false;
                for pid in &pids {
                    if apply_entry_to_pid(entry, *pid) {
                        applied = true;
                    }
                }
                update_status(&entry.id, true, applied, pids.clone());
                log::info!(
                    "[启动进程优化] {} 已启动并应用优化（{}，{} 个进程）",
                    entry.name,
                    if applied { "成功" } else { "部分失败" },
                    pids.len()
                );
            } else if !is_running && was_running {
                update_status(&entry.id, false, false, Vec::new());
                log::info!("[启动进程优化] {} 已退出，恢复原配置", entry.name);
            } else if is_running {
                let mut lock = STATUS.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(map) = lock.as_mut() {
                    if let Some(st) = map.get_mut(&entry.id) {
                        st.pids = pids.clone();
                    }
                }
            }

            running_map.insert(entry.id.clone(), is_running);
        }
    }
}

fn ensure_loop() {
    let has_enabled = get_entries().iter().any(|e| e.enabled);
    let running = LOOP_RUNNING.load(Ordering::Relaxed);
    if has_enabled == running {
        return;
    }
    let gen = GENERATION.fetch_add(1, Ordering::Relaxed) + 1;
    if has_enabled {
        LOOP_RUNNING.store(true, Ordering::Relaxed);
        thread::spawn(move || {
            let _ = panic::catch_unwind(|| monitor_loop(gen));
            LOOP_RUNNING.store(false, Ordering::Relaxed);
        });
        log::info!("[启动进程优化] 后台监控线程已启动");
    } else {
        LOOP_RUNNING.store(false, Ordering::Relaxed);
        log::info!("[启动进程优化] 后台监控线程已停止");
    }
}

// ─── 初始化 ───

pub async fn init(app: tauri::AppHandle) -> Result<(), String> {
    let entries = load_persisted(&app).await;
    {
        let mut lock = ENTRIES.lock().map_err(|e| e.to_string())?;
        *lock = Some(entries);
    }
    sync_ifeo(&get_entries(), &[]);
    ensure_loop();
    Ok(())
}

// ─── Tauri 命令 ───

#[tauri::command]
pub async fn get_startup_optimize_configs() -> Result<Vec<StartupOptimizeEntry>, String> {
    Ok(get_entries())
}

#[tauri::command]
pub async fn save_startup_optimize_configs(
    app: tauri::AppHandle,
    configs: Vec<StartupOptimizeEntry>,
) -> Result<(), String> {
    let old = get_entries();
    sync_ifeo(&configs, &old);
    save_persisted(&app, &configs).await;
    {
        let mut lock = ENTRIES.lock().map_err(|e| e.to_string())?;
        *lock = Some(configs);
    }
    ensure_loop();
    Ok(())
}

/// 选择一个 exe 文件
#[tauri::command]
pub async fn select_startup_executable() -> Option<StartupExeInfo> {
    let file = rfd::FileDialog::new()
        .set_title("选择要优化的程序")
        .add_filter("可执行文件", &["exe"])
        .pick_file()?;
    Some(exe_info_from_path(&file.to_string_lossy()))
}

/// 选择一个目录，返回其中的全部 exe
#[tauri::command]
pub async fn select_startup_directory() -> Vec<StartupExeInfo> {
    let Some(dir) = rfd::FileDialog::new().set_title("选择程序目录").pick_folder() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for item in rd.flatten() {
            let path = item.path();
            if path.is_file() {
                if let Some(ext) = path.extension() {
                    if ext.to_string_lossy().eq_ignore_ascii_case("exe") {
                        out.push(exe_info_from_path(&path.to_string_lossy()));
                    }
                }
            }
        }
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

fn exe_info_from_path(path: &str) -> StartupExeInfo {
    let p = std::path::Path::new(path);
    let file_name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let process_name = strip_exe_suffix(&file_name).to_string();
    let name = if process_name.is_empty() { file_name.clone() } else { process_name.clone() };
    StartupExeInfo {
        path: path.to_string(),
        process_name,
        name,
    }
}

/// 立即对指定条目应用一次优化（对其当前运行的进程）
#[tauri::command]
pub async fn apply_startup_optimize_now(id: String) -> Result<bool, String> {
    let Some(entry) = get_entries().into_iter().find(|e| e.id == id) else {
        return Err("未找到该配置".to_string());
    };
    let mut system = System::new();
    system.refresh_processes();
    let pids = find_pids_by_name(&system, &entry.process_name);
    if pids.is_empty() {
        return Ok(false);
    }
    let mut applied = false;
    for pid in &pids {
        if apply_entry_to_pid(&entry, *pid) {
            applied = true;
        }
    }
    update_status(&id, true, applied, pids);
    Ok(applied)
}

/// 立即还原指定条目的进程配置
#[tauri::command]
pub async fn restore_startup_optimize_now(id: String) -> Result<bool, String> {
    let Some(entry) = get_entries().into_iter().find(|e| e.id == id) else {
        return Err("未找到该配置".to_string());
    };
    let mut system = System::new();
    system.refresh_processes();
    let pids = find_pids_by_name(&system, &entry.process_name);
    for pid in &pids {
        restore_entry_on_pid(&entry, *pid);
    }
    update_status(&id, !pids.is_empty(), false, pids);
    Ok(true)
}

#[tauri::command]
pub fn get_startup_optimize_status() -> Vec<StartupStatus> {
    let lock = STATUS.lock().unwrap_or_else(|e| e.into_inner());
    lock.as_ref().map(|m| m.values().cloned().collect()).unwrap_or_default()
}

#[tauri::command]
pub fn check_startup_optimize_admin() -> bool {
    optimization::is_admin()
}

/// 查询某进程的 IFEO 是否已写入（用于界面展示"永久增强"实际状态）
#[tauri::command]
pub fn get_startup_ifeo_state(process_name: String) -> bool {
    ifeo_is_applied(&process_name)
}

/// 启动指定条目的 exe（用于界面"启动并优化"按钮）
///
/// 启动后由后台监控线程在 3 秒内检测到进程出现并自动应用优化。
#[tauri::command]
pub async fn launch_startup_entry(id: String) -> Result<(), String> {
    let entry = get_entries()
        .into_iter()
        .find(|e| e.id == id)
        .ok_or_else(|| "未找到该配置".to_string())?;
    if entry.exe_path.is_empty() {
        return Err("未配置程序路径，无法从这里启动".to_string());
    }
    let exe_path = std::path::PathBuf::from(&entry.exe_path);
    if !exe_path.exists() {
        return Err(format!("程序不存在: {}", entry.exe_path));
    }
    // 工作目录设为 exe 所在目录，避免游戏/程序因相对路径找不到资源
    let work_dir = exe_path
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| std::path::PathBuf::from(""));
    std::process::Command::new(&exe_path)
        .current_dir(&work_dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("启动失败: {}", e))?;
    log::info!("[启动进程优化] 用户手动启动并等待优化: {}", entry.exe_path);
    Ok(())
}
