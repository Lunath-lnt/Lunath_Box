use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use sysinfo::{ProcessRefreshKind, System};

const SAMPLE_WINDOW_MS: u64 = 250;
static SAMPLE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HardwareProcessInfo {
    pub pid: u32,
    pub name: String,
    pub cpu_usage_percent: f64,
    pub memory_bytes: u64,
    pub memory_percent: f64,
    pub disk_read_bytes_per_second: u64,
    pub disk_write_bytes_per_second: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HardwareProcessSnapshot {
    pub sampled_at_ms: i64,
    pub sample_window_ms: u64,
    pub total_memory_bytes: u64,
    pub logical_cpu_count: u32,
    pub total_process_count: usize,
    pub processes: Vec<HardwareProcessInfo>,
}

#[derive(Debug, Clone)]
struct ProcessMeasurement {
    pid: u32,
    name: String,
    cpu_usage_percent_raw: f64,
    memory_bytes: u64,
    disk_read_bytes_per_second: u64,
    disk_write_bytes_per_second: u64,
}

fn normalize_cpu_percent(raw_usage: f64, logical_cpu_count: u32) -> f64 {
    if !raw_usage.is_finite() || raw_usage <= 0.0 {
        return 0.0;
    }
    let divisor = logical_cpu_count.max(1) as f64;
    ((raw_usage / divisor).clamp(0.0, 100.0) * 10.0).round() / 10.0
}

fn normalize_memory_percent(memory_bytes: u64, total_memory_bytes: u64) -> f64 {
    if total_memory_bytes == 0 {
        return 0.0;
    }
    ((memory_bytes as f64 / total_memory_bytes as f64) * 1000.0).round() / 10.0
}

fn finalize_snapshot(
    measurements: Vec<ProcessMeasurement>,
    logical_cpu_count: u32,
    total_memory_bytes: u64,
    sampled_at_ms: i64,
    sample_window_ms: u64,
) -> HardwareProcessSnapshot {
    let mut processes: Vec<HardwareProcessInfo> = measurements
        .into_iter()
        .filter_map(|item| {
            let name = item.name.trim().to_string();
            if name.is_empty() {
                return None;
            }
            Some(HardwareProcessInfo {
                pid: item.pid,
                name,
                cpu_usage_percent: normalize_cpu_percent(
                    item.cpu_usage_percent_raw,
                    logical_cpu_count,
                ),
                memory_bytes: item.memory_bytes,
                memory_percent: normalize_memory_percent(
                    item.memory_bytes,
                    total_memory_bytes,
                ),
                disk_read_bytes_per_second: item.disk_read_bytes_per_second,
                disk_write_bytes_per_second: item.disk_write_bytes_per_second,
            })
        })
        .collect();

    processes.sort_by(|a, b| {
        b.cpu_usage_percent
            .total_cmp(&a.cpu_usage_percent)
            .then_with(|| b.memory_bytes.cmp(&a.memory_bytes))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.pid.cmp(&b.pid))
    });

    HardwareProcessSnapshot {
        sampled_at_ms,
        sample_window_ms,
        total_memory_bytes,
        logical_cpu_count: logical_cpu_count.max(1),
        total_process_count: processes.len(),
        processes,
    }
}

fn bytes_per_second(delta_bytes: u64, elapsed_seconds: f64) -> u64 {
    if !elapsed_seconds.is_finite() || elapsed_seconds <= 0.0 {
        return 0;
    }
    (delta_bytes as f64 / elapsed_seconds)
        .round()
        .clamp(0.0, u64::MAX as f64) as u64
}

fn sample_process_performance_blocking() -> Result<HardwareProcessSnapshot, String> {
    let _guard = SAMPLE_LOCK
        .lock()
        .map_err(|_| "进程性能采样锁已损坏".to_string())?;

    let refresh_kind = ProcessRefreshKind::new()
        .with_cpu()
        .with_memory()
        .with_disk_usage();
    let mut system = System::new();
    system.refresh_processes_specifics(refresh_kind);

    let sample_started = Instant::now();
    std::thread::sleep(Duration::from_millis(SAMPLE_WINDOW_MS));
    system.refresh_processes_specifics(refresh_kind);
    let elapsed_seconds = sample_started.elapsed().as_secs_f64().max(0.001);

    let logical_cpu_count = std::thread::available_parallelism()
        .map(|count| count.get() as u32)
        .unwrap_or(1)
        .max(1);

    let measurements = system
        .processes()
        .values()
        .filter_map(|process| {
            let name = process.name().to_string();
            if name.trim().is_empty() {
                return None;
            }
            let disk = process.disk_usage();
            Some(ProcessMeasurement {
                pid: process.pid().as_u32(),
                name,
                cpu_usage_percent_raw: process.cpu_usage() as f64,
                memory_bytes: process.memory(),
                disk_read_bytes_per_second: bytes_per_second(disk.read_bytes, elapsed_seconds),
                disk_write_bytes_per_second: bytes_per_second(
                    disk.written_bytes,
                    elapsed_seconds,
                ),
            })
        })
        .collect();

    let sampled_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(i64::MAX as u128) as i64)
        .unwrap_or(0);

    Ok(finalize_snapshot(
        measurements,
        logical_cpu_count,
        system.total_memory(),
        sampled_at_ms,
        SAMPLE_WINDOW_MS,
    ))
}

/// 返回硬件页使用的进程快照。
///
/// 只暴露进程名、PID 和 CPU/内存/磁盘 I/O 指标，不返回可执行文件路径、命令行或环境变量。
#[tauri::command]
pub async fn get_hardware_process_snapshot() -> Result<HardwareProcessSnapshot, String> {
    match tauri::async_runtime::spawn_blocking(sample_process_performance_blocking).await {
        Ok(Ok(snapshot)) => Ok(snapshot),
        Ok(Err(error)) => Err(error),
        Err(error) => Err(format!("进程性能采样任务失败: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn measurement(name: &str, pid: u32, cpu: f64, memory: u64) -> ProcessMeasurement {
        ProcessMeasurement {
            pid,
            name: name.to_string(),
            cpu_usage_percent_raw: cpu,
            memory_bytes: memory,
            disk_read_bytes_per_second: 1024,
            disk_write_bytes_per_second: 2048,
        }
    }

    #[test]
    fn normalizes_cpu_and_sorts_by_cpu_then_memory() {
        let snapshot = finalize_snapshot(
            vec![
                measurement("worker.exe", 10, 200.0, 256),
                measurement("game.exe", 20, 400.0, 128),
                measurement("indexer.exe", 30, 200.0, 512),
            ],
            8,
            1024,
            1234,
            SAMPLE_WINDOW_MS,
        );

        assert_eq!(snapshot.total_process_count, 3);
        assert_eq!(snapshot.processes[0].name, "game.exe");
        assert_eq!(snapshot.processes[0].cpu_usage_percent, 50.0);
        assert_eq!(snapshot.processes[1].name, "indexer.exe");
        assert_eq!(snapshot.processes[1].cpu_usage_percent, 25.0);
        assert_eq!(snapshot.processes[1].memory_percent, 50.0);
        assert_eq!(snapshot.processes[2].name, "worker.exe");
    }

    #[test]
    fn clamps_invalid_values_and_filters_blank_names() {
        let snapshot = finalize_snapshot(
            vec![
                measurement("invalid.exe", 1, f64::NAN, 0),
                measurement("   ", 2, 999.0, 128),
                measurement("huge.exe", 3, f64::INFINITY, 64),
            ],
            0,
            0,
            99,
            SAMPLE_WINDOW_MS,
        );

        assert_eq!(snapshot.logical_cpu_count, 1);
        assert_eq!(snapshot.total_process_count, 2);
        assert!(snapshot
            .processes
            .iter()
            .all(|process| process.cpu_usage_percent == 0.0));
        assert!(snapshot
            .processes
            .iter()
            .all(|process| process.memory_percent == 0.0));
    }

    #[test]
    fn serialized_snapshot_never_contains_executable_paths() {
        let snapshot = finalize_snapshot(
            vec![measurement("private-app.exe", 42, 10.0, 1024)],
            4,
            2048,
            1,
            SAMPLE_WINDOW_MS,
        );
        let json = serde_json::to_string(&snapshot).unwrap();

        assert!(json.contains("private-app.exe"));
        assert!(!json.contains("exe_path"));
        assert!(!json.contains("command"));
        assert!(!json.contains("environment"));
    }

    #[test]
    fn disk_rate_uses_actual_elapsed_window() {
        assert_eq!(bytes_per_second(250, 0.25), 1000);
        assert_eq!(bytes_per_second(250, 0.0), 0);
        assert_eq!(bytes_per_second(u64::MAX, 0.001), u64::MAX);
    }

    #[test]
    fn samples_current_process_from_the_host() {
        let snapshot = sample_process_performance_blocking().expect("进程性能采样应成功");
        let current_pid = std::process::id();

        assert!(snapshot.total_process_count > 0);
        assert!(snapshot.logical_cpu_count >= 1);
        assert!(snapshot
            .processes
            .iter()
            .any(|process| process.pid == current_pid));
    }
}
