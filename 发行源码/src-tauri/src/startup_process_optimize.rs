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
//! - 系统 GPU 调度：把该 exe 登记进 Windows「设置 → 显示 → 图形」并选高性能 GPU
//!
//! 「永久增强」通过 IFEO 的 PerfOptions 写入注册表，使 CPU / IO 优先级在
//! 进程创建瞬间由系统直接应用，重启后依然有效；取消勾选即清除。
//! 图形首选项本身就是注册表项（HKCU 的 UserGpuPreferences），系统只在进程
//! 创建时读取一次，所以写入必须发生在启动之前；未勾选「永久增强」时，
//! 监控线程发现进程退出就把这条值删掉（原本是用户自己设过的值则写回原值）。
//! 改动前的原值记在 `app_data_dir/gpu-pref-backup.json`：本机图形设置里
//! 常有用户手动设过的高性能条目，只有落盘的备份才能既回收我们的残留、又不误删用户的设置。
//!
//! 后台每 3 秒轮询一次进程列表：检测到目标启动即应用，目标退出即重置状态。
//! 配置持久化到 `app.store("startup_process_optimize.json")`。

use std::collections::{HashMap, HashSet};
use std::panic;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sysinfo::System;
use tauri::Manager;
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
    /// GPU 调度：在 Windows「图形设置」里把该 exe 设为「高性能」首选 GPU。
    /// 未勾选「永久增强」时，进程退出后把注册表恢复原样（原本没有值就删掉）。
    #[serde(default)]
    pub gpu_pref: bool,
}

fn default_true() -> bool {
    true
}

/// 选择文件/目录后的返回项
#[derive(Serialize, Clone)]
pub struct StartupExeInfo {
    pub path: String,
    pub process_name: String,
    // 前端 GameExecutableInfo 用的是 game_name；这里必须显式改名，
    // 否则 serde 输出 "name"，前端拿到 undefined，新增条目 name 为空，
    // 保存时被 save_game_optimize_configs 的空名过滤丢掉，表现为“添加后刷新即消失”。
    #[serde(rename = "game_name")]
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

/// 「一键清空永久优化」的可见结果，避免把部分失败误报成成功。
#[derive(Serialize, Clone, Default)]
pub struct ClearPermanentResult {
    pub startup_entries: usize,
    pub game_entries: usize,
    pub failed: Vec<String>,
    pub message: String,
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
            Some(value) => {
                serde_json::from_value::<Vec<StartupOptimizeEntry>>(value).unwrap_or_default()
            }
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
    for process in system.processes().values() {
        let name = process.name().to_string();
        // 受保护的系统关键进程（explorer / dwm / RuntimeBroker 等）一律跳过，
        // 不进入优先级 / 亲和性 / IO / 内存 / GPU / Eco 应用与还原路径。
        if optimization::is_protected_system_process(&name) {
            log::warn!(
                "[启动进程优化] 受保护的系统关键进程已跳过: {} (PID {})",
                name,
                process.pid().as_u32()
            );
            continue;
        }
        if strip_exe_suffix(&name).eq_ignore_ascii_case(want) {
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
            let num_cores = thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(4);
            let all: u64 = if num_cores >= 64 {
                u64::MAX
            } else {
                (1u64 << num_cores) - 1
            };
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
        let num_cores = thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4);
        if num_cores >= 64 {
            u64::MAX
        } else {
            (1u64 << num_cores) - 1
        }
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
    if trimmed.chars().any(|c| {
        matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control()
    }) {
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
    let path = ifeo_path(process_name)
        .ok_or_else(|| format!("进程名不能写入注册表键: {}", process_name))?;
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
    let Some(path) = ifeo_path(process_name) else {
        return;
    };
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
    let Some(path) = ifeo_path(process_name) else {
        return false;
    };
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
                        log::warn!(
                            "[启动进程优化] 进程名不适合写 IFEO，已跳过: {}",
                            e.process_name
                        );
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

// ─── 系统 GPU 调度（Windows 图形设置里的「首选图形处理器」） ───
//
// 系统与 IFEO 是两套东西：这里是 HKCU\Software\Microsoft\DirectX\UserGpuPreferences，
// 值名 = exe 的完整路径，值数据 = "GpuPreference=2;"（1=省电，2=高性能，0/不存在=系统默认）。
// 系统在**创建进程时**读取它，所以必须在启动前写好，进程跑起来再写已经来不及了；
// 运行期能改的是 set_process_gpu_priority（调度优先级），两者互补。

const GPU_PREF_KEY: &str = r"Software\Microsoft\DirectX\UserGpuPreferences";
const GPU_PREF_HIGH: &str = "GpuPreference=2;";

/// 一条我们替用户改过的 exe：改动前的原值（None = 原本没有这条值，恢复时应删除）。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
struct GpuPrefRecord {
    /// 登记时的原样路径（注册表值名大小写不敏感，但图形设置里按这个显示）
    path: String,
    /// 我们写入之前的值；null 表示原本没有这条值
    prev: Option<String>,
}

type GpuPrefLedger = HashMap<String, GpuPrefRecord>;

/// 已替用户改过的 exe → 原值。**落盘**到 app_data_dir/gpu-pref-backup.json。
/// 必须落盘：这台机器上用户自己在图形设置里手动设过十几条 `GpuPreference=2;`，
/// 只在内存里记的话，重启后就把它们当成"上次没退干净的残留"删掉了——那是改用户的设置，
/// 不是恢复原样。有了备份表，残留能精确回滚，不属于我们的值一律不碰。
static GPU_PREF_LEDGER: Mutex<Option<GpuPrefLedger>> = Mutex::new(None);
/// 备份表写在应用数据目录里，需要一个 AppHandle（init 时存下，监控线程也能用）
static GPU_PREF_APP: OnceLock<tauri::AppHandle> = OnceLock::new();
const GPU_PREF_BACKUP_FILE: &str = "gpu-pref-backup.json";

fn gpu_ledger_lock() -> std::sync::MutexGuard<'static, Option<GpuPrefLedger>> {
    let mut lock = GPU_PREF_LEDGER.lock().unwrap_or_else(|e| e.into_inner());
    if lock.is_none() {
        *lock = Some(
            gpu_ledger_file()
                .and_then(|p| std::fs::read_to_string(p).ok())
                .and_then(|s| serde_json::from_str::<GpuPrefLedger>(&s).ok())
                .unwrap_or_default(),
        );
    }
    lock
}

fn gpu_ledger_file() -> Option<std::path::PathBuf> {
    let dir = GPU_PREF_APP.get()?.path().app_data_dir().ok()?;
    if std::fs::create_dir_all(&dir).is_err() {
        return None;
    }
    Some(dir.join(GPU_PREF_BACKUP_FILE))
}

fn gpu_ledger_persist(map: &GpuPrefLedger) {
    let Some(file) = gpu_ledger_file() else {
        return;
    };
    let Ok(json) = serde_json::to_string_pretty(map) else {
        return;
    };
    if let Err(e) = std::fs::write(&file, json) {
        log::warn!("[启动进程优化] 图形设置备份表写入失败: {}", e);
    }
}

fn gpu_ledger_put(exe_path: &str, prev: Option<String>) {
    let snapshot = {
        let mut lock = gpu_ledger_lock();
        let map = lock.get_or_insert_with(HashMap::new);
        // 已有记录就保留最早的原值：中途重复应用不该把"我们写的高性能"记成原值
        if map.contains_key(&gpu_pref_id(exe_path)) {
            return;
        }
        map.insert(
            gpu_pref_id(exe_path),
            GpuPrefRecord {
                path: exe_path.trim().to_string(),
                prev,
            },
        );
        map.clone()
    };
    gpu_ledger_persist(&snapshot);
}

fn gpu_ledger_take(exe_path: &str) -> Option<GpuPrefRecord> {
    let (record, snapshot) = {
        let mut lock = gpu_ledger_lock();
        let map = lock.get_or_insert_with(HashMap::new);
        let record = map.remove(&gpu_pref_id(exe_path));
        (record, map.clone())
    };
    if record.is_some() {
        gpu_ledger_persist(&snapshot);
    }
    record
}

fn gpu_ledger_snapshot() -> GpuPrefLedger {
    gpu_ledger_lock().clone().unwrap_or_default()
}

/// 记录表用的键：注册表值名本身大小写不敏感，这里同样按小写去重，
/// 免得 `Game.EXE` 与 `game.exe` 被当成两条、互相覆盖原值。
fn gpu_pref_id(exe_path: &str) -> String {
    exe_path.trim().to_ascii_lowercase()
}

fn gpu_pref_read(exe_path: &str) -> Option<String> {
    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(GPU_PREF_KEY)
        .ok()?;
    key.get_value::<String, _>(exe_path).ok()
}

fn gpu_pref_write_value(exe_path: &str, data: &str) -> Result<(), String> {
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(GPU_PREF_KEY)
        .map_err(|e| format!("打开图形设置注册表键失败: {}", e))?;
    key.set_value(exe_path, &data.to_string())
        .map_err(|e| format!("写入图形设置失败: {}", e))
}

/// 删掉某条图形设置值。
/// 必须用带写权限的句柄：`open_subkey` 默认只给 KEY_READ，
/// 直接 delete_value 会返回 ACCESS_DENIED（真机上就是这么把"取消勾选后没恢复"漏过去的）。
fn gpu_pref_delete_value(exe_path: &str) -> Result<(), String> {
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(GPU_PREF_KEY)
        .map_err(|e| format!("打开图形设置注册表键失败: {}", e))?;
    match key.delete_value(exe_path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("删除图形设置失败: {}", e)),
    }
}

fn gpu_pref_saved_put(exe_path: &str, prev: Option<String>) {
    gpu_ledger_put(exe_path, prev)
}

/// 写入「高性能」。返回是否处于高性能状态（失败只记日志，不阻断其它优化）。
fn gpu_pref_apply(exe_path: &str) -> bool {
    let path = exe_path.trim();
    if path.is_empty() {
        return false;
    }
    let current = gpu_pref_read(path);
    // 原值原样记下，哪怕它恰好等于我们要写的字符串：用户自己在图形设置里设过高性能
    // 是很常见的，把它当成"上次没退干净的残留"删掉等于擅自改用户的设置。
    // 我们自己的残留靠落盘的备份表识别，不需要在这里猜。
    gpu_pref_saved_put(path, current.clone());
    if current.as_deref() == Some(GPU_PREF_HIGH) {
        return true;
    }
    match gpu_pref_write_value(path, GPU_PREF_HIGH) {
        Ok(()) => {
            log::info!("[启动进程优化] 已在图形设置里登记为高性能: {}", path);
            true
        }
        Err(e) => {
            log::warn!("[启动进程优化] 图形设置登记失败 {}: {}", path, e);
            false
        }
    }
}

/// 恢复原样：原本有值就写回，原本没有就删掉。
/// 备份表里没有记录 = 这条值不是我们写的（用户自己设的，或配置被外部改动），一律不碰。
fn gpu_pref_revert(exe_path: &str) {
    let path = exe_path.trim();
    if path.is_empty() {
        return;
    }
    let Some(record) = gpu_ledger_take(path) else {
        log::debug!("[启动进程优化] 图形设置不是我们登记的，保持原样: {}", path);
        return;
    };
    let name = if record.path.is_empty() {
        path.to_string()
    } else {
        record.path.clone()
    };
    match record.prev {
        Some(prev) => {
            if let Err(e) = gpu_pref_write_value(&name, &prev) {
                log::warn!("[启动进程优化] 图形设置回写原值失败 {}: {}", name, e);
            } else {
                log::info!("[启动进程优化] 已恢复图形设置原值: {}", name);
            }
        }
        None => {
            if let Err(e) = gpu_pref_delete_value(&name) {
                log::warn!("[启动进程优化] 图形设置移除失败 {}: {}", name, e);
            } else {
                log::info!("[启动进程优化] 已从图形设置移除: {}", name);
            }
        }
    }
}

/// 配置变更时对齐图形设置：新勾选的写入，取消勾选/删除的还原。
/// 「永久增强」只决定进程退出时要不要留着，用户明确把开关关掉就得收回。
fn sync_gpu_pref(new: &[StartupOptimizeEntry], old: &[StartupOptimizeEntry]) {
    let wanted = |list: &[StartupOptimizeEntry]| -> HashMap<String, String> {
        let mut map = HashMap::new();
        for e in list {
            if e.gpu_pref && !e.exe_path.trim().is_empty() {
                map.insert(gpu_pref_id(&e.exe_path), e.exe_path.trim().to_string());
            }
        }
        map
    };
    let old_map = wanted(old);
    let new_map = wanted(new);
    for (id, path) in &old_map {
        if new_map.contains_key(id) {
            continue;
        }
        gpu_pref_revert(path);
    }
    for (id, path) in &new_map {
        if old_map.contains_key(id) {
            continue;
        }
        gpu_pref_apply(path);
    }
}

/// 启动时收上次运行留下的痕迹，只看备份表里确实是我们写过的那些路径：
/// - 已不再勾选 GPU（或配置被删）→ 精确还原
/// - 仍勾选但没勾「永久增强」→ 同样还原（此刻进程肯定没跑，下次启动前会重新写）
/// - 仍勾选且「永久增强」→ 值留着、记录也留着，日后取消勾选仍能还原
///
/// 备份表以外的注册表值一律不碰：那是用户自己在图形设置里设的。
fn cleanup_stale_gpu_pref(entries: &[StartupOptimizeEntry]) {
    let wanted: HashMap<String, bool> = entries
        .iter()
        .filter(|e| e.gpu_pref && !e.exe_path.trim().is_empty())
        .map(|e| (gpu_pref_id(&e.exe_path), e.permanent))
        .collect();
    for (id, record) in gpu_ledger_snapshot() {
        if wanted.get(&id) == Some(&true) {
            continue;
        }
        gpu_pref_revert(&record.path);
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
                // 图形设置只对"之后创建的进程"生效：这里补写一次，
                // 覆盖用户自己双击启动的情况（本轮至少下次启动就对了）。
                if entry.gpu_pref {
                    gpu_pref_apply(&entry.exe_path);
                }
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
                // 没勾永久增强 = 只是这轮游戏要高性能，退出就恢复原样
                if entry.gpu_pref && !entry.permanent {
                    gpu_pref_revert(&entry.exe_path);
                }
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
    // 图形设置备份表要落在应用数据目录里，先存下 AppHandle 供监控线程使用
    let _ = GPU_PREF_APP.set(app.clone());
    let entries = load_persisted(&app).await;
    {
        let mut lock = ENTRIES.lock().map_err(|e| e.to_string())?;
        *lock = Some(entries);
    }
    sync_ifeo(&get_entries(), &[]);
    cleanup_stale_gpu_pref(&get_entries());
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
    sync_gpu_pref(&configs, &old);
    save_persisted(&app, &configs).await;
    {
        let mut lock = ENTRIES.lock().map_err(|e| e.to_string())?;
        *lock = Some(configs);
    }
    ensure_loop();
    Ok(())
}

/// 选择一个 exe 文件
// 必须是同步命令：Tauri 只把非 async 命令放在主线程执行，而 rfd 的 Windows 文件对话框
// 要有消息泵的线程来创建。写成 async 就被丢到 tokio 工作线程，对话框可能根本不弹，
// 前端 await 永远不返回，用户看到的就是"点选择按钮没反应"。
#[tauri::command]
pub fn select_startup_executable() -> Option<StartupExeInfo> {
    let file = rfd::FileDialog::new()
        .set_title("选择要优化的程序")
        .add_filter("可执行文件", &["exe"])
        .pick_file()?;
    Some(exe_info_from_path(&file.to_string_lossy()))
}

/// 只负责弹出目录选择框，立即返回路径。目录扫描放到独立后台命令，
/// 避免大目录递归时阻塞 Tauri 主线程，造成整个界面假死。
#[tauri::command]
pub fn select_startup_directory() -> Option<String> {
    rfd::FileDialog::new()
        .set_title("选择程序目录")
        .pick_folder()
        .map(|path| path.to_string_lossy().into_owned())
}

/// 递归扫描目录下所有 .exe。放在 spawn_blocking 中执行，不占 UI 线程。
#[tauri::command]
pub async fn scan_startup_directory(path: String) -> Result<Vec<StartupExeInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || scan_startup_directory_blocking(&path))
        .await
        .map_err(|e| format!("扫描目录任务失败: {e}"))?
}

fn scan_startup_directory_blocking(path: &str) -> Result<Vec<StartupExeInfo>, String> {
    let root = std::path::Path::new(path);
    if !root.is_dir() {
        return Err("所选路径不是文件夹".into());
    }
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for entry in walkdir::WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_map(Result::ok)
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let file = entry.path();
        if !file
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("exe"))
            .unwrap_or(false)
        {
            continue;
        }
        let key = file.to_string_lossy().to_lowercase();
        if !seen.insert(key) {
            continue;
        }
        out.push(exe_info_from_path(&file.to_string_lossy()));
    }
    out.sort_by_key(|item| item.name.to_lowercase());
    Ok(out)
}

fn exe_info_from_path(path: &str) -> StartupExeInfo {
    let p = std::path::Path::new(path);
    let file_name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let process_name = strip_exe_suffix(&file_name).to_string();
    let name = if process_name.is_empty() {
        file_name.clone()
    } else {
        process_name.clone()
    };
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
    if entry.gpu_pref {
        gpu_pref_apply(&entry.exe_path);
    }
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
    // 「立即还原」是用户显式要求回到原样，图形设置一并收回
    if entry.gpu_pref {
        gpu_pref_revert(&entry.exe_path);
    }
    update_status(&id, !pids.is_empty(), false, pids);
    Ok(true)
}

/// 一键清空本页与游戏进程优化写入的全部永久项。
/// 只处理本程序登记的 IFEO、自身图形设置备份表与游戏 IFEO 配置；不会盲删未知注册表项。
#[tauri::command]
pub async fn clear_startup_permanent_optimizations(
    app: tauri::AppHandle,
) -> Result<ClearPermanentResult, String> {
    if !optimization::is_admin() {
        return Err("清空永久优化需要管理员权限，请以管理员身份运行后重试".into());
    }
    let old = get_entries();
    let startup_entries = old.iter().filter(|entry| entry.permanent).count();
    let mut next = old.clone();
    for entry in &mut next {
        entry.permanent = false;
    }

    if startup_entries > 0 {
        save_startup_optimize_configs(app.clone(), next.clone()).await?;
        cleanup_stale_gpu_pref(&next);
    }

    let mut failed = Vec::new();
    for entry in old.iter().filter(|entry| entry.permanent) {
        if ifeo_is_applied(&entry.process_name) {
            failed.push(format!("{}: IFEO 仍在", entry.name));
        }
        if entry.gpu_pref && gpu_pref_read(&entry.exe_path).as_deref() == Some(GPU_PREF_HIGH) {
            failed.push(format!("{}: 图形高性能仍写入", entry.name));
        }
    }

    let game_entries = crate::game_process_optimize::clear_all_game_ifeo(app).await?;
    let total = startup_entries + game_entries;
    let message = if failed.is_empty() {
        if total == 0 {
            "没有发现本程序写入的永久优化".to_string()
        } else {
            format!("已清空 {} 项永久优化", total)
        }
    } else {
        format!("已尝试清空 {} 项，仍有 {} 项需检查", total, failed.len())
    };
    Ok(ClearPermanentResult {
        startup_entries,
        game_entries,
        failed,
        message,
    })
}

#[tauri::command]
pub fn get_startup_optimize_status() -> Vec<StartupStatus> {
    let lock = STATUS.lock().unwrap_or_else(|e| e.into_inner());
    lock.as_ref()
        .map(|m| m.values().cloned().collect())
        .unwrap_or_default()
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
    // 图形设置在进程创建那一刻读取，必须写在 spawn 之前
    let gpu_written = entry.gpu_pref && gpu_pref_apply(&entry.exe_path);
    let spawned = std::process::Command::new(&exe_path)
        .current_dir(&work_dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn();
    let _child = spawned.map_err(|e| {
        if gpu_written && !entry.permanent {
            gpu_pref_revert(&entry.exe_path);
        }
        format!("启动失败: {}", e)
    })?;
    log::info!(
        "[启动进程优化] 用户手动启动并等待优化: {}{}",
        entry.exe_path,
        if entry.gpu_pref {
            "（已登记高性能 GPU）"
        } else {
            ""
        }
    );
    Ok(())
}

/// 查询某 exe 是否已在 Windows 图形设置里登记（供界面/自检使用）
#[tauri::command]
pub fn get_startup_gpu_pref_state(exe_path: String) -> bool {
    gpu_pref_read(&exe_path).as_deref() == Some(GPU_PREF_HIGH)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn directory_scan_is_recursive_and_only_returns_exe_files() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "lunathbox-dir-scan-{}-{}",
            std::process::id(),
            stamp
        ));
        let nested = root.join("bin").join("nested");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(root.join("A.exe"), b"x").unwrap();
        std::fs::write(nested.join("B.EXE"), b"x").unwrap();
        std::fs::write(nested.join("ignore.dll"), b"x").unwrap();

        let items = scan_startup_directory_blocking(root.to_str().unwrap()).unwrap();
        let names: Vec<String> = items.into_iter().map(|item| item.name).collect();
        assert_eq!(names, vec!["A".to_string(), "B".to_string()]);

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ifeo_names_reject_path_like_input() {
        assert!(ifeo_exe_name("game").is_some());
        assert_eq!(ifeo_exe_name("Game.EXE").as_deref(), Some("game.exe"));
        assert!(ifeo_exe_name("foo\\bar").is_none());
        assert!(ifeo_exe_name("foo/bar").is_none());
    }
}