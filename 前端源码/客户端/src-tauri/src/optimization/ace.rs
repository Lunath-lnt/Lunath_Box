// 自 optimization.rs 拆出：ACE 进程优化与效率模式

use super::*;

#[derive(serde::Serialize)]
pub struct AceOptimizeResult {
    success: bool,
    message: String,
    optimized_processes: Vec<String>,
}

#[tauri::command]
pub async fn optimize_ace_processes() -> Result<AceOptimizeResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }
    if !is_admin() {
        return Err("修改 ACE 进程需要管理员权限。当前 LunathBox 未以管理员身份运行，请右键「以管理员身份运行」后重试".to_string());
    }

    let mut optimized_processes = Vec::new();
    let mut system = System::new();
    system.refresh_processes();

    for process in system.processes().values() {
        let name = process.name().to_string();
        let name_lower = name.to_lowercase();
        if ACE_PROCESS_NAMES.iter().any(|n| n.to_lowercase() == name_lower) {
            let pid = process.pid().as_u32();
            let priority_ok = set_process_low_priority(pid);
            let affinity_ok = set_process_affinity(pid, 1);
            if priority_ok || affinity_ok {
                optimized_processes.push(name);
            }
        }
    }

    if !optimized_processes.is_empty() {
        Ok(AceOptimizeResult {
            success: true,
            message: format!("已优化 {} 个ACE进程", optimized_processes.len()),
            optimized_processes,
        })
    } else {
        Ok(AceOptimizeResult {
            success: true,
            message: "未找到运行中的ACE进程".to_string(),
            optimized_processes: vec![],
        })
    }
}

#[derive(serde::Serialize)]
pub struct AceEfficiencyResult {
    pub success: bool,
    pub message: String,
    pub count: u32,
    pub found_count: u32,
}

#[tauri::command]
pub async fn set_ace_efficiency_mode() -> Result<AceEfficiencyResult, String> {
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
        if ACE_PROCESS_NAMES.iter().any(|n| n.to_lowercase() == name_lower) {
            found += 1;
            if enable_process_efficiency_mode(process.pid().as_u32()) {
                count += 1;
            }
        }
    }

    Ok(AceEfficiencyResult {
        success: count > 0,
        message: ace_message(found, count, "已为 {} 个 ACE 进程开启效能模式"),
        count,
        found_count: found,
    })
}

