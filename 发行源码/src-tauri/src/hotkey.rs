use std::str::FromStr;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;

/// 全部热键总开关（默认开启）
static HOTKEYS_ENABLED: AtomicBool = AtomicBool::new(true);

pub fn set_hotkeys_enabled(enabled: bool) {
    HOTKEYS_ENABLED.store(enabled, Ordering::SeqCst);
}

pub fn is_hotkeys_enabled() -> bool {
    HOTKEYS_ENABLED.load(Ordering::SeqCst)
}

// ==================== 每个热键的独立开关 ====================
// 单热键实际生效 = 总开关 && 该热键独立开关。
// 默认开启；连点器热键默认为关闭（需用户手动开启）。

macro_rules! define_hotkey_enabled {
    ($static_name:ident, $get_name:ident, $set_name:ident, $default:expr) => {
        static $static_name: AtomicBool = AtomicBool::new($default);
        pub fn $get_name() -> bool {
            $static_name.load(Ordering::SeqCst)
        }
        pub fn $set_name(enabled: bool) {
            $static_name.store(enabled, Ordering::SeqCst);
        }
    };
}

define_hotkey_enabled!(
    OVERLAY_ENABLED,
    is_overlay_enabled,
    set_overlay_enabled,
    true
);
define_hotkey_enabled!(
    CROSSHAIR_ENABLED,
    is_crosshair_enabled,
    set_crosshair_enabled,
    true
);
define_hotkey_enabled!(FILTER_ENABLED, is_filter_enabled, set_filter_enabled, true);
define_hotkey_enabled!(
    AUTOCLICKER_ENABLED,
    is_autoclicker_enabled,
    set_autoclicker_enabled,
    false
);
define_hotkey_enabled!(
    MUSIC_PREV_ENABLED,
    is_music_prev_enabled,
    set_music_prev_enabled,
    true
);
define_hotkey_enabled!(
    MUSIC_NEXT_ENABLED,
    is_music_next_enabled,
    set_music_next_enabled,
    true
);
define_hotkey_enabled!(
    MUSIC_PLAYPAUSE_ENABLED,
    is_music_playpause_enabled,
    set_music_playpause_enabled,
    true
);
define_hotkey_enabled!(
    LYRIC_BTN_ENABLED,
    is_lyric_btn_enabled,
    set_lyric_btn_enabled,
    true
);
define_hotkey_enabled!(
    SCREENSHOT_ENABLED,
    is_screenshot_enabled,
    set_screenshot_enabled,
    true
);
define_hotkey_enabled!(
    LONG_SHOT_ENABLED,
    is_long_shot_enabled,
    set_long_shot_enabled,
    true
);

/// 应用单个热键的注册/注销（以总开关与独立开关共同决定生效与否）。
/// - shortcut 为空直接返回。
/// - 生效 = 总开关开启 && feature_enabled。
/// - 键盘热键走 global_shortcut；鼠标键（autoclicker 的 Mouse 前缀）走低级轮询线程。
pub fn apply_single_hotkey(app_handle: &tauri::AppHandle, shortcut: &str, feature_enabled: bool) {
    if shortcut.is_empty() {
        return;
    }
    let effective = is_hotkeys_enabled() && feature_enabled;

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;

        if is_mouse_key(shortcut) {
            crate::autoclicker::set_mouse_hotkey(
                app_handle,
                if effective { Some(shortcut) } else { None },
            );
        } else if effective {
            let _ = app_handle.global_shortcut().register(shortcut);
        } else {
            let _ = app_handle.global_shortcut().unregister(shortcut);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app_handle, shortcut, feature_enabled);
    }
}

/// 根据总开关状态实际注册或注销所有全局热键。
/// 仅切换开关标志并不会释放被操作系统拦截的按键：例如单独绑定 "P" 后，
/// RegisterHotKey 仍会在系统层面全局拦截 P 键，导致总开关关闭后依然无法打字。
/// 因此开关关闭时必须注销热键释放按键，开启时重新注册（仅注册独立开关为开的热键）。
pub fn apply_hotkeys_enabled(app_handle: &tauri::AppHandle, enabled: bool) {
    if enabled {
        // 总开关开启：逐个按独立开关处理（help 内部以总开关 = true）。
        apply_single_hotkey(app_handle, &get_overlay_shortcut(), is_overlay_enabled());
        if crate::crosshair_hold::is_hold_enabled() {
            // 按住模式：由 crosshair_hold 按其自身门控启动/停止监听
            crate::crosshair_hold::apply(app_handle);
        } else {
            apply_single_hotkey(
                app_handle,
                &get_crosshair_shortcut(),
                is_crosshair_enabled(),
            );
        }
        apply_single_hotkey(app_handle, &get_filter_shortcut(), is_filter_enabled());
        apply_single_hotkey(
            app_handle,
            &get_autoclicker_shortcut(),
            is_autoclicker_enabled(),
        );
        apply_single_hotkey(
            app_handle,
            &get_music_prev_shortcut(),
            is_music_prev_enabled(),
        );
        apply_single_hotkey(
            app_handle,
            &get_music_next_shortcut(),
            is_music_next_enabled(),
        );
        apply_single_hotkey(
            app_handle,
            &get_music_playpause_shortcut(),
            is_music_playpause_enabled(),
        );
        apply_single_hotkey(
            app_handle,
            &get_lyrics_btn_toggle_shortcut(),
            is_lyric_btn_enabled(),
        );
        apply_single_hotkey(
            app_handle,
            &get_screenshot_shortcut(),
            is_screenshot_enabled(),
        );
        apply_single_hotkey(
            app_handle,
            &get_long_shot_shortcut(),
            is_long_shot_enabled(),
        );
    } else {
        // 总开关关闭：注销全部快捷键（含鼠标键）。
        #[cfg(target_os = "windows")]
        {
            use tauri_plugin_global_shortcut::GlobalShortcutExt;

            let shortcuts = [
                get_overlay_shortcut(),
                get_crosshair_shortcut(),
                get_filter_shortcut(),
                get_autoclicker_shortcut(),
                get_music_prev_shortcut(),
                get_music_next_shortcut(),
                get_music_playpause_shortcut(),
                get_lyrics_btn_toggle_shortcut(),
                get_screenshot_shortcut(),
                get_long_shot_shortcut(),
            ];
            for s in shortcuts {
                if s.is_empty() {
                    continue;
                }
                if is_mouse_key(&s) {
                    crate::autoclicker::set_mouse_hotkey(app_handle, None);
                } else {
                    let _ = app_handle.global_shortcut().unregister(s.as_str());
                }
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = app_handle;
        }

        // 按住模式监听随总开关状态启停
        crate::crosshair_hold::apply(app_handle);
    }
}

static OVERLAY_SHORTCUT: Mutex<Option<String>> = Mutex::new(None);
static OVERLAY_SHORTCUT_ID: AtomicU32 = AtomicU32::new(0);

static CROSSHAIR_SHORTCUT: Mutex<Option<String>> = Mutex::new(None);
static CROSSHAIR_SHORTCUT_ID: AtomicU32 = AtomicU32::new(0);

static FILTER_SHORTCUT: Mutex<Option<String>> = Mutex::new(None);
static FILTER_SHORTCUT_ID: AtomicU32 = AtomicU32::new(0);

static AUTOCLICKER_SHORTCUT: Mutex<Option<String>> = Mutex::new(None);
static AUTOCLICKER_SHORTCUT_ID: AtomicU32 = AtomicU32::new(0);

static MUSIC_PREV_SHORTCUT: Mutex<Option<String>> = Mutex::new(None);
static MUSIC_PREV_SHORTCUT_ID: AtomicU32 = AtomicU32::new(0);

static MUSIC_NEXT_SHORTCUT: Mutex<Option<String>> = Mutex::new(None);
static MUSIC_NEXT_SHORTCUT_ID: AtomicU32 = AtomicU32::new(0);

static MUSIC_PLAYPAUSE_SHORTCUT: Mutex<Option<String>> = Mutex::new(None);
static MUSIC_PLAYPAUSE_SHORTCUT_ID: AtomicU32 = AtomicU32::new(0);

static LYRIC_BTN_TOGGLE_SHORTCUT: Mutex<Option<String>> = Mutex::new(None);
static LYRIC_BTN_TOGGLE_SHORTCUT_ID: AtomicU32 = AtomicU32::new(0);

static SCREENSHOT_SHORTCUT: Mutex<Option<String>> = Mutex::new(None);
static SCREENSHOT_SHORTCUT_ID: AtomicU32 = AtomicU32::new(0);

static LONG_SHOT_SHORTCUT: Mutex<Option<String>> = Mutex::new(None);
static LONG_SHOT_SHORTCUT_ID: AtomicU32 = AtomicU32::new(0);

pub fn init_overlay(app_handle: &tauri::AppHandle, shortcut: &str) -> Result<(), String> {
    set_overlay_shortcut(shortcut);

    // 独立开关关闭时不注册（即使总开关开启也不生效）
    if !is_overlay_enabled() {
        log::info!("悬浮框热键独立开关关闭，跳过注册: {}", shortcut);
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;
        app_handle
            .global_shortcut()
            .register(shortcut)
            .map_err(|e| format!("注册悬浮框热键失败: {}", e))?;
    }

    log::info!("悬浮框热键已注册: {}", shortcut);
    Ok(())
}

pub fn update_overlay(app_handle: &tauri::AppHandle, new_shortcut: &str) -> Result<(), String> {
    let old_shortcut = get_overlay_shortcut();

    // 新旧热键相同，无需更新
    if old_shortcut == new_shortcut {
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;

        if !old_shortcut.is_empty() {
            let _ = app_handle
                .global_shortcut()
                .unregister(old_shortcut.as_str());
        }

        if !new_shortcut.is_empty() {
            if let Err(e) = app_handle.global_shortcut().register(new_shortcut) {
                // 注册失败：回滚旧热键，保证状态一致，避免热键静默失效
                if !old_shortcut.is_empty() {
                    let _ = app_handle.global_shortcut().register(old_shortcut.as_str());
                }
                return Err(hotkey_register_error("注册悬浮框热键", new_shortcut, e));
            }
        }
    }

    set_overlay_shortcut(new_shortcut);
    log::info!("悬浮框热键已更新: {} -> {}", old_shortcut, new_shortcut);
    Ok(())
}

pub fn get_overlay_shortcut() -> String {
    OVERLAY_SHORTCUT.lock().unwrap().clone().unwrap_or_default()
}

pub fn get_overlay_shortcut_id() -> u32 {
    OVERLAY_SHORTCUT_ID.load(Ordering::SeqCst)
}

/// Win 系修饰键别名（大小写不敏感）：Windows 语义上 Win 键就是 Super/MOD_WIN
fn is_win_alias(token: &str) -> bool {
    token.eq_ignore_ascii_case("win")
        || token.eq_ignore_ascii_case("meta")
        || token.eq_ignore_ascii_case("lwin")
        || token.eq_ignore_ascii_case("rwin")
}

/// 归一化快捷键串里的 Win 系修饰键别名（Win/Meta/LWin/RWin → Super）。
/// global-hotkey 的解析器只认 Ctrl/Alt/Shift/Command/Cmd/Super 等修饰词，
/// "Win" 不在其列；但 Win 键注册到 RegisterHotKey 就是 MOD_WIN（= Super），
/// 直接判"格式无效"会误伤合法输入。无别名的输入原样返回，避免破坏边角输入。
fn normalize_shortcut(shortcut: &str) -> String {
    let tokens: Vec<&str> = shortcut.split('+').map(str::trim).collect();
    if !tokens.iter().any(|t| is_win_alias(t)) {
        return shortcut.to_string();
    }
    tokens
        .into_iter()
        .map(|t| if is_win_alias(t) { "Super" } else { t })
        .collect::<Vec<_>>()
        .join("+")
}

/// 解析快捷键字符串为 Shortcut（id 计算、注册、错误提示共用同一套解析规则，
/// Win 系别名先归一化）。解析失败返回 Err，调用方据此把 id 归零或给出准确的错误信息。
fn parse_shortcut(shortcut: &str) -> Result<tauri_plugin_global_shortcut::Shortcut, String> {
    tauri_plugin_global_shortcut::Shortcut::from_str(&normalize_shortcut(shortcut))
        .map_err(|e| e.to_string())
}

fn set_overlay_shortcut(shortcut: &str) {
    *OVERLAY_SHORTCUT.lock().unwrap() = Some(shortcut.to_string());
    // 解析失败/清空时必须把 id 归零：残留旧 id 会让快捷键事件误派发到已换绑/解绑的功能
    let id = parse_shortcut(shortcut).map(|h| h.id()).unwrap_or(0);
    OVERLAY_SHORTCUT_ID.store(id, Ordering::SeqCst);
}

pub fn init_crosshair(app_handle: &tauri::AppHandle, shortcut: &str) -> Result<(), String> {
    set_crosshair_shortcut(shortcut);

    // 独立开关关闭时不注册（即使总开关开启也不生效）
    if !is_crosshair_enabled() {
        log::info!("准心热键独立开关关闭，跳过注册: {}", shortcut);
        return Ok(());
    }

    // 按住模式开启时，切换热键不再注册（改用 crosshair_hold 按住监听线程）
    if crate::crosshair_hold::is_hold_enabled() {
        log::info!("准心按住模式开启，跳过切换热键注册: {}", shortcut);
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;
        app_handle
            .global_shortcut()
            .register(shortcut)
            .map_err(|e| format!("注册准心热键失败: {}", e))?;
    }

    log::info!("准心热键已注册: {}", shortcut);
    Ok(())
}

pub fn update_crosshair(app_handle: &tauri::AppHandle, new_shortcut: &str) -> Result<(), String> {
    let old_shortcut = get_crosshair_shortcut();

    // 新旧热键相同，无需更新
    if old_shortcut == new_shortcut {
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;

        // 按住模式开启时不注册切换热键，仅保存快捷键值
        if !crate::crosshair_hold::is_hold_enabled() {
            if !old_shortcut.is_empty() {
                let _ = app_handle
                    .global_shortcut()
                    .unregister(old_shortcut.as_str());
            }

            if !new_shortcut.is_empty() {
                if let Err(e) = app_handle.global_shortcut().register(new_shortcut) {
                    // 注册失败：回滚旧热键，保证状态一致
                    if !old_shortcut.is_empty() {
                        let _ = app_handle.global_shortcut().register(old_shortcut.as_str());
                    }
                    return Err(hotkey_register_error("注册准心热键", new_shortcut, e));
                }
            }
        }
    }

    set_crosshair_shortcut(new_shortcut);
    log::info!("准心热键已更新: {} -> {}", old_shortcut, new_shortcut);
    Ok(())
}

pub fn get_crosshair_shortcut() -> String {
    CROSSHAIR_SHORTCUT
        .lock()
        .unwrap()
        .clone()
        .unwrap_or_default()
}

pub fn get_crosshair_shortcut_id() -> u32 {
    CROSSHAIR_SHORTCUT_ID.load(Ordering::SeqCst)
}

fn set_crosshair_shortcut(shortcut: &str) {
    *CROSSHAIR_SHORTCUT.lock().unwrap() = Some(shortcut.to_string());
    // 解析失败/清空时必须把 id 归零：残留旧 id 会让快捷键事件误派发到已换绑/解绑的功能
    let id = parse_shortcut(shortcut).map(|h| h.id()).unwrap_or(0);
    CROSSHAIR_SHORTCUT_ID.store(id, Ordering::SeqCst);
}

pub fn init_filter(app_handle: &tauri::AppHandle, shortcut: &str) -> Result<(), String> {
    set_filter_shortcut(shortcut);

    // 独立开关关闭时不注册（即使总开关开启也不生效）
    if !is_filter_enabled() {
        log::info!("滤镜热键独立开关关闭，跳过注册: {}", shortcut);
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;
        app_handle
            .global_shortcut()
            .register(shortcut)
            .map_err(|e| format!("注册滤镜热键失败: {}", e))?;
    }

    log::info!("滤镜热键已注册: {}", shortcut);
    Ok(())
}

pub fn update_filter(app_handle: &tauri::AppHandle, new_shortcut: &str) -> Result<(), String> {
    let old_shortcut = get_filter_shortcut();

    // 新旧热键相同，无需更新
    if old_shortcut == new_shortcut {
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;

        if !old_shortcut.is_empty() {
            let _ = app_handle
                .global_shortcut()
                .unregister(old_shortcut.as_str());
        }

        if !new_shortcut.is_empty() {
            if let Err(e) = app_handle.global_shortcut().register(new_shortcut) {
                // 注册失败：回滚旧热键，保证状态一致
                if !old_shortcut.is_empty() {
                    let _ = app_handle.global_shortcut().register(old_shortcut.as_str());
                }
                return Err(hotkey_register_error("注册滤镜热键", new_shortcut, e));
            }
        }
    }

    set_filter_shortcut(new_shortcut);
    log::info!("滤镜热键已更新: {} -> {}", old_shortcut, new_shortcut);
    Ok(())
}

pub fn get_filter_shortcut() -> String {
    FILTER_SHORTCUT.lock().unwrap().clone().unwrap_or_default()
}

pub fn get_filter_shortcut_id() -> u32 {
    FILTER_SHORTCUT_ID.load(Ordering::SeqCst)
}

fn set_filter_shortcut(shortcut: &str) {
    *FILTER_SHORTCUT.lock().unwrap() = Some(shortcut.to_string());
    // 解析失败/清空时必须把 id 归零：残留旧 id 会让快捷键事件误派发到已换绑/解绑的功能
    let id = parse_shortcut(shortcut).map(|h| h.id()).unwrap_or(0);
    FILTER_SHORTCUT_ID.store(id, Ordering::SeqCst);
}

/// 鼠标键热键（tauri 的 global-shortcut 不支持，需用低级鼠标钩子处理）
fn is_mouse_key(shortcut: &str) -> bool {
    shortcut.starts_with("Mouse")
}

/// 将全局快捷键注册失败转换为具体的中文错误提示
fn hotkey_register_error(action: &str, shortcut: &str, err: impl std::fmt::Display) -> String {
    // 鼠标键走低级钩子，不在此校验
    if !is_mouse_key(shortcut) {
        // 归一化（Win/Meta 等别名→Super）后再判断有效性：提示语承诺 Win 是合法修饰键，
        // 不能因为解析器不认 "Win" 就误报"格式无效"。
        // 不再校验"必须带修饰键"：应用自身的默认连点器热键就是裸键 F8，
        // 裸键注册成功是常态；占用/其它错误必须如实上抛，不能被误挡成格式问题。
        if parse_shortcut(shortcut).is_err() {
            return format!("{}失败：快捷键格式无效，请重新录制", action);
        }
    }

    let msg = err.to_string();
    let lower = msg.to_lowercase();
    if lower.contains("already registered") || lower.contains("in use") {
        format!("{}失败：该快捷键已被其他程序占用，请更换组合键", action)
    } else {
        format!("{}失败：{}", action, msg)
    }
}

pub fn init_autoclicker(app_handle: &tauri::AppHandle, shortcut: &str) -> Result<(), String> {
    set_autoclicker_shortcut(shortcut);

    // 独立开关关闭时不注册（即使总开关开启也不生效）
    if !is_autoclicker_enabled() {
        log::info!("连点器热键独立开关关闭，跳过注册: {}", shortcut);
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;

        if is_mouse_key(shortcut) {
            crate::autoclicker::set_mouse_hotkey(app_handle, Some(shortcut));
        } else {
            app_handle
                .global_shortcut()
                .register(shortcut)
                .map_err(|e| format!("注册连点器热键失败: {}", e))?;
        }
    }

    log::info!("连点器热键已注册: {}", shortcut);
    Ok(())
}

pub fn update_autoclicker(app_handle: &tauri::AppHandle, new_shortcut: &str) -> Result<(), String> {
    let old_shortcut = get_autoclicker_shortcut();

    // 新旧热键相同，无需更新
    if old_shortcut == new_shortcut {
        return Ok(());
    }

    let new_is_mouse = is_mouse_key(new_shortcut);

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;

        // 旧热键若是键盘快捷键，先注销
        if !old_shortcut.is_empty() && !is_mouse_key(&old_shortcut) {
            let _ = app_handle
                .global_shortcut()
                .unregister(old_shortcut.as_str());
        }

        // 鼠标键走低级钩子，键盘键走全局快捷键
        if new_is_mouse {
            crate::autoclicker::set_mouse_hotkey(app_handle, Some(new_shortcut));
        } else {
            crate::autoclicker::set_mouse_hotkey(app_handle, None);
            if !new_shortcut.is_empty() {
                if let Err(e) = app_handle.global_shortcut().register(new_shortcut) {
                    // 注册失败：回滚旧热键，保证状态一致
                    if !old_shortcut.is_empty() {
                        if is_mouse_key(&old_shortcut) {
                            crate::autoclicker::set_mouse_hotkey(app_handle, Some(&old_shortcut));
                        } else {
                            let _ = app_handle.global_shortcut().register(old_shortcut.as_str());
                        }
                    }
                    return Err(hotkey_register_error("注册连点器热键", new_shortcut, e));
                }
            }
        }
    }

    set_autoclicker_shortcut(new_shortcut);
    log::info!("连点器热键已更新: {} -> {}", old_shortcut, new_shortcut);
    Ok(())
}

pub fn get_autoclicker_shortcut() -> String {
    AUTOCLICKER_SHORTCUT
        .lock()
        .unwrap()
        .clone()
        .unwrap_or_default()
}

pub fn get_autoclicker_shortcut_id() -> u32 {
    AUTOCLICKER_SHORTCUT_ID.load(Ordering::SeqCst)
}

fn set_autoclicker_shortcut(shortcut: &str) {
    *AUTOCLICKER_SHORTCUT.lock().unwrap() = Some(shortcut.to_string());
    // 解析失败/清空时必须把 id 归零：残留旧 id 会让快捷键事件误派发到已换绑/解绑的功能
    let id = parse_shortcut(shortcut).map(|h| h.id()).unwrap_or(0);
    AUTOCLICKER_SHORTCUT_ID.store(id, Ordering::SeqCst);
}

// ==================== 音乐控制热键（上一曲/下一曲/播放暂停） ====================

/// 向主窗口发送音乐控制事件，触发前端对应动作
fn emit_music_action(app_handle: &tauri::AppHandle, action: &str) {
    use tauri::Emitter;
    let _ = app_handle.emit("music-hotkey", serde_json::json!({ "action": action }));
}

pub fn init_music_prev(app_handle: &tauri::AppHandle, shortcut: &str) -> Result<(), String> {
    set_music_prev_shortcut(shortcut);

    // 独立开关关闭时不注册（即使总开关开启也不生效）
    if !is_music_prev_enabled() {
        log::info!("上一曲热键独立开关关闭，跳过注册: {}", shortcut);
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;
        app_handle
            .global_shortcut()
            .register(shortcut)
            .map_err(|e| format!("注册上一曲热键失败: {}", e))?;
    }

    log::info!("上一曲热键已注册: {}", shortcut);
    Ok(())
}

pub fn update_music_prev(app_handle: &tauri::AppHandle, new_shortcut: &str) -> Result<(), String> {
    let old_shortcut = get_music_prev_shortcut();

    if old_shortcut == new_shortcut {
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;

        if !old_shortcut.is_empty() {
            let _ = app_handle
                .global_shortcut()
                .unregister(old_shortcut.as_str());
        }

        if !new_shortcut.is_empty() {
            if let Err(e) = app_handle.global_shortcut().register(new_shortcut) {
                if !old_shortcut.is_empty() {
                    let _ = app_handle.global_shortcut().register(old_shortcut.as_str());
                }
                return Err(hotkey_register_error("注册上一曲热键", new_shortcut, e));
            }
        }
    }

    set_music_prev_shortcut(new_shortcut);
    log::info!("上一曲热键已更新: {} -> {}", old_shortcut, new_shortcut);
    Ok(())
}

pub fn get_music_prev_shortcut() -> String {
    MUSIC_PREV_SHORTCUT
        .lock()
        .unwrap()
        .clone()
        .unwrap_or_default()
}

pub fn get_music_prev_shortcut_id() -> u32 {
    MUSIC_PREV_SHORTCUT_ID.load(Ordering::SeqCst)
}

fn set_music_prev_shortcut(shortcut: &str) {
    *MUSIC_PREV_SHORTCUT.lock().unwrap() = Some(shortcut.to_string());
    // 解析失败/清空时必须把 id 归零：残留旧 id 会让快捷键事件误派发到已换绑/解绑的功能
    let id = parse_shortcut(shortcut).map(|h| h.id()).unwrap_or(0);
    MUSIC_PREV_SHORTCUT_ID.store(id, Ordering::SeqCst);
}

pub fn init_music_next(app_handle: &tauri::AppHandle, shortcut: &str) -> Result<(), String> {
    set_music_next_shortcut(shortcut);

    // 独立开关关闭时不注册（即使总开关开启也不生效）
    if !is_music_next_enabled() {
        log::info!("下一曲热键独立开关关闭，跳过注册: {}", shortcut);
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;
        app_handle
            .global_shortcut()
            .register(shortcut)
            .map_err(|e| format!("注册下一曲热键失败: {}", e))?;
    }

    log::info!("下一曲热键已注册: {}", shortcut);
    Ok(())
}

pub fn update_music_next(app_handle: &tauri::AppHandle, new_shortcut: &str) -> Result<(), String> {
    let old_shortcut = get_music_next_shortcut();

    if old_shortcut == new_shortcut {
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;

        if !old_shortcut.is_empty() {
            let _ = app_handle
                .global_shortcut()
                .unregister(old_shortcut.as_str());
        }

        if !new_shortcut.is_empty() {
            if let Err(e) = app_handle.global_shortcut().register(new_shortcut) {
                if !old_shortcut.is_empty() {
                    let _ = app_handle.global_shortcut().register(old_shortcut.as_str());
                }
                return Err(hotkey_register_error("注册下一曲热键", new_shortcut, e));
            }
        }
    }

    set_music_next_shortcut(new_shortcut);
    log::info!("下一曲热键已更新: {} -> {}", old_shortcut, new_shortcut);
    Ok(())
}

pub fn get_music_next_shortcut() -> String {
    MUSIC_NEXT_SHORTCUT
        .lock()
        .unwrap()
        .clone()
        .unwrap_or_default()
}

pub fn get_music_next_shortcut_id() -> u32 {
    MUSIC_NEXT_SHORTCUT_ID.load(Ordering::SeqCst)
}

fn set_music_next_shortcut(shortcut: &str) {
    *MUSIC_NEXT_SHORTCUT.lock().unwrap() = Some(shortcut.to_string());
    // 解析失败/清空时必须把 id 归零：残留旧 id 会让快捷键事件误派发到已换绑/解绑的功能
    let id = parse_shortcut(shortcut).map(|h| h.id()).unwrap_or(0);
    MUSIC_NEXT_SHORTCUT_ID.store(id, Ordering::SeqCst);
}

pub fn init_music_playpause(app_handle: &tauri::AppHandle, shortcut: &str) -> Result<(), String> {
    set_music_playpause_shortcut(shortcut);

    // 独立开关关闭时不注册（即使总开关开启也不生效）
    if !is_music_playpause_enabled() {
        log::info!("播放/暂停热键独立开关关闭，跳过注册: {}", shortcut);
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;
        app_handle
            .global_shortcut()
            .register(shortcut)
            .map_err(|e| format!("注册播放/暂停热键失败: {}", e))?;
    }

    log::info!("播放/暂停热键已注册: {}", shortcut);
    Ok(())
}

pub fn update_music_playpause(
    app_handle: &tauri::AppHandle,
    new_shortcut: &str,
) -> Result<(), String> {
    let old_shortcut = get_music_playpause_shortcut();

    if old_shortcut == new_shortcut {
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;

        if !old_shortcut.is_empty() {
            let _ = app_handle
                .global_shortcut()
                .unregister(old_shortcut.as_str());
        }

        if !new_shortcut.is_empty() {
            if let Err(e) = app_handle.global_shortcut().register(new_shortcut) {
                if !old_shortcut.is_empty() {
                    let _ = app_handle.global_shortcut().register(old_shortcut.as_str());
                }
                return Err(hotkey_register_error("注册播放/暂停热键", new_shortcut, e));
            }
        }
    }

    set_music_playpause_shortcut(new_shortcut);
    log::info!("播放/暂停热键已更新: {} -> {}", old_shortcut, new_shortcut);
    Ok(())
}

pub fn get_music_playpause_shortcut() -> String {
    MUSIC_PLAYPAUSE_SHORTCUT
        .lock()
        .unwrap()
        .clone()
        .unwrap_or_default()
}

pub fn get_music_playpause_shortcut_id() -> u32 {
    MUSIC_PLAYPAUSE_SHORTCUT_ID.load(Ordering::SeqCst)
}

fn set_music_playpause_shortcut(shortcut: &str) {
    *MUSIC_PLAYPAUSE_SHORTCUT.lock().unwrap() = Some(shortcut.to_string());
    // 解析失败/清空时必须把 id 归零：残留旧 id 会让快捷键事件误派发到已换绑/解绑的功能
    let id = parse_shortcut(shortcut).map(|h| h.id()).unwrap_or(0);
    MUSIC_PLAYPAUSE_SHORTCUT_ID.store(id, Ordering::SeqCst);
}

// ==================== 桌面歌词解锁按钮显示/隐藏热键 ====================

pub fn init_lyrics_btn_toggle(app_handle: &tauri::AppHandle, shortcut: &str) -> Result<(), String> {
    set_lyrics_btn_toggle_shortcut(shortcut);

    // 留空（未设置）或独立开关关闭时跳过注册，避免注册空串失败或无效注册
    if shortcut.is_empty() || !is_lyric_btn_enabled() {
        log::info!("解锁按钮热键跳过注册: {}", shortcut);
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;
        app_handle
            .global_shortcut()
            .register(shortcut)
            .map_err(|e| format!("注册解锁按钮热键失败: {}", e))?;
    }

    log::info!("解锁按钮热键已注册: {}", shortcut);
    Ok(())
}

pub fn update_lyrics_btn_toggle(
    app_handle: &tauri::AppHandle,
    new_shortcut: &str,
) -> Result<(), String> {
    let old_shortcut = get_lyrics_btn_toggle_shortcut();

    if old_shortcut == new_shortcut {
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;

        if !old_shortcut.is_empty() {
            let _ = app_handle
                .global_shortcut()
                .unregister(old_shortcut.as_str());
        }

        if !new_shortcut.is_empty() {
            if let Err(e) = app_handle.global_shortcut().register(new_shortcut) {
                if !old_shortcut.is_empty() {
                    let _ = app_handle.global_shortcut().register(old_shortcut.as_str());
                }
                return Err(hotkey_register_error("注册解锁按钮热键", new_shortcut, e));
            }
        }
    }

    set_lyrics_btn_toggle_shortcut(new_shortcut);
    log::info!("解锁按钮热键已更新: {} -> {}", old_shortcut, new_shortcut);
    Ok(())
}

pub fn get_lyrics_btn_toggle_shortcut() -> String {
    LYRIC_BTN_TOGGLE_SHORTCUT
        .lock()
        .unwrap()
        .clone()
        .unwrap_or_default()
}

pub fn get_lyrics_btn_toggle_shortcut_id() -> u32 {
    LYRIC_BTN_TOGGLE_SHORTCUT_ID.load(Ordering::SeqCst)
}

fn set_lyrics_btn_toggle_shortcut(shortcut: &str) {
    *LYRIC_BTN_TOGGLE_SHORTCUT.lock().unwrap() = Some(shortcut.to_string());
    // 解析失败/清空时必须把 id 归零：残留旧 id 会让快捷键事件误派发到已换绑/解绑的功能
    let id = parse_shortcut(shortcut).map(|h| h.id()).unwrap_or(0);
    LYRIC_BTN_TOGGLE_SHORTCUT_ID.store(id, Ordering::SeqCst);
}

/// 触发音乐热键动作，向主窗口发送对应控制事件
pub fn trigger_music_action(app_handle: &tauri::AppHandle, action: &str) {
    emit_music_action(app_handle, action);
}

// ==================== 快捷键截图热键 ====================

pub fn init_screenshot(app_handle: &tauri::AppHandle, shortcut: &str) -> Result<(), String> {
    set_screenshot_shortcut(shortcut);

    // 默认不绑定；独立开关关闭时也不注册（即使总开关开启）
    if shortcut.is_empty() || !is_screenshot_enabled() {
        log::info!("截图热键未绑定或独立开关关闭，跳过注册: {}", shortcut);
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;
        app_handle
            .global_shortcut()
            .register(shortcut)
            .map_err(|e| format!("注册截图热键失败: {}", e))?;
    }

    log::info!("截图热键已注册: {}", shortcut);
    Ok(())
}

pub fn update_screenshot(app_handle: &tauri::AppHandle, new_shortcut: &str) -> Result<(), String> {
    let old_shortcut = get_screenshot_shortcut();

    // 新旧热键相同，无需更新
    if old_shortcut == new_shortcut {
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;

        if !old_shortcut.is_empty() {
            let _ = app_handle
                .global_shortcut()
                .unregister(old_shortcut.as_str());
        }

        if !new_shortcut.is_empty() {
            if let Err(e) = app_handle.global_shortcut().register(new_shortcut) {
                // 注册失败：回滚旧热键，保证状态一致，避免热键静默失效
                if !old_shortcut.is_empty() {
                    let _ = app_handle.global_shortcut().register(old_shortcut.as_str());
                }
                return Err(hotkey_register_error("注册截图热键", new_shortcut, e));
            }
        }
    }

    set_screenshot_shortcut(new_shortcut);
    log::info!("截图热键已更新: {} -> {}", old_shortcut, new_shortcut);
    Ok(())
}

pub fn get_screenshot_shortcut() -> String {
    SCREENSHOT_SHORTCUT
        .lock()
        .unwrap()
        .clone()
        .unwrap_or_default()
}

pub fn get_screenshot_shortcut_id() -> u32 {
    SCREENSHOT_SHORTCUT_ID.load(Ordering::SeqCst)
}

fn set_screenshot_shortcut(shortcut: &str) {
    *SCREENSHOT_SHORTCUT.lock().unwrap() = Some(shortcut.to_string());
    // 解析失败/清空时必须把 id 归零：残留旧 id 会让快捷键事件误派发到已换绑/解绑的功能
    let id = parse_shortcut(shortcut).map(|h| h.id()).unwrap_or(0);
    SCREENSHOT_SHORTCUT_ID.store(id, Ordering::SeqCst);
}

// ==================== 长截图热键 ====================
// 与快捷键截图分开绑定：按下即对"当前前台窗口"跑一次滚动拼接，不需要先切回本程序。

pub fn init_long_shot(app_handle: &tauri::AppHandle, shortcut: &str) -> Result<(), String> {
    set_long_shot_shortcut(shortcut);

    if shortcut.is_empty() || !is_long_shot_enabled() {
        log::info!("长截图热键未绑定或独立开关关闭，跳过注册: {}", shortcut);
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;
        app_handle
            .global_shortcut()
            .register(shortcut)
            .map_err(|e| format!("注册长截图热键失败: {}", e))?;
    }

    log::info!("长截图热键已注册: {}", shortcut);
    Ok(())
}

pub fn update_long_shot(app_handle: &tauri::AppHandle, new_shortcut: &str) -> Result<(), String> {
    let old_shortcut = get_long_shot_shortcut();

    if old_shortcut == new_shortcut {
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;

        if !old_shortcut.is_empty() {
            let _ = app_handle
                .global_shortcut()
                .unregister(old_shortcut.as_str());
        }

        if !new_shortcut.is_empty() {
            if let Err(e) = app_handle.global_shortcut().register(new_shortcut) {
                // 注册失败：回滚旧热键，避免"看着改了、实际两个都没生效"
                if !old_shortcut.is_empty() {
                    let _ = app_handle.global_shortcut().register(old_shortcut.as_str());
                }
                return Err(hotkey_register_error("注册长截图热键", new_shortcut, e));
            }
        }
    }

    set_long_shot_shortcut(new_shortcut);
    log::info!("长截图热键已更新: {} -> {}", old_shortcut, new_shortcut);
    Ok(())
}

pub fn get_long_shot_shortcut() -> String {
    LONG_SHOT_SHORTCUT
        .lock()
        .unwrap()
        .clone()
        .unwrap_or_default()
}

pub fn get_long_shot_shortcut_id() -> u32 {
    LONG_SHOT_SHORTCUT_ID.load(Ordering::SeqCst)
}

fn set_long_shot_shortcut(shortcut: &str) {
    *LONG_SHOT_SHORTCUT.lock().unwrap() = Some(shortcut.to_string());
    // 解析失败/清空时必须把 id 归零：残留旧 id 会让快捷键事件误派发到已换绑/解绑的功能
    let id = parse_shortcut(shortcut).map(|h| h.id()).unwrap_or(0);
    LONG_SHOT_SHORTCUT_ID.store(id, Ordering::SeqCst);
}

pub fn cleanup(app_handle: &tauri::AppHandle) {
    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;

        let overlay = get_overlay_shortcut();
        if !overlay.is_empty() {
            let _ = app_handle.global_shortcut().unregister(overlay.as_str());
        }

        let crosshair = get_crosshair_shortcut();
        if !crosshair.is_empty() {
            let _ = app_handle.global_shortcut().unregister(crosshair.as_str());
        }

        let filter = get_filter_shortcut();
        if !filter.is_empty() {
            let _ = app_handle.global_shortcut().unregister(filter.as_str());
        }

        let autoclicker = get_autoclicker_shortcut();
        if !autoclicker.is_empty() && !is_mouse_key(&autoclicker) {
            let _ = app_handle
                .global_shortcut()
                .unregister(autoclicker.as_str());
        }

        let music_prev = get_music_prev_shortcut();
        if !music_prev.is_empty() {
            let _ = app_handle.global_shortcut().unregister(music_prev.as_str());
        }

        let music_next = get_music_next_shortcut();
        if !music_next.is_empty() {
            let _ = app_handle.global_shortcut().unregister(music_next.as_str());
        }

        let music_playpause = get_music_playpause_shortcut();
        if !music_playpause.is_empty() {
            let _ = app_handle
                .global_shortcut()
                .unregister(music_playpause.as_str());
        }

        let lyric_btn_toggle = get_lyrics_btn_toggle_shortcut();
        if !lyric_btn_toggle.is_empty() {
            let _ = app_handle
                .global_shortcut()
                .unregister(lyric_btn_toggle.as_str());
        }

        let screenshot = get_screenshot_shortcut();
        if !screenshot.is_empty() {
            let _ = app_handle.global_shortcut().unregister(screenshot.as_str());
        }

        let long_shot = get_long_shot_shortcut();
        if !long_shot.is_empty() {
            let _ = app_handle.global_shortcut().unregister(long_shot.as_str());
        }
    }
}

#[tauri::command]
pub fn get_overlay_hotkey() -> String {
    get_overlay_shortcut()
}

#[tauri::command]
pub fn set_overlay_hotkey(app_handle: tauri::AppHandle, shortcut: String) -> Result<(), String> {
    update_overlay(&app_handle, &shortcut)?;
    save_settings_value(
        &app_handle,
        "overlay-hotkey",
        serde_json::Value::String(shortcut),
    );
    Ok(())
}

#[tauri::command]
pub fn get_crosshair_hotkey() -> String {
    get_crosshair_shortcut()
}

#[tauri::command]
pub fn set_crosshair_hotkey(app_handle: tauri::AppHandle, shortcut: String) -> Result<(), String> {
    update_crosshair(&app_handle, &shortcut)?;
    save_settings_value(
        &app_handle,
        "crosshair-hotkey",
        serde_json::Value::String(shortcut),
    );
    Ok(())
}

#[tauri::command]
pub fn get_filter_hotkey() -> String {
    get_filter_shortcut()
}

#[tauri::command]
pub fn set_filter_hotkey(app_handle: tauri::AppHandle, shortcut: String) -> Result<(), String> {
    update_filter(&app_handle, &shortcut)?;
    save_settings_value(
        &app_handle,
        "filter-hotkey",
        serde_json::Value::String(shortcut),
    );
    Ok(())
}

#[tauri::command]
pub fn get_autoclicker_hotkey() -> String {
    get_autoclicker_shortcut()
}

#[tauri::command]
pub fn set_autoclicker_hotkey(
    app_handle: tauri::AppHandle,
    shortcut: String,
) -> Result<(), String> {
    update_autoclicker(&app_handle, &shortcut)?;
    save_settings_value(
        &app_handle,
        "autoclicker-hotkey",
        serde_json::Value::String(shortcut),
    );
    Ok(())
}

#[tauri::command]
pub fn get_music_prev_hotkey() -> String {
    get_music_prev_shortcut()
}

#[tauri::command]
pub fn set_music_prev_hotkey(app_handle: tauri::AppHandle, shortcut: String) -> Result<(), String> {
    update_music_prev(&app_handle, &shortcut)?;
    save_settings_value(
        &app_handle,
        "music-prev-hotkey",
        serde_json::Value::String(shortcut),
    );
    Ok(())
}

#[tauri::command]
pub fn get_music_next_hotkey() -> String {
    get_music_next_shortcut()
}

#[tauri::command]
pub fn set_music_next_hotkey(app_handle: tauri::AppHandle, shortcut: String) -> Result<(), String> {
    update_music_next(&app_handle, &shortcut)?;
    save_settings_value(
        &app_handle,
        "music-next-hotkey",
        serde_json::Value::String(shortcut),
    );
    Ok(())
}

#[tauri::command]
pub fn get_music_playpause_hotkey() -> String {
    get_music_playpause_shortcut()
}

#[tauri::command]
pub fn set_music_playpause_hotkey(
    app_handle: tauri::AppHandle,
    shortcut: String,
) -> Result<(), String> {
    update_music_playpause(&app_handle, &shortcut)?;
    save_settings_value(
        &app_handle,
        "music-playpause-hotkey",
        serde_json::Value::String(shortcut),
    );
    Ok(())
}

#[tauri::command]
pub fn get_lyrics_btn_hotkey() -> String {
    get_lyrics_btn_toggle_shortcut()
}

#[tauri::command]
pub fn set_lyrics_btn_hotkey(app_handle: tauri::AppHandle, shortcut: String) -> Result<(), String> {
    update_lyrics_btn_toggle(&app_handle, &shortcut)?;
    save_settings_value(
        &app_handle,
        "lyrics-btn-hotkey",
        serde_json::Value::String(shortcut),
    );
    Ok(())
}

#[tauri::command]
pub fn get_screenshot_hotkey() -> String {
    get_screenshot_shortcut()
}

#[tauri::command]
pub fn set_screenshot_hotkey(app_handle: tauri::AppHandle, shortcut: String) -> Result<(), String> {
    update_screenshot(&app_handle, &shortcut)?;
    save_settings_value(
        &app_handle,
        "screenshot-hotkey",
        serde_json::Value::String(shortcut),
    );
    Ok(())
}

#[tauri::command]
pub fn set_hotkeys_enabled_cmd(app_handle: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    set_hotkeys_enabled(enabled);
    // 同步注册/注销全局热键，释放或重新拦截按键
    apply_hotkeys_enabled(&app_handle, enabled);
    save_settings_value(
        &app_handle,
        "hotkeys-enabled",
        serde_json::Value::Bool(enabled),
    );
    log::info!("全部热键总开关: {}", if enabled { "开启" } else { "关闭" });
    Ok(())
}

#[tauri::command]
pub fn get_hotkeys_enabled_cmd() -> bool {
    is_hotkeys_enabled()
}

// ==================== 单个热键独立开关命令 ====================
// 每个热键一组 get/set：get 返回当前独立开关，set 写入设置并在总开关开启时按新状态注册/注销该热键。

#[tauri::command]
pub fn set_overlay_hotkey_enabled(
    app_handle: tauri::AppHandle,
    enabled: bool,
) -> Result<(), String> {
    set_overlay_enabled(enabled);
    if is_hotkeys_enabled() {
        apply_single_hotkey(&app_handle, &get_overlay_shortcut(), enabled);
    }
    save_settings_value(
        &app_handle,
        "overlay-hotkey-enabled",
        serde_json::Value::Bool(enabled),
    );
    log::info!("悬浮框热键开关: {}", if enabled { "开启" } else { "关闭" });
    Ok(())
}

#[tauri::command]
pub fn get_overlay_hotkey_enabled() -> bool {
    is_overlay_enabled()
}

#[tauri::command]
pub fn set_crosshair_hotkey_enabled(
    app_handle: tauri::AppHandle,
    enabled: bool,
) -> Result<(), String> {
    set_crosshair_enabled(enabled);
    if is_hotkeys_enabled() {
        if crate::crosshair_hold::is_hold_enabled() {
            // 按住模式：由其自身门控统一处理监听启停
            crate::crosshair_hold::apply(&app_handle);
        } else {
            apply_single_hotkey(&app_handle, &get_crosshair_shortcut(), enabled);
        }
    }
    save_settings_value(
        &app_handle,
        "crosshair-hotkey-enabled",
        serde_json::Value::Bool(enabled),
    );
    log::info!("准心热键开关: {}", if enabled { "开启" } else { "关闭" });
    Ok(())
}

#[tauri::command]
pub fn get_crosshair_hotkey_enabled() -> bool {
    is_crosshair_enabled()
}

#[tauri::command]
pub fn set_filter_hotkey_enabled(
    app_handle: tauri::AppHandle,
    enabled: bool,
) -> Result<(), String> {
    set_filter_enabled(enabled);
    if is_hotkeys_enabled() {
        apply_single_hotkey(&app_handle, &get_filter_shortcut(), enabled);
    }
    save_settings_value(
        &app_handle,
        "filter-hotkey-enabled",
        serde_json::Value::Bool(enabled),
    );
    log::info!("滤镜热键开关: {}", if enabled { "开启" } else { "关闭" });
    Ok(())
}

#[tauri::command]
pub fn get_filter_hotkey_enabled() -> bool {
    is_filter_enabled()
}

#[tauri::command]
pub fn set_autoclicker_hotkey_enabled(
    app_handle: tauri::AppHandle,
    enabled: bool,
) -> Result<(), String> {
    set_autoclicker_enabled(enabled);
    if is_hotkeys_enabled() {
        apply_single_hotkey(&app_handle, &get_autoclicker_shortcut(), enabled);
    }
    save_settings_value(
        &app_handle,
        "autoclicker-hotkey-enabled",
        serde_json::Value::Bool(enabled),
    );
    log::info!("连点器热键开关: {}", if enabled { "开启" } else { "关闭" });
    Ok(())
}

#[tauri::command]
pub fn get_autoclicker_hotkey_enabled() -> bool {
    is_autoclicker_enabled()
}

#[tauri::command]
pub fn set_music_prev_hotkey_enabled(
    app_handle: tauri::AppHandle,
    enabled: bool,
) -> Result<(), String> {
    set_music_prev_enabled(enabled);
    if is_hotkeys_enabled() {
        apply_single_hotkey(&app_handle, &get_music_prev_shortcut(), enabled);
    }
    save_settings_value(
        &app_handle,
        "music-prev-hotkey-enabled",
        serde_json::Value::Bool(enabled),
    );
    log::info!("上一曲热键开关: {}", if enabled { "开启" } else { "关闭" });
    Ok(())
}

#[tauri::command]
pub fn get_music_prev_hotkey_enabled() -> bool {
    is_music_prev_enabled()
}

#[tauri::command]
pub fn set_music_next_hotkey_enabled(
    app_handle: tauri::AppHandle,
    enabled: bool,
) -> Result<(), String> {
    set_music_next_enabled(enabled);
    if is_hotkeys_enabled() {
        apply_single_hotkey(&app_handle, &get_music_next_shortcut(), enabled);
    }
    save_settings_value(
        &app_handle,
        "music-next-hotkey-enabled",
        serde_json::Value::Bool(enabled),
    );
    log::info!("下一曲热键开关: {}", if enabled { "开启" } else { "关闭" });
    Ok(())
}

#[tauri::command]
pub fn get_music_next_hotkey_enabled() -> bool {
    is_music_next_enabled()
}

#[tauri::command]
pub fn set_music_playpause_hotkey_enabled(
    app_handle: tauri::AppHandle,
    enabled: bool,
) -> Result<(), String> {
    set_music_playpause_enabled(enabled);
    if is_hotkeys_enabled() {
        apply_single_hotkey(&app_handle, &get_music_playpause_shortcut(), enabled);
    }
    save_settings_value(
        &app_handle,
        "music-playpause-hotkey-enabled",
        serde_json::Value::Bool(enabled),
    );
    log::info!(
        "播放/暂停热键开关: {}",
        if enabled { "开启" } else { "关闭" }
    );
    Ok(())
}

#[tauri::command]
pub fn get_music_playpause_hotkey_enabled() -> bool {
    is_music_playpause_enabled()
}

#[tauri::command]
pub fn set_screenshot_hotkey_enabled(
    app_handle: tauri::AppHandle,
    enabled: bool,
) -> Result<(), String> {
    set_screenshot_enabled(enabled);
    if is_hotkeys_enabled() {
        apply_single_hotkey(&app_handle, &get_screenshot_shortcut(), enabled);
    }
    save_settings_value(
        &app_handle,
        "screenshot-hotkey-enabled",
        serde_json::Value::Bool(enabled),
    );
    log::info!("截图热键开关: {}", if enabled { "开启" } else { "关闭" });
    Ok(())
}

#[tauri::command]
pub fn get_long_shot_hotkey() -> String {
    get_long_shot_shortcut()
}

#[tauri::command]
pub fn set_long_shot_hotkey(app_handle: tauri::AppHandle, shortcut: String) -> Result<(), String> {
    update_long_shot(&app_handle, &shortcut)?;
    save_settings_value(
        &app_handle,
        "long-shot-hotkey",
        serde_json::Value::String(shortcut),
    );
    Ok(())
}

#[tauri::command]
pub fn set_long_shot_hotkey_enabled(
    app_handle: tauri::AppHandle,
    enabled: bool,
) -> Result<(), String> {
    set_long_shot_enabled(enabled);
    if is_hotkeys_enabled() {
        apply_single_hotkey(&app_handle, &get_long_shot_shortcut(), enabled);
    }
    save_settings_value(
        &app_handle,
        "long-shot-hotkey-enabled",
        serde_json::Value::Bool(enabled),
    );
    log::info!("长截图热键开关: {}", if enabled { "开启" } else { "关闭" });
    Ok(())
}

#[tauri::command]
pub fn get_long_shot_hotkey_enabled() -> bool {
    is_long_shot_enabled()
}

#[tauri::command]
pub fn get_screenshot_hotkey_enabled() -> bool {
    is_screenshot_enabled()
}

// ==================== 配置持久化 ====================

/// 串行化 settings.json 写入，避免多个热键并发保存时互相覆盖
static SETTINGS_WRITE_LOCK: Mutex<()> = Mutex::new(());

/// 将指定 key 写入 settings.json（保留文件中的其他 key，兼容前端 LazyStore）
pub(crate) fn save_settings_value(app: &tauri::AppHandle, key: &str, value: serde_json::Value) {
    #[cfg(target_os = "windows")]
    {
        use tauri::Manager;
        let _guard = SETTINGS_WRITE_LOCK.lock().unwrap();
        let Ok(dir) = app.path().app_data_dir() else {
            return;
        };
        let path = dir.join("settings.json");
        let mut json: serde_json::Value = std::fs::read_to_string(&path)
            .ok()
            .and_then(|c| serde_json::from_str(&c).ok())
            .unwrap_or_else(|| serde_json::json!({}));
        if let Some(obj) = json.as_object_mut() {
            obj.insert(key.to_string(), value);
        }
        if let Ok(content) = serde_json::to_string_pretty(&json) {
            let _ = std::fs::write(&path, content);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, key, value);
    }
}

/// 从 settings.json（前端 LazyStore 写入）读取指定 key 的值
pub(crate) fn read_settings_value(app: &tauri::AppHandle, key: &str) -> Option<serde_json::Value> {
    #[cfg(target_os = "windows")]
    {
        use tauri::Manager;
        let dir = app.path().app_data_dir().ok()?;
        let path = dir.join("settings.json");
        let content = std::fs::read_to_string(path).ok()?;
        let json: serde_json::Value = serde_json::from_str(&content).ok()?;
        json.get(key).cloned()
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, key);
        None
    }
}

/// 读取保存的快捷键，未保存或值无效时使用默认值
fn saved_hotkey_from_value(
    value: Option<&serde_json::Value>,
    default: &str,
) -> String {
    match value {
        // 键存在就原样返回，空串也一样：空串是「用户主动解绑（设为未设置）」，
        // 不是「从没保存过」。旧实现把空串当未保存而回退默认值，
        // 于是每次重启「未设置」都会变回默认快捷键（用户反馈的快捷键无法设置为未设置）。
        // Win 系别名在配置入口归一化（Win/Meta/LWin/RWin → Super），
        // 后续注册/注销/派发解析的是同一字符串，保证一致
        Some(serde_json::Value::String(s)) => normalize_shortcut(&s),
        _ => normalize_shortcut(default),
    }
}

/// 从启动内存快照读取快捷键，避免 setup 阶段重复读盘。
pub fn load_saved_hotkey_from(
    settings: &serde_json::Value,
    key: &str,
    default: &str,
) -> String {
    saved_hotkey_from_value(settings.get(key), default)
}

pub fn load_saved_hotkey(app: &tauri::AppHandle, key: &str, default: &str) -> String {
    saved_hotkey_from_value(read_settings_value(app, key).as_ref(), default)
}

/// 读取热键总开关，未保存时默认开启
fn saved_bool_from_value(value: Option<&serde_json::Value>, default: bool) -> bool {
    match value {
        Some(serde_json::Value::Bool(b)) => *b,
        _ => default,
    }
}

pub fn load_saved_hotkeys_enabled_from(settings: &serde_json::Value) -> bool {
    saved_bool_from_value(settings.get("hotkeys-enabled"), true)
}

pub fn load_saved_hotkeys_enabled(app: &tauri::AppHandle) -> bool {
    saved_bool_from_value(read_settings_value(app, "hotkeys-enabled").as_ref(), true)
}

/// 读取单个热键的独立开关，未保存时使用指定的默认值
pub fn load_saved_hotkey_enabled(app: &tauri::AppHandle, key: &str, default: bool) -> bool {
    saved_bool_from_value(read_settings_value(app, key).as_ref(), default)
}

pub fn load_saved_hotkey_enabled_from(
    settings: &serde_json::Value,
    key: &str,
    default: bool,
) -> bool {
    saved_bool_from_value(settings.get(key), default)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 用到进程内全局状态（总开关 / 独立开关 / 快捷键存储）的用例统一拿锁并恢复原样
    static STATE_LOCK: Mutex<()> = Mutex::new(());

    fn lock_state() -> std::sync::MutexGuard<'static, ()> {
        STATE_LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }

    #[test]
    fn startup_snapshot_reads_hotkeys_without_touching_disk() {
        let settings = serde_json::json!({
            "overlay-hotkey": "Shift+F10",
            "lyrics-btn-hotkey": "",
            "hotkeys-enabled": false,
            "autoclicker-hotkey-enabled": true
        });
        assert_eq!(
            load_saved_hotkey_from(&settings, "overlay-hotkey", "F8"),
            "Shift+F10"
        );
        assert_eq!(
            load_saved_hotkey_from(&settings, "lyrics-btn-hotkey", "F8"),
            ""
        );
        assert_eq!(
            load_saved_hotkey_from(&settings, "missing-hotkey", "Alt+Space"),
            "Alt+Space"
        );
        assert!(!load_saved_hotkeys_enabled_from(&settings));
        assert!(load_saved_hotkey_enabled_from(
            &settings,
            "autoclicker-hotkey-enabled",
            false
        ));
        assert!(load_saved_hotkey_enabled_from(&settings, "missing", true));
    }

    /// 作用域结束（含 panic 展开）时执行一次恢复闭包
    struct Restore<F: FnOnce()>(Option<F>);
    impl<F: FnOnce()> Drop for Restore<F> {
        fn drop(&mut self) {
            if let Some(f) = self.0.take() {
                f();
            }
        }
    }

    /// 前端 hotkey-recorder.tsx（buildComboFromEvent / keyToHotkeyFormat）能产出的
    /// token 组合必须都能被后端 Shortcut::from_str 解析，否则用户录了也绑不上
    #[test]
    fn frontend_combo_tokens_parse_as_shortcuts() {
        use std::str::FromStr;
        for combo in [
            "Ctrl+Shift+P",
            "Command+P",
            "Ctrl+Command+P",
            "Ctrl+P",
            "Shift+F5",
            "Ctrl+1",
            "Ctrl+Up",
            "Ctrl+Space",
            "Ctrl+Escape",
            "Ctrl+Enter",
            "Ctrl+PageUp",
            "Ctrl+PrintScreen",
            "Ctrl+NumLock",
            "Ctrl+Pause",
            "Ctrl+ScrollLock",
            "Ctrl+CapsLock",
            "Ctrl+Backspace",
            "Ctrl+Insert",
            "Ctrl+Home",
            "Ctrl+Minus",
            "Ctrl+Equal",
            "Ctrl+[",
            "Ctrl+]",
            "Ctrl+Backslash",
            "Ctrl+Semicolon",
            "Ctrl+Quote",
            "Ctrl+Comma",
            "Ctrl+Period",
            "Ctrl+Slash",
            "Ctrl+Backquote",
        ] {
            assert!(
                tauri_plugin_global_shortcut::Shortcut::from_str(combo).is_ok(),
                "前端可录制的组合键必须能被后端解析: {combo}"
            );
        }
    }

    /// 鼠标键（Mouse 前缀）走低级钩子，不适用键盘格式规则
    #[test]
    fn is_mouse_key_detects_only_mouse_prefix() {
        assert!(is_mouse_key("Mouse1"));
        assert!(is_mouse_key("MouseX1"));
        assert!(!is_mouse_key("mouse1"), "前缀匹配区分大小写");
        assert!(!is_mouse_key("Ctrl+M"));
        assert!(!is_mouse_key(""));
    }

    /// 键盘热键没带修饰键是完全合法的（应用默认连点器热键就是裸键 F8），
    /// 注册失败时必须透传真实原因，不能被误挡成"缺少修饰键"
    #[test]
    fn register_error_passes_through_bare_key_failures() {
        let msg = hotkey_register_error("注册悬浮框热键", "F5", "注册失败");
        assert!(msg.contains("注册悬浮框热键"), "错误应带上功能名: {msg}");
        assert!(
            !msg.contains("修饰键"),
            "裸键合法，不许误报缺少修饰键: {msg}"
        );
        assert!(msg.contains("注册失败"), "应透传真实错误原因: {msg}");
    }

    /// 快捷键串解析不了：提示格式无效并引导重新录制
    #[test]
    fn register_error_explains_invalid_format() {
        let msg = hotkey_register_error("注册悬浮框热键", "NotAKey", "注册失败");
        assert!(msg.contains("格式无效"), "应说明格式无效: {msg}");
        assert!(msg.contains("重新录制"), "应引导用户重新录制: {msg}");
    }

    /// 与系统里其它程序的全局热键冲突：统一翻译成「已被占用」，大小写不敏感
    #[test]
    fn register_error_maps_conflicts_to_occupied_message() {
        for err in [
            "shortcut already registered by another app",
            "Hotkey ALREADY REGISTERED",
            "The hotkey is in use by explorer.exe",
        ] {
            let msg = hotkey_register_error("注册截图热键", "Ctrl+Shift+P", err);
            assert!(
                msg.contains("已被其他程序占用"),
                "冲突类错误应翻译为占用提示: {msg}"
            );
        }
    }

    /// 其它错误原样透传（带上功能名前缀），不吞掉底层信息
    #[test]
    fn register_error_passthrough_other_messages() {
        assert_eq!(
            hotkey_register_error("注册悬浮框热键", "Ctrl+Shift+P", "boom"),
            "注册悬浮框热键失败：boom"
        );
    }

    /// 鼠标键不做键盘格式校验：错误只走冲突翻译或原样透传
    #[test]
    fn register_error_skips_format_check_for_mouse_keys() {
        let occupied =
            hotkey_register_error("注册连点器热键", "Mouse5", "shortcut already registered");
        assert!(occupied.contains("已被其他程序占用"), "{occupied}");

        let raw = hotkey_register_error("注册连点器热键", "Mouse5", "boom");
        assert_eq!(raw, "注册连点器热键失败：boom");
        assert!(
            !raw.contains("格式无效"),
            "鼠标键不应触发键盘格式校验: {raw}"
        );
    }

    /// 总开关置位后读取结果一致（默认开启）
    #[test]
    fn master_switch_toggles_and_reads_back() {
        let _g = lock_state();
        let saved = is_hotkeys_enabled();
        let _restore = Restore(Some(move || set_hotkeys_enabled(saved)));

        set_hotkeys_enabled(false);
        assert!(!is_hotkeys_enabled(), "关闭后应读到关闭");
        set_hotkeys_enabled(true);
        assert!(is_hotkeys_enabled(), "开启后应读到开启");
    }

    /// 独立开关默认值约定：连点器默认关闭（需用户手动开启），其余默认开启
    #[test]
    fn per_hotkey_switch_defaults_match_documented_contract() {
        let _g = lock_state();
        assert!(is_overlay_enabled());
        assert!(is_crosshair_enabled());
        assert!(is_filter_enabled());
        assert!(!is_autoclicker_enabled(), "连点器热键默认关闭");
        assert!(is_music_prev_enabled());
        assert!(is_music_next_enabled());
        assert!(is_music_playpause_enabled());
        assert!(is_lyric_btn_enabled());
        assert!(is_screenshot_enabled());
        assert!(is_long_shot_enabled());
    }

    /// 独立开关置位后读取结果一致
    #[test]
    fn per_hotkey_switches_toggle_and_read_back() {
        let _g = lock_state();
        let saved = (
            is_overlay_enabled(),
            is_autoclicker_enabled(),
            is_music_playpause_enabled(),
        );
        let _restore = Restore(Some(move || {
            set_overlay_enabled(saved.0);
            set_autoclicker_enabled(saved.1);
            set_music_playpause_enabled(saved.2);
        }));

        set_overlay_enabled(false);
        assert!(!is_overlay_enabled());
        set_autoclicker_enabled(true);
        assert!(is_autoclicker_enabled());
        set_music_playpause_enabled(false);
        assert!(!is_music_playpause_enabled());
    }

    /// 快捷键存储：保存后读回原串，id 同步为解析结果；换绑后 id 跟随更新
    #[test]
    fn shortcut_storage_round_trip_updates_id_from_parseable_shortcut() {
        use std::str::FromStr;
        let _g = lock_state();
        let saved_str = get_overlay_shortcut();
        let saved_id = get_overlay_shortcut_id();
        let _restore = Restore(Some(move || {
            set_overlay_shortcut(&saved_str);
            OVERLAY_SHORTCUT_ID.store(saved_id, Ordering::SeqCst);
        }));

        set_overlay_shortcut("Ctrl+Shift+O");
        assert_eq!(get_overlay_shortcut(), "Ctrl+Shift+O");
        assert_eq!(
            get_overlay_shortcut_id(),
            tauri_plugin_global_shortcut::Shortcut::from_str("Ctrl+Shift+O")
                .unwrap()
                .id(),
            "id 应与解析出的快捷键一致"
        );

        set_overlay_shortcut("Ctrl+Alt+O");
        assert_eq!(get_overlay_shortcut(), "Ctrl+Alt+O");
        assert_ne!(
            get_overlay_shortcut_id(),
            tauri_plugin_global_shortcut::Shortcut::from_str("Ctrl+Shift+O")
                .unwrap()
                .id(),
            "换绑后 id 应更新"
        );
    }

    /// 清空/无法解析的快捷键必须把 id 归零：残留旧 id 会让快捷键事件误派发到已解绑/换绑的功能
    #[test]
    fn clearing_or_unparseable_shortcut_resets_id_to_zero() {
        let _g = lock_state();
        let saved_str = get_overlay_shortcut();
        let saved_id = get_overlay_shortcut_id();
        let _restore = Restore(Some(move || {
            set_overlay_shortcut(&saved_str);
            OVERLAY_SHORTCUT_ID.store(saved_id, Ordering::SeqCst);
        }));

        set_overlay_shortcut("Ctrl+Shift+O");
        assert_ne!(get_overlay_shortcut_id(), 0, "预置：先存一个有效 id");

        set_overlay_shortcut("");
        assert_eq!(
            get_overlay_shortcut_id(),
            0,
            "清空后 id 必须归零，不能残留旧 id"
        );

        set_overlay_shortcut("NotAKey+Foo");
        assert_eq!(get_overlay_shortcut_id(), 0, "无法解析时 id 必须归零");
    }

    /// Win 系修饰键别名归一化为 Super；无别名输入原样保留
    #[test]
    fn normalize_shortcut_maps_win_aliases_to_super() {
        assert_eq!(normalize_shortcut("Win+F1"), "Super+F1");
        assert_eq!(normalize_shortcut("meta+Shift+X"), "Super+Shift+X");
        assert_eq!(normalize_shortcut("LWin+A"), "Super+A");
        assert_eq!(normalize_shortcut("RWin+A"), "Super+A");
        // 无别名的输入必须原样保留（大小写、空格、边角键名都不能被改动）
        assert_eq!(normalize_shortcut("Ctrl+Shift+O"), "Ctrl+Shift+O");
        assert_eq!(normalize_shortcut(""), "");
        // 归一化后确实可解析
        assert!(parse_shortcut("Win+F1").is_ok(), "Win 别名归一化后应可解析");
    }

    /// 注册错误判定：Win 别名/裸键都不能被误判成"格式无效"或"必须带修饰键"，
    /// 占用等真实错误必须如实上抛；真正非法的格式仍要判出来
    #[test]
    fn hotkey_register_error_accepts_win_aliases_and_bare_keys() {
        // Win 别名 + 被占用：应报"占用"而不是"格式无效"
        let msg = hotkey_register_error("注册连点器热键", "Win+F1", "already registered");
        assert!(!msg.contains("格式无效"), "Win 修饰键应合法: {}", msg);
        assert!(
            msg.contains("已被其他程序占用"),
            "占用错误应如实上抛: {}",
            msg
        );

        // Win 别名 + 其它错误：走透传，不误判格式
        let msg = hotkey_register_error("注册连点器热键", "Meta+F2", "boom");
        assert!(!msg.contains("格式无效"), "Meta 修饰键应合法: {}", msg);
        assert!(msg.contains("boom"), "其它错误应透传原始信息: {}", msg);

        // 裸键（应用默认连点器热键就是裸键 F8）+ 被占用：
        // 不许用"必须带修饰键"误挡，占用信息必须如实上报
        let msg = hotkey_register_error("注册连点器热键", "F8", "already registered");
        assert!(
            !msg.contains("必须包含"),
            "裸键合法（默认热键就是 F8）: {}",
            msg
        );
        assert!(
            msg.contains("已被其他程序占用"),
            "占用错误应如实上抛: {}",
            msg
        );

        // 真正的非法格式仍然要判出来
        let msg = hotkey_register_error("注册连点器热键", "NotAKey+Foo", "whatever");
        assert!(msg.contains("格式无效"), "真非法仍应报格式无效: {}", msg);

        // 鼠标键不走键盘校验，直接透传真实错误
        let msg = hotkey_register_error("注册连点器热键", "MouseLeft", "already registered");
        assert!(
            msg.contains("已被其他程序占用"),
            "鼠标键不应被键盘校验拦截: {}",
            msg
        );
    }
}
