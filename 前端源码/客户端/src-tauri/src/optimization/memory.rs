// 自 optimization.rs 拆出：内存信息查询与一键内存优化（含壁纸进程清理）

use super::*;

#[derive(serde::Serialize)]
pub struct MemoryInfo {
    pub(crate) total: u64,
    pub(crate) available: u64,
    pub(crate) used: u64,
    pub(crate) usage_percent: f32,
}

#[derive(serde::Serialize)]
pub struct OptimizationResult {
    success: bool,
    message: String,
    before: MemoryInfo,
    after: MemoryInfo,
    freed_mb: u64,
}

pub(crate) fn get_memory_info() -> MemoryInfo {
    let mut sys = System::new();
    sys.refresh_memory();

    let total = sys.total_memory() / 1024 / 1024;
    let available = sys.available_memory() / 1024 / 1024;
    let used = total - available;
    let usage_percent = if total > 0 {
        (used as f32 / total as f32) * 100.0
    } else {
        0.0
    };

    MemoryInfo {
        total,
        available,
        used,
        usage_percent,
    }
}

#[tauri::command]
pub async fn optimize_memory() -> Result<OptimizationResult, String> {
    let before = get_memory_info();

    if cfg!(target_os = "windows") {
        // 原生并行清理：待机缓存 + 全进程工作集收紧，无需 PowerShell
        thread::scope(|s| {
            s.spawn(|| {
                clean_standby_memory_inner();
            });
            s.spawn(|| {
                // 一键优化只收紧本程序的工作集：不再把无关进程的热页换出
                trim_working_set_inner(&[]);
            });
        });

        let after = get_memory_info();
        let freed = if after.available > before.available {
            after.available - before.available
        } else {
            0
        };

        Ok(OptimizationResult {
            success: true,
            message: format!("内存优化完成，释放约 {} MB", freed),
            before,
            after,
            freed_mb: freed,
        })
    } else {
        Err("内存优化仅支持 Windows 系统".to_string())
    }
}

#[tauri::command]
pub async fn get_memory_status() -> Result<MemoryInfo, String> {
    Ok(get_memory_info())
}

#[derive(serde::Serialize)]
pub struct ProcessKillResult {
    success: bool,
    message: String,
    process_name: String,
    was_running: bool,
}

#[tauri::command]
pub async fn kill_wallpaper_engine() -> Result<ProcessKillResult, String> {
    let process_names = ["wallpaper64", "wallpaper32", "wallpaper_engine"];

    if cfg!(target_os = "windows") {
        let mut killed_any = false;
        let mut killed_name = String::new();

        for name in process_names {
            let result = Command::new("powershell")
                .args(&[
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-Command",
                    &format!(
                        r#"
                        $process = Get-Process -Name "{}" -ErrorAction SilentlyContinue
                        if ($process) {{
                            Stop-Process -Name "{}" -Force -ErrorAction SilentlyContinue
                            Write-Host "Killed: {}"
                            exit 0
                        }} else {{
                            Write-Host "Not running: {}"
                            exit 1
                        }}
                        "#,
                        name, name, name, name
                    ),
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output();

            match result {
                Ok(output) => {
                    if output.status.success() {
                        killed_any = true;
                        killed_name = name.to_string();
                        break;
                    }
                }
                Err(_) => continue,
            }
        }

        if killed_any {
            Ok(ProcessKillResult {
                success: true,
                message: "Wallpaper Engine 进程已关闭".to_string(),
                process_name: killed_name,
                was_running: true,
            })
        } else {
            Ok(ProcessKillResult {
                success: true,
                message: "Wallpaper Engine 未在运行".to_string(),
                process_name: String::new(),
                was_running: false,
            })
        }
    } else {
        Err("此功能仅支持 Windows 系统".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 内存信息只读查询的不变量：used + available == total，百分比与分量一致。
    #[test]
    fn memory_info_invariants() {
        let info = get_memory_info();
        assert!(info.total > 0, "物理内存总量应大于 0");
        assert_eq!(info.used + info.available, info.total);
        let expect = (info.used as f32 / info.total as f32) * 100.0;
        assert!((info.usage_percent - expect).abs() < 1e-4, "实际: {}", info.usage_percent);
        assert!((0.0..=100.0).contains(&info.usage_percent));
    }
}

