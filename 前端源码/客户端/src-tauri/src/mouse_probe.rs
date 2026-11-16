//! 鼠标回报率探测：用 WH_MOUSE_LL 全局钩子采样鼠标移动事件的时间戳，
//! 由相邻事件的间隔推算回报率（125 / 500 / 1000 / 4000 / 8000 Hz）。
//!
//! 取的是我们自己 `Instant` 的微秒差值，而不是钩子结构体里的 `time` 字段——
//! 后者是 GetTickCount 的毫秒粒度，1000Hz 以上会全部落在 0/1ms，算不出结果。
//! 读数是「系统投递鼠标移动事件的频率」，鼠标静止时没有事件，需要快速画圈移动。

use serde::Serialize;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MouseProbeStats {
    pub running: bool,
    /// 本次会话累计捕获的鼠标移动事件数
    pub session_events: u64,
    /// 最近 1 秒统计窗口内的移动事件数
    pub window_events: u32,
    /// 1000 / 间隔中位数（ms），即估算回报率
    pub estimated_hz: f64,
    /// 1000 / 最小非零间隔（ms），即峰值回报率
    pub peak_hz: f64,
    pub median_interval_ms: f64,
    /// 相邻间隔的标准差（ms）：衡量回报稳定性，越小越稳
    pub jitter_ms: f64,
    /// 间隔的 95 分位（ms）：反映卡顿时的最坏体感
    pub p95_ms: f64,
    /// 窗口内间隔超过「标称周期 × 1.5」的次数，即迟到/丢帧的采样数
    pub late_intervals: u32,
    /// 距上一个移动事件过去了多少毫秒，前端据此提示「请移动鼠标」
    pub idle_ms: u64,
    /// 最近 64 个间隔（ms），前端画柱状图用
    pub recent_intervals: Vec<f64>,
}

impl MouseProbeStats {
    fn idle() -> Self {
        Self {
            running: false,
            session_events: 0,
            window_events: 0,
            estimated_hz: 0.0,
            peak_hz: 0.0,
            median_interval_ms: 0.0,
            jitter_ms: 0.0,
            p95_ms: 0.0,
            late_intervals: 0,
            idle_ms: 0,
            recent_intervals: Vec::new(),
        }
    }
}

#[tauri::command]
pub fn start_mouse_probe() -> Result<(), String> {
    imp::start()
}

#[tauri::command]
pub fn stop_mouse_probe() -> Result<(), String> {
    imp::stop()
}

#[tauri::command]
pub fn get_mouse_probe_stats() -> MouseProbeStats {
    imp::snapshot()
}

pub fn cleanup() {
    let _ = imp::stop();
}

#[cfg(windows)]
mod imp {
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Mutex, OnceLock};
    use std::time::Instant;

    use super::MouseProbeStats;
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, DispatchMessageW, GetMessageW, PostThreadMessageW, SetWindowsHookExW,
        TranslateMessage, UnhookWindowsHookEx, HHOOK, MSG, WH_MOUSE_LL, WM_MOUSEMOVE, WM_QUIT,
    };

    /// 保留的样本数：8000Hz 下约 0.4s，够用且不占内存
    const RING_CAPACITY: usize = 4096;
    /// 统计窗口（微秒）
    const WINDOW_US: u64 = 1_000_000;

    static RUNNING: AtomicBool = AtomicBool::new(false);
    static SESSION_EVENTS: AtomicU64 = AtomicU64::new(0);
    /// 钩子线程 id，用于 PostThreadMessageW(WM_QUIT) 结束消息循环
    static HOOK_THREAD_ID: AtomicU64 = AtomicU64::new(0);

    fn origin() -> &'static Instant {
        static ORIGIN: OnceLock<Instant> = OnceLock::new();
        ORIGIN.get_or_init(Instant::now)
    }

    fn ring() -> &'static Mutex<VecDeque<u64>> {
        static RING: OnceLock<Mutex<VecDeque<u64>>> = OnceLock::new();
        RING.get_or_init(|| Mutex::new(VecDeque::with_capacity(RING_CAPACITY)))
    }

    fn now_us() -> u64 {
        origin().elapsed().as_micros() as u64
    }

    unsafe extern "system" fn mouse_proc(code: i32, wparam: usize, lparam: isize) -> isize {
        if code >= 0 && wparam as u32 == WM_MOUSEMOVE && RUNNING.load(Ordering::Relaxed) {
            if lparam != 0 {
                let ts = now_us();
                SESSION_EVENTS.fetch_add(1, Ordering::Relaxed);
                if let Ok(mut buf) = ring().lock() {
                    if buf.len() >= RING_CAPACITY {
                        buf.pop_front();
                    }
                    buf.push_back(ts);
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
                    SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), std::ptr::null_mut(), 0);
                if hook.is_null() {
                    let _ = tx.send((0, false));
                    return;
                }
                RUNNING.store(true, Ordering::SeqCst);
                HOOK_THREAD_ID.store(GetCurrentThreadId() as u64, Ordering::SeqCst);
                let _ = tx.send((GetCurrentThreadId(), true));

                let mut msg: MSG = std::mem::zeroed();
                while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                UnhookWindowsHookEx(hook);
            }
            RUNNING.store(false, Ordering::SeqCst);
            HOOK_THREAD_ID.store(0, Ordering::SeqCst);
        });

        let (_tid, installed) = rx
            .recv_timeout(std::time::Duration::from_millis(2000))
            .map_err(|_| "钩子线程无响应".to_string())?;
        if !installed {
            return Err("安装鼠标钩子失败".to_string());
        }
        // 新会话从零开始计
        if let Ok(mut buf) = ring().lock() {
            buf.clear();
        }
        SESSION_EVENTS.store(0, Ordering::Relaxed);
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
        Ok(())
    }

    pub fn snapshot() -> MouseProbeStats {
        let running = RUNNING.load(Ordering::SeqCst);
        let session_events = SESSION_EVENTS.load(Ordering::Relaxed);
        let now = now_us();

        let samples: Vec<u64> = match ring().lock() {
            Ok(buf) => buf.iter().copied().collect(),
            Err(_) => Vec::new(),
        };
        let idle_ms = samples
            .last()
            .map(|t| now.saturating_sub(*t) / 1000)
            .unwrap_or(now / 1000);

        if samples.len() < 2 {
            return MouseProbeStats {
                running,
                session_events,
                idle_ms,
                ..MouseProbeStats::idle()
            };
        }

        // 只统计窗口内（含窗口前一个锚点）的间隔，避免停顿把中位数拖长
        let start_idx = samples
            .iter()
            .position(|t| now.saturating_sub(*t) <= WINDOW_US)
            .map(|i| i.saturating_sub(1))
            .unwrap_or(samples.len() - 1);
        let window = &samples[start_idx..];
        let window_events = if now - *window.last().unwrap() <= WINDOW_US {
            window.len()
        } else {
            0
        };

        let mut deltas: Vec<f64> = Vec::with_capacity(window.len());
        for pair in window.windows(2) {
            let d = (pair[1] - pair[0]) as f64 / 1000.0;
            if d > 0.0 {
                deltas.push(d);
            }
        }

        let recent_intervals: Vec<f64> = deltas.iter().rev().take(64).cloned().collect();

        if deltas.len() < 6 {
            return MouseProbeStats {
                running,
                session_events,
                window_events: window_events as u32,
                idle_ms,
                recent_intervals,
                ..MouseProbeStats::idle()
            };
        }

        let mut sorted = deltas.clone();
        sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let median = sorted[sorted.len() / 2];
        let min = sorted[0];

        // 抖动：相邻间隔的标准差（总体标准差），单位 ms
        let mean = deltas.iter().sum::<f64>() / deltas.len() as f64;
        let jitter = (deltas.iter().map(|d| (d - mean).powi(2)).sum::<f64>()
            / deltas.len() as f64)
            .sqrt();

        // 95 分位：最近秩法，直接落在已排序样本上，避免插值带来的额外误差
        let p95_idx = ((sorted.len() as f64 * 0.95).ceil() as usize)
            .saturating_sub(1)
            .min(sorted.len() - 1);
        let p95 = sorted[p95_idx];

        // 迟到/丢帧：以中位间隔作为标称周期，超过 1.5 倍即认为这一拍没跟上
        let late = if median > 0.0 {
            deltas.iter().filter(|d| **d > median * 1.5).count() as u32
        } else {
            0
        };

        MouseProbeStats {
            running,
            session_events,
            window_events: window_events as u32,
            estimated_hz: if median > 0.0 { 1000.0 / median } else { 0.0 },
            peak_hz: if min > 0.0 { 1000.0 / min } else { 0.0 },
            median_interval_ms: median,
            jitter_ms: jitter,
            p95_ms: p95,
            late_intervals: late,
            idle_ms,
            recent_intervals,
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::MouseProbeStats;

    pub fn start() -> Result<(), String> {
        Err("鼠标回报率探测仅支持 Windows".to_string())
    }

    pub fn stop() -> Result<(), String> {
        Ok(())
    }

    pub fn snapshot() -> MouseProbeStats {
        MouseProbeStats::idle()
    }
}
