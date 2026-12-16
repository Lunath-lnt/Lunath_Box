//! 长截图（滚动拼接）
//!
//! 目标窗口必须是当前前台窗口：程序先把它的屏幕矩形抓一帧，然后往该位置注入滚轮，
//! 停下来再抓一帧，用「行间签名重叠」算出两帧之间真正滚动了多少像素，只把新增的那段
//! 接到画布尾部。滚到内容不再变化就结束。
//!
//! 为什么要算重叠而不是固定减去滚轮步长：不同页面的滚轮行数、是否有懒加载、
//! 有没有吸顶工具栏都会让实际位移和理论值差几十到几百像素，直接相减会留下重影或吃掉内容。
//! 吸顶/吸底条的像素行在两帧里一模一样，算分时会把它们排除，否则最优点会被工具栏带偏。

use serde::Serialize;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(windows)]
use windows_sys::Win32::Foundation::RECT;

/// 正在跑：同一时刻只允许一条长截图流程
static RUNNING: AtomicBool = AtomicBool::new(false);
/// 用户点了停止
static CANCEL: AtomicBool = AtomicBool::new(false);

/// 单次最多抓多少帧，够长网页用，也防着无限滚
const DEFAULT_MAX_FRAMES: usize = 40;
const MAX_FRAMES_LIMIT: usize = 120;
/// 每次注入的滚轮格数（负数向下）
const DEFAULT_WHEEL_CLICKS: i32 = -3;
/// 滚动后等待渲染稳定的毫秒数；懒加载页面需要这个时间补图
const SETTLE_MS: u64 = 420;
/// 行签名分桶数
const SIG_BINS: usize = 32;
/// 参与评分的最大行数（两端各取这么多行）
const SCORE_ROWS: usize = 44;
/// 重叠判定阈值：每通道平均绝对差，超过就认为这两帧接不上
const MATCH_THRESHOLD: f64 = 14.0;

#[derive(Clone, Serialize)]
pub struct LongShotResult {
    pub file_name: String,
    pub full_path: String,
    pub width: u32,
    pub height: u32,
    pub frames: usize,
    pub size_bytes: u64,
    pub saved_at: String,
    pub note: String,
}

/// 前端轮询用：是否有一次长截图正在跑
#[tauri::command]
pub fn long_screenshot_running() -> bool {
    RUNNING.load(Ordering::SeqCst)
}

/// 让正在跑的循环在下一帧前收尾
#[tauri::command]
pub fn cancel_long_screenshot() {
    CANCEL.store(true, Ordering::SeqCst);
}

/// 全局热键触发的长截图：目标就是当前前台窗口，所以不用先把本程序切回来。
/// 结果照常发到截图目录，同时广播给前端（长截图页开着就能看到进度以外的回执）。
pub fn capture_by_hotkey(app: &tauri::AppHandle) {
    use tauri::Emitter;

    if RUNNING.load(Ordering::SeqCst) {
        log::info!("长截图已在进行中，忽略本次热键");
        return;
    }
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || match run(None, None) {
        Ok(shot) => {
            let _ = handle.emit("long-screenshot:saved", shot);
        }
        Err(e) => {
            log::warn!("快捷键长截图失败: {}", e);
            let _ = handle.emit("long-screenshot:failed", e);
        }
    });
}

#[derive(Clone)]
struct Frame {
    rgba: Vec<u8>,
    w: u32,
    h: u32,
    sig: Vec<f32>,
}

/// 每行取 SIG_BINS 个亮度桶，作为这一行的指纹。横向每隔 4 像素取样，长图也够快。
fn row_signature(rgba: &[u8], w: u32, h: u32) -> Vec<f32> {
    let w = w as usize;
    let h = h as usize;
    let mut out = vec![0f32; h * SIG_BINS];
    let step = 4usize;
    for y in 0..h {
        let row_base = y * w * 4;
        for bin in 0..SIG_BINS {
            let x0 = bin * w / SIG_BINS;
            let x1 = (bin + 1) * w / SIG_BINS;
            let mut sum = 0f64;
            let mut n = 0u64;
            let mut x = x0;
            while x < x1.max(x0 + 1) {
                let i = row_base + x * 4;
                if i + 2 < rgba.len() {
                    // Rec.601 亮度，避免颜色深浅被判成"变化"
                    sum += 0.299 * rgba[i] as f64
                        + 0.587 * rgba[i + 1] as f64
                        + 0.114 * rgba[i + 2] as f64;
                    n += 1;
                }
                x += step;
            }
            out[y * SIG_BINS + bin] = if n > 0 { (sum / n as f64) as f32 } else { 0.0 };
        }
    }
    out
}

fn sig_at(sig: &[f32], row: usize) -> &[f32] {
    let start = row * SIG_BINS;
    &sig[start..(start + SIG_BINS).min(sig.len())]
}

fn sig_distance(a: &[f32], b: &[f32]) -> f64 {
    let n = a.len().min(b.len());
    if n == 0 {
        return f64::MAX;
    }
    let mut s = 0f64;
    for i in 0..n {
        s += (a[i] - b[i]).abs() as f64;
    }
    s / n as f64
}

/// 判断两帧几乎一模一样：已经滚到底（或者这个窗口压根不响应滚轮）。
fn frames_identical(a: &Frame, b: &Frame) -> bool {
    if a.w != b.w || a.h != b.h {
        return false;
    }
    let mut diff_rows = 0usize;
    let mut checked = 0usize;
    let mut y = 0usize;
    while y < a.h as usize {
        checked += 1;
        if sig_distance(sig_at(&a.sig, y), sig_at(&b.sig, y)) > 6.0 {
            diff_rows += 1;
        }
        y += 3;
    }
    checked > 0 && diff_rows * 40 <= checked
}

/// 每一行的"信息量"：签名对行内均值的平均偏离。空白行接近 0，文字行明显更高。
fn row_energy(sig: &[f32], h: usize) -> Vec<f32> {
    let mut out = vec![0f32; h];
    for (y, o) in out.iter_mut().enumerate() {
        let r = sig_at(sig, y);
        if r.is_empty() {
            continue;
        }
        let mean = r.iter().sum::<f32>() / r.len() as f32;
        *o = r.iter().map(|v| (v - mean).abs()).sum::<f32>() / r.len() as f32;
    }
    out
}

/// 位移评分：只对"有内容的行"敏感。
///
/// 权重取两帧对应行能量较大者 —— 文字对空白时权重大且差值大，罚得狠；空白对空白权重接近 0，
/// 不投票。若像朴素做法那样对整条重叠带取平均，满屏空白会让任何位移都"差不多"，最小的候选
/// 位移反而稳赢，拼出来就只剩一小截。
///
/// 同一索引在两帧里一模一样的行判为吸顶/吸底 chrome，整行剔除：固定工具栏在任意位移上都投低分，
/// 不剔掉就定不出真实滚动量。
fn find_shift(prev: &Frame, cur: &Frame) -> (usize, f64) {
    let h = prev.h as usize;
    if cur.h as usize != h {
        return (0, f64::MAX);
    }
    let ep = row_energy(&prev.sig, h);
    let ec = row_energy(&cur.sig, h);
    let mut fixed = vec![false; h];
    for (y, fx) in fixed.iter_mut().enumerate() {
        if sig_distance(sig_at(&prev.sig, y), sig_at(&cur.sig, y)) < 1.0 {
            *fx = true;
        }
    }

    let min_shift = (h as f64 * 0.05) as usize;
    let max_shift = h - (h as f64 * 0.06) as usize;
    if max_shift <= min_shift {
        return (0, f64::MAX);
    }

    let mut best = (0usize, f64::MAX);
    let mut shift = min_shift;
    while shift <= max_shift {
        let band = h - shift;
        if band == 0 {
            shift += 1;
            continue;
        }
        let step = (band / SCORE_ROWS).max(1);
        let mut num = 0f64;
        let mut den = 0f64;
        let mut i = 0usize;
        while i < band {
            if !fixed[i] && !fixed[shift + i] {
                let w = ep[i].max(ec[shift + i]);
                if w >= 0.8 {
                    num +=
                        w as f64 * sig_distance(sig_at(&prev.sig, i), sig_at(&cur.sig, shift + i));
                    den += w as f64;
                }
            }
            i += step;
        }
        if den > 0.0 {
            let score = num / den;
            // 同分取更小的位移：低估重叠只会重复一段，高估会直接吃掉内容
            if score < best.1 - 0.5 || ((score - best.1).abs() <= 0.5 && shift < best.0) {
                best = (shift, score);
            }
        }
        shift += 1;
    }
    best
}

/// 按帧拼接：第一帧整张收下，之后每帧只接它新露出来的底部若干行。
fn canvas_from_frames(frames: &[Frame], new_rows: &[usize]) -> (Vec<u8>, u32, u32) {
    let w = frames[0].w;
    let total: usize = frames
        .iter()
        .enumerate()
        .map(|(i, f)| if i == 0 { f.h as usize } else { new_rows[i] })
        .sum();
    let mut out = vec![0u8; (w as usize) * total * 4];
    let mut yoff = 0usize;
    for (i, f) in frames.iter().enumerate() {
        let take = if i == 0 {
            f.h as usize
        } else {
            new_rows[i].min(f.h as usize)
        };
        if take == 0 {
            continue;
        }
        // 新增内容就是这一帧的最底下 take 行
        let skip = f.h as usize - take;
        let src_from = skip * w as usize * 4;
        let src_to = (skip + take) * w as usize * 4;
        let dst = yoff * w as usize * 4;
        let len = take * w as usize * 4;
        if src_to <= f.rgba.len() && dst + len <= out.len() {
            out[dst..dst + len].copy_from_slice(&f.rgba[src_from..src_to]);
        }
        yoff += take;
    }
    (out, w, yoff as u32)
}

fn save_png(rgba: Vec<u8>, w: u32, h: u32, frames: usize) -> Result<LongShotResult, String> {
    use image::ImageEncoder;

    let dir = crate::screenshot::current_dir();
    let dir_path = Path::new(&dir);
    std::fs::create_dir_all(dir_path).map_err(|e| format!("创建截图目录失败: {e}"))?;

    let stamp = crate::screenshot::local_stamp();
    let stem = format!(
        "LunathBox_长截图_{}",
        stamp.replace(' ', "_").replace(':', "-")
    );
    let file = crate::screenshot::unique_path(dir_path, &stem, "png");

    let mut buf = std::io::BufWriter::new(
        std::fs::File::create(&file).map_err(|e| format!("创建文件失败: {e}"))?,
    );
    image::codecs::png::PngEncoder::new(&mut buf)
        .write_image(&rgba, w, h, image::ExtendedColorType::Rgba8)
        .map_err(|e| format!("PNG 编码失败: {e}"))?;
    std::io::Write::flush(&mut buf).map_err(|e| format!("写入失败: {e}"))?;
    drop(buf);

    let size = std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
    Ok(LongShotResult {
        file_name: file
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default(),
        full_path: file.to_string_lossy().replace('/', "\\"),
        width: w,
        height: h,
        frames,
        size_bytes: size,
        saved_at: stamp,
        note: String::new(),
    })
}

/// 长截图主流程。前端拿到的错误串可直接展示。
#[tauri::command]
pub async fn take_long_screenshot(
    max_frames: Option<u32>,
    wheel_clicks: Option<i32>,
) -> Result<LongShotResult, String> {
    let job = tauri::async_runtime::spawn_blocking(move || run(max_frames, wheel_clicks));
    job.await.map_err(|e| format!("长截图线程异常: {e}"))?
}

fn run(max_frames: Option<u32>, wheel_clicks: Option<i32>) -> Result<LongShotResult, String> {
    #[cfg(windows)]
    {
        if RUNNING.swap(true, Ordering::SeqCst) {
            return Err("已经有一次长截图在进行中".to_string());
        }
        CANCEL.store(false, Ordering::SeqCst);
        let result = capture_inner(max_frames, wheel_clicks);
        RUNNING.store(false, Ordering::SeqCst);
        result
    }
    #[cfg(not(windows))]
    {
        let _ = (max_frames, wheel_clicks);
        Err("长截图仅支持 Windows".to_string())
    }
}

#[cfg(windows)]
fn target_rect() -> Result<(RECT, String), String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowRect, GetWindowTextLengthW, GetWindowTextW, IsWindowVisible,
    };
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() || IsWindowVisible(hwnd) == 0 {
            return Err(
                "没有前台窗口。请先切到要长截的窗口（网页、聊天、文档），再点开始。".to_string(),
            );
        }
        let mut cls = [0u16; 256];
        let cls_len = windows_sys::Win32::UI::WindowsAndMessaging::GetClassNameW(
            hwnd,
            cls.as_mut_ptr(),
            cls.len() as i32,
        );
        let name: String = String::from_utf16_lossy(&cls[..cls_len.max(0) as usize]);
        if name == "WorkerW" || name == "Progman" {
            return Err("当前前台是桌面本身，长截图需要的是一个能滚动的窗口。".to_string());
        }
        let len = GetWindowTextLengthW(hwnd);
        let mut buf = vec![0u16; (len + 1) as usize];
        GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        let title = String::from_utf16_lossy(&buf[..len.max(0) as usize]);
        let mut rc = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if GetWindowRect(hwnd, &mut rc) == 0 {
            return Err("读不到窗口位置".to_string());
        }
        let w = rc.right - rc.left;
        let h = rc.bottom - rc.top;
        if w < 240 || h < 240 {
            return Err(format!("窗口太小（{w}×{h}），先把窗口拉大一点再长截图。"));
        }
        if w > 6000 || h > 6000 {
            return Err("窗口尺寸异常，长截图已取消。".to_string());
        }
        Ok((
            rc,
            if title.trim().is_empty() {
                "未命名窗口".to_string()
            } else {
                title
            },
        ))
    }
}

#[cfg(windows)]
fn scroll_down(clicks: i32) -> Result<(), String> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_WHEEL, MOUSEINPUT,
    };
    const WHEEL_DELTA: i32 = 120;
    unsafe {
        let input = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    mouseData: (clicks * WHEEL_DELTA) as u32,
                    dwFlags: MOUSEEVENTF_WHEEL,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        let sent = SendInput(
            1,
            &input as *const INPUT as *const _,
            std::mem::size_of::<INPUT>() as i32,
        );
        if sent == 0 {
            return Err(format!(
                "滚轮注入失败（Windows 错误码 {}）",
                std::io::Error::last_os_error().raw_os_error().unwrap_or(0)
            ));
        }
        Ok(())
    }
}

#[cfg(windows)]
fn capture_inner(
    max_frames: Option<u32>,
    wheel_clicks: Option<i32>,
) -> Result<LongShotResult, String> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetCursorPos, SetCursorPos};

    let limit = max_frames
        .map(|v| (v as usize).clamp(3, MAX_FRAMES_LIMIT))
        .unwrap_or(DEFAULT_MAX_FRAMES);
    let clicks = wheel_clicks.unwrap_or(DEFAULT_WHEEL_CLICKS).clamp(-10, -1);

    let (mut rc, title) = target_rect()?;
    let mut origin = POINT { x: 0, y: 0 };
    let had_cursor = unsafe { GetCursorPos(&mut origin) } != 0;

    let mut frames: Vec<Frame> = Vec::new();
    let mut shifts: Vec<usize> = Vec::new();
    let mut note = String::new();
    let mut fail_stitch = 0usize;

    let grab = |rc: &RECT| -> Result<Frame, String> {
        let (rgba, w, h) = crate::screen_pick::grab_rect_rgba(rc)?;
        Ok(Frame {
            sig: row_signature(&rgba, w, h),
            rgba,
            w,
            h,
        })
    };

    let first = grab(&rc)?;
    frames.push(first);
    shifts.push(0);

    for idx in 1..limit {
        if CANCEL.load(Ordering::SeqCst) {
            note = "已手动停止".to_string();
            break;
        }
        // 滚轮发往窗口中部：Windows 把滚轮事件给光标下的窗口
        let cx = (rc.left + rc.right) / 2;
        let cy = (rc.top + rc.bottom) / 2;
        if unsafe { SetCursorPos(cx, cy) } == 0 {
            note = "光标无法移到目标窗口上，长截图提前结束".to_string();
            break;
        }
        scroll_down(clicks)?;
        std::thread::sleep(std::time::Duration::from_millis(SETTLE_MS));

        let (rc2, _) = target_rect()?;
        if rc2.right - rc2.left != rc.right - rc.left || rc2.bottom - rc2.top != rc.bottom - rc.top
        {
            note = "截取过程中窗口尺寸变了，已停止拼接".to_string();
            break;
        }
        rc = rc2;

        let cur = grab(&rc)?;
        if frames_identical(frames.last().unwrap(), &cur) {
            note = "已到达底部，画面不再变化".to_string();
            break;
        }
        let (shift, score) = find_shift(frames.last().unwrap(), &cur);
        if shift == 0 || score > MATCH_THRESHOLD {
            fail_stitch += 1;
            // 接不上就先记下这一帧的差异段，连续失败才放弃，避免一次动画就把整条流程打死
            if fail_stitch >= 3 {
                note = format!(
                    "连续 {} 帧接不上（页面有动画、虚拟列表或整页刷新），已在能拼的位置结束",
                    fail_stitch
                );
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(SETTLE_MS));
            continue;
        }
        fail_stitch = 0;
        // 位移就是这一帧新露出来的行数
        let new_part = shift;
        frames.push(cur);
        shifts.push(new_part);
        if idx >= limit - 1 {
            note = format!("达到帧数上限 {}，可能还没滚到底", limit);
        }
    }

    if had_cursor {
        unsafe {
            let _ = SetCursorPos(origin.x, origin.y);
        }
    }

    if frames.len() < 2 {
        // 只有一帧时，长截图等同于普通截图，但必须说清为什么没接起来
        let (rgba, w, h) = (frames[0].rgba.clone(), frames[0].w, frames[0].h);
        let mut r = save_png(rgba, w, h, 1)?;
        r.note = if note.is_empty() {
            format!("「{title}」没有响应滚动，只存到一帧。请确认该窗口内有可滚动内容。")
        } else {
            note
        };
        return Ok(r);
    }

    let (rgba, w, h) = canvas_from_frames(&frames, &shifts);
    let mut r = save_png(rgba, w, h, frames.len())?;
    if note.is_empty() {
        note = format!("来自「{}」", title);
    }
    r.note = note;
    Ok(r)
}
