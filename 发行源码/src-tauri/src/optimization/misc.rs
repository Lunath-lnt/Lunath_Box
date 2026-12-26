// 自 optimization.rs 拆出：显卡驱动重启/暂停更新检查/Defender 状态

use super::*;

/// 重启显卡驱动（禁用全部显示适配器后再自动启用）
/// 通过 SetupAPI（C API，不依赖 PowerShell）将显卡驱动完整卸载并重新加载，
/// 比模拟 Win+Ctrl+Shift+B 更彻底，能让显卡改名等注册表修改完整生效。
/// 注意：操作期间当前输出屏幕会短暂黑屏数秒，且需要管理员权限。
#[tauri::command]
pub fn restart_graphics_driver() -> Result<PerfTweakResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    use std::mem::size_of;
    use std::time::Duration;
    use windows::core::{GUID, HRESULT};
    use windows::Win32::Devices::DeviceAndDriverInstallation::{
        SetupDiCallClassInstaller, SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInfo,
        SetupDiGetClassDevsW, SetupDiSetClassInstallParamsW, DICS_DISABLE, DICS_ENABLE,
        DICS_FLAG_GLOBAL, DIF_PROPERTYCHANGE, DIGCF_PRESENT, HDEVINFO, SP_CLASSINSTALL_HEADER,
        SP_DEVINFO_DATA, SP_PROPCHANGE_PARAMS,
    };
    use windows::Win32::Foundation::HWND;

    // 显示适配器设备类 GUID：{4d36e968-e325-11ce-bfc1-08002be10318}
    const DISPLAY_CLASS_GUID: GUID = GUID::from_u128(0x4d36e968e32511cebfc108002be10318);
    // 枚举结束错误码 ERROR_NO_MORE_ITEMS (259) 的 HRESULT 形式（0x80070103）
    const HRESULT_NO_MORE_ITEMS: HRESULT = HRESULT::from_win32(259);
    // 权限不足错误码 ERROR_ACCESS_DENIED (5) 的 HRESULT 形式（0x80070005）
    const HRESULT_ACCESS_DENIED: HRESULT = HRESULT::from_win32(5);

    /// 对单个设备执行 禁用/启用 属性更改
    fn set_device_state(
        devs: HDEVINFO,
        dev_info: &SP_DEVINFO_DATA,
        enable: bool,
    ) -> Result<(), String> {
        let mut params = SP_PROPCHANGE_PARAMS::default();
        params.ClassInstallHeader.cbSize = size_of::<SP_CLASSINSTALL_HEADER>() as u32;
        params.ClassInstallHeader.InstallFunction = DIF_PROPERTYCHANGE;
        params.StateChange = if enable { DICS_ENABLE } else { DICS_DISABLE };
        params.Scope = DICS_FLAG_GLOBAL;
        params.HwProfile = 0;

        unsafe {
            SetupDiSetClassInstallParamsW(
                devs,
                Some(dev_info),
                Some(&params.ClassInstallHeader),
                size_of::<SP_PROPCHANGE_PARAMS>() as u32,
            )
            .map_err(|e| {
                format!(
                    "设置{}参数失败: {}",
                    if enable { "启用" } else { "禁用" },
                    e
                )
            })?;

            SetupDiCallClassInstaller(DIF_PROPERTYCHANGE, devs, Some(dev_info)).map_err(|e| {
                let action = if enable { "启用" } else { "禁用" };
                if e.code() == HRESULT_ACCESS_DENIED {
                    format!(
                        "{}显示适配器失败：权限不足，请以管理员身份运行 LunathBox 后重试（{}）",
                        action, e
                    )
                } else {
                    format!("{}显示适配器失败: {}", action, e)
                }
            })
        }
    }

    // 1. 一次性枚举并保存全部显示适配器。
    //    禁用后重新枚举（DIGCF_PRESENT）会枚举不到已禁用的设备，导致无法自动启用，
    //    因此禁用/启用都必须基于这同一份快照，而不是重新枚举。
    let devs = unsafe {
        SetupDiGetClassDevsW(
            Some(&DISPLAY_CLASS_GUID),
            None,
            HWND::default(),
            DIGCF_PRESENT,
        )
        .map_err(|e| format!("枚举显示适配器失败: {}", e))?
    };

    let mut devices: Vec<SP_DEVINFO_DATA> = Vec::new();
    let mut index = 0u32;
    loop {
        let mut dev_info = SP_DEVINFO_DATA {
            cbSize: size_of::<SP_DEVINFO_DATA>() as u32,
            ..Default::default()
        };
        match unsafe { SetupDiEnumDeviceInfo(devs, index, &mut dev_info) } {
            Ok(()) => {
                devices.push(dev_info);
                index += 1;
            }
            Err(e) if e.code() == HRESULT_NO_MORE_ITEMS => break,
            Err(e) => {
                unsafe {
                    SetupDiDestroyDeviceInfoList(devs).ok();
                }
                return Err(format!("枚举显示适配器失败: {}", e));
            }
        }
    }
    if devices.is_empty() {
        unsafe {
            SetupDiDestroyDeviceInfoList(devs).ok();
        }
        return Err("未找到可操作的显示适配器".to_string());
    }

    // 2. 禁用全部显示适配器（当前输出屏幕会短暂黑屏）-> 等待驱动卸载 -> 自动重新启用
    let mut disabled = 0usize;
    let mut enabled = 0usize;
    let step_result = (|| -> Result<(), String> {
        for dev in &devices {
            set_device_state(devs, dev, false)?;
            disabled += 1;
        }
        std::thread::sleep(Duration::from_secs(3));
        for dev in &devices {
            set_device_state(devs, dev, true)?;
            enabled += 1;
        }
        Ok(())
    })();
    unsafe {
        SetupDiDestroyDeviceInfoList(devs).ok();
    }
    step_result?;

    Ok(PerfTweakResult {
        success: true,
        message: format!(
            "显卡驱动已通过禁用/启用方式重置（禁用 {} 台，启用 {} 台），屏幕可能短暂黑屏",
            disabled, enabled
        ),
    })
}

/// 检查 Windows 更新暂停状态
#[tauri::command]
pub fn check_pause_update_state() -> Result<bool, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let key = hklm
        .open_subkey(r"SOFTWARE\Microsoft\WindowsUpdate\UX\Settings")
        .map_err(|e| format!("无法打开注册表键: {}", e))?;

    // 检查 PauseUpdatesExpiryTime 值是否存在
    let paused: bool = key
        .get_value::<String, _>("PauseUpdatesExpiryTime")
        .map(|_| true)
        .unwrap_or(false);

    Ok(paused)
}

/// 纯函数：综合组策略与 Defender 实际实时防护状态（RealTimeProtectionEnabled）判断是否已关闭。
/// 以实际实时防护为准：RTP 明确开着时绝不可显示「已关闭」；RTP 查不到时回退组策略标志。
fn is_defender_disabled_verified(policy_disabled: bool, rtp_enabled: Option<bool>) -> bool {
    match rtp_enabled {
        Some(true) => false,
        Some(false) => true,
        None => policy_disabled,
    }
}

/// 只读查询 Defender 实时防护状态（绝不调用任何关闭/修改 Defender 的命令）。
fn query_defender_rtp_enabled() -> Option<bool> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW_FLAG: u32 = 0x08000000;
    let output = std::process::Command::new("powershell.exe")
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "(Get-MpComputerStatus).RealTimeProtectionEnabled",
        ])
        .creation_flags(CREATE_NO_WINDOW_FLAG)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let last_line = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .last()
        .unwrap_or("")
        .to_ascii_lowercase();
    if last_line == "true" {
        Some(true)
    } else if last_line == "false" {
        Some(false)
    } else {
        None
    }
}

/// 检查 Windows Defender 是否已被关闭（组策略 DisableAntiSpyware + 实时防护 RealTimeProtectionEnabled 双重核实）
#[tauri::command]
pub async fn check_defender_state() -> Result<bool, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    tauri::async_runtime::spawn_blocking(|| {
        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        let policy_disabled: bool = hklm
            .open_subkey(r"SOFTWARE\Policies\Microsoft\Windows Defender")
            .ok()
            .and_then(|key| key.get_value::<u32, _>("DisableAntiSpyware").ok())
            .map(|v| v == 1)
            .unwrap_or(false);
        let rtp = query_defender_rtp_enabled();
        Ok(is_defender_disabled_verified(policy_disabled, rtp))
    })
    .await
    .map_err(|e| format!("查询 Defender 状态任务异常: {e}"))?
}

// ===================== 虚拟内存（页面文件）管理 =====================
// 完全基于 winreg + ShellExecuteExW(runas)，不使用 PowerShell。

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn defender_state_verifies_realtime_protection_not_just_policy() {
        assert!(!is_defender_disabled_verified(false, Some(true)));
        assert!(!is_defender_disabled_verified(true, Some(true)));
        assert!(is_defender_disabled_verified(false, Some(false)));
        assert!(is_defender_disabled_verified(true, Some(false)));
        assert!(is_defender_disabled_verified(true, None));
        assert!(!is_defender_disabled_verified(false, None));
    }
}
