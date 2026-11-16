//! 独立音乐窗口（label = "music-window"）
//!
//! 与 vertical-overlay / mood 一样属于「按需创建」的窗口：不写进 tauri.conf.json 的常驻窗口列表，
//! 首次点「独立音乐窗口」时创建，之后一直复用。窗口里加载前端路由 /music-window，
//! 复用 MusicPageView 承载完整听歌生态（搜索 / 歌单 / 推荐 / 歌词 / 队列）。
//!
//! 关闭语义：用户点右上角 × 只 hide 不销毁 —— 销毁会连带丢掉页面状态与播放位置，
//! 而且下次重建 WebView2 要 1s 以上；隐藏后再次打开就是秒开。
//!
//! ⚠ 依赖外部配置：capabilities/default.json 的 windows 列表需要加入 "music-window"，
//! 否则该窗口拿不到 store / dialog / event 等插件与 core 权限（应用自定义命令不受影响）。

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

/// 窗口 label：Rust 与前端（WebviewWindow.getByLabel）都按这个字符串取窗口
pub const MUSIC_WINDOW_LABEL: &str = "music-window";

/// 与其它窗口保持完全一致的 WebView2 参数。
/// 参数必须全窗口一致，否则 WebView2 环境冲突会导致新窗口创建失败；
/// 同时禁用 Chromium 自动媒体会话，避免与 smtc.rs 注册的「Lunath Box」会话重复。
const MUSIC_WINDOW_BROWSER_ARGS: &str = "--disable-features=MediaSessionService,HardwareMediaKeyHandling,msWebOOUI,msPdfOOUI,msSmartScreenProtection,msEdgeAutofill,msEdgeShopping,msEdgeWallet --autoplay-policy=no-user-gesture-required --disable-background-networking --disable-client-side-phishing-detection --disable-component-update --disable-default-apps --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-extensions --disable-sync";

/// 创建（或复用）独立音乐窗口：已存在直接返回，不存在才 build。
pub fn ensure_music_window(app: &AppHandle) -> Option<WebviewWindow> {
    if let Some(win) = app.get_webview_window(MUSIC_WINDOW_LABEL) {
        return Some(win);
    }

    let builder = WebviewWindowBuilder::new(
        app,
        MUSIC_WINDOW_LABEL,
        WebviewUrl::App("music-window".into()),
    )
    .title("音乐")
    .additional_browser_args(MUSIC_WINDOW_BROWSER_ARGS)
    .inner_size(1180.0, 780.0)
    .min_inner_size(920.0, 600.0)
    .resizable(true)
    .center()
    // 先隐藏，等 build 完由命令 show：直接可见会先闪一下白底
    .visible(false);

    match builder.build() {
        Ok(win) => {
            // 关闭请求转成隐藏：窗口对象与页面状态都留着，下次打开立即复用
            let win_for_close = win.clone();
            win.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = win_for_close.hide();
                    log::info!("[MusicWindow] 关闭请求已转为隐藏，窗口保留以便复用");
                }
            });
            Some(win)
        }
        Err(e) => {
            log::error!("[MusicWindow] 创建 music-window 失败: {e}");
            None
        }
    }
}

/// 打开独立音乐窗口：不存在则创建，已存在则显示并聚焦。
#[tauri::command]
pub async fn music_window_open(app: AppHandle) -> Result<(), String> {
    let Some(win) = ensure_music_window(&app) else {
        return Err("创建音乐窗口失败".to_string());
    };
    win.show().map_err(|e| format!("显示音乐窗口失败: {e}"))?;
    let _ = win.set_focus();
    Ok(())
}

/// 关闭独立音乐窗口：只隐藏不销毁（下次 music_window_open 秒开且保留播放/列表状态）。
#[tauri::command]
pub async fn music_window_close(app: AppHandle) -> Result<(), String> {
    match app.get_webview_window(MUSIC_WINDOW_LABEL) {
        Some(win) => win.hide().map_err(|e| format!("隐藏音乐窗口失败: {e}")),
        // 还没创建过：关闭视为成功，保证命令幂等
        None => Ok(()),
    }
}

/// 查询独立音乐窗口当前是否打开（可见）。
#[tauri::command]
pub async fn music_window_status(app: AppHandle) -> Result<bool, String> {
    Ok(app
        .get_webview_window(MUSIC_WINDOW_LABEL)
        .map(|w| w.is_visible().unwrap_or(false))
        .unwrap_or(false))
}
