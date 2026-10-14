//! 息屏助手：立即关闭显示器，或倒计时若干分钟后自动关一次。
//!
//! 用的是系统自己的显示器电源指令（SC_MONITORPOWER），不动显卡驱动、不改电源计划；
//! 移动鼠标或按任意键就正常唤醒。倒计时线程只在设定后存在，触发或取消即退出。

use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenOffState {
    /// 是否已设定倒计时
    pub scheduled: bool,
    /// 距离息屏还剩多少秒
    pub remaining_seconds: u64,
    /// 设定的总时长（分钟），前端画进度条用
    pub target_minutes: u64,
    /// 最近一次实际息屏的本地时间
    pub last_off_at: Option<String>,
    /// 最近一次息屏是手动还是定时触发
    pub last_trigger: Option<String>,
}

static SCHEDULED: AtomicBool = AtomicBool::new(false);
static DEADLINE_MS: AtomicU64 = AtomicU64::new(0);
static TARGET_MINUTES: AtomicU64 = AtomicU64::new(0);
static LAST_OFF_AT: std::sync::Mutex<Option<(String, String)>> = std::sync::Mutex::new(None);
static GENERATION: AtomicU64 = AtomicU64::new(0);

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn stamp() -> String {
    crate::screenshot::local_stamp()
}

/// 给系统广播「关闭显示器」指令
#[cfg(windows)]
fn send_monitor_off() -> Result<(), String> {
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SendMessageTimeoutW, SMTO_ABORTIFHUNG, WM_SYSCOMMAND,
    };

    // windows-sys 未收录这两个系统控制码，按 SDK 常量声明；wparam 是 usize，lparam 是 isize
    const SC_MONITORPOWER: usize = 0xF170;
    const MONITOR_OFF: isize = 2;
    const HWND_BROADCAST: usize = 0xFFFF;

    let hwnd: HWND = HWND_BROADCAST as *mut c_void;
    let res = unsafe {
        SendMessageTimeoutW(
            hwnd,
            WM_SYSCOMMAND,
            SC_MONITORPOWER,
            MONITOR_OFF,
            SMTO_ABORTIFHUNG,
            1000,
            std::ptr::null_mut(),
        )
    };
    if res == 0 {
        return Err("系统没有响应息屏指令，部分外接显示器需要按物理按键".to_string());
    }
    Ok(())
}

#[cfg(not(windows))]
fn send_monitor_off() -> Result<(), String> {
    Err("息屏助手仅支持 Windows".to_string())
}

fn record_off(trigger: &str) {
    let s = stamp();
    if let Ok(mut g) = LAST_OFF_AT.lock() {
        *g = Some((s, trigger.to_string()));
    }
}

#[tauri::command]
pub fn turn_monitor_off_now() -> Result<ScreenOffState, String> {
    send_monitor_off()?;
    record_off("manual");
    Ok(get_screen_off_state())
}

/// 设定倒计时：minutes 取 1~720。到期只关一次屏，不睡眠、不关机。
#[tauri::command]
pub fn schedule_monitor_off(minutes: u64) -> Result<ScreenOffState, String> {
    if minutes == 0 || minutes > 720 {
        return Err("息屏等待时间需要在 1 到 720 分钟之间".to_string());
    }
    let gen = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    TARGET_MINUTES.store(minutes, Ordering::SeqCst);
    DEADLINE_MS.store(now_ms() + minutes * 60_000, Ordering::SeqCst);
    SCHEDULED.store(true, Ordering::SeqCst);

    // 每个设定各起一个线程：旧线程发现代次变了立刻退出，最长多活 0.5 秒
    std::thread::spawn(move || loop {
        if !SCHEDULED.load(Ordering::SeqCst) || GENERATION.load(Ordering::SeqCst) != gen {
            break;
        }
        let left = DEADLINE_MS.load(Ordering::SeqCst).saturating_sub(now_ms());
        if left == 0 {
            SCHEDULED.store(false, Ordering::SeqCst);
            TARGET_MINUTES.store(0, Ordering::SeqCst);
            DEADLINE_MS.store(0, Ordering::SeqCst);
            match send_monitor_off() {
                Ok(()) => {
                    record_off("timer");
                    log::info!("定时息屏已触发");
                }
                Err(e) => log::warn!("定时息屏失败: {}", e),
            }
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
    });
    Ok(get_screen_off_state())
}

#[tauri::command]
pub fn cancel_monitor_off() -> ScreenOffState {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    SCHEDULED.store(false, Ordering::SeqCst);
    TARGET_MINUTES.store(0, Ordering::SeqCst);
    DEADLINE_MS.store(0, Ordering::SeqCst);
    get_screen_off_state()
}

#[tauri::command]
pub fn get_screen_off_state() -> ScreenOffState {
    let scheduled = SCHEDULED.load(Ordering::SeqCst);
    let remaining = if scheduled {
        DEADLINE_MS
            .load(Ordering::SeqCst)
            .saturating_sub(now_ms())
            .div_ceil(1000)
    } else {
        0
    };
    let last = LAST_OFF_AT.lock().map(|g| g.clone()).unwrap_or(None);
    ScreenOffState {
        scheduled,
        remaining_seconds: remaining,
        target_minutes: TARGET_MINUTES.load(Ordering::SeqCst),
        last_off_at: last.as_ref().map(|(t, _)| t.clone()),
        last_trigger: last.map(|(_, trigger)| trigger),
    }
}

pub fn cleanup() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    SCHEDULED.store(false, Ordering::SeqCst);
}
