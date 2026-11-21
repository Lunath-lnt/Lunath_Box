// 自 optimization.rs 拆出：ACE 自动检测与游戏进程优化（三角洲优先级/亲和性/全游戏优化/ACE 注册表限制）

use super::*;

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, Default)]
pub struct AceAutoDetectConfig {
    pub enabled: bool,
}

#[derive(serde::Serialize, Clone, Debug, Default)]
pub struct AceAutoDetectStats {
    pub is_running: bool,
    pub last_check: Option<String>,
    pub total_optimized: u32,
    pub currently_optimized: Vec<String>,
}

#[derive(serde::Serialize, Clone, Debug)]
pub struct AceAutoDetectStatus {
    pub enabled: bool,
    pub is_running: bool,
    pub last_check: Option<String>,
    pub total_optimized: u32,
    pub currently_optimized: Vec<String>,
}

static AUTO_DETECT_CONFIG: Mutex<Option<AceAutoDetectConfig>> = Mutex::new(None);
static AUTO_DETECT_GENERATION: AtomicU64 = AtomicU64::new(0);
static AUTO_DETECT_STATS: Mutex<Option<AceAutoDetectStats>> = Mutex::new(None);

// 内存中的 enabled 状态，避免 store 读取竞争
static AUTO_DETECT_ENABLED: AtomicBool = AtomicBool::new(false);

pub(crate) const ACE_PROCESS_NAMES: &[&str] = &[
    "ACE-Tray.exe",
    "ACE-BASE.exe",
    "ACE-GAME.exe",
    "ACE-Client.exe",
    "SGuard64.exe",
    "SGuardSvc64.exe",
    "SGuardLite64.exe",
    "SGuardLite.exe",
    "SGuardSvc.exe",
];
const ACE_DETECT_INTERVAL_SECS: u64 = 5;

fn update_auto_detect_stats(optimized: Vec<String>) {
    let mut stats = AUTO_DETECT_STATS.lock().unwrap();
    if stats.is_none() {
        *stats = Some(AceAutoDetectStats::default());
    }
    if let Some(ref mut s) = *stats {
        s.is_running = true;
        s.last_check = Some(chrono::Local::now().to_rfc3339());
        s.total_optimized = s.total_optimized.saturating_add(optimized.len() as u32);
        s.currently_optimized = optimized;
    }
}

fn set_auto_detect_running(running: bool) {
    let mut stats = AUTO_DETECT_STATS.lock().unwrap();
    if let Some(ref mut s) = *stats {
        s.is_running = running;
    }
}

fn detect_and_optimize_ace_processes() -> Vec<String> {
    let mut optimized = Vec::new();
    let mut found_unauthorized = 0u32;

    let mut system = System::new();
    system.refresh_processes();

    for process in system.processes().values() {
        let name = process.name().to_string();
        let name_lower = name.to_lowercase();

        if ACE_PROCESS_NAMES
            .iter()
            .any(|n| n.to_lowercase() == name_lower)
        {
            let pid = process.pid().as_u32();
            let mut this_optimized = false;

            // 1. 启用调度优化（BELOW_NORMAL 优先级 + I/O VeryLow + 低内存优先级）
            if enable_process_efficiency_mode(pid) || set_process_low_priority(pid) {
                this_optimized = true;
            }

            // 2. 限制亲和性为 CPU0 (affinity = 1)，直接 Win32 API
            if set_process_affinity(pid, 1) {
                this_optimized = true;
            }

            if this_optimized {
                optimized.push(name);
            } else {
                found_unauthorized += 1;
            }
        }
    }

    if found_unauthorized > 0 {
        log::warn!(
            "[ACE auto-detect] 发现 {} 个 ACE 进程无法修改（需管理员权限），已跳过",
            found_unauthorized
        );
    }

    optimized
}

fn ace_auto_detect_loop(config: AceAutoDetectConfig, generation: u64) {
    // 启动时立即标记为运行中
    set_auto_detect_running(true);

    loop {
        if AUTO_DETECT_GENERATION.load(Ordering::Relaxed) != generation {
            break;
        }

        thread::sleep(Duration::from_secs(ACE_DETECT_INTERVAL_SECS));

        if AUTO_DETECT_GENERATION.load(Ordering::Relaxed) != generation {
            break;
        }

        if !config.enabled {
            continue;
        }

        let optimized = detect_and_optimize_ace_processes();
        update_auto_detect_stats(optimized);
    }
    set_auto_detect_running(false);
}

async fn load_persisted_config(app: &tauri::AppHandle) -> AceAutoDetectConfig {
    match app.store("ace_auto_detect.json") {
        Ok(store) => {
            if let Some(value) = store.get("config") {
                if let Ok(config) = serde_json::from_value::<AceAutoDetectConfig>(value) {
                    return config;
                }
            }
        }
        Err(e) => {
            log::warn!("Failed to open ace_auto_detect store: {}", e);
        }
    }
    AceAutoDetectConfig::default()
}

async fn save_persisted_config(app: &tauri::AppHandle, config: &AceAutoDetectConfig) {
    match app.store("ace_auto_detect.json") {
        Ok(store) => {
            store.set("config", serde_json::to_value(config).unwrap());
            if let Err(e) = store.save() {
                log::error!("Failed to save ace_auto_detect config: {}", e);
            }
        }
        Err(e) => {
            log::error!("Failed to open ace_auto_detect store for saving: {}", e);
        }
    }
}

#[tauri::command]
pub async fn set_ace_auto_detect(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    // 读取当前内存状态，避免重复操作
    let current = AUTO_DETECT_ENABLED.load(Ordering::Relaxed);
    if current == enabled {
        return Ok(()); // 状态未变，无需处理
    }

    let gen = AUTO_DETECT_GENERATION.fetch_add(1, Ordering::Relaxed) + 1;

    let config = AceAutoDetectConfig { enabled };

    {
        let mut cfg = AUTO_DETECT_CONFIG.lock().map_err(|e| e.to_string())?;
        *cfg = Some(config.clone());
    }

    // 更新内存状态（立即生效，供 status 读取）
    AUTO_DETECT_ENABLED.store(enabled, Ordering::Relaxed);

    // 持久化保存（异步，不阻塞）
    save_persisted_config(&app, &config).await;

    if enabled {
        thread::spawn(move || {
            // 捕获 panic，防止线程意外退出
            let _ = panic::catch_unwind(|| {
                ace_auto_detect_loop(config, gen);
            });
            set_auto_detect_running(false);
        });
    } else {
        set_auto_detect_running(false);
    }

    Ok(())
}

#[tauri::command]
pub async fn get_ace_auto_detect_status(
    _app: tauri::AppHandle,
) -> Result<AceAutoDetectStatus, String> {
    // 直接读取内存状态，避免 store 读取竞争
    let enabled = AUTO_DETECT_ENABLED.load(Ordering::Relaxed);

    let stats = AUTO_DETECT_STATS.lock().map_err(|e| e.to_string())?;
    let stats = stats.clone().unwrap_or_default();

    Ok(AceAutoDetectStatus {
        enabled,
        is_running: stats.is_running && enabled,
        last_check: stats.last_check,
        total_optimized: stats.total_optimized,
        currently_optimized: stats.currently_optimized,
    })
}

#[tauri::command]
pub async fn init_ace_auto_detect(app: tauri::AppHandle) -> Result<(), String> {
    let config = load_persisted_config(&app).await;

    // 初始化内存状态
    AUTO_DETECT_ENABLED.store(config.enabled, Ordering::Relaxed);

    if config.enabled {
        let gen = AUTO_DETECT_GENERATION.fetch_add(1, Ordering::Relaxed) + 1;

        {
            let mut cfg = AUTO_DETECT_CONFIG.lock().map_err(|e| e.to_string())?;
            *cfg = Some(config.clone());
        }

        thread::spawn(move || {
            let _ = panic::catch_unwind(|| {
                ace_auto_detect_loop(config, gen);
            });
            set_auto_detect_running(false);
        });
    }

    Ok(())
}

#[derive(serde::Serialize)]
pub struct ProcessOptimizeResult {
    pub success: bool,
    pub message: String,
    pub process_name: String,
    pub was_running: bool,
}

#[tauri::command]
pub async fn boost_delta_force_priority() -> Result<ProcessOptimizeResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    let target = "DeltaForceClient-Win64-Shipping.exe";
    let mut system = System::new();
    system.refresh_processes();

    let mut boosted = false;
    for process in system.processes().values() {
        if process.name().eq_ignore_ascii_case(target)
            && set_process_realtime_priority(process.pid().as_u32())
        {
            boosted = true;
        }
    }

    if boosted {
        Ok(ProcessOptimizeResult {
            success: true,
            message: "三角洲进程优先级已提升为「超高」（实时）".to_string(),
            process_name: target.to_string(),
            was_running: true,
        })
    } else {
        // 检查是否找到了进程但改不动
        let found = system
            .processes()
            .values()
            .any(|p| p.name().eq_ignore_ascii_case(target));
        Ok(ProcessOptimizeResult {
            success: false,
            message: if found {
                "三角洲进程已运行，但优先级修改失败（进程受保护或权限不足）".to_string()
            } else {
                "三角洲游戏未运行，请先启动游戏".to_string()
            },
            process_name: target.to_string(),
            was_running: found,
        })
    }
}

#[derive(serde::Serialize)]
pub struct PriorityResult {
    pub success: bool,
    pub message: String,
    pub process_name: String,
    pub was_running: bool,
}

#[tauri::command]
pub async fn boost_delta_force_affinity() -> Result<PriorityResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    let target = "DeltaForceClient-Win64-Shipping.exe";
    // 默认掩码：使用除 CPU0 外的所有核心（与原 PowerShell 版一致）
    let num_cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let all_cores_mask: u64 = if num_cores >= 64 {
        u64::MAX
    } else {
        (1u64 << num_cores) - 1
    };
    let mask = all_cores_mask ^ 1;

    let mut system = System::new();
    system.refresh_processes();

    let mut found = false;
    let mut applied = false;
    for process in system.processes().values() {
        if process.name().eq_ignore_ascii_case(target) {
            found = true;
            if set_process_affinity(process.pid().as_u32(), mask) {
                applied = true;
            }
        }
    }

    Ok(PriorityResult {
        success: applied,
        message: if applied {
            "三角洲进程已设置为使用所有处理器核心".to_string()
        } else if found {
            "三角洲进程已运行，但核心分配修改失败（进程受保护或权限不足）".to_string()
        } else {
            "三角洲游戏未运行，请先启动游戏".to_string()
        },
        process_name: target.to_string(),
        was_running: found,
    })
}

#[derive(serde::Serialize)]
pub struct AcePartialResult {
    pub success: bool,
    pub message: String,
    pub count: u32,
    pub found_count: u32,
}

/// 根据 found/count 生成统一文案，区分"未找到"、"受保护无法修改"、"部分成功"、"全部成功"
pub(crate) fn ace_message(found: u32, count: u32, ok_template: &str) -> String {
    if found == 0 {
        return "未找到运行中的 ACE 进程".to_string();
    }
    if count == 0 {
        return format!(
            "发现 {} 个 ACE 进程，但无法修改（ACE 反作弊保护了这些进程）",
            found
        );
    }
    if count < found {
        return format!(
            "{}（另有 {} 个受 ACE 反作弊保护无法修改）",
            ok_template.replace("{}", &count.to_string()),
            found - count
        );
    }
    ok_template.replace("{}", &count.to_string())
}

#[tauri::command]
pub async fn limit_ace_priority() -> Result<AcePartialResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }
    if !is_admin() {
        return Err("修改 ACE 进程需要管理员权限。当前 LunathBox 未以管理员身份运行，请右键「以管理员身份运行」后重试".to_string());
    }

    let mut found = 0u32;
    let mut count = 0u32;

    let mut system = System::new();
    system.refresh_processes();

    for process in system.processes().values() {
        let name = process.name().to_string();
        let name_lower = name.to_lowercase();
        if ACE_PROCESS_NAMES
            .iter()
            .any(|n| n.to_lowercase() == name_lower)
        {
            found += 1;
            if set_process_low_priority(process.pid().as_u32()) {
                count += 1;
            }
        }
    }

    Ok(AcePartialResult {
        success: count > 0,
        message: ace_message(found, count, "已限制 {} 个 ACE 进程优先级"),
        count,
        found_count: found,
    })
}

#[tauri::command]
pub async fn restrict_ace_affinity() -> Result<AcePartialResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    // 默认掩码 = 1，只使用 CPU0
    restrict_ace_affinity_impl(1, "已限制 {} 个 ACE 进程使用单核心")
}

#[tauri::command]
pub async fn restrict_ace_affinity_with_mask(mask: u64) -> Result<AcePartialResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    restrict_ace_affinity_impl(mask, "已限制 {} 个 ACE 进程使用指定核心")
}

/// ACE 亲和性限制的统一实现：直接 Win32 API，不走 PowerShell
fn restrict_ace_affinity_impl(mask: u64, ok_template: &str) -> Result<AcePartialResult, String> {
    if !is_admin() {
        return Err("修改 ACE 进程需要管理员权限。当前 LunathBox 未以管理员身份运行，请右键「以管理员身份运行」后重试".to_string());
    }

    let mut found = 0u32;
    let mut count = 0u32;

    let mut system = System::new();
    system.refresh_processes();

    for process in system.processes().values() {
        let name = process.name().to_string();
        let name_lower = name.to_lowercase();
        if ACE_PROCESS_NAMES
            .iter()
            .any(|n| n.to_lowercase() == name_lower)
        {
            found += 1;
            if set_process_affinity(process.pid().as_u32(), mask) {
                count += 1;
            }
        }
    }

    Ok(AcePartialResult {
        success: count > 0,
        message: ace_message(found, count, ok_template),
        count,
        found_count: found,
    })
}

// ===== 注册表强制限制（IFEO PerfOptions）=====
// 原理：Windows Image File Execution Options 的 PerfOptions 会在进程启动时
// 由系统直接应用 CPU 优先级 / I/O 优先级，无需进程运行时注入，且对
// 受保护的 ACE 内核进程也生效（进程无法自行改回，除非删除注册表项）。
// 注意：这是注册表级持久设置，会一直生效直到被恢复。

const ACE_IFEO_PERF: &[(&str, &[(&str, u32)])] = &[
    (
        "DeltaForceClient-Win64-Shipping.exe",
        &[("CpuPriorityClass", 3u32), ("IoPriority", 3u32)],
    ),
    (
        "SGuard64.exe",
        &[("CpuPriorityClass", 1u32), ("IoPriority", 1u32)],
    ),
    (
        "SGuardSvc64.exe",
        &[("CpuPriorityClass", 1u32), ("IoPriority", 1u32)],
    ),
];

fn ifeo_perf_options_path(process_name: &str) -> String {
    format!(
        r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\{}\PerfOptions",
        process_name
    )
}

/// 应用注册表强制限制（IFEO PerfOptions），需要管理员权限
#[tauri::command]
pub async fn apply_ace_registry_limits() -> Result<PerfTweakResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }
    if !is_admin() {
        return Err("写入注册表需要管理员权限。当前 LunathBox 未以管理员身份运行，请右键「以管理员身份运行」后重试".to_string());
    }

    for &(proc_name, values) in ACE_IFEO_PERF {
        let path = ifeo_perf_options_path(proc_name);
        let (key, _) = RegKey::predef(HKEY_LOCAL_MACHINE)
            .create_subkey(&path)
            .map_err(|e| format!("创建注册表键失败 ({}): {}", proc_name, e))?;
        for &(value_name, value) in values {
            key.set_value(value_name, &value)
                .map_err(|e| format!("写入注册表失败 ({} \\ {}): {}", proc_name, value_name, e))?;
        }
    }

    Ok(PerfTweakResult {
        success: true,
        message: "注册表强制限制已应用（进程启动时自动生效，需重启游戏/相关进程后生效）"
            .to_string(),
    })
}

/// 恢复注册表强制限制：删除对应 PerfOptions 值（不影响其他自定义项）
#[tauri::command]
pub async fn restore_ace_registry_limits() -> Result<PerfTweakResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }
    if !is_admin() {
        return Err("写入注册表需要管理员权限。当前 LunathBox 未以管理员身份运行，请右键「以管理员身份运行」后重试".to_string());
    }

    for &(proc_name, values) in ACE_IFEO_PERF {
        let path = ifeo_perf_options_path(proc_name);
        // 只读句柄 delete_value 一定失败，这里换成 KEY_SET_VALUE；键不存在就当已经恢复。
        let Ok(key) =
            RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey_with_flags(&path, KEY_SET_VALUE)
        else {
            continue;
        };
        for &(value_name, _) in values {
            match key.delete_value(value_name) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => log::warn!("恢复 ACE 注册表限制失败 {}\\{}：{}", path, value_name, e),
            }
        }
    }

    Ok(PerfTweakResult {
        success: true,
        message: "注册表强制限制已恢复（相关进程重启后生效）".to_string(),
    })
}

#[tauri::command]
pub async fn boost_delta_force_affinity_with_mask(mask: u64) -> Result<PriorityResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    let target = "DeltaForceClient-Win64-Shipping.exe";
    let mut system = System::new();
    system.refresh_processes();

    let mut found = false;
    let mut applied = false;
    for process in system.processes().values() {
        if process.name().eq_ignore_ascii_case(target) {
            found = true;
            if set_process_affinity(process.pid().as_u32(), mask) {
                applied = true;
            }
        }
    }

    Ok(PriorityResult {
        success: applied,
        message: if applied {
            "三角洲进程已设置为使用指定处理器核心".to_string()
        } else if found {
            "三角洲进程已运行，但核心分配修改失败（进程受保护或权限不足）".to_string()
        } else {
            "三角洲游戏未运行，请先启动游戏".to_string()
        },
        process_name: target.to_string(),
        was_running: found,
    })
}

#[derive(serde::Serialize)]
pub struct AllGameOptimizeResult {
    pub success: bool,
    pub message: String,
    pub delta_boosted: bool,
    pub ace_limited: bool,
    pub ace_count: u32,
}

#[tauri::command]
pub async fn optimize_all_game_processes() -> Result<AllGameOptimizeResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    let delta_target = "DeltaForceClient-Win64-Shipping.exe";

    let mut system = System::new();
    system.refresh_processes();

    // 1) DeltaForce: 提升优先级为 RealTime
    let mut delta_boosted = false;
    for process in system.processes().values() {
        if process.name().eq_ignore_ascii_case(delta_target)
            && set_process_realtime_priority(process.pid().as_u32())
        {
            delta_boosted = true;
        }
    }

    // 2) ACE: 优先级降为 Idle + 限制亲和性为 CPU0
    let mut ace_found: u32 = 0;
    let mut ace_count: u32 = 0;
    for process in system.processes().values() {
        let name = process.name().to_string();
        let name_lower = name.to_lowercase();
        if ACE_PROCESS_NAMES
            .iter()
            .any(|n| n.to_lowercase() == name_lower)
        {
            ace_found += 1;
            let pid = process.pid().as_u32();
            let priority_ok = set_process_low_priority(pid);
            let affinity_ok = set_process_affinity(pid, 1);
            if priority_ok || affinity_ok {
                ace_count += 1;
            }
        }
    }

    let ace_limited = ace_count > 0;

    let mut msgs: Vec<String> = Vec::new();
    if delta_boosted {
        msgs.push("三角洲: 已优化".to_string());
    } else {
        msgs.push("三角洲: 未运行".to_string());
    }
    if ace_found == 0 {
        msgs.push("ACE: 未运行".to_string());
    } else if ace_count == 0 {
        msgs.push(format!("ACE: 发现 {} 个进程，需管理员权限", ace_found));
    } else if ace_count < ace_found {
        msgs.push(format!(
            "ACE: 已限制 {} 个进程（另有 {} 个需管理员权限）",
            ace_count,
            ace_found - ace_count
        ));
    } else {
        msgs.push(format!("ACE: 已限制 {} 个进程", ace_count));
    }

    Ok(AllGameOptimizeResult {
        success: delta_boosted || ace_limited,
        message: msgs.join(" | "),
        delta_boosted,
        ace_limited,
        ace_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ace_message_no_process_found() {
        let tpl = "已限制 {} 个 ACE 进程优先级";
        assert_eq!(ace_message(0, 0, tpl), "未找到运行中的 ACE 进程");
        // found == 0 时无论 count 如何都返回未找到
        assert_eq!(ace_message(0, 1, tpl), "未找到运行中的 ACE 进程");
    }

    #[test]
    fn ace_message_found_but_all_protected() {
        let msg = ace_message(3, 0, "已限制 {} 个 ACE 进程优先级");
        assert!(msg.contains("发现 3 个 ACE 进程"), "实际: {msg}");
        assert!(msg.contains("无法修改"), "实际: {msg}");
    }

    #[test]
    fn ace_message_partial_success_mentions_protected_count() {
        let msg = ace_message(3, 2, "已限制 {} 个 ACE 进程优先级");
        assert!(msg.starts_with("已限制 2 个 ACE 进程优先级"), "实际: {msg}");
        assert!(
            msg.contains("另有 1 个受 ACE 反作弊保护无法修改"),
            "实际: {msg}"
        );
    }

    #[test]
    fn ace_message_full_success_is_plain_template() {
        assert_eq!(
            ace_message(2, 2, "已限制 {} 个 ACE 进程优先级"),
            "已限制 2 个 ACE 进程优先级"
        );
        assert_eq!(
            ace_message(1, 1, "效能模式已开启 {} 个"),
            "效能模式已开启 1 个"
        );
    }

    #[test]
    fn ace_process_names_shape() {
        assert!(!ACE_PROCESS_NAMES.is_empty());
        for name in ACE_PROCESS_NAMES {
            assert!(name.ends_with(".exe"), "ACE 进程名应带 .exe: {name}");
            assert!(
                !name.contains(char::is_whitespace),
                "ACE 进程名不应含空白: {name}"
            );
        }
        // 大小写不敏感去重
        let mut lower: Vec<String> = ACE_PROCESS_NAMES.iter().map(|n| n.to_lowercase()).collect();
        lower.sort();
        let before = lower.len();
        lower.dedup();
        assert_eq!(lower.len(), before, "ACE 进程名不应重复");
    }

    #[test]
    fn ifeo_perf_options_path_format() {
        assert_eq!(
            ifeo_perf_options_path("SGuard64.exe"),
            r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\SGuard64.exe\PerfOptions"
        );
        assert_eq!(
            ifeo_perf_options_path("ACE-Tray.exe"),
            r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\ACE-Tray.exe\PerfOptions"
        );
    }

    #[test]
    fn ifeo_perf_entries_are_well_formed() {
        assert!(!ACE_IFEO_PERF.is_empty());
        let mut names: Vec<&str> = ACE_IFEO_PERF.iter().map(|(n, _)| *n).collect();
        names.sort();
        let before = names.len();
        names.dedup();
        assert_eq!(names.len(), before, "IFEO 目标进程不应重复");
        for (proc_name, values) in ACE_IFEO_PERF {
            assert!(
                proc_name.ends_with(".exe"),
                "IFEO 目标应为 exe: {proc_name}"
            );
            assert!(!values.is_empty(), "{proc_name} 应至少写一个值");
            for (value_name, value) in *values {
                assert!(
                    *value_name == "CpuPriorityClass" || *value_name == "IoPriority",
                    "意外的 IFEO 值名: {value_name}"
                );
                assert!(
                    (1..=5).contains(value),
                    "{proc_name} 的 {value_name} 值越界: {value}"
                );
            }
        }
    }

    #[test]
    fn ace_auto_detect_config_serde_roundtrip() {
        let cfg = AceAutoDetectConfig { enabled: true };
        let json = serde_json::to_string(&cfg).unwrap();
        assert_eq!(json, r#"{"enabled":true}"#);
        let back: AceAutoDetectConfig = serde_json::from_str(&json).unwrap();
        assert!(back.enabled);
        assert!(!AceAutoDetectConfig::default().enabled);
    }
}
