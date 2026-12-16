// 自 display_filter.rs 拆出：显示器枚举（CCD/GDI/EDID）

use super::*;

// ─── Display enumeration (复用现有 CCD/GDI 枚举逻辑) ───

#[derive(serde::Serialize, Clone)]
pub struct DisplayInfo {
    pub index: usize,
    pub name: String,
    pub device_name: String,
    pub is_primary: bool,
    pub width: i32,
    pub height: i32,
}

pub(crate) static DISPLAY_DEVICES: Mutex<Option<Vec<String>>> = Mutex::new(None);

/// 系统关机/注销标志：当 Windows 广播 WM_QUERYENDSESSION / WM_ENDSESSION 时置位，
/// 用于在退出清理阶段跳过 xcalib 这类外部子进程调用（关机时系统运行库正在被拆除，子进程会初始化失败 0xc0000142）。
pub(crate) static SYSTEM_SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);
/// 应用自身正在退出（RunEvent::Exit 已触发某次清理）。用于退出准入：拒绝新的滤镜意图，
/// 并确保 game_filter 等后台任务不会在退出期间再写屏。
pub(crate) static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);
/// Unique suffix for generated ICC files so concurrent displays never share a path.
pub(crate) static TEMP_ICC_SEQUENCE: AtomicU64 = AtomicU64::new(1);
/// 会话监控隐藏窗口句柄（保存为裸指针），防止窗口句柄被回收。
pub(crate) static SESSION_WATCH_HWND: AtomicPtr<std::ffi::c_void> =
    AtomicPtr::new(std::ptr::null_mut());

#[cfg(target_os = "windows")]
fn enumerate_displays_via_ccd() -> Option<Vec<DisplayInfo>> {
    use std::mem;
    use windows_sys::Win32::Devices::Display::*;

    unsafe {
        let mut path_count: u32 = 0;
        let mut mode_count: u32 = 0;
        let status = QueryDisplayConfig(
            QDC_ONLY_ACTIVE_PATHS,
            &mut path_count,
            std::ptr::null_mut(),
            &mut mode_count,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        );
        if status != 0 || path_count == 0 {
            return None;
        }

        let mut paths: Vec<DISPLAYCONFIG_PATH_INFO> =
            (0..path_count).map(|_| mem::zeroed()).collect();
        let mut modes: Vec<DISPLAYCONFIG_MODE_INFO> =
            (0..mode_count).map(|_| mem::zeroed()).collect();

        let status = QueryDisplayConfig(
            QDC_ONLY_ACTIVE_PATHS,
            &mut path_count,
            paths.as_mut_ptr(),
            &mut mode_count,
            modes.as_mut_ptr(),
            std::ptr::null_mut(),
        );
        if status != 0 {
            return None;
        }

        let mut displays = Vec::new();

        for (path_idx, path) in paths.iter().enumerate() {
            let source_info = &path.sourceInfo;
            let target_info = &path.targetInfo;

            let target_flags: u32 =
                std::ptr::read_unaligned(&target_info.Anonymous as *const _ as *const u32);
            let target_available = target_flags & 0x01;
            if target_available == 0 {
                continue;
            }

            let (width, height, pos_x, pos_y) = {
                let mode_idx = source_info.Anonymous.modeInfoIdx as usize;
                if mode_idx < modes.len() {
                    let mode = &modes[mode_idx];
                    if mode.infoType == DISPLAYCONFIG_MODE_INFO_TYPE_SOURCE {
                        let src = &mode.Anonymous.sourceMode;
                        (
                            src.width as i32,
                            src.height as i32,
                            src.position.x,
                            src.position.y,
                        )
                    } else {
                        continue;
                    }
                } else {
                    continue;
                }
            };

            if width <= 0 || height <= 0 {
                continue;
            }

            let is_primary = pos_x == 0 && pos_y == 0;

            let device_name = {
                let mut source_name: DISPLAYCONFIG_SOURCE_DEVICE_NAME = mem::zeroed();
                source_name.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME;
                source_name.header.size = mem::size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32;
                source_name.header.adapterId = source_info.adapterId;
                source_name.header.id = source_info.id;

                if DisplayConfigGetDeviceInfo(&mut source_name.header as *mut _ as *mut _) == 0 {
                    let len = source_name
                        .viewGdiDeviceName
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(source_name.viewGdiDeviceName.len());
                    if len > 0 {
                        let name = String::from_utf16_lossy(&source_name.viewGdiDeviceName[..len]);
                        if !name.is_empty() {
                            name
                        } else {
                            format!("\\\\.\\DISPLAY{}", path_idx + 1)
                        }
                    } else {
                        format!("\\\\.\\DISPLAY{}", path_idx + 1)
                    }
                } else {
                    format!("\\\\.\\DISPLAY{}", path_idx + 1)
                }
            };

            let monitor_model = {
                let mut target_name: DISPLAYCONFIG_TARGET_DEVICE_NAME = mem::zeroed();
                target_name.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME;
                target_name.header.size = mem::size_of::<DISPLAYCONFIG_TARGET_DEVICE_NAME>() as u32;
                target_name.header.adapterId = target_info.adapterId;
                target_name.header.id = target_info.id;

                if DisplayConfigGetDeviceInfo(&mut target_name.header as *mut _ as *mut _) == 0 {
                    let len = target_name
                        .monitorFriendlyDeviceName
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(target_name.monitorFriendlyDeviceName.len());
                    if len > 0 {
                        let name =
                            String::from_utf16_lossy(&target_name.monitorFriendlyDeviceName[..len]);
                        let trimmed = name.trim();
                        if !trimmed.is_empty() {
                            trimmed.to_string()
                        } else {
                            String::new()
                        }
                    } else {
                        String::new()
                    }
                } else {
                    get_monitor_model_name(&device_name)
                }
            };

            let name = if !monitor_model.is_empty() {
                format!("{} ({}x{})", monitor_model, width, height)
            } else {
                format!(
                    "{} ({}x{})",
                    device_name.trim_start_matches("\\\\.\\"),
                    width,
                    height
                )
            };

            displays.push(DisplayInfo {
                index: displays.len(),
                name,
                device_name,
                is_primary,
                width,
                height,
            });
        }

        if displays.is_empty() {
            return None;
        }
        Some(displays)
    }
}

#[cfg(target_os = "windows")]
fn get_gdi_device_resolution(device_name: &str) -> (i32, i32) {
    use windows_sys::Win32::Graphics::Gdi::{
        EnumDisplaySettingsW, DEVMODEW, ENUM_CURRENT_SETTINGS,
    };
    unsafe {
        let tries = [device_name, device_name.trim_start_matches("\\\\.\\")];
        for name in tries {
            if name.is_empty() {
                continue;
            }
            let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
            let mut dm: DEVMODEW = std::mem::zeroed();
            dm.dmSize = std::mem::size_of::<DEVMODEW>() as u16;
            if EnumDisplaySettingsW(wide.as_ptr(), ENUM_CURRENT_SETTINGS, &mut dm) != 0 {
                let w = dm.dmPelsWidth as i32;
                let h = dm.dmPelsHeight as i32;
                if w > 0 && h > 0 {
                    return (w, h);
                }
            }
        }
    }
    (0, 0)
}

#[cfg(target_os = "windows")]
fn enumerate_displays_via_gdi() -> Vec<DisplayInfo> {
    use windows_sys::Win32::Graphics::Gdi::{
        EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFOEXW,
    };

    struct MonitorData {
        displays: Vec<DisplayInfo>,
    }

    unsafe extern "system" fn monitor_enum_proc(
        hmonitor: HMONITOR,
        _hdc: HDC,
        _rect: *mut windows_sys::Win32::Foundation::RECT,
        lparam: isize,
    ) -> i32 {
        let data = &mut *(lparam as *mut MonitorData);
        let mut info: MONITORINFOEXW = std::mem::zeroed();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;

        if GetMonitorInfoW(hmonitor, &mut info as *mut _ as *mut _) != 0 {
            let device_name = String::from_utf16_lossy(
                &info.szDevice[..info
                    .szDevice
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(info.szDevice.len())],
            );
            let is_primary = (info.monitorInfo.dwFlags & 1) != 0;
            let mut width = info.monitorInfo.rcMonitor.right - info.monitorInfo.rcMonitor.left;
            let mut height = info.monitorInfo.rcMonitor.bottom - info.monitorInfo.rcMonitor.top;

            if width <= 0 || height <= 0 {
                let (fw, fh) = get_gdi_device_resolution(&device_name);
                if fw > 0 && fh > 0 {
                    width = fw;
                    height = fh;
                }
            }

            let index = data.displays.len();
            let monitor_model = get_monitor_model_name(&device_name);
            let name = if !monitor_model.is_empty() {
                format!("{} ({}x{})", monitor_model, width, height)
            } else {
                format!("{} ({}x{})", device_name, width, height)
            };

            data.displays.push(DisplayInfo {
                index,
                name,
                device_name: device_name.clone(),
                is_primary,
                width,
                height,
            });
        }
        1
    }

    let mut data = MonitorData {
        displays: Vec::new(),
    };
    unsafe {
        EnumDisplayMonitors(
            std::ptr::null_mut(),
            std::ptr::null(),
            Some(monitor_enum_proc),
            &mut data as *mut _ as isize,
        );
    }
    data.displays
}

fn is_generic_monitor_name(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.contains("generic")
        || lower.contains("即插即用")
        || lower.contains("通用")
        || lower.contains("pnp")
        || lower.contains("standard monitor")
        || lower.contains("digital display")
        || lower.contains("analog display")
}

/// 以 GDI 的 MONITORINFOF_PRIMARY 标志为准获取主屏设备名集合。
/// CCD 基于坐标（pos==(0,0)）的主屏判定在部分显示器布局下不可靠，
/// 会导致主屏被误标为非主屏、在主显示器入口之外重复列出。
#[cfg(target_os = "windows")]
fn get_primary_monitor_device_names() -> std::collections::HashSet<String> {
    use std::collections::HashSet;
    use windows_sys::Win32::Graphics::Gdi::{
        EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFOEXW,
    };

    struct MonitorData {
        primaries: HashSet<String>,
    }

    unsafe extern "system" fn monitor_enum_proc(
        hmonitor: HMONITOR,
        _hdc: HDC,
        _rect: *mut windows_sys::Win32::Foundation::RECT,
        lparam: isize,
    ) -> i32 {
        let data = &mut *(lparam as *mut MonitorData);
        let mut info: MONITORINFOEXW = std::mem::zeroed();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(hmonitor, &mut info as *mut _ as *mut _) != 0
            && (info.monitorInfo.dwFlags & 1) != 0
        {
            let name = String::from_utf16_lossy(
                &info.szDevice[..info
                    .szDevice
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(info.szDevice.len())],
            );
            data.primaries.insert(name);
        }
        1
    }

    let mut data = MonitorData {
        primaries: HashSet::new(),
    };
    unsafe {
        EnumDisplayMonitors(
            std::ptr::null_mut(),
            std::ptr::null(),
            Some(monitor_enum_proc),
            &mut data as *mut _ as isize,
        );
    }
    data.primaries
}

#[cfg(target_os = "windows")]
pub(crate) fn get_monitor_model_name(device_name: &str) -> String {
    use std::mem;
    use windows_sys::Win32::Graphics::Gdi::{EnumDisplayDevicesW, DISPLAY_DEVICEW};
    unsafe {
        let device_name_wide: Vec<u16> = device_name
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let mut disp_device: DISPLAY_DEVICEW = mem::zeroed();
        disp_device.cb = mem::size_of::<DISPLAY_DEVICEW>() as u32;
        if EnumDisplayDevicesW(device_name_wide.as_ptr(), 0, &mut disp_device, 0) != 0 {
            let len = disp_device
                .DeviceString
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(disp_device.DeviceString.len());
            if len > 0 {
                let model = String::from_utf16_lossy(&disp_device.DeviceString[..len]);
                let trimmed = model.trim();
                if !trimmed.is_empty() && !is_generic_monitor_name(trimmed) {
                    return trimmed.to_string();
                }
            }
        }
    }
    String::new()
}

#[cfg(target_os = "windows")]
pub(crate) fn enumerate_displays_inner() -> Vec<DisplayInfo> {
    let mut displays = enumerate_displays_via_ccd().unwrap_or_default();
    if displays.is_empty() {
        displays = enumerate_displays_via_gdi();
    }
    if displays.is_empty() {
        for i in 0..8 {
            let name = format!("\\\\.\\DISPLAY{}", i + 1);
            let (w, h) = get_gdi_device_resolution(&name);
            if w > 0 && h > 0 {
                displays.push(DisplayInfo {
                    index: displays.len(),
                    name: format!("DISPLAY{} ({}x{})", i + 1, w, h),
                    device_name: name,
                    is_primary: i == 0,
                    width: w,
                    height: h,
                });
            }
        }
    }
    if let Ok(mut lock) = DISPLAY_DEVICES.lock() {
        *lock = Some(displays.iter().map(|d| d.device_name.clone()).collect());
    }
    if displays.is_empty() {
        displays.push(DisplayInfo {
            index: 0,
            name: "DISPLAY1 (Primary)".to_string(),
            device_name: "DISPLAY1".to_string(),
            is_primary: true,
            width: 0,
            height: 0,
        });
        if let Ok(mut lock) = DISPLAY_DEVICES.lock() {
            *lock = Some(vec!["DISPLAY1".to_string()]);
        }
    }

    // 以 GDI 主屏标志重判 is_primary（CCD 坐标判定在部分布局下不可靠）
    let primaries = get_primary_monitor_device_names();
    if !primaries.is_empty() {
        for d in displays.iter_mut() {
            d.is_primary = primaries.contains(&d.device_name);
        }
    }

    // EDID 回退：CCD/GDI 拿不到型号（空、通用名或 DISPLAYn 设备名）时，
    // 用 PNP ID 精确匹配注册表 EDID 中的真实型号，与准心页面的表现保持一致。
    let is_fallback = |n: &str| {
        n.starts_with('\\') || {
            let prefix = n.split(" (").next().unwrap_or(n);
            is_generic_monitor_name(prefix) || prefix.starts_with("DISPLAY")
        }
    };
    if displays.iter().any(|d| is_fallback(&d.name)) {
        let edid_by_pnp = crate::display_cache::get_edid_monitor_names_by_pnpid();
        if !edid_by_pnp.is_empty() {
            for d in displays.iter_mut() {
                if is_fallback(&d.name) {
                    if let Some(edid_name) =
                        crate::display_cache::get_pnp_id_for_device(&d.device_name)
                            .and_then(|pnp_id| edid_by_pnp.get(&pnp_id).cloned())
                    {
                        d.name = format!("{} ({}x{})", edid_name, d.width, d.height);
                    }
                }
            }
        }
    }

    displays
}
