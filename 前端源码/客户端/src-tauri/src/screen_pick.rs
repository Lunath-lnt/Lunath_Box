//! 屏幕取色器：把主窗口所在显示器的画面冻结成一张 1:1 物理像素图，
//! 交给前端按像素取色（HEX / RGB / HSL）。
//!
//! 为什么由后端截屏而不是前端：WebView2 没有截屏权限，且页面拿到的坐标是
//! CSS 像素（受 DPI 缩放影响），必须连同显示器的物理原点一起返回，前端才能
//! 把点击位置换算回真实屏幕坐标。

use serde::Serialize;
use tauri::Manager;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenSnapshot {
    /// PNG 的 data URL，尺寸与所选显示器的物理分辨率一致
    pub data_url: String,
    pub width: u32,
    pub height: u32,
    /// 显示器在虚拟屏幕中的物理原点（多屏副屏为负值）
    pub origin_x: i32,
    pub origin_y: i32,
    /// 主窗口所在显示器的 DPI 缩放，96 = 100%
    pub scale_percent: u32,
    /// 系统内显示器总数，供界面提示「当前截取第 N 块屏」
    pub monitor_count: usize,
}

#[tauri::command]
pub async fn capture_screen(window: tauri::Window) -> Result<ScreenSnapshot, String> {
    let scale = window.scale_factor().unwrap_or(1.0);
    let hwnd = window.hwnd().map_err(|e| format!("取窗口句柄失败: {e}"))?.0 as usize;

    // 截屏前先藏起本窗口，否则取色器截到的是自己。
    // 延时放在 Rust 侧：窗口隐藏后 WebView2 的 JS 定时器会被降频/冻结，前端等不准。
    tauri::async_runtime::spawn_blocking(move || {
        let _ = window.hide();
        crate::emit_main_visibility(window.app_handle(), false);
        std::thread::sleep(std::time::Duration::from_millis(260));
        let shot = capture_blocking(hwnd, scale);
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        crate::emit_main_visibility(window.app_handle(), true);
        shot
    })
    .await
    .map_err(|e| format!("截屏线程异常: {e}"))?
}

#[cfg(windows)]
fn capture_blocking(hwnd: usize, scale_factor: f64) -> Result<ScreenSnapshot, String> {
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::{POINT, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowRect;

    unsafe {
        // 1. 主窗口中心所在的显示器
        let mut win_rect: RECT = std::mem::zeroed();
        if GetWindowRect(hwnd as *mut c_void, &mut win_rect) == 0 {
            return Err("读取窗口位置失败".to_string());
        }
        let center = POINT {
            x: (win_rect.left + win_rect.right) / 2,
            y: (win_rect.top + win_rect.bottom) / 2,
        };

        let monitors = list_monitors();
        if monitors.is_empty() {
            return Err("没有可用的显示器".to_string());
        }
        let target = monitors
            .iter()
            .find(|(rc, _)| {
                center.x >= rc.left
                    && center.x < rc.right
                    && center.y >= rc.top
                    && center.y < rc.bottom
            })
            .cloned()
            .unwrap_or_else(|| {
                // 窗口在虚拟屏幕外（拔线/改分辨率）时，退回中心最近的一块
                let nearest = monitors
                    .iter()
                    .min_by(|a, b| {
                        distance(&a.0, &center)
                            .partial_cmp(&distance(&b.0, &center))
                            .unwrap()
                    })
                    .expect("monitors not empty");
                *nearest
            });

        let rc = target.0;
        let width = rc.right - rc.left;
        let height = rc.bottom - rc.top;
        if width <= 0 || height <= 0 {
            return Err("显示器分辨率异常".to_string());
        }

        // 2. 抓帧并编码
        let data_url = grab_rect_rgba(&rc).and_then(|(rgba, w, h)| encode_png(rgba, w, h))?;

        Ok(ScreenSnapshot {
            data_url,
            width: width as u32,
            height: height as u32,
            origin_x: rc.left,
            origin_y: rc.top,
            scale_percent: (scale_factor * 100.0).round() as u32,
            monitor_count: monitors.len(),
        })
    }
}

/// 抓一块屏幕矩形的物理像素，返回 RGBA 缓冲与宽高。
/// 取色器与快捷键截图共用：前者编码成 PNG data URL，后者按用户选的格式落盘。
#[cfg(windows)]
pub(crate) fn grab_rect_rgba(
    rc: &windows_sys::Win32::Foundation::RECT,
) -> Result<(Vec<u8>, u32, u32), String> {
    use std::ffi::c_void;
    use windows_sys::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC,
        SelectObject, BITMAPINFO, HBITMAP,
    };

    const SRCCOPY: u32 = 0x00CC_0020;
    const CAPTUREBLT: u32 = 0x4000_0000;

    let width = rc.right - rc.left;
    let height = rc.bottom - rc.top;
    if width <= 0 || height <= 0 {
        return Err("显示器分辨率异常".to_string());
    }

    unsafe {
        let hdc_screen = GetDC(std::ptr::null_mut());
        if hdc_screen.is_null() {
            return Err("获取屏幕设备上下文失败".to_string());
        }
        let hdc = CreateCompatibleDC(hdc_screen);
        if hdc.is_null() {
            ReleaseDC(std::ptr::null_mut(), hdc_screen);
            return Err("创建内存设备上下文失败".to_string());
        }

        let mut bmi: BITMAPINFO = std::mem::zeroed();
        bmi.bmiHeader.biSize =
            std::mem::size_of::<windows_sys::Win32::Graphics::Gdi::BITMAPINFOHEADER>() as u32;
        bmi.bmiHeader.biWidth = width;
        bmi.bmiHeader.biHeight = -height;
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = 0;

        let mut bits: *mut c_void = std::ptr::null_mut();
        let hbmp: HBITMAP = CreateDIBSection(hdc, &bmi, 0, &mut bits, std::ptr::null_mut(), 0);
        if hbmp.is_null() || bits.is_null() {
            DeleteDC(hdc);
            ReleaseDC(std::ptr::null_mut(), hdc_screen);
            return Err("创建位图失败".to_string());
        }

        let old = SelectObject(hdc, hbmp);
        let blit_ok = BitBlt(
            hdc,
            0,
            0,
            width,
            height,
            hdc_screen,
            rc.left,
            rc.top,
            SRCCOPY | CAPTUREBLT,
        );
        SelectObject(hdc, old);

        let out = if blit_ok != 0 {
            let pixel_count = (width * height) as usize;
            let src = std::slice::from_raw_parts(bits as *const u8, pixel_count * 4);
            let mut rgba = vec![0u8; pixel_count * 4];
            for (dst, bgra) in rgba.chunks_exact_mut(4).zip(src.chunks_exact(4)) {
                // DIB 是 BGRA（预乘、A 恒为 0），统一转成 RGBA 且 alpha 置 255
                dst[0] = bgra[2];
                dst[1] = bgra[1];
                dst[2] = bgra[0];
                dst[3] = 255;
            }
            Ok((rgba, width as u32, height as u32))
        } else {
            Err(format!("屏幕拷贝失败（Windows 错误码 {}）", last_error()))
        };

        DeleteObject(hbmp);
        DeleteDC(hdc);
        ReleaseDC(std::ptr::null_mut(), hdc_screen);
        out
    }
}

/// 光标当前所在显示器的物理矩形（多屏时快捷键截的是光标那块屏，而不是固定主屏）
#[cfg(windows)]
pub(crate) fn cursor_monitor_rect() -> Result<windows_sys::Win32::Foundation::RECT, String> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

    let mut p = POINT { x: 0, y: 0 };
    if unsafe { GetCursorPos(&mut p) } == 0 {
        return Err("读取光标位置失败".to_string());
    }
    let monitors = list_monitors();
    if monitors.is_empty() {
        return Err("没有可用的显示器".to_string());
    }
    let hit = monitors
        .iter()
        .find(|(rc, _)| p.x >= rc.left && p.x < rc.right && p.y >= rc.top && p.y < rc.bottom);
    // 光标落在两块屏之间的空隙（虚拟屏幕缝隙）时，取离它最近的一块
    let chosen = match hit {
        Some((rc, _)) => *rc,
        None => {
            let mut best: Option<(f64, windows_sys::Win32::Foundation::RECT)> = None;
            for (rc, _) in &monitors {
                let d = distance(rc, &p);
                if best.as_ref().is_none_or(|(bd, _)| d < *bd) {
                    best = Some((d, *rc));
                }
            }
            best.ok_or_else(|| "没有可用的显示器".to_string())?.1
        }
    };
    Ok(chosen)
}

#[cfg(windows)]
fn distance(
    rc: &windows_sys::Win32::Foundation::RECT,
    p: &windows_sys::Win32::Foundation::POINT,
) -> f64 {
    let cx = (rc.left + rc.right) as f64 / 2.0;
    let cy = (rc.top + rc.bottom) as f64 / 2.0;
    ((p.x as f64 - cx).powi(2) + (p.y as f64 - cy).powi(2)).sqrt()
}

/// 枚举所有显示器的物理矩形，附「是否主屏」标记
#[cfg(windows)]
fn list_monitors() -> Vec<(windows_sys::Win32::Foundation::RECT, bool)> {
    use windows_sys::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, MONITORINFOEXW};

    unsafe extern "system" fn collect(
        hmonitor: windows_sys::Win32::Graphics::Gdi::HMONITOR,
        _hdc: windows_sys::Win32::Graphics::Gdi::HDC,
        _rect: *mut windows_sys::Win32::Foundation::RECT,
        lparam: isize,
    ) -> i32 {
        let out = &mut *(lparam as *mut Vec<(windows_sys::Win32::Foundation::RECT, bool)>);
        let mut info: MONITORINFOEXW = std::mem::zeroed();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(hmonitor, &mut info as *mut _ as *mut _) != 0 {
            out.push((
                info.monitorInfo.rcMonitor,
                info.monitorInfo.dwFlags & 1 != 0,
            ));
        }
        1
    }

    let mut rects: Vec<(windows_sys::Win32::Foundation::RECT, bool)> = Vec::new();
    unsafe {
        EnumDisplayMonitors(
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            Some(collect),
            &mut rects as *mut _ as isize,
        );
    }
    rects
}

/// RGBA -> PNG -> data URL
#[cfg(windows)]
fn encode_png(rgba: Vec<u8>, width: u32, height: u32) -> Result<String, String> {
    use base64::Engine as _;
    let img =
        image::RgbaImage::from_raw(width, height, rgba).ok_or("像素数据长度异常".to_string())?;
    let mut out = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(img)
        .write_to(&mut out, image::ImageFormat::Png)
        .map_err(|e| format!("PNG 编码失败: {e}"))?;
    Ok(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(out.into_inner())
    ))
}

#[cfg(windows)]
fn last_error() -> u32 {
    unsafe { windows_sys::Win32::Foundation::GetLastError() }
}

#[cfg(not(windows))]
fn capture_blocking(_hwnd: usize, _scale_factor: f64) -> Result<ScreenSnapshot, String> {
    Err("屏幕取色仅支持 Windows".to_string())
}
