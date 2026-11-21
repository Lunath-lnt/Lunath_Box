//! 窗口置顶管理：列出桌面上可见的程序窗口，给指定窗口加/去「总在最前」样式。
//!
//! 只改 WS_EX_TOPMOST 这一个窗口样式，不移动、不改大小、不抢焦点（SWP_NOACTIVATE），
//! 也不动任何进程；关掉程序窗口本身不受影响。

use serde::Serialize;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DesktopWindow {
    /// 窗口句柄，前端只回传这个数字，不做任何解释
    pub hwnd: usize,
    pub title: String,
    pub topmost: bool,
    pub minimized: bool,
}

#[cfg(windows)]
fn wide_to_string(buf: &[u16]) -> String {
    let end = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

/// 收集候选窗口：可见、有标题、非工具窗、且不属于本程序自己
#[cfg(windows)]
fn collect_windows() -> Vec<DesktopWindow> {
    use std::ffi::c_void;
    use windows_sys::Win32::UI::WindowsAndMessaging::EnumWindows;

    unsafe extern "system" fn callback(hwnd: *mut c_void, lparam: isize) -> i32 {
        use windows_sys::Win32::System::Threading::GetCurrentProcessId;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetWindowLongW, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
            IsWindowVisible, GWL_EXSTYLE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
        };
        let out = &mut *(lparam as *mut Vec<DesktopWindow>);
        if hwnd.is_null() || IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        if ex_style & WS_EX_TOOLWINDOW != 0 {
            return 1;
        }
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return 1;
        }
        // 排除本程序自己的窗口（准心、悬浮面板等已由各自页面管理）
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid as *mut u32);
        if pid == GetCurrentProcessId() {
            return 1;
        }
        let mut buf = vec![0u16; (len + 1) as usize];
        let got = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if got <= 0 {
            return 1;
        }
        out.push(DesktopWindow {
            hwnd: hwnd as usize,
            title: wide_to_string(&buf),
            topmost: ex_style & WS_EX_TOPMOST != 0,
            minimized: is_minimized(hwnd),
        });
        1
    }

    let mut list: Vec<DesktopWindow> = Vec::new();
    unsafe {
        EnumWindows(Some(callback), &mut list as *mut _ as isize);
    }
    list.sort_by(|a, b| {
        // 已置顶的排前面，其次按标题，方便在一堆窗口里找
        b.topmost
            .cmp(&a.topmost)
            .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
    });
    list
}

#[cfg(windows)]
fn is_minimized(hwnd: *mut std::ffi::c_void) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::IsIconic;
    unsafe { IsIconic(hwnd) != 0 }
}

/// 应用置顶/取消置顶；最小化的窗口先还原再置顶，否则样式看不出效果
#[cfg(windows)]
fn apply_topmost(hwnd_raw: usize, topmost: bool) -> Result<(), String> {
    use std::ffi::c_void;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, ShowWindow, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE,
        SWP_NOSIZE, SW_RESTORE,
    };

    if !is_alive(hwnd_raw as *mut c_void) {
        return Err("该窗口已经关闭，请刷新列表".to_string());
    }
    unsafe {
        if topmost && is_minimized(hwnd_raw as *mut c_void) {
            ShowWindow(hwnd_raw as *mut c_void, SW_RESTORE);
        }
        let target = if topmost {
            HWND_TOPMOST
        } else {
            HWND_NOTOPMOST
        };
        let ok = SetWindowPos(
            hwnd_raw as *mut c_void,
            target,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
        if ok == 0 {
            return Err(format!(
                "设置置顶失败（Windows 错误码 {}）",
                windows_sys::Win32::Foundation::GetLastError()
            ));
        }
    }
    Ok(())
}

/// 窗口是否仍然存在（用户在列表刷新后手动关掉了窗口）
#[cfg(windows)]
fn is_alive(hwnd: *mut std::ffi::c_void) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::IsWindow;
    unsafe { IsWindow(hwnd) != 0 }
}

#[tauri::command]
pub fn list_desktop_windows() -> Result<Vec<DesktopWindow>, String> {
    #[cfg(windows)]
    {
        Ok(collect_windows())
    }
    #[cfg(not(windows))]
    {
        Err("窗口置顶管理仅支持 Windows".to_string())
    }
}

#[tauri::command]
pub fn set_window_topmost(hwnd: usize, topmost: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        apply_topmost(hwnd, topmost)
    }
    #[cfg(not(windows))]
    {
        let _ = (hwnd, topmost);
        Err("窗口置顶管理仅支持 Windows".to_string())
    }
}
