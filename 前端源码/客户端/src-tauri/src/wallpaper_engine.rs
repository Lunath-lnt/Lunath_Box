//! 桌面动态壁纸引擎
//!
//! 设计目标（用户需求）：
//! 1. 视频导入 + 分辨率转码导出（转码在前端用 canvas + MediaRecorder 完成，这里只负责落盘）；
//! 2. 播放帧率可限（引擎窗口按上限抽帧，默认跟随原始帧率，性能优先）；
//! 3. 四项性能策略：使用电池时 / 熄屏（锁屏）时 / 有应用全屏时 / 系统有其他声音时，
//!    每种条件可选 保持运行(keep) / 暂停(pause) / 停止(stop)；
//! 4. 极致优化：独立窗口（独立 WebView2 渲染进程，不占主窗口内存）、
//!    默认贴合桌面底层（挂到 Explorer 的 WorkerW 下，位于图标之下、不抢焦点）；
//! 5. 另一套组件：动态壁纸跑在自己的窗口里，主程序窗口关掉后仍可保留（keep_after_main_exit）。
//!
//! 与旧的「主界面动态背景」（video_bg.rs + main-layout 内联 video）互不影响：那条路是主窗口
//! 自己渲染的主界面背景，本模块是把视频放到桌面上、由独立窗口渲染的壁纸引擎。

use serde::{Deserialize, Serialize};
use std::io::Write;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

/// 引擎窗口 label（capabilities/default.json 必须登记，否则窗内无法调用 IPC）
pub const WINDOW_LABEL: &str = "wallpaper-engine";
/// 引擎窗口前端路由
pub const WINDOW_URL: &str = "/wallpaper-engine-window";
/// 引擎窗口的浏览器参数：允许无手势自动播放，并关掉一堆无关后台服务
const ENGINE_BROWSER_ARGS: &str = "--autoplay-policy=no-user-gesture-required --disable-background-networking --disable-client-side-phishing-detection --disable-component-update --disable-default-apps --disable-sync --disable-extensions";

/// 引擎设置；字段全部给默认值，旧配置文件缺字段也能读
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct WallpaperSettings {
    /// 引擎总开关
    pub enabled: bool,
    /// 视频文件绝对路径
    pub video_path: String,
    /// 帧率上限：0 = 跟随原始帧率（最省）
    pub fps_cap: u32,
    pub muted: bool,
    pub volume: f32,
    /// cover / contain / fill
    pub fit_mode: String,
    /// 启动程序时同时启动动态壁纸
    pub autostart_with_app: bool,
    /// 退出主程序时保留动态壁纸运行
    pub keep_after_main_exit: bool,
    /// 使用电池时：keep / pause / stop
    pub policy_battery: String,
    /// 熄屏（锁屏）时
    pub policy_locked: String,
    /// 有应用全屏时
    pub policy_fullscreen: String,
    /// 系统播放声音（其他应用出声）时
    pub policy_audio: String,
    /// 低功耗档：强制限帧 + WebView2 低内存档
    pub low_power: bool,
    /// 硬件加速解码（关闭可省显存，但 CPU 上升；默认开）
    pub hardware_accel: bool,
    /// 最近一次导出的目标目录
    pub last_export_dir: String,
}

impl Default for WallpaperSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            video_path: String::new(),
            fps_cap: 0,
            muted: true,
            volume: 0.6,
            fit_mode: "cover".to_string(),
            autostart_with_app: false,
            keep_after_main_exit: false,
            policy_battery: "pause".to_string(),
            policy_locked: "pause".to_string(),
            policy_fullscreen: "pause".to_string(),
            policy_audio: "keep".to_string(),
            low_power: false,
            hardware_accel: true,
            last_export_dir: String::new(),
        }
    }
}

static SETTINGS: Mutex<Option<WallpaperSettings>> = Mutex::new(None);

fn settings_path() -> Option<std::path::PathBuf> {
    dirs::config_dir().map(|d| d.join("LunathBox").join("wallpaper-engine.json"))
}

fn load_settings() -> WallpaperSettings {
    if let Some(s) = SETTINGS.lock().ok().and_then(|g| g.clone()) {
        return s;
    }
    let loaded = settings_path()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str::<WallpaperSettings>(&t).ok())
        .unwrap_or_default();
    if let Ok(mut g) = SETTINGS.lock() {
        *g = Some(loaded.clone());
    }
    loaded
}

fn store_settings(s: &WallpaperSettings) -> Result<(), String> {
    if let Some(p) = settings_path() {
        if let Some(dir) = p.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let text = serde_json::to_string_pretty(s).map_err(|e| e.to_string())?;
        std::fs::write(&p, text).map_err(|e| e.to_string())?;
    }
    if let Ok(mut g) = SETTINGS.lock() {
        *g = Some(s.clone());
    }
    Ok(())
}

/// 系统实时状态：引擎窗口每 3 秒拉一次，据此执行性能策略
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperSystemState {
    /// 是否在用电池
    pub on_battery: bool,
    /// 是否已锁屏 / 熄屏
    pub session_locked: bool,
    /// 是否有别的应用全屏（游戏）
    pub fullscreen_app: bool,
    /// 系统是否有声音在播放（默认输出设备峰值 > 阈值）
    pub audio_playing: bool,
}

#[tauri::command]
pub fn wallpaper_get_settings() -> WallpaperSettings {
    load_settings()
}

/// 保存设置；开启且有视频时顺带拉起引擎窗口，关闭则收起窗口
#[tauri::command]
pub fn wallpaper_save_settings(app: AppHandle, settings: WallpaperSettings) -> Result<(), String> {
    store_settings(&settings)?;
    if settings.enabled && !settings.video_path.is_empty() {
        let _ = ensure_window(&app);
    } else if let Some(w) = app.get_webview_window(WINDOW_LABEL) {
        let _ = w.hide();
    }
    notify_settings_changed(&app, &settings);
    Ok(())
}

/// 把最新设置广播给引擎窗口（避免窗口反复读文件）
fn notify_settings_changed(app: &AppHandle, settings: &WallpaperSettings) {
    use tauri::Emitter;
    let _ = app.emit("wallpaper-settings-changed", settings.clone());
}

/// 选择视频文件
#[tauri::command]
pub fn wallpaper_pick_video() -> Result<String, String> {
    let picked = rfd::FileDialog::new()
        .set_title("选择动态壁纸视频")
        .add_filter("视频", &["mp4", "webm", "mkv", "mov", "avi"])
        .pick_file();
    match picked {
        Some(p) => Ok(p.to_string_lossy().into_owned()),
        None => Err("未选择文件".to_string()),
    }
}

#[tauri::command]
pub fn wallpaper_open_engine(app: AppHandle) -> Result<(), String> {
    ensure_window(&app)?;
    if let Some(w) = app.get_webview_window(WINDOW_LABEL) {
        let _ = w.show();
    }
    Ok(())
}

#[tauri::command]
pub fn wallpaper_close_engine(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(WINDOW_LABEL) {
        let _ = w.close();
    }
    Ok(())
}

#[tauri::command]
pub fn wallpaper_engine_running(app: AppHandle) -> bool {
    app.get_webview_window(WINDOW_LABEL).is_some()
}

/// 引擎页面首帧就绪后调用：显示窗口并贴到桌面底层
#[tauri::command]
pub fn wallpaper_window_ready(app: AppHandle) -> Result<(), String> {
    let Some(win) = app.get_webview_window(WINDOW_LABEL) else {
        return Err("壁纸窗口不存在".to_string());
    };
    let _ = win.show();
    #[cfg(windows)]
    {
        if let Ok(h) = win.hwnd() {
            unsafe { attach_to_desktop(h.0 as isize) };
        }
    }
    Ok(())
}

#[tauri::command]
pub fn wallpaper_system_state() -> WallpaperSystemState {
    WallpaperSystemState {
        on_battery: system_on_battery(),
        session_locked: session_locked(),
        fullscreen_app: foreground_is_fullscreen(),
        audio_playing: system_audio_playing(),
    }
}

// ───────────────────────────── 窗口 ─────────────────────────────

fn ensure_window(app: &AppHandle) -> Result<(), String> {
    if app.get_webview_window(WINDOW_LABEL).is_some() {
        return Ok(());
    }
    let (w, h) = primary_monitor_size(app);
    let win = tauri::WebviewWindowBuilder::new(
        app,
        WINDOW_LABEL,
        tauri::WebviewUrl::App(WINDOW_URL.into()),
    )
    .title("Lunath Box 动态壁纸")
    .inner_size(w, h)
    .decorations(false)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .skip_taskbar(true)
    .shadow(false)
    .focused(false)
    .visible(false)
    .additional_browser_args(ENGINE_BROWSER_ARGS)
    .build()
    .map_err(|e| e.to_string())?;
    // 桌面壁纸窗口不该出现在 Alt+Tab / 任务栏里
    let _ = win.set_skip_taskbar(true);
    Ok(())
}

/// 主显示器逻辑尺寸（创建窗口用逻辑像素，Tauri 会按缩放换算）
fn primary_monitor_size(app: &AppHandle) -> (f64, f64) {
    if let Ok(Some(m)) = app.primary_monitor() {
        let size = m.size();
        let scale = m.scale_factor();
        return (size.width as f64 / scale, size.height as f64 / scale);
    }
    (1920.0, 1080.0)
}

/// App 启动时按设置决定是否拉起引擎（lib.rs setup 里调用）
pub fn autostart_if_needed(app: &AppHandle) {
    let s = load_settings();
    if s.enabled && s.autostart_with_app && !s.video_path.is_empty() {
        let _ = ensure_window(app);
    }
}

/// 主程序退出时是否要保留壁纸引擎（lib.rs 的 ExitRequested 里问）
pub fn keep_alive_on_exit() -> bool {
    let s = load_settings();
    s.enabled && s.keep_after_main_exit && !s.video_path.is_empty() && !s.video_path.is_empty()
}

// ───────────────────────── 视频导出（转码落盘） ─────────────────────────

static EXPORT_PATH: Mutex<Option<String>> = Mutex::new(None);

/// 选导出目标路径（默认放到视频目录）
#[tauri::command]
pub fn wallpaper_export_begin(default_name: String) -> Result<String, String> {
    let mut dialog = rfd::FileDialog::new()
        .set_title("导出转码后的壁纸视频")
        .set_file_name(&default_name);
    let s = load_settings();
    if !s.last_export_dir.is_empty() {
        dialog = dialog.set_directory(&s.last_export_dir);
    }
    let Some(path) = dialog.save_file() else {
        return Err("已取消".to_string());
    };
    let path_str = path.to_string_lossy().into_owned();
    // 先建空文件：后续 chunk 直接追加，避免用户中途取消留下半截文件在别的名字上
    std::fs::File::create(&path).map_err(|e| e.to_string())?;
    if let Some(dir) = path.parent() {
        let mut s = load_settings();
        s.last_export_dir = dir.to_string_lossy().into_owned();
        let _ = store_settings(&s);
    }
    if let Ok(mut g) = EXPORT_PATH.lock() {
        *g = Some(path_str.clone());
    }
    Ok(path_str)
}

/// 追加一段 base64 数据（前端分片发送，避免一次性把整段视频塞进 IPC）
#[tauri::command]
pub fn wallpaper_export_chunk(data: String) -> Result<(), String> {
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|e| e.to_string())?;
    let path = EXPORT_PATH
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .ok_or_else(|| "导出未开始".to_string())?;
    let mut f = std::fs::OpenOptions::new()
        .append(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    f.write_all(&bytes).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn wallpaper_export_finish() -> Result<String, String> {
    let path = EXPORT_PATH
        .lock()
        .ok()
        .and_then(|mut g| g.take())
        .ok_or_else(|| "导出未开始".to_string())?;
    let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    if size == 0 {
        let _ = std::fs::remove_file(&path);
        return Err("导出的文件是空的，转码失败".to_string());
    }
    Ok(path)
}

// ───────────────────────────── Win32 ─────────────────────────────

#[cfg(windows)]
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// 把窗口挂到桌面图标层之下：
/// 先让 Progman 生成一个 WorkerW（0x052C），再把窗口 SetParent 进去；
/// 找不到 WorkerW 时退化为「置底 + 不激活」，行为上仍是一张不打扰操作的背景。
#[cfg(windows)]
unsafe fn attach_to_desktop(hwnd: isize) {
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, FindWindowW, SendMessageTimeoutW, SetParent, SetWindowPos, ShowWindow,
        HWND_BOTTOM, SMTO_NORMAL, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_SHOWNOACTIVATE,
    };

    let hwnd = hwnd as HWND;
    let progman = FindWindowW(wide("Progman").as_ptr(), std::ptr::null());
    if !progman.is_null() {
        let mut result: usize = 0;
        SendMessageTimeoutW(
            progman,
            0x052C,
            0,
            0,
            SMTO_NORMAL,
            1000,
            &mut result as *mut usize as *mut _,
        );
    }

    // 找到挂着 SHELLDLL_DefView 的顶层窗口，它后面那个 WorkerW 才是壁纸层
    struct Ctx {
        defview_owner: HWND,
    }
    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> i32 {
        let ctx = &mut *(lparam as *mut Ctx);
        let defview = FindWindowExW(hwnd, std::ptr::null_mut(), wide("SHELLDLL_DefView").as_ptr(), std::ptr::null());
        if !defview.is_null() {
            ctx.defview_owner = hwnd;
            return 0; // 找到即可停
        }
        1
    }

    let mut ctx = Ctx {
        defview_owner: std::ptr::null_mut(),
    };
    windows_sys::Win32::UI::WindowsAndMessaging::EnumWindows(Some(enum_proc), &mut ctx as *mut Ctx as LPARAM);

    let workerw = FindWindowExW(
        std::ptr::null_mut(),
        ctx.defview_owner,
        wide("WorkerW").as_ptr(),
        std::ptr::null(),
    );
    if !workerw.is_null() {
        SetParent(hwnd, workerw);
        ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        SetWindowPos(
            hwnd,
            HWND_BOTTOM,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
        return;
    }
    // 退化路径：独立顶层窗口，沉到底部且不抢焦点
    SetWindowPos(
        hwnd,
        HWND_BOTTOM,
        0,
        0,
        0,
        0,
        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
    );
}

/// 是否在用电池（ACLineStatus = 0 且不是未知）
#[cfg(windows)]
fn system_on_battery() -> bool {
    use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    unsafe {
        let mut st: SYSTEM_POWER_STATUS = std::mem::zeroed();
        if GetSystemPowerStatus(&mut st) == 0 {
            return false;
        }
        st.ACLineStatus == 0
    }
}

#[cfg(not(windows))]
fn system_on_battery() -> bool {
    false
}

/// 锁屏 / 熄屏：锁屏时打不开输入桌面
#[cfg(windows)]
fn session_locked() -> bool {
    use windows_sys::Win32::System::StationsAndDesktops::{CloseDesktop, OpenInputDesktop, DESKTOP_READOBJECTS};
    unsafe {
        let desk = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
        if desk.is_null() {
            true
        } else {
            let _ = CloseDesktop(desk);
            false
        }
    }
}

#[cfg(not(windows))]
fn session_locked() -> bool {
    false
}

/// 前台窗口是否铺满它所在的显示器（且不是我们自己的窗口）
#[cfg(windows)]
fn foreground_is_fullscreen() -> bool {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId,
    };
    unsafe {
        let fg = GetForegroundWindow();
        if fg.is_null() {
            return false;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(fg, &mut pid);
        // 自己的窗口（含壁纸窗口、悬浮框）不算"有应用全屏"
        if pid == windows_sys::Win32::System::Threading::GetCurrentProcessId() {
            return false;
        }
        let mut rect: RECT = std::mem::zeroed();
        if GetWindowRect(fg, &mut rect) == 0 {
            return false;
        }
        let monitor = MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST);
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(monitor, &mut info) == 0 {
            return false;
        }
        rect.left <= info.rcMonitor.left
            && rect.top <= info.rcMonitor.top
            && rect.right >= info.rcMonitor.right
            && rect.bottom >= info.rcMonitor.bottom
    }
}

#[cfg(not(windows))]
fn foreground_is_fullscreen() -> bool {
    false
}

/// 默认输出设备上是否有声音（峰值 > 0.005）。
/// 用 WASAPI 的 IAudioMeterInformation 直接读表，不装钩子、不进音频流。
#[cfg(windows)]
fn system_audio_playing() -> bool {
    // IAudioMeterInformation 在 Endpoints 子模块下（features 里已开 Win32_Media_Audio_Endpoints）
    use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
    use windows::Win32::Media::Audio::{eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
    };
    unsafe {
        // Tauri 主线程可能已按别的模型初始化过 COM，重复初始化失败也无所谓
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let enumerator: IMMDeviceEnumerator =
            match CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) {
                Ok(e) => e,
                Err(_) => return false,
            };
        let device = match enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia) {
            Ok(d) => d,
            Err(_) => return false,
        };
        let meter: IAudioMeterInformation = match device.Activate(CLSCTX_ALL, None) {
            Ok(m) => m,
            Err(_) => return false,
        };
        meter.GetPeakValue().map(|v| v > 0.005).unwrap_or(false)
    }
}

#[cfg(not(windows))]
fn system_audio_playing() -> bool {
    false
}
