//! 主窗口位置持久化模块
//!
//! 复用竖排悬浮窗的持久化模式：将主窗口的物理像素坐标写入 settings.json 的
//! `main-window` 键（保留其他键），启动时恢复，关闭/退出时保存兜底。

use tauri::{AppHandle, Manager, Runtime};

fn saved_position_from(json: &serde_json::Value) -> Option<(i32, i32)> {
    let main = json.get("main-window")?;
    let x = main.get("position_x")?.as_i64()? as i32;
    let y = main.get("position_y")?.as_i64()? as i32;
    Some((x, y))
}

fn saved_size_from(json: &serde_json::Value) -> Option<(u32, u32)> {
    let main = json.get("main-window")?;
    let w = main.get("width")?.as_u64()? as u32;
    let h = main.get("height")?.as_u64()? as u32;
    if w < 400 || h < 300 {
        return None;
    }
    Some((w, h))
}

/// 从持久化 settings.json 读取主窗口保存的位置（物理坐标）。
pub fn read_saved_position<R: Runtime>(app: &AppHandle<R>) -> Option<(i32, i32)> {
    saved_position_from(&crate::settings_snapshot::load(app))
}

/// 从持久化设置读取曾经保存的主窗口尺寸，供托盘归位时按完整窗口矩形判断可见性。
pub fn read_saved_size<R: Runtime>(app: &AppHandle<R>) -> Option<(u32, u32)> {
    saved_size_from(&crate::settings_snapshot::load(app))
}

/// 将主窗口位置与客户区尺寸写入 settings.json 的 `main-window` 键（保留其他 key）
pub fn persist_position<R: Runtime>(app: &AppHandle<R>, x: i32, y: i32, width: u32, height: u32) {
    let Ok(dir) = app.path().app_data_dir() else {
        return;
    };
    let path = dir.join("settings.json");
    let mut json: serde_json::Value = std::fs::read_to_string(&path)
        .ok()
        .and_then(|c| serde_json::from_str(&c).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    if let Some(obj) = json.as_object_mut() {
        let main = obj.entry("main-window").or_insert(serde_json::json!({}));
        if let Some(m) = main.as_object_mut() {
            m.insert("position_x".to_string(), serde_json::json!(x));
            m.insert("position_y".to_string(), serde_json::json!(y));
            m.insert("width".to_string(), serde_json::json!(width));
            m.insert("height".to_string(), serde_json::json!(height));
        }
    }
    if let Ok(content) = serde_json::to_string_pretty(&json) {
        let _ = std::fs::write(&path, content);
        log::info!("[main-window] save position x={x} y={y} size={width}x{height}");
    }
}

const MIN_VISIBLE_WINDOW_WIDTH: i64 = 200;
const MIN_VISIBLE_WINDOW_HEIGHT: i64 = 120;

/// 主窗口至少需要 200x120 物理像素完整落在某块屏幕内，用户才抓得到标题栏并拖回。
/// 只看左上角 10px 容差会把仅剩一条边的主窗口误判为“在屏幕内”。
fn window_has_usable_area(
    pos: (i32, i32),
    size: (u32, u32),
    monitors: &[(i32, i32, u32, u32)],
) -> bool {
    let window_w = i64::from(size.0.max(1));
    let window_h = i64::from(size.1.max(1));
    let left = i64::from(pos.0);
    let top = i64::from(pos.1);
    let right = left.saturating_add(window_w);
    let bottom = top.saturating_add(window_h);
    let need_w = MIN_VISIBLE_WINDOW_WIDTH.min(window_w);
    let need_h = MIN_VISIBLE_WINDOW_HEIGHT.min(window_h);

    monitors.iter().any(|(mx, my, mw, mh)| {
        let monitor_left = i64::from(*mx);
        let monitor_top = i64::from(*my);
        let monitor_right = monitor_left.saturating_add(i64::from(*mw));
        let monitor_bottom = monitor_top.saturating_add(i64::from(*mh));
        let visible_w = right.min(monitor_right) - left.max(monitor_left);
        let visible_h = bottom.min(monitor_bottom) - top.max(monitor_top);
        visible_w >= need_w && visible_h >= need_h
    })
}

pub fn is_window_usable_on_any_monitor<R: Runtime>(
    app: &AppHandle<R>,
    pos: (i32, i32),
    size: (u32, u32),
) -> bool {
    let Ok(monitors) = app.available_monitors() else {
        return false;
    };
    let rects: Vec<(i32, i32, u32, u32)> = monitors
        .iter()
        .map(|monitor| {
            let position = monitor.position();
            let monitor_size = monitor.size();
            (
                position.x,
                position.y,
                monitor_size.width,
                monitor_size.height,
            )
        })
        .collect();
    window_has_usable_area(pos, size, &rects)
}

/// 恢复主窗口位置：有保存记录且仍在屏幕内 → 恢复到保存位置；
/// 否则（无记录或离屏）→ 显式居中到主显示器。
pub fn restore_position<R: Runtime>(app: &AppHandle<R>) {
    let settings = crate::settings_snapshot::load(app);
    restore_position_from_settings(app, &settings);
}

/// 使用启动阶段内存快照恢复主窗口位置，避免重复读盘。
pub fn restore_position_from_settings<R: Runtime>(
    app: &AppHandle<R>,
    settings: &serde_json::Value,
) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if let Some(pos) = saved_position_from(settings) {
        let size = saved_size_from(settings).unwrap_or((1450, 980));
        if is_window_usable_on_any_monitor(app, pos, size) {
            let _ = window.set_position(tauri::Position::Physical(tauri::PhysicalPosition {
                x: pos.0,
                y: pos.1,
            }));
            log::info!("[main-window] restore saved position {:?}", pos);
            return;
        }
    }
    // 无记录或保存位置已离屏 → 居中到主显示器
    if let Some(monitor) = app.primary_monitor().ok().flatten() {
        let p = monitor.position();
        let s = monitor.size();
        if let Ok(ws) = window.outer_size() {
            let x = p.x + (s.width as i32 - ws.width as i32) / 2;
            let y = p.y + (s.height as i32 - ws.height as i32) / 2;
            let _ =
                window.set_position(tauri::Position::Physical(tauri::PhysicalPosition { x, y }));
        }
    }
}

/// 保存主窗口当前位置：读取实际 outer_position，跳过最大化/最小化等异常状态。
pub fn save_current_position<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    // 最大化/最小化时 outer_position 不可靠，跳过保存避免恢复到异常状态
    if window.is_maximized().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        log::info!("[main-window] skip save position (window maximized/minimized)");
        return;
    }
    if let Ok(pos) = window.outer_position() {
        let (w, h) = window
            .inner_size()
            .map(|s| (s.width, s.height))
            .unwrap_or((1450, 980));
        persist_position(app, pos.x, pos.y, w, h);
    }
}
// ============================== 主窗口接线与尺寸兜底 ==============================

/// 主窗口尺寸下限（与 tauri.conf.json 的 minWidth / minHeight 一致）
const MIN_WINDOW_W: f64 = 1000.0;
const MIN_WINDOW_H: f64 = 640.0;
/// 判定尺寸异常后纠正到的目标尺寸（用户指定 1450x980 屏幕物理像素，任何缩放档一致）
const FIX_WINDOW_W: f64 = 1450.0;
const FIX_WINDOW_H: f64 = 980.0;

/// 22：默认窗口 1450x980 屏幕物理像素（用户指定），按物理像素钉定，任何缩放档一致。
/// 次元玻璃侧栏为弹性布局，任何高度都能完整显示。
pub fn enforce_default_physical_size<R: Runtime>(app: &AppHandle<R>) {
    let settings = crate::settings_snapshot::load(app);
    enforce_default_physical_size_from_settings(app, &settings);
}

/// 使用启动阶段内存快照确定默认/恢复尺寸，后续窗口兜底仍按原逻辑运行。
pub fn enforce_default_physical_size_from_settings<R: Runtime>(
    app: &AppHandle<R>,
    settings: &serde_json::Value,
) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if window.is_maximized().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        return;
    }
    let scale = window.scale_factor().unwrap_or(1.0);
    // 有保存的合法客户区尺寸就用它（用户手动调过的窗口大小要记住），否则用默认 1450x980
    let min_w = (1000.0 * scale).round() as u32;
    let min_h = (640.0 * scale).round() as u32;
    let (w, h) = match saved_size_from(settings) {
        Some((w, h)) if w >= min_w && h >= min_h => (w, h),
        _ => (1450u32, 980u32),
    };
    let _ = window.set_size(tauri::PhysicalSize::new(w, h));
    log::info!("[main-window] default size ensured: {w}x{h} physical (scale={scale})");
    let handle = app.clone();
    std::thread::spawn(move || {
        for delay in [3u64, 10u64] {
            std::thread::sleep(std::time::Duration::from_secs(delay));
            let Some(w) = handle.get_webview_window("main") else {
                return;
            };
            if w.is_maximized().unwrap_or(false) || w.is_minimized().unwrap_or(false) {
                return;
            }
            // 22：只在窗口异常缩小时纠正（197x33 老毛病），正常时不动用户手动调整的尺寸
            let scale = w.scale_factor().unwrap_or(1.0);
            let Ok(size) = w.outer_size() else { return };
            if (size.width as f64) < 560.0 * scale || (size.height as f64) < 380.0 * scale {
                let _ = w.set_size(tauri::PhysicalSize::new(1450, 980));
            }
        }
    });
}

/// 尺寸兜底：可见主窗比声明的下限还小时强制纠正。
/// 真机上出现过 197x33 的主窗（tauri.conf 的 min 是 1000x640，
/// 而全仓没有别处 set_size 主窗），属于窗口被以异常尺寸创建或被系统改小。
/// 显示前直接纠正，免得用户拿到一个针尖大的窗口。
pub fn enforce_min_size<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let scale = window.scale_factor().unwrap_or(1.0);
    match window.outer_size() {
        Ok(size) => {
            let min_w = (MIN_WINDOW_W * scale).round() as u32;
            let min_h = (MIN_WINDOW_H * scale).round() as u32;
            if size.width < min_w || size.height < min_h {
                log::warn!(
                    "[main-window] 主窗口尺寸异常 {}x{}（期望至少 {}x{}，scale={}），强制纠正为 {:.0}x{:.0}",
                    size.width,
                    size.height,
                    min_w,
                    min_h,
                    scale,
                    FIX_WINDOW_W,
                    FIX_WINDOW_H
                );
                if let Err(e) = window.set_size(tauri::PhysicalSize::new(
                    FIX_WINDOW_W.round() as u32,
                    FIX_WINDOW_H.round() as u32,
                )) {
                    log::warn!("[main-window] 纠正主窗口尺寸失败: {e}");
                }
            }
        }
        Err(e) => log::warn!("[main-window] 读取主窗口尺寸失败: {e}"),
    }
}

/// 主窗口接线：关闭 → 隐藏到托盘（不是退出）、尺寸变化 → 回灌可见性、尺寸兜底。
/// 接线只有启动时这一处，缺了的话点关闭会变成真退出，而不是隐藏到托盘。
pub fn wire_main_window<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let win = window.clone();
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::CloseRequested { api, .. } => {
            // 分体式下载器小窗没有"主界面"可以藏：点关闭就是退出整个进程
            // （与 NDM 行为一致；托盘里仍可重新打开下载窗）。
            // 事件发生时实时读模式 —— 用户在小窗里点了「打开完整版」后，
            // 同一个窗口要恢复"关闭=隐藏到托盘"的完整版语义。
            if crate::DOWNLOADER_ONLY_MODE.load(std::sync::atomic::Ordering::SeqCst) {
                log::info!("[EXIT] 下载器小窗 CloseRequested → 退出进程");
                win.app_handle().exit(0);
                return;
            }
            // 「重建图标缓存」重启资源管理器期间托盘图标是主动摘掉的
            // （见 tray::detach_for_shell_restart）：这时藏进托盘，用户在图标恢复前
            // 就找不回窗口了，所以先不隐藏。
            if crate::tray::is_detached_for_shell_restart() {
                log::info!("[EXIT] 托盘图标恢复中（资源管理器重启期间），本次关闭不隐藏");
                api.prevent_close();
                return;
            }
            log::info!("[EXIT] 主窗口 CloseRequested → 隐藏到托盘（不是退出）");
            api.prevent_close();
            save_current_position(win.app_handle());
            let _ = win.hide();
            crate::emit_main_visibility(win.app_handle(), false);
        }
        tauri::WindowEvent::Resized(_) => {
            let minimized = win.is_minimized().unwrap_or(false);
            crate::emit_main_visibility(win.app_handle(), !minimized);
        }
        _ => {}
    });
    if !crate::DOWNLOADER_ONLY_MODE.load(std::sync::atomic::Ordering::SeqCst) {
        enforce_min_size(app);
    }
}

/// 生产包主窗口只能使用内嵌前端，不能依赖 `tauri dev` 的回环地址。
/// 若配置合并或缓存导航把页面带到本机预览端口，立即切回内嵌入口。
fn is_loopback_dev_url(url: &url::Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && matches!(
            url.host_str(),
            Some("127.0.0.1" | "localhost" | "[::1]" | "::1")
        )
        && matches!(url.port(), Some(3000 | 1420 | 5173))
}

pub fn ensure_embedded_frontend<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(MAIN_LABEL_FOR_FRONTEND) else {
        return;
    };
    let Ok(url) = window.url() else {
        log::warn!("[startup] 无法读取主窗口 URL");
        return;
    };
    log::info!("[startup] 主窗口当前 URL={url}");
    if !cfg!(debug_assertions) && is_loopback_dev_url(&url) {
        let embedded = url::Url::parse("http://tauri.localhost/")
            .expect("static Tauri application URL must be valid");
        log::error!("[startup] 生产包误入本机预览地址 {url}，切回内嵌页面 {embedded}");
        if let Err(error) = window.navigate(embedded) {
            log::error!("[startup] 切回内嵌页面失败: {error}");
        }
    }
}

const MAIN_LABEL_FOR_FRONTEND: &str = "main";

#[cfg(test)]
mod tests {
    use super::{
        is_loopback_dev_url, saved_position_from, saved_size_from, window_has_usable_area,
    };

    #[test]
    fn parses_saved_window_position_and_size_from_snapshot() {
        let value = serde_json::json!({
            "main-window": {
                "position_x": 120,
                "position_y": 80,
                "width": 1450,
                "height": 980
            }
        });
        assert_eq!(saved_position_from(&value), Some((120, 80)));
        assert_eq!(saved_size_from(&value), Some((1450, 980)));
        let invalid = serde_json::json!({ "main-window": { "width": 300, "height": 200 } });
        assert_eq!(saved_size_from(&invalid), None);
    }

    #[test]
    fn loopback_preview_urls_are_rejected() {
        for value in [
            "http://127.0.0.1:3000/",
            "http://localhost:1420/index.html",
            "https://[::1]:5173/demo",
        ] {
            assert!(
                is_loopback_dev_url(&url::Url::parse(value).unwrap()),
                "{value}"
            );
        }
    }

    #[test]
    fn embedded_and_public_urls_are_kept() {
        for value in [
            "http://tauri.localhost/",
            "https://box.lunath.cn/demo/",
            "http://127.0.0.1:5212/bridge",
        ] {
            assert!(
                !is_loopback_dev_url(&url::Url::parse(value).unwrap()),
                "{value}"
            );
        }
    }

    #[test]
    fn window_restore_requires_usable_visible_rectangle() {
        let monitors = [(0, 0, 1920, 1080), (-1920, 0, 1920, 1080)];
        assert!(window_has_usable_area((100, 80), (1450, 980), &monitors));
        assert!(window_has_usable_area((-1800, 80), (1450, 980), &monitors));
        assert!(
            !window_has_usable_area((1900, 80), (1450, 980), &monitors),
            "只剩 20px 竖条的窗口必须重新归位"
        );
        assert!(
            !window_has_usable_area((100, 1070), (1450, 980), &monitors),
            "只剩 10px 横条的窗口必须重新归位"
        );
        assert!(
            !window_has_usable_area((2600, 80), (1450, 980), &monitors[..1]),
            "副屏断开后完全位于旧副屏的窗口必须重新归位"
        );
    }

    #[test]
    fn window_smaller_than_visibility_floor_can_still_restore_when_fully_visible() {
        assert!(window_has_usable_area((10, 10), (100, 80), &[(0, 0, 800, 600)]));
        assert!(!window_has_usable_area((790, 10), (100, 80), &[(0, 0, 800, 600)]));
    }
}
