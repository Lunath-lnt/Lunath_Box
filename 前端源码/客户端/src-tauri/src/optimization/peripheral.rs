// 自 optimization.rs 拆出：外设状态查询与外设设置

use super::*;

#[derive(serde::Serialize)]
pub struct PeripheralStatus {
    pub mouse_value: Option<i32>,
    pub keyboard_value: Option<i32>,
    pub mouse_queue_value: Option<i32>,
}

#[tauri::command]
pub async fn get_peripheral_status() -> Result<PeripheralStatus, String> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let read_dword = |path: &str, name: &str| -> Option<i32> {
        hklm.open_subkey_with_flags(path, KEY_READ)
            .ok()
            .and_then(|k| k.get_value::<u32, _>(name).ok())
            .map(|v| v as i32)
    };
    Ok(PeripheralStatus {
        mouse_value: read_dword(
            r"SYSTEM\CurrentControlSet\Control\PriorityControl",
            "Win32PrioritySeparation",
        ),
        keyboard_value: read_dword(
            r"SYSTEM\CurrentControlSet\Services\Kbdclass\Parameters",
            "KeyboardDataQueueSize",
        ),
        mouse_queue_value: read_dword(
            r"SYSTEM\CurrentControlSet\Services\mouclass\Parameters",
            "MouseDataQueueSize",
        ),
    })
}

#[tauri::command]
pub async fn set_peripheral_settings(
    mouse_value: u32,
    keyboard_value: u32,
    mouse_queue_value: u32,
) -> Result<PerfTweakResult, String> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let write_dword = |path: &str, name: &str, value: u32| -> Result<(), String> {
        let (key, _) = hklm
            .create_subkey(path)
            .map_err(|e| format!("打开注册表键失败: {e}"))?;
        key.set_value(name, &value)
            .map_err(|e| format!("写入 {name} 失败: {e}"))
    };
    write_dword(
        r"SYSTEM\CurrentControlSet\Control\PriorityControl",
        "Win32PrioritySeparation",
        mouse_value,
    )?;
    write_dword(
        r"SYSTEM\CurrentControlSet\Services\Kbdclass\Parameters",
        "KeyboardDataQueueSize",
        keyboard_value,
    )?;
    write_dword(
        r"SYSTEM\CurrentControlSet\Services\mouclass\Parameters",
        "MouseDataQueueSize",
        mouse_queue_value,
    )?;
    Ok(PerfTweakResult {
        success: true,
        message: "操作成功".to_string(),
    })
}

#[tauri::command]
pub async fn reset_peripheral_settings() -> Result<PerfTweakResult, String> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let delete_if_exists = |path: &str, name: &str| {
        if let Ok(key) = hklm.open_subkey_with_flags(path, KEY_SET_VALUE) {
            let _ = key.delete_value(name);
        }
    };
    delete_if_exists(
        r"SYSTEM\CurrentControlSet\Control\PriorityControl",
        "Win32PrioritySeparation",
    );
    delete_if_exists(
        r"SYSTEM\CurrentControlSet\Services\Kbdclass\Parameters",
        "KeyboardDataQueueSize",
    );
    delete_if_exists(
        r"SYSTEM\CurrentControlSet\Services\mouclass\Parameters",
        "MouseDataQueueSize",
    );
    Ok(PerfTweakResult {
        success: true,
        message: "操作成功".to_string(),
    })
}

// ========== AQ_REGISTRY 模块 - 纯 Rust 注册表操作（零外部进程） ==========
// 感谢 1U 工具箱提供系统优化支持

