use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{App, AppHandle, Manager};

pub struct SensorChild(pub Mutex<Option<Child>>);

/// LHML 传感器单条数据（与 C# SensorReading 对齐）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SensorReading {
    pub hardware: String,
    #[serde(rename = "hardwareType")]
    pub hardware_type: String,
    #[serde(rename = "subHardware")]
    pub sub_hardware: Option<String>,
    pub name: String,
    #[serde(rename = "sensorType")]
    pub sensor_type: String,
    pub value: f64,
    pub unit: Option<String>,
}

/// LHML 传感器响应（与 C# SensorsResponse 对齐）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SensorsResponse {
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
    pub sensors: Vec<SensorReading>,
}

/// 管道桥接：管理 LunathBoxMonitor 子进程的 stdin/stdout
pub struct SensorBridge {
    child: Child,
    reader: BufReader<std::process::ChildStdout>,
    writer: std::process::ChildStdin,
    /// 子进程启动时间。net48 + LHML 初始化需要数秒，
    /// 启动早期读管道会卡满超时，用于判断传感器是否已就绪
    started_at: std::time::Instant,
}

impl SensorBridge {
    /// 发送读取命令，返回传感器数据。
    /// 读取带超时保护：LunathBoxMonitor 子进程若卡死/不响应，会在超时后返回错误，
    /// 由调用方决定是否强制重启子进程，避免管道阻塞导致全局互斥锁被永久占用。
    pub fn read_sensors(&mut self) -> Result<SensorsResponse, String> {
        // 子进程刚启动时 LHML 仍在初始化（通常需 2~4 秒），
        // 此时发命令会卡满 8 秒管道超时。启动早期直接快速失败，
        // 让调用方（如硬件信息采集）立即返回静态数据，避免阻塞启动。
        if self.started_at.elapsed() < std::time::Duration::from_secs(5) {
            return Err("LunathBoxMonitor 传感器尚未就绪".to_string());
        }

        // 发送命令
        writeln!(self.writer, r#"{{"cmd":"read"}}"#).map_err(|e| format!("写入管道失败: {}", e))?;
        self.writer
            .flush()
            .map_err(|e| format!("刷新管道失败: {}", e))?;

        // 批量读取直到换行：优先消费 BufReader 内部缓冲，缓冲耗尽时才等待管道可读。
        // 每次循环最多处理一个缓冲块（默认 8KB），大幅减少系统调用次数；
        // 同时保留 WaitForSingleObject 超时保护，子进程卡死时仍能按时返回。
        let timeout = std::time::Duration::from_secs(8);
        let deadline = std::time::Instant::now() + timeout;
        let mut line_bytes: Vec<u8> = Vec::with_capacity(16384);

        loop {
            let buf = match self.reader.fill_buf() {
                Ok(buf) => buf,
                Err(e) => return Err(format!("读取管道失败: {}", e)),
            };

            if !buf.is_empty() {
                match buf.iter().position(|&b| b == b'\n') {
                    Some(pos) => {
                        line_bytes.extend_from_slice(&buf[..pos]);
                        self.reader.consume(pos + 1);
                        break;
                    }
                    None => {
                        line_bytes.extend_from_slice(buf);
                        let n = buf.len();
                        self.reader.consume(n);
                    }
                }
            } else {
                // 缓冲为空：等待底层管道有数据或关闭（带超时）
                if !wait_pipe_readable(&mut self.reader, deadline) {
                    return Err("读取管道超时".to_string());
                }
            }
        }

        // 子进程 (net48) 的 stdout 可能使用系统 ANSI 编码（如 GBK），
        // 用 lossy 转换保证 JSON 结构不因编码问题而整体解析失败
        let line = String::from_utf8_lossy(&line_bytes);
        let line = line.trim();
        if line.is_empty() {
            return Err("子进程返回空响应".to_string());
        }

        // 先尝试解析为 SensorsResponse
        match serde_json::from_str::<SensorsResponse>(line) {
            Ok(response) => Ok(response),
            Err(_) => {
                // 如果失败，检查是否是子进程报错 JSON（{"error":"..."}）
                if let Ok(err_obj) = serde_json::from_str::<serde_json::Value>(line) {
                    if let Some(err_msg) = err_obj.get("error").and_then(|v| v.as_str()) {
                        return Err(format!("LunathBoxMonitor 子进程报错: {}", err_msg));
                    }
                }
                Err(format!("解析传感器JSON失败: {}", line))
            }
        }
    }

    /// 检查子进程是否仍然存活
    pub fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// 优雅关闭子进程（最多等待 3 秒，超时则强制终止）
    pub fn shutdown(&mut self) {
        let _ = writeln!(self.writer, r#"{{"cmd":"exit"}}"#);
        let _ = self.writer.flush();
        let start = std::time::Instant::now();
        loop {
            match self.child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) => {
                    if start.elapsed() > std::time::Duration::from_secs(3) {
                        log::warn!("LunathBoxMonitor 子进程未在 3s 内退出，强制终止");
                        let _ = self.child.kill();
                        let _ = self.child.wait();
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
                Err(e) => {
                    log::warn!("等待 LunathBoxMonitor 退出出错: {}", e);
                    let _ = self.child.kill();
                    break;
                }
            }
        }
    }
}

/// 检查子进程 stdout 管道是否可读，带截止时间（Windows 用 WaitForSingleObject 等待管道句柄）。
/// 有数据可读或管道关闭时返回 true；超过 deadline 返回 false。
#[cfg(target_os = "windows")]
fn wait_pipe_readable(
    reader: &mut std::io::BufReader<std::process::ChildStdout>,
    deadline: std::time::Instant,
) -> bool {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{HANDLE, WAIT_OBJECT_0};
    use windows_sys::Win32::System::Threading::WaitForSingleObject;

    let handle = reader.get_ref().as_raw_handle() as HANDLE;
    loop {
        let now = std::time::Instant::now();
        if now >= deadline {
            return false;
        }
        let remaining = deadline - now;
        let wait_ms = remaining.as_millis().min(200) as u32;
        // 管道有数据或已关闭（EOF）时返回 WAIT_OBJECT_0；超时返回 WAIT_TIMEOUT
        let ret = unsafe { WaitForSingleObject(handle, wait_ms) };
        if ret == WAIT_OBJECT_0 {
            return true;
        }
        // WAIT_TIMEOUT 或其它错误：继续循环直到 deadline
    }
}

#[cfg(not(target_os = "windows"))]
fn wait_pipe_readable(
    _reader: &mut std::io::BufReader<std::process::ChildStdout>,
    _deadline: std::time::Instant,
) -> bool {
    true
}

/// 全局传感器桥接
pub static SENSOR_BRIDGE: Mutex<Option<SensorBridge>> = Mutex::new(None);

/// LHML 是否至少成功读取过一次传感器。
/// 静态硬件缓存用它判断 LunathBoxMonitor 是否已就绪：
/// 未就绪时构建的 GPU 列表可能是 WMI 兜底/NVML 单来源，不写入缓存，等就绪后重建。
pub static LHM_EVER_SUCCEEDED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// 连续健康读取至少持续这么久（秒）后，才重置自动重启计数与冷却基准（防重启风暴核心）。
const HEALTHY_RESET_SECS: u64 = 60;

/// 重启退避判定结果
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RestartBackoffDecision {
    Allow,
    Cooldown(u64),
    Exhausted,
}

fn now_unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

/// 第 N 次已发生后对应的冷却秒数（递增退避：30s → 60s → 120s → 240s，最长 300s 封顶）。
pub fn restart_cooldown_secs_for_attempt(attempts: u32, base_cooldown_secs: u64) -> u64 {
    if attempts <= 1 {
        return base_cooldown_secs.min(300);
    }
    let shift = (attempts - 1).min(4);
    let scaled = base_cooldown_secs.saturating_mul(1u64 << shift);
    scaled.min(300)
}

/// 纯函数：根据已重启次数与上次重启时间，判断是否允许立即再次拉起子进程。
pub fn evaluate_restart_backoff(
    attempts: u32,
    last_restart_secs: u64,
    now_secs: u64,
    max_attempts: u32,
    base_cooldown_secs: u64,
) -> RestartBackoffDecision {
    if attempts >= max_attempts {
        return RestartBackoffDecision::Exhausted;
    }
    let cooldown = restart_cooldown_secs_for_attempt(attempts, base_cooldown_secs);
    let elapsed = now_secs.saturating_sub(last_restart_secs);
    if last_restart_secs != 0 && elapsed < cooldown {
        RestartBackoffDecision::Cooldown(cooldown - elapsed)
    } else {
        RestartBackoffDecision::Allow
    }
}

/// 只有距上次重启已超过健康窗口（默认 60s）才允许清零计数；从未重启过视为健康。
pub fn should_reset_restart_counter(last_restart_secs: u64, now_secs: u64, healthy_window_secs: u64) -> bool {
    last_restart_secs == 0 || now_secs.saturating_sub(last_restart_secs) >= healthy_window_secs
}

/// 统一重启门禁：通过后预留一次重启配额（更新 LAST_RESTART_TIME、RESTART_ATTEMPT_COUNT +1）。
/// 任何超时 / 崩溃路径都不得绕过本门禁清零计数或清零冷却时间。
fn reserve_restart_slot() -> Result<(), String> {
    use std::sync::atomic::Ordering::Relaxed;
    let now = now_unix_secs();
    let attempts = RESTART_ATTEMPT_COUNT.load(Relaxed);
    let last = LAST_RESTART_TIME.load(Relaxed);
    match evaluate_restart_backoff(attempts, last, now, MAX_RESTART_ATTEMPTS, RESTART_COOLDOWN_SECS) {
        RestartBackoffDecision::Exhausted => Err(format!(
            "LunathBoxMonitor 连续重启已达上限（{MAX_RESTART_ATTEMPTS} 次），已暂停自动拉起以防重启风暴；请检查 PawnIO 驱动状态后手动重试"
        )),
        RestartBackoffDecision::Cooldown(rem) => Err(format!(
            "LunathBoxMonitor 重启冷却退避中（剩余 {rem}s），已限制高频拉起"
        )),
        RestartBackoffDecision::Allow => {
            LAST_RESTART_TIME.store(now, Relaxed);
            RESTART_ATTEMPT_COUNT.fetch_add(1, Relaxed);
            Ok(())
        }
    }
}

/// 重启冷却（秒）：子进程崩溃后至少等待 30s 才尝试重启
const RESTART_COOLDOWN_SECS: u64 = 30;
/// 连续重启次数上限：超过此次数后不再自动重启
const MAX_RESTART_ATTEMPTS: u32 = 5;
static LAST_RESTART_TIME: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static RESTART_ATTEMPT_COUNT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
pub static SENSOR_CHILD_EXE_PATH: std::sync::Mutex<Option<std::path::PathBuf>> =
    std::sync::Mutex::new(None);

/// 串行化「查活 → 拉起子进程 → 装回全局槽」。
/// 老代码是 drop(锁) → spawn → 覆盖，两个并发命令（CPU 负载 + GPU 温度同时到）
/// 可以都看到槽是空的，各起一个 LunathBoxMonitor，被覆盖那个的 child 没人收尸 → 孤儿进程白白占 CPU。
static SPAWN_LOCK: Mutex<()> = Mutex::new(());

/// 退出流程一旦开始就**绝不再拉起**子进程。
/// 实机日志（07:35:16）抓到过一遍完整事故：`stop_sensor_process` 刚 kill 掉 pid=25452，
/// 后面 `overlay_panel::cleanup()` 等清理项仍在读传感器，看到空槽又 spawn 出 pid=26888，
/// 于是"退出程序"之后机器上留一个常驻的 LunathBoxMonitor（占 CPU、占驱动句柄、卸载后还是活的）。
static SHUTTING_DOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 传感器子进程是否已进入退出流程（供退出期间的其它清理项判断"别再折腾了"）。
pub fn is_shutting_down() -> bool {
    SHUTTING_DOWN.load(std::sync::atomic::Ordering::SeqCst)
}

/// 把新桥装回全局槽；槽里若还挂着旧桥，先干净地关掉它，绝不留孤儿。
fn install_bridge(bridge: SensorBridge) {
    let old = SENSOR_BRIDGE
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .replace(bridge);
    if let Some(mut old) = old {
        if old.is_alive() {
            log::warn!(
                "槽里还挂着一个活的 LunathBoxMonitor (pid={})，先关闭以免重复采集",
                old.child.id()
            );
        }
        old.shutdown();
    }
}

/// 保证全局槽里有一个活的桥。返回 true = 刚刚新建/替换过，调用方应"稍后重试"。
/// 所有并发调用只会拉起一个子进程（先拿到 SPAWN_LOCK 的那个）。
fn ensure_bridge() -> Result<bool, String> {
    let _spawn_guard = SPAWN_LOCK.lock().unwrap_or_else(|p| p.into_inner());

    // 退出期间一律不新建：清理链里的读取方（overlay/滤镜/硬件报告）比 kill 晚跑，
    // 放它们过去就会在用户已经退出后留一个活的 LunathBoxMonitor。
    if SHUTTING_DOWN.load(std::sync::atomic::Ordering::SeqCst) {
        return Err("客户端正在退出，不再拉起传感器子进程".into());
    }

    // 拿锁后必须重新看一眼：可能已经被先到的线程建好了
    {
        let mut guard = SENSOR_BRIDGE.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(bridge) = guard.as_mut() {
            if bridge.is_alive() {
                return Ok(false);
            }
            let pid = bridge.child.id();
            log::debug!("LunathBoxMonitor (pid={pid}) 已退出，清槽后重新拉起");
            *guard = None; // 这里只是丢结构体，进程早已退出
        }
    }

    match spawn_sensor() {
        Ok(Some(bridge)) => {
            log::info!("已拉起 LunathBoxMonitor 子进程 (pid={})", bridge.child.id());
            install_bridge(bridge);
            Ok(true)
        }
        Ok(None) => Err("LunathBoxMonitor 未找到".to_string()),
        Err(e) => Err(format!("启动 LunathBoxMonitor 失败: {e}")),
    }
}

/// 启动传感器子进程
pub fn start_sensor_process(app: &App) {
    // 统一走带锁入口：setup 之后前端会立刻并发打好几个传感器命令，
    // 各自 "看到空槽就 spawn" 会拉起多个 LunathBoxMonitor。
    match ensure_bridge() {
        Ok(_) => {
            app.manage(SensorChild(Mutex::new(None))); // 保持兼容
        }
        Err(e) => {
            if e.contains("未找到") {
                log::info!("LunathBoxMonitor 未找到，跳过启动");
            } else {
                log::warn!("启动 LunathBoxMonitor 失败: {e}");
            }
            app.manage(SensorChild(Mutex::new(None)));
        }
    }
}

/// 停止传感器子进程
pub fn stop_sensor_process(app: &AppHandle) {
    // 立此标记：从现在起任何"槽空了就重新拉起"的路径一律拒绝，
    // 否则退出期间的其它清理项读传感器会把刚 kill 掉的子进程又复活成孤儿。
    SHUTTING_DOWN.store(true, std::sync::atomic::Ordering::SeqCst);

    // 先处理旧的 SensorChild（兼容）
    if let Some(state) = app.try_state::<SensorChild>() {
        let child = {
            let mut guard = state
                .0
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.take()
        };
        if let Some(mut child) = child {
            log::info!("正在停止传感器子进程 (pid={})", child.id());
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    // 关闭新的 SensorBridge
    if let Some(mut bridge) = SENSOR_BRIDGE.lock().unwrap().take() {
        log::info!(
            "正在关闭 LunathBoxMonitor 子进程 (pid={})",
            bridge.child.id()
        );
        bridge.shutdown();
    }
}

#[tauri::command]
pub async fn get_lhm_cpu_load() -> Result<Option<u16>, String> {
    match read_lhm_sensors() {
        Ok(response) => {
            for s in &response.sensors {
                if s.hardware_type.eq_ignore_ascii_case("CPU")
                    && s.sensor_type == "Load"
                    && (s.name == "CPU Total" || s.name == "Total")
                {
                    return Ok(Some(s.value as u16));
                }
            }
            Ok(None)
        }
        Err(e) => {
            if e.contains("尚未就绪") {
                log::debug!("LHML CPU load 读取跳过: {e}");
            } else {
                log::warn!("LHML CPU load 读取失败: {e}");
            }
            Ok(None)
        }
    }
}

fn cpu_temp_name_score(name: &str) -> u32 {
    let n = name.trim();
    let lower = n.to_ascii_lowercase();
    if n == "Core (Tctl/Tdie)" {
        return 110;
    }
    if n == "CPU Package" || n == "Package" || lower == "intel package" {
        return 105;
    }
    if n == "Tctl" || n == "Tdie" || lower == "core temperature" {
        return 100;
    }
    if lower.contains("ccd") && lower.contains("tdie") {
        return 92;
    }
    if lower.contains("ccd") {
        return 85;
    }
    if n == "Core" || n == "CPU Core" || n == "CPU Temperature" || n == "CPU Cores" {
        return 90;
    }
    if n == "CPU" {
        return 88;
    }
    if lower.contains("tctl") || lower.contains("tdie") {
        return 80;
    }
    if lower.contains("core") || lower.contains("cpu") {
        return 70;
    }
    0
}

/// 统一 CPU 温度选取纯函数：过滤无效温度（<=1°C、>125°C、NaN/Inf、0），
/// 兼容 Core (Tctl/Tdie)、CPU Package、Tctl、Tdie、CCD1 (Tdie)、CPU Core 等命名；
/// CPU 硬件类型优先，SuperIO / Motherboard 作为兜底。
pub fn pick_best_cpu_temperature(candidates: &[(String, String, f64)]) -> Option<f64> {
    let mut best: Option<(u32, f64)> = None;
    for (hw_type, name, value) in candidates {
        if !value.is_finite() || *value <= 1.0 || *value > 125.0 {
            continue;
        }
        let base = cpu_temp_name_score(name);
        if base == 0 {
            continue;
        }
        let hw_bonus = if hw_type.eq_ignore_ascii_case("CPU") {
            20
        } else if hw_type.eq_ignore_ascii_case("SuperIO") {
            4
        } else if hw_type.eq_ignore_ascii_case("Motherboard") {
            0
        } else {
            continue;
        };
        let score = base + hw_bonus;
        if best.map(|(s, _)| score > s).unwrap_or(true) {
            best = Some((score, *value));
        }
    }
    best.map(|(_, v)| v)
}

#[tauri::command]
pub async fn get_lhm_cpu_status() -> Result<(Option<u16>, Option<f64>), String> {
    match read_lhm_sensors() {
        Ok(response) => {
            let mut load = None;
            let mut temp_candidates: Vec<(String, String, f64)> = Vec::new();
            for s in &response.sensors {
                if s.hardware_type.eq_ignore_ascii_case("CPU")
                    && s.sensor_type == "Load"
                    && (s.name == "CPU Total" || s.name == "Total")
                {
                    load = Some(s.value as u16);
                }
                // 收集候选温度（含 CCD1 (Tdie) / Tdie 等命名），统一走优先级评分并过滤 0/异常值
                if s.sensor_type == "Temperature" {
                    temp_candidates.push((s.hardware_type.clone(), s.name.clone(), s.value));
                }
            }
            let temp = pick_best_cpu_temperature(&temp_candidates);
            Ok((load, temp))
        }
        Err(e) => {
            if e.contains("尚未就绪") {
                log::debug!("LHML CPU status 读取跳过: {e}");
            } else {
                log::warn!("LHML CPU status 读取失败: {e}");
            }
            Ok((None, None))
        }
    }
}

#[tauri::command]
pub async fn get_lhm_gpu_status() -> Result<Vec<(Option<f64>, Option<u32>)>, String> {
    match read_lhm_sensors() {
        Ok(response) => {
            let gpu_hardware_types: Vec<_> = {
                let mut types: Vec<_> = response
                    .sensors
                    .iter()
                    .filter(|s| s.hardware_type.to_lowercase().starts_with("gpu"))
                    .map(|s| s.hardware_type.clone())
                    .collect();
                types.dedup();
                types
            };

            // 判断是否存在 NVIDIA 独显（仅 NVIDIA 明确是独显，AMD 可能是 APU 核显）
            let has_nvidia = gpu_hardware_types
                .iter()
                .any(|t| t.eq_ignore_ascii_case("GpuNvidia"));

            let mut results = Vec::new();
            for hw_type in &gpu_hardware_types {
                // NVIDIA 独显存在时跳过 Intel 核显，AMD 核显保留显示
                if has_nvidia && hw_type.eq_ignore_ascii_case("GpuIntel") {
                    log::info!("跳过核显(LHML): 存在 NVIDIA 独显，忽略 GpuIntel");
                    continue;
                }
                let temp = response
                    .sensors
                    .iter()
                    .filter(|s| {
                        s.hardware_type == *hw_type
                            && s.sensor_type == "Temperature"
                            && (s.name == "GPU Core"
                                || s.name == "GPU"
                                || s.name == "Core"
                                || s.name == "GPU Temperature")
                    })
                    .map(|s| s.value)
                    .next();
                let usage = response
                    .sensors
                    .iter()
                    .filter(|s| {
                        s.hardware_type == *hw_type
                            && s.sensor_type == "Load"
                            && (s.name == "GPU Core"
                                || s.name == "D3D 3D"
                                || s.name == "GPU"
                                || s.name == "D3D Usage"
                                || s.name == "Core")
                    })
                    .map(|s| s.value as u32)
                    .next();
                results.push((temp, usage));
            }
            Ok(results)
        }
        Err(e) => {
            if e.contains("尚未就绪") {
                log::debug!("LHML GPU status 读取跳过: {e}");
            } else {
                log::warn!("LHML GPU status 读取失败: {e}");
            }
            Ok(Vec::new())
        }
    }
}

/// 从 LHML 读取传感器数据（内部实现，请使用带缓存的 read_lhm_sensors）
fn read_lhm_sensors_inner() -> Result<SensorsResponse, String> {
    let mut guard = SENSOR_BRIDGE
        .lock()
        .map_err(|e| format!("锁获取失败: {}", e))?;

    match guard.as_mut() {
        Some(bridge) => {
            if !bridge.is_alive() {
                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs();
                let _ = now;
                let attempts = RESTART_ATTEMPT_COUNT.load(std::sync::atomic::Ordering::Relaxed);
                *guard = None;
                if let Err(msg) = reserve_restart_slot() {
                    log::warn!("LunathBoxMonitor 子进程退出但未允许重启: {msg}");
                    return Err(msg);
                }
                log::warn!(
                    "LunathBoxMonitor 子进程已退出，按退避策略尝试重启（第 {} 次）...",
                    attempts + 1
                );
                drop(guard);
                match ensure_bridge() {
                    Ok(_) => return Err("子进程已重启，请重试".to_string()),
                    Err(e) => return Err(e),
                }
            }
            let read_result = bridge.read_sensors();
            let mut response = match read_result {
                Ok(resp) => {
                    // 只有持续健康读取超过健康窗口（60s）后才重置重启计数，绝不读取前无条件清零
                    let now_secs = now_unix_secs();
                    let last_restart = LAST_RESTART_TIME.load(std::sync::atomic::Ordering::Relaxed);
                    if should_reset_restart_counter(last_restart, now_secs, HEALTHY_RESET_SECS) {
                        RESTART_ATTEMPT_COUNT.store(0, std::sync::atomic::Ordering::Relaxed);
                        LAST_RESTART_TIME.store(0, std::sync::atomic::Ordering::Relaxed);
                    }
                    resp
                }
                Err(e) => {
                    // 子进程卡死（读取超时）/ 空响应 / EOF：清理僵死子进程，但绝不清零重启计数与冷却时间，
                    // 让下一次拉起必须经过 reserve_restart_slot() 的递增退避与次数上限校验。
                    if e.contains("超时") || e.contains("空响应") || e.contains("EOF") {
                        log::warn!("LunathBoxMonitor 读取异常，终止僵死子进程并进入退避冷却: {e}");
                        let _ = bridge.child.kill();
                        let _ = bridge.child.wait();
                        *guard = None;
                        LAST_RESTART_TIME.store(now_unix_secs(), std::sync::atomic::Ordering::Relaxed);
                        let fails = RESTART_ATTEMPT_COUNT
                            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
                            + 1;
                        let cooldown = restart_cooldown_secs_for_attempt(fails, RESTART_COOLDOWN_SECS);
                        return Err(format!(
                            "LunathBoxMonitor 读取异常（第 {fails} 次，冷却退避 {cooldown}s 后才允许重启）: {e}"
                        ));
                    }
                    return Err(e);
                }
            };
            // 过滤掉虚拟内存传感器（"全部传感器"列表中不展示）
            response.sensors.retain(|s| {
                let name = s.name.to_lowercase();
                let hw = s.hardware.to_lowercase();
                let hw_type = s.hardware_type.to_lowercase();
                !(name.contains("virtual") || hw.contains("virtual") || hw_type.contains("virtual"))
            });
            LHM_EVER_SUCCEEDED.store(true, std::sync::atomic::Ordering::Relaxed);
            Ok(response)
        }
        None => {
            // 空槽拉起同样必须经过统一退避门禁（防超时清理后绕过冷却立即重拉）
            if let Err(msg) = reserve_restart_slot() {
                return Err(msg);
            }
            drop(guard);
            match ensure_bridge() {
                Ok(true) => Err("子进程已启动，请重试".to_string()),
                Ok(false) => Err("传感器正在就绪，请重试".to_string()),
                Err(e) => Err(e),
            }
        }
    }
}

/// 查找 LunathBoxMonitor.exe 路径
fn find_monitor_exe() -> Option<std::path::PathBuf> {
    // 获取 exe 所在目录作为基准
    let exe_dir = std::env::current_exe()
        .ok()?
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or(std::path::PathBuf::from("."));

    let exe_name = "LunathBoxMonitor.exe";

    // 定义所有要探测的候选路径生成器
    // 参数 base: 基准目录, sub: 子路径后缀
    let candidates: Vec<std::path::PathBuf> = {
        let mut list = Vec::new();
        let suffixes = [
            // 方案A: 安装版 — {app}/monitor/LunathBoxMonitor.exe
            // Inno Setup 把 publish/* 复制到 {app}/monitor/
            "monitor",
            // 方案B: 用户描述的路径 — {app}/LunathBox/monitor/LunathBoxMonitor.exe
            "LunathBox/monitor",
            // 方案C: Tauri 资源目录
            "resources/monitor",
            // 方案D: 旧版开发者构建路径
            "monitor/bin/Release/net48",
            // 方案E: publish 输出
            "monitor/bin/Release/net48",
        ];
        for suffix in &suffixes {
            let p = exe_dir.join(suffix).join(exe_name);
            list.push(p);
        }
        list
    };

    // 一次性检查所有候选路径
    for path in &candidates {
        if path.exists() {
            log::info!("找到 LunathBoxMonitor: {}", path.display());
            return Some(path.clone());
        }
    }

    // 方案F: 从 exe 目录向上回溯，查找项目根目录下的 monitor 构建产物
    // 开发环境下 exe 位于 src-tauri/target/{debug,release}/lunathbox.exe
    let mut probe = exe_dir.clone();
    for _ in 0..5 {
        // 每层尝试: monitor/bin/Release/net48
        let p1 = probe
            .join("monitor")
            .join("bin")
            .join("Release")
            .join("net48")
            .join(exe_name);
        if p1.exists() {
            log::info!("找到 LunathBoxMonitor (probe): {}", p1.display());
            return Some(p1);
        }
        if !probe.pop() {
            break;
        }
    }

    // 方案G: 通过 CARGO_MANIFEST_DIR 编译期路径（仅 debug 构建，纯备用）
    #[cfg(debug_assertions)]
    {
        let base = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .to_path_buf();
        let dev_path = base
            .join("monitor")
            .join("bin")
            .join("Release")
            .join("net48")
            .join(exe_name);
        if dev_path.exists() {
            log::info!("找到 LunathBoxMonitor (dev): {}", dev_path.display());
            return Some(dev_path);
        }
        let pub_path = base
            .join("monitor")
            .join("bin")
            .join("Release")
            .join("net48")
            .join(exe_name);
        if pub_path.exists() {
            log::info!("找到 LunathBoxMonitor (publish): {}", pub_path.display());
            return Some(pub_path);
        }
    }

    log::warn!(
        "未找到 LunathBoxMonitor.exe (exe_dir: {}), 已尝试路径: {:?}",
        exe_dir.display(),
        candidates
            .iter()
            .map(|p| p.display().to_string())
            .collect::<Vec<_>>()
    );
    None
}

fn spawn_sensor() -> std::io::Result<Option<SensorBridge>> {
    let exe_path = match find_monitor_exe() {
        Some(p) => {
            // 缓存路径供重启使用
            *SENSOR_CHILD_EXE_PATH.lock().unwrap() = Some(p.clone());
            p
        }
        None => return Ok(None),
    };

    let mut cmd = Command::new(&exe_path);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    // Windows 下隐藏控制台窗口
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn()?;

    let stdin = child.stdin.take().expect("无法获取子进程 stdin");
    let stdout = child.stdout.take().expect("无法获取子进程 stdout");

    // 捕获子进程 stderr 到日志，避免管道积压阻塞，也便于排查子进程异常
    if let Some(stderr) = child.stderr.take() {
        std::thread::spawn(move || {
            let mut reader = std::io::BufReader::new(stderr);
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) => break,
                    Ok(_) => log::info!("[LunathBoxMonitor] {}", line.trim()),
                    Err(_) => break,
                }
            }
        });
    }

    let bridge = SensorBridge {
        child,
        reader: BufReader::new(stdout),
        writer: stdin,
        started_at: std::time::Instant::now(),
    };

    Ok(Some(bridge))
}

/// 重启 LunathBoxMonitor 子进程（内部函数，供 pawnio_driver 调用）
/// 安装 PawnIO 后调用，让新进程加载驱动
pub fn restart_sensor_process_internal() -> Result<(), String> {
    log::info!("[restart_monitor] 开始重启 LunathBoxMonitor 子进程");

    if SHUTTING_DOWN.load(std::sync::atomic::Ordering::SeqCst) {
        log::info!("[restart_monitor] 客户端正在退出，跳过重启监控进程");
        return Err("客户端正在退出".into());
    }
    // 全程持锁：这条路径自己 spawn、自己写槽，不跟 ensure_bridge 抢锁的话
    // 会和并发读取的线程各起一个子进程，被覆盖那个就成了没人收尸的孤儿。
    let _spawn_guard = SPAWN_LOCK.lock().unwrap_or_else(|p| p.into_inner());

    // 1. 强制终止旧的子进程（用 kill 而非 shutdown，更快更可靠）
    if let Some(mut bridge) = SENSOR_BRIDGE.lock().unwrap().take() {
        log::info!(
            "[restart_monitor] 正在终止旧进程 (pid={})",
            bridge.child.id()
        );
        let _ = bridge.child.kill();
        let _ = bridge.child.wait();
        log::info!("[restart_monitor] 旧进程已终止");
    } else {
        log::info!("[restart_monitor] 没有正在运行的监控进程，直接启动新进程");
    }

    // 2. 重置重启计数器
    RESTART_ATTEMPT_COUNT.store(0, std::sync::atomic::Ordering::Relaxed);
    LAST_RESTART_TIME.store(0, std::sync::atomic::Ordering::Relaxed);

    // 3. 尝试启动新进程（最多重试 2 次）
    for attempt in 0..2 {
        match spawn_sensor() {
            Ok(Some(bridge)) => {
                log::info!(
                    "[restart_monitor] LunathBoxMonitor 重启成功 (pid={}, attempt={})",
                    bridge.child.id(),
                    attempt + 1
                );
                *SENSOR_BRIDGE.lock().unwrap() = Some(bridge);
                return Ok(());
            }
            Ok(None) => {
                log::warn!(
                    "[restart_monitor] spawn_sensor 返回 None (第{}次)",
                    attempt + 1
                );
                // 尝试使用缓存的路径直接启动
                let cached = SENSOR_CHILD_EXE_PATH.lock().unwrap().clone();
                if let Some(ref exe_path) = cached {
                    log::info!("[restart_monitor] 使用缓存路径重试: {}", exe_path.display());
                    let mut cmd = Command::new(exe_path);
                    cmd.stdin(Stdio::piped())
                        .stdout(Stdio::piped())
                        .stderr(Stdio::null());
                    #[cfg(windows)]
                    {
                        use std::os::windows::process::CommandExt;
                        cmd.creation_flags(0x08000000);
                    }
                    match cmd.spawn() {
                        Ok(mut child) => {
                            let stdin = child.stdin.take().expect("无法获取子进程 stdin");
                            let stdout = child.stdout.take().expect("无法获取子进程 stdout");
                            let bridge = SensorBridge {
                                child,
                                reader: BufReader::new(stdout),
                                writer: stdin,
                                started_at: std::time::Instant::now(),
                            };
                            log::info!(
                                "[restart_monitor] 通过缓存路径重启成功 (pid={})",
                                bridge.child.id()
                            );
                            *SENSOR_BRIDGE.lock().unwrap() = Some(bridge);
                            return Ok(());
                        }
                        Err(e) => log::error!("[restart_monitor] 缓存路径启动失败: {}", e),
                    }
                } else {
                    log::warn!("[restart_monitor] 没有缓存的 exe 路径");
                }
            }
            Err(e) => {
                log::error!(
                    "[restart_monitor] spawn_sensor 出错 (第{}次): {}",
                    attempt + 1,
                    e
                );
            }
        }
        // 两次尝试之间等待 500ms
        if attempt == 0 {
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
    }

    let err = "LunathBoxMonitor 重启失败：无法找到或启动监控进程".to_string();
    log::error!("[restart_monitor] {}", err);
    Err(err)
}

/// 重启 LunathBoxMonitor 子进程（Tauri 命令，供前端调用）
#[tauri::command]
pub async fn restart_monitor_process() -> Result<String, String> {
    restart_sensor_process_internal()
        .map(|_| "监控进程已重启".to_string())
        .map_err(|e| format!("重启监控进程失败: {}", e))
}

/// 传感器读取共享缓存（本项目自研优化）
///
/// 主页、传感器监控页、悬浮面板等会以 1~3 秒的间隔各自轮询，而每一次读取都会让
/// 传感器子进程重新采集全部硬件。这里加一层很短时效的共享缓存，使同一时间窗口内的
/// 多次请求只触发一次真实采集，从而降低程序自身的 CPU 占用。
static SENSOR_CACHE: Mutex<Option<(std::time::Instant, SensorsResponse)>> = Mutex::new(None);
const SENSOR_CACHE_TTL_MS: u128 = 800;

/// 读取传感器数据（带共享缓存）。命中缓存时直接返回上一次结果。
pub fn read_lhm_sensors() -> Result<SensorsResponse, String> {
    {
        let guard = SENSOR_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((at, data)) = guard.as_ref() {
            if at.elapsed().as_millis() < SENSOR_CACHE_TTL_MS {
                return Ok(data.clone());
            }
        }
    }

    let result = read_lhm_sensors_inner();

    if let Ok(ref data) = result {
        let mut guard = SENSOR_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some((std::time::Instant::now(), data.clone()));
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cpu_temp_accepts_ccd_tdie_package_and_filters_zero() {
        let c1 = vec![
            ("CPU".into(), "CCD1 (Tdie)".into(), 62.0),
            ("CPU".into(), "CPU Package".into(), 55.0),
        ];
        assert_eq!(pick_best_cpu_temperature(&c1), Some(55.0));

        let c2 = vec![
            ("CPU".into(), "Core (Tctl/Tdie)".into(), 0.0),
            ("CPU".into(), "CCD1 (Tdie)".into(), 62.0),
            ("SuperIO".into(), "CPU".into(), 48.0),
        ];
        assert_eq!(pick_best_cpu_temperature(&c2), Some(62.0));

        let c3 = vec![("CPU".into(), "Tdie".into(), 61.5)];
        assert_eq!(pick_best_cpu_temperature(&c3), Some(61.5));

        let c4 = vec![("SuperIO".into(), "CPU Temperature".into(), 51.0)];
        assert_eq!(pick_best_cpu_temperature(&c4), Some(51.0));

        let c5 = vec![
            ("CPU".into(), "Core (Tctl/Tdie)".into(), 0.0),
            ("CPU".into(), "CPU Package".into(), -2.0),
            ("CPU".into(), "Tctl".into(), f64::NAN),
            ("CPU".into(), "CCD1 (Tdie)".into(), 0.0),
        ];
        assert_eq!(pick_best_cpu_temperature(&c5), None);
    }

    #[test]
    fn restart_backoff_is_monotonic_and_stops_at_max_attempts() {
        let mut last = 1000u64;
        let mut attempts = 0u32;
        let mut actual_times = vec![last];
        for _ in 0..MAX_RESTART_ATTEMPTS {
            let cd = restart_cooldown_secs_for_attempt(attempts, RESTART_COOLDOWN_SECS);
            let before = evaluate_restart_backoff(attempts, last, last + cd.saturating_sub(1), MAX_RESTART_ATTEMPTS, RESTART_COOLDOWN_SECS);
            assert!(matches!(before, RestartBackoffDecision::Cooldown(_)), "cooldown window must reject restart");

            let after = evaluate_restart_backoff(attempts, last, last + cd, MAX_RESTART_ATTEMPTS, RESTART_COOLDOWN_SECS);
            assert_eq!(after, RestartBackoffDecision::Allow);
            last += cd;
            attempts += 1;
            actual_times.push(last);
        }
        let mut gaps: Vec<u64> = Vec::new();
        for w in actual_times.windows(2) {
            gaps.push(w[1] - w[0]);
        }
        for w in gaps.windows(2) {
            assert!(w[1] >= w[0], "consecutive restart intervals must be monotonic non-decreasing: {:?}", gaps);
        }
        assert!(gaps.last().copied().unwrap_or(0) > gaps.first().copied().unwrap_or(0), "backoff must grow beyond base cooldown: {:?}", gaps);
        assert_eq!(
            evaluate_restart_backoff(attempts, last, last + 99999, MAX_RESTART_ATTEMPTS, RESTART_COOLDOWN_SECS),
            RestartBackoffDecision::Exhausted
        );
    }

    #[test]
    fn restart_counter_only_resets_after_healthy_window() {
        assert!(should_reset_restart_counter(0, 100, HEALTHY_RESET_SECS));
        assert!(!should_reset_restart_counter(1000, 1059, HEALTHY_RESET_SECS));
        assert!(should_reset_restart_counter(1000, 1060, HEALTHY_RESET_SECS));
        assert!(restart_cooldown_secs_for_attempt(100, RESTART_COOLDOWN_SECS) <= 300);
    }
}
