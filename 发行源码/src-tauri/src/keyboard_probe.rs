//! 键盘按键检测：用 WH_KEYBOARD_LL 全局钩子记录哪些键在被按下/抬起，
//! 供前端画实时按键矩阵，并统计每个键的触发次数与最大同时按下数（测键无冲突）。
//!
//! 只记虚拟键码与次数，不记录任何字符内容、不做文本拼接，也不写日志；
//! 数据全在内存里，停止检测或退出程序即清空。

use serde::Serialize;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardProbeStats {
    pub running: bool,
    /// 当前处于按下状态的虚拟键码
    pub pressed: Vec<u32>,
    /// 每个键码的按下次数（只含非零项）
    pub counts: Vec<KeyCount>,
    /// 本次会话按下总次数
    pub total_presses: u64,
    /// 本次会话同时按下的最大键数，用于判断键盘冲突（无冲键盘能同时报出所有键）
    pub max_simultaneous: u32,
    /// 最近 16 次按下的键码，最新在后
    pub recent_keys: Vec<u32>,
}

impl KeyboardProbeStats {
    #[allow(dead_code)]
    pub fn idle() -> Self {
        Self {
            running: false,
            pressed: Vec::new(),
            counts: Vec::new(),
            total_presses: 0,
            max_simultaneous: 0,
            recent_keys: Vec::new(),
        }
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct KeyCount {
    pub vk: u32,
    pub count: u64,
}

#[tauri::command]
pub fn start_keyboard_probe() -> Result<(), String> {
    imp::start()
}

#[tauri::command]
pub fn stop_keyboard_probe() -> Result<(), String> {
    imp::stop()
}

#[tauri::command]
pub fn get_keyboard_probe_stats() -> KeyboardProbeStats {
    imp::snapshot()
}

/// 清零次数与峰值，保留钩子运行状态
#[tauri::command]
pub fn reset_keyboard_probe() {
    imp::reset();
}

pub fn cleanup() {
    let _ = imp::stop();
}

#[cfg(windows)]
mod imp {
    use std::collections::{HashMap, HashSet, VecDeque};
    use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
    use std::sync::{Mutex, OnceLock};

    use super::{KeyCount, KeyboardProbeStats};
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, DispatchMessageW, GetMessageW, PostThreadMessageW, SetWindowsHookExW,
        TranslateMessage, UnhookWindowsHookEx, HHOOK, KBDLLHOOKSTRUCT, MSG, WH_KEYBOARD_LL,
        WM_KEYDOWN, WM_KEYUP, WM_QUIT, WM_SYSKEYDOWN, WM_SYSKEYUP,
    };

    const RECENT_CAPACITY: usize = 16;

    static RUNNING: AtomicBool = AtomicBool::new(false);
    static HOOK_THREAD_ID: AtomicU64 = AtomicU64::new(0);
    static TOTAL_PRESSES: AtomicU64 = AtomicU64::new(0);
    static MAX_SIMULTANEOUS: AtomicU32 = AtomicU32::new(0);

    fn pressed_set() -> &'static Mutex<HashSet<u32>> {
        static PRESSED: OnceLock<Mutex<HashSet<u32>>> = OnceLock::new();
        PRESSED.get_or_init(|| Mutex::new(HashSet::new()))
    }
    fn counts_map() -> &'static Mutex<HashMap<u32, u64>> {
        static COUNTS: OnceLock<Mutex<HashMap<u32, u64>>> = OnceLock::new();
        COUNTS.get_or_init(|| Mutex::new(HashMap::new()))
    }
    fn recent_ring() -> &'static Mutex<VecDeque<u32>> {
        static RING: OnceLock<Mutex<VecDeque<u32>>> = OnceLock::new();
        RING.get_or_init(|| Mutex::new(VecDeque::with_capacity(RECENT_CAPACITY)))
    }

    unsafe extern "system" fn key_proc(code: i32, wparam: usize, lparam: isize) -> isize {
        if code >= 0 && RUNNING.load(Ordering::Relaxed) && lparam != 0 {
            let msg = wparam as u32;
            // WM_SYSKEYDOWN/UP 是 Alt 组合下的按键（如 Alt+Tab），同样要算进检测
            if msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN || msg == WM_KEYUP || msg == WM_SYSKEYUP {
                let info = &*(lparam as *const KBDLLHOOKSTRUCT);
                let vk = info.vkCode;
                let is_down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
                if is_down {
                    let now_held = {
                        let mut set = match pressed_set().lock() {
                            Ok(g) => g,
                            Err(_) => {
                                return CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
                            }
                        };
                        set.insert(vk);
                        set.len() as u32
                    };
                    TOTAL_PRESSES.fetch_add(1, Ordering::Relaxed);
                    MAX_SIMULTANEOUS.fetch_max(now_held, Ordering::Relaxed);
                    if let Ok(mut map) = counts_map().lock() {
                        *map.entry(vk).or_insert(0) += 1;
                    }
                    if let Ok(mut ring) = recent_ring().lock() {
                        if ring.len() >= RECENT_CAPACITY {
                            ring.pop_front();
                        }
                        ring.push_back(vk);
                    }
                } else {
                    if let Ok(mut set) = pressed_set().lock() {
                        set.remove(&vk);
                    }
                }
            }
        }
        CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
    }

    pub fn start() -> Result<(), String> {
        if RUNNING.load(Ordering::SeqCst) {
            return Ok(());
        }

        let (tx, rx) = std::sync::mpsc::channel::<(u32, bool)>();
        std::thread::spawn(move || {
            unsafe {
                let hook: HHOOK =
                    SetWindowsHookExW(WH_KEYBOARD_LL, Some(key_proc), std::ptr::null_mut(), 0);
                if hook.is_null() {
                    let _ = tx.send((0, false));
                    return;
                }
                RUNNING.store(true, Ordering::SeqCst);
                let tid = GetCurrentThreadId() as u64;
                HOOK_THREAD_ID.store(tid, Ordering::SeqCst);
                let _ = tx.send((tid as u32, true));

                let mut msg: MSG = std::mem::zeroed();
                while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                UnhookWindowsHookEx(hook);
            }
            RUNNING.store(false, Ordering::SeqCst);
            HOOK_THREAD_ID.store(0, Ordering::SeqCst);
            if let Ok(mut set) = pressed_set().lock() {
                set.clear();
            }
        });

        let (_tid, installed) = rx
            .recv_timeout(std::time::Duration::from_millis(2000))
            .map_err(|_| "钩子线程无响应".to_string())?;
        if !installed {
            return Err("安装键盘钩子失败".to_string());
        }
        Ok(())
    }

    pub fn stop() -> Result<(), String> {
        if !RUNNING.load(Ordering::SeqCst) {
            return Ok(());
        }
        RUNNING.store(false, Ordering::SeqCst);
        let tid = HOOK_THREAD_ID.load(Ordering::SeqCst) as u32;
        if tid != 0 {
            unsafe {
                PostThreadMessageW(tid, WM_QUIT, 0, 0);
            }
        }
        if let Ok(mut set) = pressed_set().lock() {
            set.clear();
        }
        Ok(())
    }

    pub fn reset() {
        TOTAL_PRESSES.store(0, Ordering::Relaxed);
        MAX_SIMULTANEOUS.store(0, Ordering::Relaxed);
        if let Ok(mut map) = counts_map().lock() {
            map.clear();
        }
        if let Ok(mut ring) = recent_ring().lock() {
            ring.clear();
        }
    }

    pub fn snapshot() -> KeyboardProbeStats {
        let running = RUNNING.load(Ordering::SeqCst);
        let pressed: Vec<u32> = pressed_set()
            .lock()
            .map(|g| g.iter().copied().collect())
            .unwrap_or_default();
        let mut counts: Vec<KeyCount> = counts_map()
            .lock()
            .map(|g| {
                g.iter()
                    .map(|(vk, count)| KeyCount {
                        vk: *vk,
                        count: *count,
                    })
                    .collect()
            })
            .unwrap_or_default();
        counts.sort_by(|a, b| b.count.cmp(&a.count).then(a.vk.cmp(&b.vk)));
        let recent_keys: Vec<u32> = recent_ring()
            .lock()
            .map(|g| g.iter().copied().collect())
            .unwrap_or_default();

        KeyboardProbeStats {
            running,
            pressed,
            counts,
            total_presses: TOTAL_PRESSES.load(Ordering::Relaxed),
            max_simultaneous: MAX_SIMULTANEOUS.load(Ordering::Relaxed),
            recent_keys,
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::KeyboardProbeStats;

    pub fn start() -> Result<(), String> {
        Err("键盘检测仅支持 Windows".to_string())
    }
    pub fn stop() -> Result<(), String> {
        Ok(())
    }
    pub fn reset() {}
    pub fn snapshot() -> KeyboardProbeStats {
        KeyboardProbeStats::idle()
    }
}
