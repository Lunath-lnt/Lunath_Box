//! 宏引擎：把「一串步骤按顺序执行」跑起来。
//!
//! 与连点器（autoclicker.rs）的分工：连点器是单一开关的持续连点；本模块是脚本式宏，
//! 点击、移动、按键、输入文本、等待、滚轮、循环、找色、识图点击按用户编排的顺序执行，
//! 支持块循环与整轮重复。
//!
//! 安全口径：只做模拟输入与读屏。不注入其他进程、不读写其他进程内存、不结束进程、
//! 不改系统设置；落盘只在 %LOCALAPPDATA%\LunathBox\macro。

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::Emitter;

/// 单步等待上限，避免填出天文数字把线程挂死
const MAX_DELAY_MS: u64 = 10 * 60 * 1000;
/// 识图/找色未填上限时的默认值
const DEFAULT_FIND_TIMEOUT_MS: u64 = 5_000;
/// 识图轮询间隔
const FIND_POLL_MS: u64 = 120;
/// 循环嵌套上限
const MAX_LOOP_DEPTH: usize = 8;
/// 整轮重复上限
const MAX_ROUNDS: u32 = 100_000;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn data_dir() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("LunathBox")
        .join("macro")
}

fn macros_path() -> PathBuf {
    data_dir().join("macros.json")
}

/// 一步。字段全部可选，用 kind 决定读哪几个，方便前端增量加字段而不破坏旧数据。
#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MacroStep {
    /// click | move | drag | key | text | delay | scroll | loopStart | loopEnd
    /// | findImage | waitImage | findColor | waitColor
    pub kind: String,
    pub x: i32,
    pub y: i32,
    /// left | right | middle
    pub button: String,
    /// 点击次数，2 为双击
    pub clicks: u32,
    /// 例如 Ctrl+Shift+A、F5、Enter
    pub key: String,
    pub text: String,
    pub ms: u64,
    /// 滚轮格数，正数向上
    pub delta: i32,
    /// loopStart 的循环次数，0 表示无限循环
    pub times: u32,
    /// findImage 的模板图绝对路径
    pub image: String,
    /// findImage 的匹配阈值 0~1
    pub threshold: f64,
    /// findColor 的目标色 #RRGGBB
    pub color: String,
    /// findColor 的容差 0~255
    pub tolerance: i32,
    /// 搜索区域 [x, y, w, h]，空或宽高非正数表示主屏全屏
    pub region: Vec<i32>,
    /// 找到后是否点击
    pub click_after: bool,
    pub offset_x: i32,
    pub offset_y: i32,
    /// drag 的终点坐标
    pub x2: i32,
    pub y2: i32,
    /// 识图/找色的等待上限，0 表示用默认值
    pub timeout_ms: u64,
    /// 这一步是否启用；禁用的步骤整段跳过（成对的循环步骤要一起禁）
    #[serde(default = "step_enabled_default")]
    pub enabled: bool,
    pub comment: String,
}

/// 旧数据里没有 enabled 字段时按启用处理，避免升级后整份宏被静默跳过
fn step_enabled_default() -> bool {
    true
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Macro {
    pub id: String,
    pub name: String,
    pub description: String,
    pub steps: Vec<MacroStep>,
    /// 整轮重复次数，0 与 1 都按 1 处理
    pub repeat: u32,
    /// 每步之间的固定间隔
    pub interval_ms: u64,
    pub updated_at: i64,
}

#[derive(Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MacroRunStatus {
    pub running: bool,
    pub macro_id: String,
    pub macro_name: String,
    pub step_index: usize,
    pub step_count: usize,
    pub round: u32,
    pub message: String,
    pub last_error: String,
}

static RUNNING: AtomicBool = AtomicBool::new(false);
static STOP: AtomicBool = AtomicBool::new(false);
static STATUS: Mutex<Option<MacroRunStatus>> = Mutex::new(None);

fn set_status(s: MacroRunStatus) {
    let mut guard = STATUS.lock().unwrap_or_else(|e| e.into_inner());
    *guard = Some(s);
}

pub fn get_status() -> MacroRunStatus {
    let guard = STATUS.lock().unwrap_or_else(|e| e.into_inner());
    guard.clone().unwrap_or_default()
}

pub fn cleanup() {
    STOP.store(true, Ordering::SeqCst);
    RUNNING.store(false, Ordering::SeqCst);
}

// ====================== 存取 ======================

pub fn load_macros() -> Vec<Macro> {
    match std::fs::read_to_string(macros_path()) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

fn save_macros(list: &[Macro]) -> Result<(), String> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建宏目录失败: {e}"))?;
    let text = serde_json::to_string_pretty(list).map_err(|e| format!("序列化宏失败: {e}"))?;
    let tmp = dir.join("macros.json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写入宏失败: {e}"))?;
    std::fs::rename(&tmp, macros_path()).map_err(|e| format!("保存宏失败: {e}"))?;
    Ok(())
}

// ====================== 输入注入 ======================

/// 把 "F5" / "Enter" / "A" / "," 之类映射成虚拟键码
#[cfg(windows)]
fn vk_from_name(name: &str) -> Option<u16> {
    let n = name.trim();
    if n.is_empty() {
        return None;
    }
    let upper = n.to_ascii_uppercase();
    // 单字符：字母与数字直接用 ASCII 码当虚拟键码
    if upper.len() == 1 {
        let c = upper.as_bytes()[0];
        if c.is_ascii_alphanumeric() {
            return Some(c as u16);
        }
    }
    // F1~F24
    if let Some(rest) = upper.strip_prefix('F') {
        if let Ok(num) = rest.parse::<u16>() {
            if (1..=24).contains(&num) {
                return Some(0x70 + num - 1);
            }
        }
    }
    let vk = match upper.as_str() {
        "BACKSPACE" | "BACK" => 0x08,
        "TAB" => 0x09,
        "ENTER" | "RETURN" => 0x0D,
        "SHIFT" => 0x10,
        "CTRL" | "CONTROL" => 0x11,
        "ALT" | "MENU" => 0x12,
        "PAUSE" => 0x13,
        "CAPSLOCK" => 0x14,
        "ESC" | "ESCAPE" => 0x1B,
        "SPACE" | "SPACEBAR" => 0x20,
        "PAGEUP" | "PGUP" => 0x21,
        "PAGEDOWN" | "PGDN" => 0x22,
        "END" => 0x23,
        "HOME" => 0x24,
        "LEFT" | "LEFTARROW" => 0x25,
        "UP" | "UPARROW" => 0x26,
        "RIGHT" | "RIGHTARROW" => 0x27,
        "DOWN" | "DOWNARROW" => 0x28,
        "PRINTSCREEN" => 0x2C,
        "INSERT" | "INS" => 0x2D,
        "DELETE" | "DEL" => 0x2E,
        "WIN" | "META" | "LWIN" => 0x5B,
        "NUMLOCK" => 0x90,
        "SCROLLLOCK" => 0x91,
        ";" | "SEMICOLON" => 0xBA,
        "=" | "EQUAL" => 0xBB,
        "," | "COMMA" => 0xBC,
        "-" | "MINUS" => 0xBD,
        "." | "PERIOD" => 0xBE,
        "/" | "SLASH" => 0xBF,
        "`" | "BACKQUOTE" => 0xC0,
        "[" | "LBRACKET" => 0xDB,
        "\\" | "BACKSLASH" => 0xDC,
        "]" | "RBRACKET" => 0xDD,
        "'" | "QUOTE" => 0xDE,
        _ => return None,
    };
    Some(vk)
}

/// 注入一次键盘按下或抬起（虚拟键码路径，带修饰键）
#[cfg(windows)]
unsafe fn send_vk(vk: u16, keyup: bool) {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP,
    };
    let input = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: if keyup { KEYEVENTF_KEYUP } else { 0 },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    let _ = SendInput(1, &input as *const INPUT, std::mem::size_of::<INPUT>() as i32);
}

/// 注入一个 UTF-16 码元（KEYEVENTF_UNICODE 路径，中文等非 ASCII 也走这条）
#[cfg(windows)]
unsafe fn send_unicode_unit(unit: u16, keyup: bool) {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE,
    };
    let input = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: 0,
                wScan: unit,
                dwFlags: KEYEVENTF_UNICODE | if keyup { KEYEVENTF_KEYUP } else { 0 },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    let _ = SendInput(1, &input as *const INPUT, std::mem::size_of::<INPUT>() as i32);
}

/// 按 "Ctrl+Shift+A" 形式按下并抬起一整组键
#[cfg(windows)]
fn press_combo(combo: &str) -> Result<(), String> {
    let parts: Vec<&str> = combo.split('+').map(|s| s.trim()).filter(|s| !s.is_empty()).collect();
    if parts.is_empty() {
        return Err("按键为空".into());
    }
    let (mods, main) = parts.split_at(parts.len() - 1);
    let main_vk = vk_from_name(main[0]).ok_or_else(|| format!("不认识的键名: {}", main[0]))?;
    let mut held: Vec<u16> = Vec::new();
    for m in mods {
        let vk = vk_from_name(m).ok_or_else(|| format!("不认识的修饰键: {m}"))?;
        held.push(vk);
    }
    unsafe {
        for vk in &held {
            send_vk(*vk, false);
        }
        send_vk(main_vk, false);
        send_vk(main_vk, true);
        for vk in held.iter().rev() {
            send_vk(*vk, true);
        }
    }
    Ok(())
}

/// 输入一段文本。走 UNICODE 路径，不受当前键盘布局影响。
#[cfg(windows)]
fn type_text(text: &str) {
    for unit in text.encode_utf16() {
        unsafe {
            send_unicode_unit(unit, false);
            send_unicode_unit(unit, true);
        }
        std::thread::sleep(Duration::from_millis(6));
    }
}

#[cfg(windows)]
fn move_cursor(x: i32, y: i32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::SetCursorPos;
    unsafe {
        let _ = SetCursorPos(x, y);
    }
}

#[cfg(windows)]
fn do_click(button: &str, clicks: u32) {
    use winapi::um::winuser::{
        mouse_event, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN,
        MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
    };
    let (down, up): (u32, u32) = match button {
        "right" => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
        "middle" => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
        _ => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
    };
    let n = clicks.max(1);
    for i in 0..n {
        unsafe {
            mouse_event(down, 0, 0, 0, 0);
            mouse_event(up, 0, 0, 0, 0);
        }
        if i + 1 < n {
            std::thread::sleep(Duration::from_millis(40));
        }
    }
}

#[cfg(windows)]
fn do_scroll(delta: i32) {
    use winapi::um::winuser::{mouse_event, MOUSEEVENTF_WHEEL};
    const WHEEL_DELTA: u32 = 120;
    let scaled = (delta as i64) * (WHEEL_DELTA as i64);
    unsafe {
        mouse_event(MOUSEEVENTF_WHEEL, 0, 0, scaled as u32, 0);
    }
}

// ====================== 读屏与匹配 ======================

/// 抓一块屏幕并转成灰度。返回 (灰度, 屏幕原点x, 屏幕原点y, 宽, 高)
#[cfg(windows)]
fn grab_luma(region: &[i32]) -> Result<(Vec<u8>, i32, i32, i32, i32), String> {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

    let (x, y, w, h) = if region.len() == 4 && region[2] > 0 && region[3] > 0 {
        (region[0], region[1], region[2], region[3])
    } else {
        let sw = unsafe { GetSystemMetrics(SM_CXSCREEN) };
        let sh = unsafe { GetSystemMetrics(SM_CYSCREEN) };
        (0, 0, sw, sh)
    };
    let rc = RECT {
        left: x,
        top: y,
        right: x + w,
        bottom: y + h,
    };
    let (rgba, cw, ch) = crate::screen_pick::grab_rect_rgba(&rc)?;
    let count = (cw as usize) * (ch as usize);
    let mut luma = vec![0u8; count];
    for i in 0..count {
        let r = rgba[i * 4] as u32;
        let g = rgba[i * 4 + 1] as u32;
        let b = rgba[i * 4 + 2] as u32;
        luma[i] = ((r * 299 + g * 587 + b * 114) / 1000) as u8;
    }
    Ok((luma, x, y, cw as i32, ch as i32))
}

/// 在 hay 里找 tpl，返回 (x, y, 相似度0~1)。粗扫用大步长，命中后再精扫。
fn match_template(
    hay: &[u8],
    hw: usize,
    hh: usize,
    tpl: &[u8],
    tw: usize,
    th: usize,
) -> Option<(usize, usize, f64)> {
    if tw == 0 || th == 0 || tw > hw || th > hh {
        return None;
    }
    let max_x = hw - tw;
    let max_y = hh - th;

    let sad_at = |ox: usize, oy: usize, pos_step: usize, px_step: usize| -> f64 {
        let mut total: u64 = 0;
        let mut n: u64 = 0;
        let mut ty = 0usize;
        while ty < th {
            let mut tx = 0usize;
            while tx < tw {
                let a = hay[(oy + ty) * hw + (ox + tx)] as i32;
                let b = tpl[ty * tw + tx] as i32;
                total += (a - b).unsigned_abs() as u64;
                n += 1;
                tx += px_step;
            }
            ty += px_step;
        }
        let _ = pos_step;
        if n == 0 {
            f64::INFINITY
        } else {
            total as f64 / n as f64
        }
    };

    // 粗扫
    let coarse_pos = 4usize;
    let coarse_px = if tw >= 32 && th >= 32 { 4 } else { 2 };
    let mut best = (0usize, 0usize, f64::INFINITY);
    let mut oy = 0usize;
    while oy <= max_y {
        let mut ox = 0usize;
        while ox <= max_x {
            let d = sad_at(ox, oy, coarse_pos, coarse_px);
            if d < best.2 {
                best = (ox, oy, d);
            }
            ox += coarse_pos;
        }
        oy += coarse_pos;
    }
    if !best.2.is_finite() {
        return None;
    }

    // 精扫：在粗扫命中点周围 ±coarse_pos 逐像素比对
    let mut fine = best;
    let x0 = best.0.saturating_sub(coarse_pos);
    let x1 = (best.0 + coarse_pos).min(max_x);
    let y0 = best.1.saturating_sub(coarse_pos);
    let y1 = (best.1 + coarse_pos).min(max_y);
    let mut fy = y0;
    while fy <= y1 {
        let mut fx = x0;
        while fx <= x1 {
            let d = sad_at(fx, fy, 1, 1);
            if d < fine.2 {
                fine = (fx, fy, d);
            }
            fx += 1;
        }
        fy += 1;
    }

    let score = 1.0 - fine.2 / 255.0;
    Some((fine.0, fine.1, score))
}

#[cfg(windows)]
fn find_image_once(
    template_path: &str,
    region: &[i32],
) -> Result<Option<(i32, i32, f64)>, String> {
    let img = image::open(template_path).map_err(|e| format!("模板图读取失败: {e}"))?;
    let tpl_gray = img.to_luma8();
    let (tw, th) = (tpl_gray.width() as usize, tpl_gray.height() as usize);
    let tpl = tpl_gray.into_raw();

    let (hay, ox, oy, hw, hh) = grab_luma(region)?;
    match match_template(&hay, hw as usize, hh as usize, &tpl, tw, th) {
        Some((x, y, score)) => Ok(Some((ox + x as i32, oy + y as i32, score))),
        None => Ok(None),
    }
}

/// 在屏幕（或指定区域）里找颜色，返回首个命中的屏幕坐标
#[cfg(windows)]
fn find_color_once(color: &str, tolerance: i32, region: &[i32]) -> Result<Option<(i32, i32)>, String> {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

    let hex = color.trim().trim_start_matches('#');
    if hex.len() != 6 {
        return Err("颜色要写成 #RRGGBB".into());
    }
    let tr = u8::from_str_radix(&hex[0..2], 16).map_err(|_| "颜色格式错误".to_string())? as i32;
    let tg = u8::from_str_radix(&hex[2..4], 16).map_err(|_| "颜色格式错误".to_string())? as i32;
    let tb = u8::from_str_radix(&hex[4..6], 16).map_err(|_| "颜色格式错误".to_string())? as i32;
    let tol = tolerance.clamp(0, 255) as i32;

    let (x, y, w, h) = if region.len() == 4 && region[2] > 0 && region[3] > 0 {
        (region[0], region[1], region[2], region[3])
    } else {
        let sw = unsafe { GetSystemMetrics(SM_CXSCREEN) };
        let sh = unsafe { GetSystemMetrics(SM_CYSCREEN) };
        (0, 0, sw, sh)
    };
    let rc = RECT {
        left: x,
        top: y,
        right: x + w,
        bottom: y + h,
    };
    let (rgba, cw, ch) = crate::screen_pick::grab_rect_rgba(&rc)?;
    for py in 0..ch as usize {
        for px in 0..cw as usize {
            let i = (py * cw as usize + px) * 4;
            let dr = (rgba[i] as i32 - tr).abs();
            let dg = (rgba[i + 1] as i32 - tg).abs();
            let db = (rgba[i + 2] as i32 - tb).abs();
            if dr <= tol && dg <= tol && db <= tol {
                return Ok(Some((x + px as i32, y + py as i32)));
            }
        }
    }
    Ok(None)
}

// ====================== 执行 ======================

struct Frame {
    /// loopStart 后一步的下标
    body: usize,
    times: u32,
    done: u32,
}

fn sleep_ms(ms: u64) {
    let capped = ms.min(MAX_DELAY_MS);
    if capped == 0 {
        return;
    }
    std::thread::sleep(Duration::from_millis(capped));
}

fn exec_step(app: &tauri::AppHandle, st: &MacroStep, status: &mut MacroRunStatus) -> Result<(), String> {
    // waitImage / waitColor 只等不点，其它按步骤自己的 clickAfter 决定
    let want_click = st.click_after && st.kind != "waitImage" && st.kind != "waitColor";
    match st.kind.as_str() {
        "click" => {
            if st.x != 0 || st.y != 0 {
                #[cfg(windows)]
                move_cursor(st.x, st.y);
                sleep_ms(20);
            }
            #[cfg(windows)]
            do_click(&st.button, st.clicks);
            Ok(())
        }
        "move" => {
            #[cfg(windows)]
            move_cursor(st.x, st.y);
            Ok(())
        }
        "key" => {
            let times = st.clicks.max(1);
            for _ in 0..times {
                #[cfg(windows)]
                press_combo(&st.key)?;
                sleep_ms(30);
            }
            Ok(())
        }
        "text" => {
            #[cfg(windows)]
            type_text(&st.text);
            Ok(())
        }
        "delay" => {
            sleep_ms(st.ms);
            Ok(())
        }
        "scroll" => {
            #[cfg(windows)]
            do_scroll(st.delta);
            Ok(())
        }
        "findImage" | "waitImage" => {
            let timeout = if st.timeout_ms == 0 { DEFAULT_FIND_TIMEOUT_MS } else { st.timeout_ms.min(MAX_DELAY_MS) };
            let started = now_ms();
            let threshold = if st.threshold <= 0.0 { 0.9 } else { st.threshold };
            loop {
                if STOP.load(Ordering::SeqCst) {
                    return Ok(());
                }
                #[cfg(windows)]
                {
                    let hit = find_image_once(&st.image, &st.region)?;
                    if let Some((hx, hy, score)) = hit {
                        if score >= threshold {
                            status.message = format!("识图命中 {hx},{hy} 相似度 {:.3}", score);
                            let _ = app.emit("macro-progress", status.clone());
                            if want_click {
                                move_cursor(hx + st.offset_x, hy + st.offset_y);
                                sleep_ms(20);
                                do_click("left", 1);
                            }
                            return Ok(());
                        }
                    }
                }
                if now_ms() - started >= timeout as i64 {
                    return Err(format!("识图超时：{} 秒内没找到 {}", timeout / 1000, st.image));
                }
                sleep_ms(FIND_POLL_MS);
            }
        }
        "findColor" | "waitColor" => {
            let timeout = if st.timeout_ms == 0 { DEFAULT_FIND_TIMEOUT_MS } else { st.timeout_ms.min(MAX_DELAY_MS) };
            let started = now_ms();
            loop {
                if STOP.load(Ordering::SeqCst) {
                    return Ok(());
                }
                #[cfg(windows)]
                {
                    if let Some((hx, hy)) = find_color_once(&st.color, st.tolerance, &st.region)? {
                        status.message = format!("找色命中 {hx},{hy}");
                        let _ = app.emit("macro-progress", status.clone());
                        if want_click {
                            move_cursor(hx + st.offset_x, hy + st.offset_y);
                            sleep_ms(20);
                            do_click("left", 1);
                        }
                        return Ok(());
                    }
                }
                if now_ms() - started >= timeout as i64 {
                    return Err(format!("找色超时：{} 秒内没找到 {}", timeout / 1000, st.color));
                }
                sleep_ms(FIND_POLL_MS);
            }
        }
        "drag" => {
            #[cfg(windows)]
            {
                use winapi::um::winuser::{
                    mouse_event, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN,
                    MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
                };
                let (down, up): (u32, u32) = match st.button.as_str() {
                    "right" => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
                    "middle" => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
                    _ => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
                };
                move_cursor(st.x, st.y);
                sleep_ms(30);
                unsafe {
                    mouse_event(down, 0, 0, 0, 0);
                }
                // 分 20 步走完，避免瞬移被目标程序当成异常输入
                let seg = 20;
                for i in 1..=seg {
                    let nx = st.x + (st.x2 - st.x) * i / seg;
                    let ny = st.y + (st.y2 - st.y) * i / seg;
                    move_cursor(nx, ny);
                    sleep_ms(12);
                }
                sleep_ms(40);
                unsafe {
                    mouse_event(up, 0, 0, 0, 0);
                }
            }
            Ok(())
        }
        _ => Err(format!("不认识的步骤类型: {}", st.kind)),
    }
}

fn run_macro(app: tauri::AppHandle, m: Macro) {
    let started_at = now_ms();
    let rounds = m.repeat.max(1).min(MAX_ROUNDS);
    let mut status = MacroRunStatus {
        running: true,
        macro_id: m.id.clone(),
        macro_name: m.name.clone(),
        step_index: 0,
        step_count: m.steps.len(),
        round: 0,
        message: String::new(),
        last_error: String::new(),
    };
    set_status(status.clone());
    let _ = app.emit("macro-progress", status.clone());

    let interval = m.interval_ms.min(MAX_DELAY_MS);
    let mut fatal: Option<String> = None;

    'rounds: for round in 0..rounds {
        if STOP.load(Ordering::SeqCst) {
            break;
        }
        status.round = round + 1;
        let mut pc = 0usize;
        let mut stack: Vec<Frame> = Vec::new();
        while pc < m.steps.len() {
            if STOP.load(Ordering::SeqCst) {
                break 'rounds;
            }
            let st = &m.steps[pc];
            // 禁用的步骤整段跳过；成对的循环步骤要一起禁，否则配对会错位
            if !st.enabled {
                pc += 1;
                continue;
            }
            status.step_index = pc + 1;
            set_status(status.clone());
            let _ = app.emit("macro-progress", status.clone());

            match st.kind.as_str() {
                "loopStart" => {
                    if stack.len() >= MAX_LOOP_DEPTH {
                        fatal = Some(format!("循环嵌套超过 {MAX_LOOP_DEPTH} 层"));
                        break 'rounds;
                    }
                    stack.push(Frame {
                        body: pc + 1,
                        times: st.times,
                        done: 0,
                    });
                }
                "loopEnd" => {
                    if let Some(frame) = stack.last_mut() {
                        frame.done += 1;
                        let times = frame.times;
                        let body = frame.body;
                        if times == 0 || frame.done < times {
                            pc = body;
                            continue;
                        }
                        stack.pop();
                    }
                }
                _ => {
                    if let Err(e) = exec_step(&app, st, &mut status) {
                        fatal = Some(e);
                        break 'rounds;
                    }
                }
            }
            pc += 1;
            if interval > 0 {
                sleep_ms(interval);
            }
        }
    }

    RUNNING.store(false, Ordering::SeqCst);
    status.running = false;
    status.last_error = fatal.clone().unwrap_or_default();
    status.message = match &fatal {
        Some(e) => format!("已停止：{e}"),
        None => "已执行完毕".to_string(),
    };
    set_status(status.clone());
    push_run(RunRecord {
        macro_id: status.macro_id.clone(),
        macro_name: status.macro_name.clone(),
        started_at,
        ended_at: now_ms(),
        rounds: status.round,
        steps: status.step_count,
        ok: fatal.is_none(),
        detail: status.message.clone(),
    });
    let _ = app.emit("macro-progress", status);
}

// ====================== 命令 ======================

#[tauri::command]
pub fn macro_list() -> Vec<Macro> {
    load_macros()
}

#[tauri::command]
pub fn macro_save(macros: Vec<Macro>) -> Result<(), String> {
    let mut list = macros;
    let now = now_ms();
    for m in list.iter_mut() {
        if m.id.trim().is_empty() {
            m.id = uuid::Uuid::new_v4().to_string();
        }
        m.updated_at = now;
    }
    save_macros(&list)
}

#[tauri::command]
pub fn macro_status() -> MacroRunStatus {
    get_status()
}

#[tauri::command]
pub fn macro_run(app: tauri::AppHandle, id: String) -> Result<(), String> {
    if RUNNING.load(Ordering::SeqCst) {
        return Err("已有宏在跑，先停掉再启动".into());
    }
    let macro_ = load_macros()
        .into_iter()
        .find(|m| m.id == id)
        .ok_or_else(|| "找不到这个宏".to_string())?;
    if macro_.steps.is_empty() {
        return Err("这个宏还没有任何步骤".into());
    }
    STOP.store(false, Ordering::SeqCst);
    RUNNING.store(true, Ordering::SeqCst);
    let handle = app.clone();
    std::thread::spawn(move || run_macro(handle, macro_));
    Ok(())
}

#[tauri::command]
pub fn macro_stop() -> Result<(), String> {
    STOP.store(true, Ordering::SeqCst);
    Ok(())
}

/// 截取屏幕一块并存成 PNG，作为识图模板。返回保存路径。
#[tauri::command]
pub fn macro_capture_template(x: i32, y: i32, w: i32, h: i32, name: String) -> Result<String, String> {
    if w <= 0 || h <= 0 {
        return Err("框选区域太小".into());
    }
    // 只留安全字符，避免用户输入跑到数据目录之外
    let stem: String = name
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_' || (*c as u32) > 127)
        .collect();
    let stem = if stem.is_empty() { format!("tpl_{}", now_ms()) } else { stem };
    let save_path = data_dir().join("templates").join(format!("{stem}.png"));
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::RECT;
        let rc = RECT {
            left: x,
            top: y,
            right: x + w,
            bottom: y + h,
        };
        let (rgba, cw, ch) = crate::screen_pick::grab_rect_rgba(&rc)?;
        let buf = image::RgbaImage::from_raw(cw, ch, rgba).ok_or_else(|| "截取缓冲尺寸不匹配".to_string())?;
        let path = save_path;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
        }
        buf.save(&path).map_err(|e| format!("保存模板失败: {e}"))?;
        Ok(path.to_string_lossy().replace('/', "\\"))
    }
    #[cfg(not(windows))]
    {
        let _ = (x, y, w, h, name);
        Err("仅支持 Windows".into())
    }
}

/// 取屏幕一个点的颜色，返回 #RRGGBB
#[tauri::command]
pub fn macro_pick_color(x: i32, y: i32) -> Result<String, String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::RECT;
        let rc = RECT {
            left: x,
            top: y,
            right: x + 1,
            bottom: y + 1,
        };
        let (rgba, _, _) = crate::screen_pick::grab_rect_rgba(&rc)?;
        if rgba.len() < 4 {
            return Err("取色失败".into());
        }
        Ok(format!("#{:02X}{:02X}{:02X}", rgba[0], rgba[1], rgba[2]))
    }
    #[cfg(not(windows))]
    {
        let _ = (x, y);
        Err("仅支持 Windows".into())
    }
}

// ====================== 运行日志 ======================

/// 一次运行的记录，只留最近 100 条
#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RunRecord {
    pub macro_id: String,
    pub macro_name: String,
    pub started_at: i64,
    pub ended_at: i64,
    pub rounds: u32,
    pub steps: usize,
    pub ok: bool,
    pub detail: String,
}

const RUNS_MAX: usize = 100;

fn runs_path() -> PathBuf {
    data_dir().join("runs.json")
}

pub fn load_runs() -> Vec<RunRecord> {
    match std::fs::read_to_string(runs_path()) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

fn push_run(record: RunRecord) {
    let mut list = load_runs();
    list.insert(0, record);
    list.truncate(RUNS_MAX);
    let dir = data_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    if let Ok(text) = serde_json::to_string_pretty(&list) {
        let tmp = dir.join("runs.json.tmp");
        if std::fs::write(&tmp, text).is_ok() {
            let _ = std::fs::rename(&tmp, runs_path());
        }
    }
}

#[tauri::command]
pub fn macro_runs() -> Vec<RunRecord> {
    load_runs()
}

#[tauri::command]
pub fn macro_runs_clear() -> Result<(), String> {
    std::fs::remove_file(runs_path()).map_err(|e| format!("清空运行日志失败: {e}"))
}

// ====================== 编辑辅助 ======================

/// 取当前光标所在的屏幕坐标
#[tauri::command]
pub fn macro_get_cursor() -> Result<Vec<i32>, String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::POINT;
        use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;
        let mut p = POINT { x: 0, y: 0 };
        let ok = unsafe { GetCursorPos(&mut p) };
        if ok == 0 {
            return Err("读取光标位置失败".into());
        }
        Ok(vec![p.x, p.y])
    }
    #[cfg(not(windows))]
    {
        Err("仅支持 Windows".into())
    }
}

/// 取当前光标处屏幕像素的颜色，直接填进找色步骤
#[tauri::command]
pub fn macro_pick_color_at_cursor() -> Result<String, String> {
    let pos = macro_get_cursor()?;
    macro_pick_color(pos[0], pos[1])
}

/// 只跑一步，供编辑器里的「试跑这一步」
#[tauri::command]
pub fn macro_test_step(app: tauri::AppHandle, step: MacroStep) -> Result<String, String> {
    if RUNNING.load(Ordering::SeqCst) {
        return Err("宏正在运行，先停掉再试跑单步".into());
    }
    let mut status = MacroRunStatus {
        running: false,
        step_count: 1,
        ..Default::default()
    };
    exec_step(&app, &step, &mut status)?;
    if status.message.is_empty() {
        Ok("这一步已执行".to_string())
    } else {
        Ok(status.message)
    }
}

/// 延迟若干秒后再跑，留出切换窗口的时间
#[tauri::command]
pub fn macro_run_delayed(app: tauri::AppHandle, id: String, secs: u64) -> Result<(), String> {
    if RUNNING.load(Ordering::SeqCst) {
        return Err("已有宏在跑，先停掉再启动".into());
    }
    let wait = secs.min(600);
    std::thread::spawn(move || {
        let mut left = wait;
        while left > 0 {
            if STOP.load(Ordering::SeqCst) {
                return;
            }
            let seg = left.min(1);
            std::thread::sleep(Duration::from_secs(seg));
            left -= seg;
        }
        let _ = macro_run(app, id);
    });
    Ok(())
}

/// 编码成分享码：一串 Base64，发群里不用带文件
#[tauri::command]
pub fn macro_encode(macro_: Macro) -> Result<String, String> {
    use base64::Engine as _;
    let text = serde_json::to_string(&macro_).map_err(|e| format!("序列化失败: {e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(text.as_bytes()))
}

#[tauri::command]
pub fn macro_decode(code: String) -> Result<Macro, String> {
    use base64::Engine as _;
    let raw = code.trim().replace(['\r', '\n', ' '], "");
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw.as_bytes())
        .map_err(|_| "分享码格式不对".to_string())?;
    let text = String::from_utf8(bytes).map_err(|_| "分享码内容不是文本".to_string())?;
    let mut m: Macro = serde_json::from_str(&text).map_err(|e| format!("分享码内容解析失败: {e}"))?;
    // 导入的宏一律换新 id，避免覆盖本机同 id 的宏
    m.id = uuid::Uuid::new_v4().to_string();
    m.updated_at = now_ms();
    Ok(m)
}

/// 导出到文件；路径留空就落到自己的 exports 目录
#[tauri::command]
pub fn macro_export_file(macros: Vec<Macro>, path: String) -> Result<String, String> {
    let target = if path.trim().is_empty() {
        let name = format!("lunath_macros_{}.json", now_ms());
        data_dir().join("exports").join(name)
    } else {
        PathBuf::from(path.trim())
    };
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    let text = serde_json::to_string_pretty(&macros).map_err(|e| format!("序列化失败: {e}"))?;
    std::fs::write(&target, text).map_err(|e| format!("写入失败: {e}"))?;
    Ok(target.to_string_lossy().replace('/', "\\"))
}

/// 从文件导入，返回导入的宏（id 一律换新，不覆盖本机）
#[tauri::command]
pub fn macro_import_file(path: String) -> Result<Vec<Macro>, String> {
    let text = std::fs::read_to_string(PathBuf::from(path.trim())).map_err(|e| format!("读取失败: {e}"))?;
    let mut list: Vec<Macro> = serde_json::from_str(&text).map_err(|e| format!("解析失败: {e}"))?;
    let now = now_ms();
    for m in list.iter_mut() {
        m.id = uuid::Uuid::new_v4().to_string();
        m.updated_at = now;
    }
    Ok(list)
}

