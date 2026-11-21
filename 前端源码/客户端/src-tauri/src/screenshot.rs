//! 快捷键截图：全局热键触发，抓光标所在显示器的物理像素，按用户选的清晰度落盘。
//!
//! 为什么放在 Rust 侧而不是前端：热键可能在主窗口隐藏时按下，那时 WebView 的定时器
//! 被 Chromium 节流，页面来不及响应；截屏与写盘全部在工作线程完成，跟界面无关。

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SavedShot {
    pub file_name: String,
    pub full_path: String,
    pub width: u32,
    pub height: u32,
    pub size_bytes: u64,
    /// 本地时间，形如 2026-10-04 14:30:05
    pub saved_at: String,
    pub format: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotOptions {
    /// "png" = 无损，"jpeg" = 按 jpegQuality 压缩
    pub format: String,
    pub jpeg_quality: u32,
    pub save_dir: String,
    pub default_dir: String,
    pub last: Option<SavedShot>,
    pub saved_count: u32,
}

const PNG: &str = "png";
const JPEG: &str = "jpeg";

static FORMAT: OnceLock<Mutex<String>> = OnceLock::new();
static SAVE_DIR: OnceLock<Mutex<String>> = OnceLock::new();
static LAST: OnceLock<Mutex<Option<SavedShot>>> = OnceLock::new();
static JPEG_QUALITY: AtomicU32 = AtomicU32::new(90);
static SAVED_COUNT: AtomicU32 = AtomicU32::new(0);

fn format_cell() -> &'static Mutex<String> {
    FORMAT.get_or_init(|| Mutex::new(PNG.to_string()))
}
fn dir_cell() -> &'static Mutex<String> {
    SAVE_DIR.get_or_init(|| Mutex::new(String::new()))
}
fn last_cell() -> &'static Mutex<Option<SavedShot>> {
    LAST.get_or_init(|| Mutex::new(None))
}

/// 默认落地目录：%USERPROFILE%\Pictures\LunathBox截图（无 Pictures 时退回 Downloads）
pub fn default_dir() -> String {
    let profile = std::env::var("USERPROFILE").unwrap_or_else(|_| {
        crate::app_paths::safe_temp_dir()
            .to_string_lossy()
            .to_string()
    });
    let root = PathBuf::from(profile);
    let pictures = root.join("Pictures");
    let base = if pictures.is_dir() {
        pictures
    } else {
        root.join("Downloads")
    };
    base.join("LunathBox截图")
        .to_string_lossy()
        .replace('/', "\\")
}

fn current_format() -> String {
    format_cell()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| PNG.to_string())
}

pub(crate) fn current_dir() -> String {
    let saved = dir_cell().lock().map(|g| g.clone()).unwrap_or_default();
    if saved.trim().is_empty() {
        default_dir()
    } else {
        saved
    }
}

/// 用户自定义目录原样返回（未自定义时为空串），前端据此区分「默认」与「自选」
fn saved_dir_raw() -> String {
    dir_cell().lock().map(|g| g.clone()).unwrap_or_default()
}

/// 启动时从设置存储恢复清晰度与保存目录，让热键在截图页从没打开过的机器上也按对配置走
pub fn init_from_store(app: &tauri::AppHandle) {
    use std::sync::atomic::Ordering::SeqCst;

    if let Some(serde_json::Value::String(f)) =
        crate::hotkey::read_settings_value(app, "screenshot-format")
    {
        if f == JPEG || f == PNG {
            *format_cell().lock().unwrap() = f;
        }
    }
    if let Some(serde_json::Value::Number(q)) =
        crate::hotkey::read_settings_value(app, "screenshot-jpeg-quality")
    {
        JPEG_QUALITY.store(q.as_u64().unwrap_or(90).clamp(60, 100) as u32, SeqCst);
    }
    if let Some(serde_json::Value::String(d)) =
        crate::hotkey::read_settings_value(app, "screenshot-save-dir")
    {
        let d = d.trim().to_string();
        if !d.is_empty() {
            *dir_cell().lock().unwrap() = d;
        }
    }
}

#[tauri::command]
pub fn get_screenshot_options() -> ScreenshotOptions {
    ScreenshotOptions {
        format: current_format(),
        jpeg_quality: JPEG_QUALITY.load(Ordering::SeqCst),
        save_dir: saved_dir_raw(),
        default_dir: default_dir(),
        last: last_cell().lock().map(|g| g.clone()).unwrap_or(None),
        saved_count: SAVED_COUNT.load(Ordering::SeqCst),
    }
}

#[tauri::command]
pub fn set_screenshot_options(
    format: String,
    jpeg_quality: u32,
    save_dir: String,
) -> Result<ScreenshotOptions, String> {
    if format != PNG && format != JPEG {
        return Err("清晰度只能取 png 或 jpeg".to_string());
    }
    let dir = save_dir.trim();
    if !dir.is_empty() && Path::new(dir).exists() && !Path::new(dir).is_dir() {
        return Err(format!("保存目录不可用，该路径不是文件夹：{}", dir));
    }
    *format_cell().lock().unwrap() = format;
    *dir_cell().lock().unwrap() = dir.to_string();
    JPEG_QUALITY.store(jpeg_quality.clamp(60, 100), Ordering::SeqCst);
    Ok(get_screenshot_options())
}

/// 本地时间：SYSTEMTIME 直接给年月日，省掉时区与纪元换算。息屏助手也用它打时间戳。
#[cfg(windows)]
pub fn local_stamp() -> String {
    use windows_sys::Win32::Foundation::SYSTEMTIME;
    use windows_sys::Win32::System::SystemInformation::GetLocalTime;

    let mut st: SYSTEMTIME = unsafe { std::mem::zeroed() };
    unsafe { GetLocalTime(&mut st) };
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
        st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond
    )
}

#[cfg(not(windows))]
pub fn local_stamp() -> String {
    String::from("1970-01-01 00:00:00")
}

/// 同一秒内连拍时加序号，避免后一张静默覆盖前一张
pub(crate) fn unique_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let mut candidate = dir.join(format!("{}.{}", stem, ext));
    let mut n = 2;
    while candidate.exists() {
        candidate = dir.join(format!("{}_{}.{}", stem, n, ext));
        n += 1;
    }
    candidate
}

/// RGBA 丢 Alpha 转 RGB：JPEG 没有透明通道
fn to_rgb8(rgba: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(rgba.len() / 4 * 3);
    for px in rgba.chunks_exact(4) {
        out.extend_from_slice(&[px[0], px[1], px[2]]);
    }
    out
}

fn save_shot() -> Result<SavedShot, String> {
    #[cfg(windows)]
    {
        use image::ImageEncoder;
        use std::io::Write;

        let rc = crate::screen_pick::cursor_monitor_rect()?;
        let (rgba, w, h) = crate::screen_pick::grab_rect_rgba(&rc)?;

        let format = current_format();
        let dir = current_dir();
        let dir_path = Path::new(&dir);
        std::fs::create_dir_all(dir_path).map_err(|e| format!("创建截图目录失败: {e}"))?;

        let stamp = local_stamp();
        let stem = format!(
            "LunathBox_截图_{}",
            stamp.replace(' ', "_").replace(':', "-")
        );
        let ext = if format == PNG { "png" } else { "jpg" };
        let path = unique_path(dir_path, &stem, ext);

        let mut file = std::io::BufWriter::new(
            std::fs::File::create(&path).map_err(|e| format!("创建截图文件失败: {e}"))?,
        );
        if format == PNG {
            image::codecs::png::PngEncoder::new(&mut file)
                .write_image(&rgba, w, h, image::ExtendedColorType::Rgba8)
                .map_err(|e| format!("PNG 编码失败: {e}"))?;
        } else {
            let quality = JPEG_QUALITY.load(Ordering::SeqCst) as u8;
            let rgb = to_rgb8(&rgba);
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut file, quality)
                .write_image(&rgb, w, h, image::ExtendedColorType::Rgb8)
                .map_err(|e| format!("JPEG 编码失败: {e}"))?;
        }
        file.flush().map_err(|e| format!("写入截图失败: {e}"))?;
        drop(file);

        let shot = SavedShot {
            file_name: path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default(),
            full_path: path.to_string_lossy().replace('/', "\\"),
            width: w,
            height: h,
            size_bytes: std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
            saved_at: stamp,
            format,
        };
        *last_cell().lock().unwrap() = Some(shot.clone());
        SAVED_COUNT.fetch_add(1, Ordering::SeqCst);
        log::info!("截图已保存: {}", shot.full_path);
        Ok(shot)
    }
    #[cfg(not(windows))]
    {
        Err("快捷键截图仅支持 Windows".to_string())
    }
}

#[tauri::command]
pub async fn take_screenshot() -> Result<SavedShot, String> {
    tauri::async_runtime::spawn_blocking(save_shot)
        .await
        .map_err(|e| format!("截图线程异常: {e}"))?
}

/// 全局热键触发：不弹界面、不抢焦点。截图页在线时收到事件弹提示，离线时只留日志。
pub fn capture_by_hotkey(app: &tauri::AppHandle) {
    use tauri::Emitter;

    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || match save_shot() {
        Ok(shot) => {
            let _ = handle.emit("screenshot:saved", shot);
        }
        Err(e) => {
            log::warn!("快捷键截图失败: {}", e);
            let _ = handle.emit("screenshot:failed", e);
        }
    });
}

#[tauri::command]
pub fn open_screenshot_dir() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let dir = current_dir();
        std::fs::create_dir_all(&dir).map_err(|e| format!("创建截图目录失败: {e}"))?;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer.exe")
            .arg(&dir)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("打开截图目录失败: {e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("仅支持 Windows".to_string())
    }
}
