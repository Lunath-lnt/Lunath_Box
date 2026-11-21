// 自 optimization.rs 拆出：注册表性能项读写/扫描/批量应用

use super::*;
use std::collections::HashMap;
use std::sync::{Arc, MutexGuard, OnceLock};

/// 读取 .reg 文件内容（自动处理 UTF-8 和 UTF-16LE 编码）
fn read_reg_file(name: &str, is_restore: bool) -> Result<String, String> {
    let path = resolve_reg_path(name, is_restore)?;
    let bytes = fs::read(&path).map_err(|e| format!("读取注册表文件失败: {}", e))?;
    Ok(decode_reg_bytes(&bytes))
}

/// 按路径读取 .reg 文件内容（冲突检测需要遍历目录，不能只用名字）
pub(crate) fn read_reg_file_at(path: &Path) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|e| format!("读取注册表文件失败: {}", e))?;
    Ok(decode_reg_bytes(&bytes))
}

/// 解码 .reg 字节流：检测 UTF-16LE BOM (FF FE) 与 UTF-8 BOM (EF BB BF)，其余按 UTF-8
pub(crate) fn decode_reg_bytes(bytes: &[u8]) -> String {
    // 检测编码：UTF-16LE BOM (FF FE) 或 UTF-8 BOM (EF BB BF)
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        // UTF-16LE 编码（部分 .reg 文件使用此编码）
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
            .collect();
        String::from_utf16_lossy(&u16s)
    } else if bytes.len() >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF {
        // UTF-8 BOM
        String::from_utf8_lossy(&bytes[3..]).to_string()
    } else {
        // 纯 UTF-8
        String::from_utf8_lossy(bytes).to_string()
    }
}

// ===== (hive\key) 级互斥：批量优化按 CPU 数分片多线程跑，多个 .reg 可能写同一个键 =====
// （如 Win32PrioritySeparation / AllowInputPersonalization / MenuShowDelay）。
// 并发写同一键时"谁最后写"取决于线程调度，结果随机且不可复现，因此写注册表的入口
// 统一按 .reg 涉及的键逐个加锁，同一键串行、不同键仍并行。

/// 注册表键签名 -> 互斥锁 的全局表（签名统一小写）
static REG_KEY_LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();

/// 取（或惰性创建）某个注册表键对应的互斥锁
fn reg_key_lock(signature: &str) -> Arc<Mutex<()>> {
    let table = REG_KEY_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut map = table.lock().unwrap_or_else(|e| e.into_inner());
    map.entry(signature.to_string())
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

/// 归一化注册表键路径为锁签名：去首尾空白与尾部分隔符、统一小写
/// （.reg 里 SYSTEM 与 System 写法混用，必须归一化后才能归并到同一把锁）
pub(crate) fn reg_key_signature(path: &str) -> String {
    path.trim().trim_end_matches('\\').to_lowercase()
}

/// HKLM 子路径 -> 锁签名（与 .reg 里的 [HKEY_LOCAL_MACHINE\...] 归一化结果一致）
pub(crate) fn hklm_key_signature(sub: &str) -> String {
    reg_key_signature(&format!("HKEY_LOCAL_MACHINE\\{}", sub))
}

/// HKCU 子路径 -> 锁签名（与 .reg 里的 [HKEY_CURRENT_USER\...] 归一化结果一致）
pub(crate) fn hkcu_key_signature(sub: &str) -> String {
    reg_key_signature(&format!("HKEY_CURRENT_USER\\{}", sub))
}

/// 提取一段 .reg 内容涉及的全部注册表键（已排序去重，供加锁使用）
pub(crate) fn reg_content_keys(content: &str) -> Vec<String> {
    let mut keys: Vec<String> = content
        .lines()
        .map(|l| l.trim())
        .filter(|l| l.starts_with('[') && l.ends_with(']'))
        .map(|l| reg_key_signature(l[1..l.len() - 1].trim_start_matches('-')))
        .filter(|k| !k.is_empty())
        .collect();
    keys.sort();
    keys.dedup();
    keys
}

/// 以 (hive\key) 为粒度串行执行注册表写入。
/// 先按字典序把本次涉及的键全部加锁（顺序一致即可避免死锁），再执行 f。
pub(crate) fn with_reg_key_locks<T>(keys: &[String], f: impl FnOnce() -> T) -> T {
    let mut sorted: Vec<String> = keys.to_vec();
    sorted.sort();
    sorted.dedup();
    let locks: Vec<Arc<Mutex<()>>> = sorted.iter().map(|k| reg_key_lock(k)).collect();
    let _guards: Vec<MutexGuard<'_, ()>> = locks
        .iter()
        .map(|l| l.lock().unwrap_or_else(|e| e.into_inner()))
        .collect();
    f()
}

/// 读取 .reg 并按 (hive\key) 加锁后写入注册表：所有写注册表入口统一走这里
fn apply_reg_file(name: &str, restore: bool) -> Result<(), String> {
    let content = read_reg_file(name, restore)?;
    let keys = reg_content_keys(&content);
    with_reg_key_locks(&keys, || apply_reg_content(&content))
}

/// 定位 aq_registry / aq_registry_restore 目录（与 resolve_reg_path 使用同一套候选规则）
pub(crate) fn resolve_reg_dir(dir: &str) -> Option<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        roots.push(cwd.clone());
        roots.push(cwd.join(".."));
        roots.push(cwd.join("..").join(".."));
    }
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    roots.push(manifest_dir.to_path_buf());
    roots.push(manifest_dir.join(".."));
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(parent) = exe_path.parent() {
            roots.push(parent.to_path_buf());
            roots.push(parent.join("_up_"));
            roots.push(parent.join("resources"));
        }
    }
    for root in roots {
        let candidate = root.join(dir);
        if candidate.is_dir() {
            return Some(candidate);
        }
    }
    None
}

/// aq_registry 目录（冲突检测遍历用）
pub(crate) fn aq_registry_dir() -> Option<PathBuf> {
    resolve_reg_dir("aq_registry")
}

/// 解析 .reg 文件路径（适配开发模式和打包模式）
fn resolve_reg_path(name: &str, is_restore: bool) -> Result<PathBuf, String> {
    let (dir, suffix) = if is_restore {
        ("aq_registry_restore", ".restore.reg")
    } else {
        ("aq_registry", ".reg")
    };

    // 开发模式下从项目根目录查找
    if let Ok(cwd) = std::env::current_dir() {
        let dev_candidates = [
            cwd.join(dir).join(format!("{}{}", name, suffix)),
            cwd.join("..").join(dir).join(format!("{}{}", name, suffix)),
            cwd.join("..")
                .join("..")
                .join(dir)
                .join(format!("{}{}", name, suffix)),
        ];
        for path in &dev_candidates {
            if path.exists() {
                return Ok(path.clone());
            }
        }
    }

    // 开发模式后备：通过编译时 CARGO_MANIFEST_DIR 定位项目根目录
    let manifest_dir = env!("CARGO_MANIFEST_DIR");
    let manifest_candidates = [
        Path::new(manifest_dir)
            .join(dir)
            .join(format!("{}{}", name, suffix)),
        Path::new(manifest_dir)
            .join("..")
            .join(dir)
            .join(format!("{}{}", name, suffix)),
    ];
    for path in &manifest_candidates {
        if path.exists() {
            return Ok(path.clone());
        }
    }

    // 打包模式下从 exe 同级目录查找
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(parent) = exe_path.parent() {
            let candidates = [
                parent.join(dir).join(format!("{}{}", name, suffix)),
                parent
                    .join("_up_")
                    .join(dir)
                    .join(format!("{}{}", name, suffix)),
                parent
                    .join("resources")
                    .join(dir)
                    .join(format!("{}{}", name, suffix)),
            ];
            for path in &candidates {
                if path.exists() {
                    return Ok(path.clone());
                }
            }
        }
    }

    Err(format!("未找到注册表文件: {}{}", name, suffix))
}

/// 解析 .reg 文件内容并直接通过 winreg 写入注册表
/// 支持：[HKEY_...] 键路径 / "Name"=dword:XXX / "Name"="string" / "Name"=- 删除值
fn apply_reg_content(content: &str) -> Result<(), String> {
    let mut current_key: Option<RegKey> = None;
    // 单项失败只记录、不中断：同一个 .reg 里后面的条目仍要继续写，
    // 否则一行写失败会连带吞掉该文件后面全部设置（"一项失败不影响其它项"）
    let mut first_error: Option<String> = None;

    for line in content.lines() {
        let line = line.trim();

        // 跳过空行和注释
        if line.is_empty() || line.starts_with(';') || line.starts_with("Windows Registry Editor") {
            continue;
        }

        // [HKEY_LOCAL_MACHINE\SYSTEM\...] — 注册表键路径
        // [-HKEY_LOCAL_MACHINE\...] — 删除整个注册表键
        if line.starts_with('[') && line.ends_with(']') {
            let path = &line[1..line.len() - 1];
            if let Some(delete_path) = path.strip_prefix('-') {
                // 删键失败同样只记录，不中断后续条目
                match delete_reg_key(delete_path) {
                    Ok(()) => {}
                    Err(e) => {
                        if first_error.is_none() {
                            first_error = Some(e);
                        }
                    }
                }
                current_key = None;
            } else {
                match open_or_create_reg_key(path) {
                    Ok(k) => current_key = Some(k),
                    Err(e) => {
                        if first_error.is_none() {
                            first_error = Some(e);
                        }
                        current_key = None;
                    }
                }
            }
            continue;
        }

        // "ValueName"=dword:00000001 — DWORD 值
        // "ValueName"="string"        — 字符串值
        // "ValueName"=-                — 删除值
        // @="string"                  — 默认值（键的空名值）
        if let Some(ref key) = current_key {
            // 收集本次条目要写的错误（写入失败需要记录到 first_error 而不是中断）
            let mut write_failed: Option<String> = None;
            if let Some(value) = line.strip_prefix("@=") {
                if let Some(inner) = value.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
                    let val = inner.replace("\\\"", "\"");
                    if let Err(e) = key.set_value("", &val) {
                        write_failed = Some(format!("写入注册表默认值失败: {}", e));
                    }
                }
            } else if let Some(rest) = line.strip_prefix('"') {
                if let Some(eq_pos) = rest.find("\"=") {
                    let name = &rest[..eq_pos];
                    // 反转义 .reg 中的双引号 \"
                    let name = name.replace("\\\"", "\"");
                    let value = &rest[eq_pos + 2..];

                    if let Some(hex_str) = value.strip_prefix("dword:") {
                        // DWORD 值
                        match u32::from_str_radix(hex_str, 16) {
                            Ok(val) => {
                                if let Err(e) = key.set_value(&name, &val) {
                                    write_failed =
                                        Some(format!("写入注册表值 {} 失败: {}", name, e));
                                }
                            }
                            Err(e) => write_failed = Some(format!("解析 dword 值失败: {}", e)),
                        }
                    } else if value.starts_with('"') {
                        // 字符串值（去掉首尾引号，反转义）
                        let val = &value[1..value.len() - 1];
                        let val = val.replace("\\\"", "\"");
                        if let Err(e) = key.set_value(&name, &val) {
                            write_failed = Some(format!("写入注册表值 {} 失败: {}", name, e));
                        }
                    } else if value == "-" {
                        // 删除值
                        let _ = key.delete_value(&name);
                    }
                    // hex: 格式（二进制值）暂不支持，aq_registry 中未使用
                }
            }
            if let Some(e) = write_failed {
                if first_error.is_none() {
                    first_error = Some(e);
                }
            }
        }
    }

    match first_error {
        Some(e) => Err(e),
        None => Ok(()),
    }
}

/// 解析 .reg 键路径为（根键，子路径）
fn parse_reg_hive(path: &str) -> Result<(RegKey, String), String> {
    if let Some(sub) = path.strip_prefix("HKEY_LOCAL_MACHINE\\") {
        Ok((RegKey::predef(HKEY_LOCAL_MACHINE), sub.to_string()))
    } else if let Some(sub) = path.strip_prefix("HKEY_CURRENT_USER\\") {
        Ok((RegKey::predef(HKEY_CURRENT_USER), sub.to_string()))
    } else if let Some(sub) = path.strip_prefix("HKEY_CLASSES_ROOT\\") {
        Ok((RegKey::predef(HKEY_CLASSES_ROOT), sub.to_string()))
    } else if let Some(sub) = path.strip_prefix("HKEY_USERS\\") {
        Ok((RegKey::predef(HKEY_USERS), sub.to_string()))
    } else {
        Err(format!("不支持的注册表根键: {}", path))
    }
}

/// 根据 .reg 文件中的路径打开或创建注册表键
fn open_or_create_reg_key(path: &str) -> Result<RegKey, String> {
    let (root, subpath) = parse_reg_hive(path)?;
    let (key, _) = root
        .create_subkey(&subpath)
        .map_err(|e| format!("创建注册表键失败: {} - {}", path, e))?;

    Ok(key)
}

/// 只读打开注册表键（不存在时返回 Err），用于扫描优化项状态
fn open_reg_key_readonly(path: &str) -> Result<RegKey, String> {
    let (root, subpath) = parse_reg_hive(path)?;
    root.open_subkey_with_flags(&subpath, KEY_READ)
        .map_err(|e| format!("打开注册表键失败: {} - {}", path, e))
}

/// 删除整个注册表键（含子键），支持 .reg 中的 [-HKEY_...] 语法
fn delete_reg_key(path: &str) -> Result<(), String> {
    let (root, subpath) = parse_reg_hive(path)?;

    // 拆分父路径与叶子键名
    let (parent_path, leaf) = match subpath.rfind('\\') {
        Some(pos) => (subpath[..pos].to_string(), subpath[pos + 1..].to_string()),
        None => (String::new(), subpath),
    };

    let parent = if parent_path.is_empty() {
        root
    } else {
        root.open_subkey_with_flags(&parent_path, KEY_ALL_ACCESS)
            .map_err(|e| format!("打开注册表父键失败: {} - {}", parent_path, e))?
    };

    match parent.delete_subkey_all(&leaf) {
        Ok(_) => Ok(()),
        // 键不存在（ERROR_FILE_NOT_FOUND）视为已达成删除目标
        Err(e) if e.raw_os_error() == Some(2) => Ok(()),
        Err(e) => Err(format!("删除注册表键失败: {} - {}", path, e)),
    }
}

/// 检查单个注册表值是否与 .reg 目标一致（dword / 字符串 / 删除值）
fn check_reg_entry_matches(key: &RegKey, name: &str, value: &str) -> bool {
    if let Some(hex_str) = value.strip_prefix("dword:") {
        // 目标为 DWORD 值
        match u32::from_str_radix(hex_str, 16) {
            Ok(expected) => match key.get_value::<u32, _>(name) {
                Ok(v) => v == expected,
                Err(_) => false,
            },
            Err(_) => false,
        }
    } else if value.starts_with('"') && value.ends_with('"') {
        // 目标为字符串值
        let expected = value[1..value.len() - 1].replace("\\\"", "\"");
        match key.get_value::<String, _>(name) {
            Ok(v) => v == expected,
            Err(_) => false,
        }
    } else if value == "-" {
        // 目标为删除值：当前值不存在才视为匹配
        key.get_raw_value(name).is_err()
    } else {
        false
    }
}

/// 扫描 .reg 应用文件：所有条目均与注册表当前状态一致才算已优化
fn scan_reg_content(content: &str) -> Result<bool, String> {
    let mut current_key: Option<RegKey> = None;
    let mut all_match = true;

    for line in content.lines() {
        let line = line.trim();

        if line.is_empty() || line.starts_with(';') || line.starts_with("Windows Registry Editor") {
            continue;
        }

        // [HKEY_LOCAL_MACHINE\SYSTEM\...] — 注册表键路径
        // [-HKEY_LOCAL_MACHINE\...] — 删除键目标：键不存在才视为已达成
        if line.starts_with('[') && line.ends_with(']') {
            let path = &line[1..line.len() - 1];
            if let Some(delete_path) = path.strip_prefix('-') {
                current_key = open_reg_key_readonly(delete_path).ok();
                // 键仍存在则说明删除目标未达成
                if current_key.is_some() {
                    all_match = false;
                }
            } else {
                current_key = open_reg_key_readonly(path).ok();
            }
            continue;
        }

        // @="string" — 默认值（键的空名值）
        if let Some(value) = line.strip_prefix("@=") {
            let matched = match &current_key {
                Some(key) => check_reg_entry_matches(key, "", value),
                None => false,
            };
            if !matched {
                all_match = false;
            }
        } else if let Some(rest) = line.strip_prefix('"') {
            if let Some(eq_pos) = rest.find("\"=") {
                let name = rest[..eq_pos].replace("\\\"", "\"");
                let value = &rest[eq_pos + 2..];

                let matched = match &current_key {
                    Some(key) => check_reg_entry_matches(key, &name, value),
                    // 键不存在：dword/字符串目标值必然不匹配；删除值目标视为已匹配
                    None => value == "-",
                };
                if !matched {
                    all_match = false;
                }
            }
        }
    }

    Ok(all_match)
}

/// 单个优化项的扫描结果
#[derive(serde::Serialize)]
pub struct TweakScanResult {
    pub name: String,
    pub applied: bool,
}

/// 批量扫描优化项当前状态（读取 aq_registry/<name>.reg 与注册表当前值比对）
#[tauri::command]
pub async fn scan_registry_tweaks(names: Vec<String>) -> Result<Vec<TweakScanResult>, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    // 扫描同样为阻塞的注册表读取，放入后台线程避免卡顿 UI
    tokio::task::spawn_blocking(move || {
        let mut results = Vec::with_capacity(names.len());
        for name in &names {
            let applied = match read_reg_file(name, false) {
                Ok(content) => scan_reg_content(&content).unwrap_or(false),
                Err(_) => false,
            };
            results.push(TweakScanResult {
                name: name.clone(),
                applied,
            });
        }
        Ok(results)
    })
    .await
    .map_err(|e| format!("扫描线程异常: {}", e))?
}

/// 应用单个注册表优化（读取 aq_registry/<name>.reg 并通过 winreg 写入）
#[tauri::command]
pub async fn apply_registry_tweak(name: String) -> Result<PerfTweakResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    // 注册表读写为阻塞操作，放入后台线程执行，避免卡顿主线程 UI
    tokio::task::spawn_blocking(move || {
        // 走 apply_reg_file：按 (hive\key) 加锁后再写，避免与别处的同键写入互相覆盖
        apply_reg_file(&name, false)?;
        Ok(PerfTweakResult {
            success: true,
            message: "优化已应用".to_string(),
        })
    })
    .await
    .map_err(|e| format!("优化执行线程异常: {}", e))?
}

/// 恢复单个注册表优化（读取 aq_registry_restore/<name>.restore.reg 并通过 winreg 写入）
#[tauri::command]
pub async fn restore_registry_tweak(name: String) -> Result<PerfTweakResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    tokio::task::spawn_blocking(move || {
        // 恢复路径同样按 (hive\key) 加锁，避免批量恢复时同键并发写
        apply_reg_file(&name, true)?;
        Ok(PerfTweakResult {
            success: true,
            message: "优化已恢复".to_string(),
        })
    })
    .await
    .map_err(|e| format!("恢复执行线程异常: {}", e))?
}

/// 并行执行一批注册表 .reg 应用/恢复任务（按 CPU 数分块并发）
/// 返回 (成功数, 失败列表)。restore=true 时读取 <name>.restore.reg 执行恢复。
///
/// 并发安全：单条任务内部由 apply_reg_file 按 (hive\key) 加锁，
/// 同一注册表键的写入串行化，结果不再取决于线程调度；
/// 不同键仍并行，吞吐不受影响。
/// 隔离性：每条任务用 catch_unwind 包裹，任一条 panic/失败都不会影响其它项。
fn batch_apply_reg_files(names: &[String], restore: bool) -> (usize, Vec<(String, String)>) {
    let results: Mutex<Vec<(String, Result<(), String>)>> = Mutex::new(Vec::new());
    let worker_count = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(1, 8);
    let chunk_size = names.len().div_ceil(worker_count);

    std::thread::scope(|s| {
        for chunk in names.chunks(chunk_size.max(1)) {
            let res_ref = &results;
            s.spawn(move || {
                let mut local: Vec<(String, Result<(), String>)> = Vec::new();
                for name in chunk {
                    // 单项 panic 也不能带崩整批：捕获后记为该项失败，其余项继续
                    let r = panic::catch_unwind(panic::AssertUnwindSafe(|| {
                        apply_reg_file(name, restore)
                    }))
                    .unwrap_or_else(|_| Err(format!("{} 执行时发生内部异常", name)));
                    local.push((name.clone(), r));
                }
                res_ref.lock().unwrap().extend(local);
            });
        }
    });

    let all = results.into_inner().unwrap();
    let success_count = all.iter().filter(|(_, r)| r.is_ok()).count();
    let failed: Vec<(String, String)> = all
        .into_iter()
        .filter_map(|(name, r)| r.err().map(|e| (name, e)))
        .collect();
    (success_count, failed)
}

/// 批量应用注册表优化
#[tauri::command]
pub async fn batch_apply_registry_tweaks(names: Vec<String>) -> Result<PerfTweakResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    tokio::task::spawn_blocking(move || {
        let (success_count, failed) = batch_apply_reg_files(&names, false);

        if failed.is_empty() {
            Ok(PerfTweakResult {
                success: true,
                message: format!("成功应用 {} 项优化", success_count),
            })
        } else {
            let failed_names: Vec<String> = failed.iter().map(|(n, _)| n.clone()).collect();
            Ok(PerfTweakResult {
                success: failed.len() < names.len(),
                message: format!(
                    "成功 {} 项，失败 {} 项: {}",
                    success_count,
                    failed.len(),
                    failed_names.join(", ")
                ),
            })
        }
    })
    .await
    .map_err(|e| format!("批量优化线程异常: {}", e))?
}

/// 批量恢复注册表优化
#[tauri::command]
pub async fn batch_restore_registry_tweaks(names: Vec<String>) -> Result<PerfTweakResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    tokio::task::spawn_blocking(move || {
        let (success_count, failed) = batch_apply_reg_files(&names, true);

        if failed.is_empty() {
            Ok(PerfTweakResult {
                success: true,
                message: format!("成功恢复 {} 项优化", success_count),
            })
        } else {
            let failed_names: Vec<String> = failed.iter().map(|(n, _)| n.clone()).collect();
            Ok(PerfTweakResult {
                success: failed.len() < names.len(),
                message: format!(
                    "成功 {} 项，失败 {} 项: {}",
                    success_count,
                    failed.len(),
                    failed_names.join(", ")
                ),
            })
        }
    })
    .await
    .map_err(|e| format!("批量恢复线程异常: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_reg_hive_accepts_supported_roots() {
        assert_eq!(
            parse_reg_hive(r"HKEY_LOCAL_MACHINE\SOFTWARE\Test")
                .unwrap()
                .1,
            r"SOFTWARE\Test"
        );
        assert_eq!(
            parse_reg_hive(r"HKEY_CURRENT_USER\Software\Foo").unwrap().1,
            r"Software\Foo"
        );
        assert_eq!(
            parse_reg_hive(r"HKEY_CLASSES_ROOT\.reg").unwrap().1,
            r".reg"
        );
        assert_eq!(
            parse_reg_hive(r"HKEY_USERS\S-1-5-18\Software").unwrap().1,
            r"S-1-5-18\Software"
        );
    }

    #[test]
    fn parse_reg_hive_rejects_unknown_or_malformed_roots() {
        assert!(
            parse_reg_hive(r"HKEY_CURRENT_CONFIG\System")
                .unwrap_err()
                .contains("不支持的注册表根键"),
            "未列出的根键应被拒绝"
        );
        // 根键前缀区分大小写
        assert!(parse_reg_hive(r"hkey_local_machine\SOFTWARE").is_err());
        // 缺少反斜杠（没有子路径）应被拒绝
        assert!(parse_reg_hive("HKEY_LOCAL_MACHINE").is_err());
        // 完全没有根键前缀
        assert!(parse_reg_hive(r"SOFTWARE\Test").is_err());
    }

    #[test]
    fn read_reg_file_errors_for_missing_file() {
        let err = read_reg_file("__lunathbox_no_such_tweak__", false).unwrap_err();
        assert!(err.contains("未找到注册表文件"), "实际: {err}");
        assert!(err.contains("__lunathbox_no_such_tweak__.reg"));
        // 恢复模式使用 .restore.reg 后缀
        let err_restore = read_reg_file("__lunathbox_no_such_tweak__", true).unwrap_err();
        assert!(err_restore.contains(".restore.reg"), "实际: {err_restore}");
    }

    #[test]
    fn apply_reg_content_noop_without_writable_entries() {
        // 只有文件头与注释：不产生任何注册表写入，直接成功
        let content = "Windows Registry Editor Version 5.00\r\n\r\n; 只是注释\r\n\r\n";
        assert_eq!(apply_reg_content(content), Ok(()));
        // 未出现 [HKEY_...] 键路径前，值行一律被忽略（不会写注册表）
        let content = "\"Foo\"=dword:00000001\n\"Bar\"=\"baz\"\n@=\"default\"\n";
        assert_eq!(apply_reg_content(content), Ok(()));
    }

    #[test]
    fn apply_reg_content_rejects_unknown_hive() {
        let content = "[HKEY_INVALID_ROOT\\Software\\LunathBoxTest]\n\"Foo\"=dword:00000001\n";
        let err = apply_reg_content(content).unwrap_err();
        assert!(err.contains("不支持的注册表根键"), "实际: {err}");
    }

    /// 只读扫描：删除型目标在键不存在时视为已达成（键行失败打开 + 值为 "-"）。
    #[test]
    fn scan_reg_content_matches_delete_target_when_key_absent() {
        let content = "Windows Registry Editor Version 5.00\n\n\
                       [-HKEY_LOCAL_MACHINE\\SOFTWARE\\LunathBoxTest_Missing_9f3a]\n\n\
                       \"Foo\"=-\n";
        assert_eq!(scan_reg_content(content), Ok(true));
    }

    /// 只读扫描：键不存在时 dword 目标必然不匹配。
    #[test]
    fn scan_reg_content_reports_mismatch_when_key_absent() {
        let content =
            "[HKEY_LOCAL_MACHINE\\SOFTWARE\\LunathBoxTest_Missing_9f3a]\n\"Foo\"=dword:00000001\n";
        assert_eq!(scan_reg_content(content), Ok(false));
    }

    #[test]
    fn scan_reg_content_vacuous_true_on_empty_content() {
        assert_eq!(scan_reg_content(""), Ok(true));
        assert_eq!(scan_reg_content("; 只有一句注释\n"), Ok(true));
    }

    /// 文件缺失时批量应用全部失败：read_reg_file 先报错，绝不触达注册表写入。
    #[test]
    fn batch_apply_reg_files_all_fail_for_missing_files() {
        let names = vec![
            "__lunathbox_no_such_tweak__".to_string(),
            "__lunathbox_no_such_tweak_2__".to_string(),
        ];
        let (ok, failed) = batch_apply_reg_files(&names, false);
        assert_eq!(ok, 0);
        assert_eq!(failed.len(), 2);
        // 结果由多个工作线程汇入，顺序不保证；两边都排序后按集合断言
        let mut failed_names: Vec<&str> = failed.iter().map(|(n, _)| n.as_str()).collect();
        failed_names.sort();
        let mut expected = vec![
            "__lunathbox_no_such_tweak__",
            "__lunathbox_no_such_tweak_2__",
        ];
        expected.sort();
        assert_eq!(failed_names, expected);
        for (_, msg) in &failed {
            assert!(msg.contains("未找到注册表文件"), "实际: {msg}");
        }
    }

    #[tokio::test]
    async fn scan_registry_tweaks_reports_missing_file_as_not_applied() {
        let results = scan_registry_tweaks(vec!["__lunathbox_no_such_tweak__".to_string()])
            .await
            .unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].name, "__lunathbox_no_such_tweak__");
        assert!(!results[0].applied, "文件缺失的优化项应报告为未应用");
    }
}
