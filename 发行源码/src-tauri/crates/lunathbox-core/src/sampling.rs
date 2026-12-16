//! 统一的采样需求门控。
//!
//! 高频采样只在真正有消费者时运行：
//! - 硬件页/悬浮框/托盘悬停/远程监控 -> 1 秒；
//! - 监控页可见 -> 2 秒；
//! - 仅后台告警启用 -> 10 秒；
//! - 完全空闲 -> 硬件 15 秒、监控 60 秒（仍保留低频历史与告警判定）。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

static HARDWARE_UI_ACTIVE: AtomicBool = AtomicBool::new(false);
static MONITOR_UI_ACTIVE: AtomicBool = AtomicBool::new(false);
static MONITOR_ALERTS_ENABLED: AtomicBool = AtomicBool::new(true);
static TRAY_HOVER_ACTIVE: AtomicBool = AtomicBool::new(false);
static REMOTE_MONITOR_ACTIVE: AtomicBool = AtomicBool::new(false);

fn wake_state() -> &'static (Mutex<u64>, Condvar) {
    static STATE: OnceLock<(Mutex<u64>, Condvar)> = OnceLock::new();
    STATE.get_or_init(|| (Mutex::new(0), Condvar::new()))
}

pub fn generation() -> u64 {
    *wake_state()
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn notify() {
    let (generation, condvar) = wake_state();
    let mut value = generation
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *value = value.wrapping_add(1);
    condvar.notify_all();
}

/// 等待到超时或采样需求发生变化；需求变化会立即唤醒以便切换采样频率。
pub fn wait_for_change(seen_generation: &mut u64, timeout: Duration) {
    let (generation, condvar) = wake_state();
    let deadline = Instant::now() + timeout;
    let mut current = generation
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    loop {
        if *current != *seen_generation {
            *seen_generation = *current;
            return;
        }
        let now = Instant::now();
        if now >= deadline {
            *seen_generation = *current;
            return;
        }
        let (next, result) = condvar
            .wait_timeout(current, deadline.saturating_duration_since(now))
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        current = next;
        if result.timed_out() {
            *seen_generation = *current;
            return;
        }
    }
}

pub fn set_hardware_ui_active(active: bool) {
    if HARDWARE_UI_ACTIVE.swap(active, Ordering::SeqCst) != active {
        notify();
    }
}

pub fn set_monitor_ui_active(active: bool) {
    if MONITOR_UI_ACTIVE.swap(active, Ordering::SeqCst) != active {
        notify();
    }
}

pub fn set_monitor_alerts_enabled(enabled: bool) {
    if MONITOR_ALERTS_ENABLED.swap(enabled, Ordering::SeqCst) != enabled {
        notify();
    }
}

pub fn set_tray_hover_active(active: bool) {
    if TRAY_HOVER_ACTIVE.swap(active, Ordering::SeqCst) != active {
        notify();
    }
}

pub fn set_remote_monitor_active(active: bool) {
    if REMOTE_MONITOR_ACTIVE.swap(active, Ordering::SeqCst) != active {
        notify();
    }
}

pub fn is_hardware_ui_active() -> bool {
    HARDWARE_UI_ACTIVE.load(Ordering::Relaxed)
}

pub fn is_monitor_ui_active() -> bool {
    MONITOR_UI_ACTIVE.load(Ordering::Relaxed)
}

pub fn is_monitor_alerts_enabled() -> bool {
    MONITOR_ALERTS_ENABLED.load(Ordering::Relaxed)
}

pub fn is_tray_hover_active() -> bool {
    TRAY_HOVER_ACTIVE.load(Ordering::Relaxed)
}

pub fn is_remote_monitor_active() -> bool {
    REMOTE_MONITOR_ACTIVE.load(Ordering::Relaxed)
}

pub fn hardware_poll_interval(fast_demand: bool) -> Duration {
    if fast_demand {
        Duration::from_secs(1)
    } else if is_monitor_ui_active() {
        Duration::from_secs(2)
    } else if is_monitor_alerts_enabled() {
        Duration::from_secs(10)
    } else {
        Duration::from_secs(15)
    }
}

pub fn monitor_poll_interval(monitor_ui_visible: bool) -> Duration {
    if monitor_ui_visible {
        Duration::from_secs(2)
    } else if is_monitor_alerts_enabled() {
        Duration::from_secs(10)
    } else {
        Duration::from_secs(60)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn poll_intervals_scale_down_when_idle() {
        set_monitor_ui_active(false);
        set_monitor_alerts_enabled(true);
        assert_eq!(hardware_poll_interval(true), Duration::from_secs(1));
        assert_eq!(hardware_poll_interval(false), Duration::from_secs(10));
        assert_eq!(monitor_poll_interval(true), Duration::from_secs(2));
        assert_eq!(monitor_poll_interval(false), Duration::from_secs(10));

        set_monitor_alerts_enabled(false);
        assert_eq!(hardware_poll_interval(false), Duration::from_secs(15));
        assert_eq!(monitor_poll_interval(false), Duration::from_secs(60));
    }

    #[test]
    fn demand_change_wakes_wait_immediately() {
        let mut seen = generation();
        std::thread::spawn(|| {
            std::thread::sleep(Duration::from_millis(20));
            set_tray_hover_active(true);
        });
        let started = Instant::now();
        wait_for_change(&mut seen, Duration::from_secs(2));
        assert!(started.elapsed() < Duration::from_secs(1));
        set_tray_hover_active(false);
    }
}
