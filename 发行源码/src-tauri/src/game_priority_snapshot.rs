//! 游戏优先级原始值快照、基线合并与反向降低防护。
//!
//! - 快照在首次修改某个 IFEO PerfOptions 值前记录其原始值（是否存在 + 原值）。
//! - `merge_snapshot` 遵循「首次备份原值优先」：已在快照中的基线不被后续观测覆盖。
//! - `protected_target_priority` 做反向降低防护：若原值本身高于目标等级，则保持原值，
//!   不把已经是更高优先级的进程调低。
//!
//! 本模块的纯函数与序列化均不触碰真实注册表；真实注册表读写只发生在命令层。

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use winreg::enums::*;
use winreg::RegKey;

const SNAPSHOT_VERSION: u32 = 1;

/// 单个被修改值的原始基线。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotEntry {
    pub process_name: String,
    pub value_name: String,
    /// 修改前该值是否存在。
    pub existed: bool,
    /// 修改前的原始数值（不存在时为 None）。
    pub original_value: Option<u32>,
}

/// 全局游戏优先级快照。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PrioritySnapshot {
    pub version: u32,
    pub entries: Vec<SnapshotEntry>,
}

fn entry_key(process_name: &str, value_name: &str) -> String {
    format!("{}|{}", process_name.to_lowercase(), value_name)
}

/// 合并新观测到的基线：快照中已存在的键保留首次原值，不覆盖。
pub fn merge_snapshot(
    existing: &PrioritySnapshot,
    newly_observed: &[SnapshotEntry],
) -> PrioritySnapshot {
    let mut map: HashMap<String, SnapshotEntry> = existing
        .entries
        .iter()
        .map(|e| (entry_key(&e.process_name, &e.value_name), e.clone()))
        .collect();
    for entry in newly_observed {
        let key = entry_key(&entry.process_name, &entry.value_name);
        // 首次备份的原值优先：已存在则不覆盖基线。
        map.entry(key).or_insert_with(|| entry.clone());
    }
    PrioritySnapshot {
        version: SNAPSHOT_VERSION,
        entries: map.into_values().collect(),
    }
}

/// 反向降低防护。
///
/// PerfOptions CpuPriorityClass 数值越大优先级越高（1=Idle … 6=Realtime）。
/// 若快照中存在原值且原值高于默认/计算目标，则保持原值（不调低）；否则返回目标值。
pub fn protected_target_priority(
    current_value: u32,
    snapshot_original: Option<u32>,
    default_target: u32,
) -> u32 {
    match snapshot_original {
        Some(original) if original > default_target => original,
        _ => default_target.max(current_value.min(default_target)),
    }
}

fn snapshot_path() -> Option<PathBuf> {
    dirs::data_dir().map(|dir| dir.join("LunathBox").join("game-priority-snapshot.json"))
}

/// 读取持久化快照（文件缺失/损坏时返回空快照）。
pub fn load_snapshot() -> PrioritySnapshot {
    let Some(path) = snapshot_path() else {
        return PrioritySnapshot::default();
    };
    let Ok(bytes) = fs::read(&path) else {
        return PrioritySnapshot::default();
    };
    let snap: PrioritySnapshot = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(_) => return PrioritySnapshot::default(),
    };
    if snap.version != SNAPSHOT_VERSION {
        return PrioritySnapshot::default();
    }
    snap
}

fn save_snapshot(snap: &PrioritySnapshot) -> Result<(), String> {
    let Some(path) = snapshot_path() else {
        return Err("无法获取应用数据目录".to_string());
    };
    save_snapshot_to(&path, snap)
}

pub(crate) fn save_snapshot_to(path: &std::path::Path, snap: &PrioritySnapshot) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建快照目录失败: {e}"))?;
    }
    let serialized = serde_json::to_string_pretty(snap).map_err(|e| format!("序列化快照失败: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serialized).map_err(|e| format!("写入临时快照失败: {e}"))?;
    fs::rename(&tmp, path).map_err(|e| format!("替换快照文件失败: {e}"))?;
    Ok(())
}

/// 纯恢复执行器：写回/删除任一步失败立即返回 Err，杜绝 let _ 吞错后的假成功计数。
pub(crate) fn apply_restore_with<S, D>(
    snap: &PrioritySnapshot,
    mut set_val: S,
    mut del_val: D,
) -> Result<usize, String>
where
    S: FnMut(&str, &str, u32) -> Result<(), String>,
    D: FnMut(&str, &str) -> Result<(), String>,
{
    let mut restored = 0usize;
    for entry in &snap.entries {
        if entry.process_name.trim().is_empty() || entry.value_name.trim().is_empty() {
            return Err("快照条目缺少进程名或值名，已中止恢复".to_string());
        }
        match entry.original_value {
            Some(original) => set_val(&entry.process_name, &entry.value_name, original)?,
            None => del_val(&entry.process_name, &entry.value_name)?,
        }
        restored += 1;
    }
    Ok(restored)
}

fn perf_options_subpath(process_name: &str) -> Result<String, String> {
    let trimmed = process_name.trim();
    if trimmed.is_empty() || trimmed.contains('\\') || trimmed.contains('/') {
        return Err(format!("非法进程名: {}", process_name));
    }
    let exe = if trimmed.to_ascii_lowercase().ends_with(".exe") {
        trimmed.to_string()
    } else {
        format!("{}.exe", trimmed)
    };
    Ok(format!(
        r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\{}\PerfOptions",
        exe
    ))
}

fn open_ifeo_perf_key(process_name: &str) -> Option<RegKey> {
    let path = perf_options_subpath(process_name).ok()?;
    RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(&path).ok()
}

/// 读取进程在 IFEO PerfOptions 下被监控值的原始基线（仅读，不写）。
fn read_baseline(process_name: &str) -> Vec<SnapshotEntry> {
    let key = open_ifeo_perf_key(process_name);
    let mut out = Vec::new();
    for value_name in ["CpuPriorityClass", "IoPriority"] {
        let original = key.as_ref().and_then(|k| k.get_value::<u32, _>(value_name).ok());
        out.push(SnapshotEntry {
            process_name: process_name.to_string(),
            value_name: value_name.to_string(),
            existed: original.is_some(),
            original_value: original,
        });
    }
    out
}

/// 修改优先级前调用：把原始基线合并进持久化快照（首次原值优先）。
pub fn record_before_apply(process_name: &str) -> Result<usize, String> {
    let baseline = read_baseline(process_name);
    let existing = load_snapshot();
    let merged = merge_snapshot(&existing, &baseline);
    save_snapshot(&merged)?;
    Ok(merged.entries.len())
}

/// 快照信息（供前端展示状态）。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SnapshotInfo {
    pub exists: bool,
    pub count: usize,
}

/// 查询快照是否存在与条数。
#[tauri::command]
pub fn cmd_get_game_priority_snapshot_info() -> Result<SnapshotInfo, String> {
    let snap = load_snapshot();
    Ok(SnapshotInfo {
        exists: !snap.entries.is_empty(),
        count: snap.entries.len(),
    })
}

/// 一键恢复：把快照记录的值恢复为原始基线（不存在的值删除）。
/// 仅在前端用户确认后由命令层调用；不自动结束进程。
fn restore_snapshot_real(snap: &PrioritySnapshot) -> Result<usize, String> {
    apply_restore_with(
        snap,
        |proc_name, value_name, original| {
            let path = perf_options_subpath(proc_name)?;
            let (key, _) = RegKey::predef(HKEY_LOCAL_MACHINE)
                .create_subkey(&path)
                .map_err(|e| format!("打开/创建 {} 失败: {}", path, e))?;
            key.set_value(value_name, &original)
                .map_err(|e| format!("恢复 {} 失败: {}", value_name, e))
        },
        |proc_name, value_name| {
            let path = perf_options_subpath(proc_name)?;
            match RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey_with_flags(&path, KEY_SET_VALUE) {
                Ok(key) => match key.delete_value(value_name) {
                    Ok(()) => Ok(()),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                    Err(e) => Err(format!("删除 {} 的新增项 {} 失败: {}", proc_name, value_name, e)),
                },
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(format!("打开 {} 以删除新增值失败: {}", proc_name, e)),
            }
        },
    )
}

#[tauri::command]
pub fn cmd_restore_game_priority_snapshot() -> Result<usize, String> {
    let snap = load_snapshot();
    if snap.entries.is_empty() {
        return Err("没有可恢复的优先级快照".to_string());
    }
    restore_snapshot_real(&snap)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(process: &str, value: &str, existed: bool, original: Option<u32>) -> SnapshotEntry {
        SnapshotEntry {
            process_name: process.to_string(),
            value_name: value.to_string(),
            existed,
            original_value: original,
        }
    }

    #[test]
    fn merge_keeps_first_baseline_and_does_not_overwrite() {
        let existing = PrioritySnapshot {
            version: SNAPSHOT_VERSION,
            entries: vec![entry("game.exe", "CpuPriorityClass", true, Some(5))],
        };
        let observed = vec![entry("game.exe", "CpuPriorityClass", true, Some(1))];
        let merged = merge_snapshot(&existing, &observed);
        let first = merged
            .entries
            .iter()
            .find(|e| e.process_name == "game.exe")
            .unwrap();
        assert_eq!(first.original_value, Some(5));
        assert_eq!(merged.entries.len(), 1);
    }

    #[test]
    fn merge_adds_newly_observed_entries() {
        let existing = PrioritySnapshot::default();
        let observed = vec![entry("a.exe", "CpuPriorityClass", false, None)];
        let merged = merge_snapshot(&existing, &observed);
        assert_eq!(merged.entries.len(), 1);
    }

    #[test]
    fn protected_guard_keeps_higher_original_and_does_not_lower() {
        // 原值 5（高），目标 3（普通）：保持原值 5。
        assert_eq!(protected_target_priority(5, Some(5), 3), 5);
        // 原值 2（低于目标）：采用目标 3。
        assert_eq!(protected_target_priority(2, Some(2), 3), 3);
        // 无快照：采用目标。
        assert_eq!(protected_target_priority(1, None, 3), 3);
    }

    #[test]
    fn snapshot_serialization_roundtrip() {
        let snap = PrioritySnapshot {
            version: SNAPSHOT_VERSION,
            entries: vec![entry("g.exe", "IoPriority", true, Some(2))],
        };
        let json = serde_json::to_string(&snap).unwrap();
        let back: PrioritySnapshot = serde_json::from_str(&json).unwrap();
        assert_eq!(back.entries.len(), 1);
        assert_eq!(back.entries[0].original_value, Some(2));
    }

    #[test]
    fn restore_plan_writes_back_original_and_deletes_added_and_propagates_errors() {
        let snap = PrioritySnapshot {
            version: SNAPSHOT_VERSION,
            entries: vec![
                entry("demo.exe", "CpuPriorityClass", true, Some(3)),
                entry("demo.exe", "IoPriority", false, None),
            ],
        };
        let map: std::cell::RefCell<HashMap<String, u32>> = std::cell::RefCell::new(HashMap::from([
            ("demo.exe|CpuPriorityClass".to_string(), 6),
            ("demo.exe|IoPriority".to_string(), 3),
        ]));
        let n = apply_restore_with(&snap, |p, v, val| { map.borrow_mut().insert(format!("{p}|{v}"), val); Ok(()) }, |p, v| { map.borrow_mut().remove(&format!("{p}|{v}")); Ok(()) }).unwrap();
        assert_eq!(n, 2);
        assert_eq!(map.borrow().get("demo.exe|CpuPriorityClass"), Some(&3));
        assert!(!map.borrow().contains_key("demo.exe|IoPriority"));

        let failed = apply_restore_with(&snap, |_, _, _| Err("access denied".into()), |_, _| Ok(()));
        assert!(failed.is_err(), "写回失败必须返回 Err 而非假计数");
        let failed_del = apply_restore_with(&snap, |_, _, _| Ok(()), |_, _| Err("denied".into()));
        assert!(failed_del.is_err(), "删除新增项失败必须返回 Err");
    }

    #[test]
    fn snapshot_persisted_to_disk_before_registry_write_and_reloadable() {
        let dir = std::env::temp_dir().join(format!("lb-snap-test-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let _ = fs::create_dir_all(&dir);
        let file = dir.join("game-priority-snapshot.json");
        let snap = PrioritySnapshot {
            version: SNAPSHOT_VERSION,
            entries: vec![entry("cs2.exe", "CpuPriorityClass", true, Some(2))],
        };
        save_snapshot_to(&file, &snap).unwrap();
        let on_disk = fs::read_to_string(&file).unwrap();
        let loaded: PrioritySnapshot = serde_json::from_str(&on_disk).unwrap();
        assert_eq!(loaded.entries.len(), 1);
        assert_eq!(loaded.entries[0].original_value, Some(2));
        let _ = fs::remove_file(&file);
        let _ = fs::remove_dir(&dir);
    }

    #[test]
    fn production_priority_guard_wired_and_no_hklm_root_fallback() {
        let src = include_str!("game_priority_snapshot.rs");
        let prod_src = src.split("#[cfg(test)]").next().unwrap();
        assert!(!prod_src.contains("unwrap_or_else(|_| RegKey::predef(HKEY_LOCAL_MACHINE))"));
        let gpo = include_str!("game_process_optimize.rs");
        let pos = gpo.find("fn apply_game_ifeo_registry").expect("apply fn");
        let body: String = gpo[pos..].chars().take(1400).collect();
        assert!(body.contains("protected_target_priority("), "防反向降低保护必须接进真实写注册表路径");
    }
}
