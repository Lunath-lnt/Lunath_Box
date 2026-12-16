// 自 display_filter.rs 拆出：会话监控（关机/注销）与启动恢复

use super::*;

// ─── System session watch (shutdown/logoff detection) ───

/// 读取系统关机/注销标志。返回 true 表示 Windows 正在结束会话（关机/注销）。
pub(crate) fn is_system_shutting_down() -> bool {
    SYSTEM_SHUTTING_DOWN.load(Ordering::SeqCst)
}

/// 初始化会话监控隐藏窗口，用于捕获系统关机/注销广播（WM_QUERYENDSESSION / WM_ENDSESSION），
/// 提前置位 SYSTEM_SHUTTING_DOWN。必须在主线程（Tauri setup）调用，主消息循环才能派发广播到该窗口。
#[cfg(target_os = "windows")]
pub fn init_session_watch() {
    use windows_sys::core::w;
    use windows_sys::Win32::Foundation::{GetLastError, HWND};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, RegisterClassW, WNDCLASSW, WS_POPUP,
    };

    unsafe {
        let h_instance = GetModuleHandleW(std::ptr::null());
        if h_instance.is_null() {
            log::warn!("init_session_watch: 获取模块句柄失败");
            return;
        }

        let class_name = w!("LunathBoxSessionWatch");
        let wnd_class = WNDCLASSW {
            style: 0,
            lpfnWndProc: Some(session_watch_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: h_instance,
            hIcon: std::ptr::null_mut(),
            hCursor: std::ptr::null_mut(),
            hbrBackground: std::ptr::null_mut(),
            lpszMenuName: std::ptr::null(),
            lpszClassName: class_name,
        };

        if RegisterClassW(&wnd_class) == 0 && GetLastError() != 1410 {
            log::warn!("init_session_watch: 注册窗口类失败: {}", GetLastError());
            return;
        }

        let hwnd: HWND = CreateWindowExW(
            0,
            class_name,
            w!("LunathBox Session Watch"),
            WS_POPUP,
            0,
            0,
            0,
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            h_instance,
            std::ptr::null_mut(),
        );

        if hwnd.is_null() {
            log::warn!("init_session_watch: 创建窗口失败: {}", GetLastError());
            return;
        }

        SESSION_WATCH_HWND.store(hwnd, Ordering::SeqCst);
        log::info!("init_session_watch: 会话监控窗口已就绪, hwnd={:?}", hwnd);
    }
}

#[cfg(target_os = "windows")]
unsafe extern "system" fn session_watch_proc(
    hwnd: windows_sys::Win32::Foundation::HWND,
    msg: u32,
    wparam: windows_sys::Win32::Foundation::WPARAM,
    lparam: windows_sys::Win32::Foundation::LPARAM,
) -> windows_sys::Win32::Foundation::LRESULT {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        DefWindowProcW, WM_ENDSESSION, WM_QUERYENDSESSION,
    };

    match msg {
        WM_QUERYENDSESSION | WM_ENDSESSION => {
            if !SYSTEM_SHUTTING_DOWN.load(Ordering::SeqCst) {
                SYSTEM_SHUTTING_DOWN.store(true, Ordering::SeqCst);
                log::info!(
                    "会话结束消息(0x{:X})：标记系统关机/注销，跳过退出时的 xcalib 恢复",
                    msg
                );
            }
            // WM_QUERYENDSESSION 返回 TRUE(1) 允许结束会话；WM_ENDSESSION 走默认处理
            if msg == WM_QUERYENDSESSION {
                return 1;
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

pub fn cleanup() {
    #[cfg(target_os = "windows")]
    {
        // 委托协调层：在同一状态锁内置位退出标志 + 使全部旧任务失效，再逐台取操作锁
        // 在锁内判断并执行恢复。退出期间新意图会在 submit 的状态锁内被拒绝。
        global_ops().cleanup();
    }
}

// ─── Startup restore ───

/// Called once on app startup to restore the filter state from the previous session.
/// If `auto_apply` is true the saved preset/ICC is applied immediately (toggle ON,
/// ICC applied to display).  Otherwise only the in-memory state is restored and the
/// frontend highlights the correct card with the toggle OFF.
#[tauri::command]
pub async fn restore_filter_state(
    display_index: Option<usize>,
    auto_apply: bool,
) -> Result<FilterResult, String> {
    ensure_not_shutting_down()?;
    let idx = resolve_display_index(display_index);
    log::info!("restore_filter_state[{}]: auto_apply={}", idx, auto_apply);

    // Load saved state into memory (filter_active forced to false for now)
    restore_state_on_startup();

    if auto_apply {
        // Turn the filter ON and re-apply the saved preset/ICC
        let operation_generation = with_display_state(idx, |s| {
            s.filter_active = true;
            bump_operation_generation(s)
        });
        log::info!(
            "restore_filter_state[{}]: auto-apply enabled, re-applying filter",
            idx
        );
        let idx_move = idx;
        let outcome = tauri::async_runtime::spawn_blocking(move || {
            apply_filter_to_display_if_current(idx_move, operation_generation)
        })
        .await
        .map_err(|e| format!("Startup filter apply error: {}", e))?;
        let (message, skipped_stale) = match outcome {
            Ok(RunResult::Executed(())) => ("滤镜已自动开启".to_string(), false),
            Ok(RunResult::SkippedStale) => {
                log::info!("restore_filter_state[{}]: 启动应用已过期，未执行写屏", idx);
                ("操作已被更新的操作取代，未执行".to_string(), true)
            }
            Err(e) => {
                // 统一条件回滚：状态锁内原子核验版本，仍当前才关闭并恢复默认显示。
                match rollback_failed_apply(idx, operation_generation) {
                    RollbackOutcome::Restored => {
                        log::warn!(
                            "restore_filter_state[{}]: 应用失败，已精确恢复默认显示: {}",
                            idx,
                            e
                        );
                    }
                    RollbackOutcome::DegradedCleared => {
                        log::warn!(
                            "restore_filter_state[{}]: 应用失败，已降级清除滤镜: {}",
                            idx,
                            e
                        );
                    }
                    RollbackOutcome::NoRestoreNeeded => {}
                    RollbackOutcome::Superseded => {
                        log::info!("restore_filter_state[{}]: 应用失败，恢复意图已被更新的操作取代（未执行）: {}", idx, e);
                    }
                    RollbackOutcome::RestoreFailed(re) => {
                        log::error!("restore_filter_state[{}]: 应用失败且回滚恢复也失败（保留待恢复标记）: {}; {}", idx, e, re);
                    }
                }
                return Err(format!("滤镜应用失败: {}", e));
            }
        };
        let skipped_stale_result = skipped_stale;
        return Ok(with_display_state(idx, |state| FilterResult {
            success: true,
            message,
            skipped_stale: skipped_stale_result,
            degraded: false,
            settings: Some(FilterSettings::from_display_state(state)),
            preview_filter: None,
            preview_tint_color: None,
            preview_tint_opacity: None,
        }));
    }

    Ok(with_display_state(idx, |state| FilterResult {
        success: true,
        skipped_stale: false,
        degraded: false,
        message: "滤镜状态已恢复".to_string(),
        settings: Some(FilterSettings::from_display_state(state)),
        preview_filter: None,
        preview_tint_color: None,
        preview_tint_opacity: None,
    }))
}
