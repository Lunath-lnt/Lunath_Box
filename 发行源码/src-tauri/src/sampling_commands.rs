use crate::sampling;

#[tauri::command]
pub fn set_sampling_demand(scope: String, active: bool) {
    match scope.as_str() {
        "hardware" => sampling::set_hardware_ui_active(active),
        "monitor" => sampling::set_monitor_ui_active(active),
        _ => log::warn!("[sampling] 忽略未知采样范围: {scope}"),
    }
}
