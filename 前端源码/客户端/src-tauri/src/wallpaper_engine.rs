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
/// 引擎窗口浏览器参数必须与其它 WebView2 窗口完全一致（单一事实来源见 crate::WEBVIEW_BROWSER_ARGS）
const ENGINE_BROWSER_ARGS: &str = crate::WEBVIEW_BROWSER_ARGS;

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
    s.enabled && s.keep_after_main_exit && !s.video_path.is_empty()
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
    // metadata 读取失败 ≠ 文件为空：前者状态未知（可能根本不存在或暂时不可访问），
    // 不能谎报「转码失败」，更不能删文件；只有确认 0 字节才判转码失败并清理空文件
    let size = match std::fs::metadata(&path) {
        Ok(m) => m.len(),
        Err(e) => return Err(format!("无法读取导出文件信息：{}", e)),
    };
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// 用到进程内全局状态（SETTINGS / EXPORT_PATH）的用例统一拿这把锁，
    /// 并配合 Restore 守卫把状态恢复原样（断言失败 panic 也会恢复）。
    static STATE_LOCK: Mutex<()> = Mutex::new(());
    static DIR_SEQ: AtomicUsize = AtomicUsize::new(0);

    fn lock_state() -> std::sync::MutexGuard<'static, ()> {
        STATE_LOCK.lock().unwrap_or_else(|e| e.into_inner())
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

    /// 在 std::env::temp_dir() 下建独立子目录，测试结束自行清理
    struct TempDir(std::path::PathBuf);
    impl TempDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "lunathbox_wallpaper_test_{}_{}_{}",
                tag,
                std::process::id(),
                DIR_SEQ.fetch_add(1, Ordering::SeqCst)
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).expect("创建临时目录应成功");
            Self(dir)
        }
        fn path(&self) -> &std::path::Path {
            &self.0
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// 默认值就是设置面板的初始状态：默认关、默认静音、三个省电策略暂停、出声时保持
    #[test]
    fn default_settings_match_documented_defaults() {
        let s = WallpaperSettings::default();
        assert!(!s.enabled, "默认不启用引擎");
        assert!(s.video_path.is_empty(), "默认没有视频");
        assert_eq!(s.fps_cap, 0, "0 = 跟随原始帧率");
        assert!(s.muted, "默认静音");
        assert!((s.volume - 0.6).abs() < f32::EPSILON);
        assert_eq!(s.fit_mode, "cover");
        assert!(!s.autostart_with_app);
        assert!(!s.keep_after_main_exit);
        assert_eq!(s.policy_battery, "pause");
        assert_eq!(s.policy_locked, "pause");
        assert_eq!(s.policy_fullscreen, "pause");
        assert_eq!(s.policy_audio, "keep");
        assert!(!s.low_power);
        assert!(s.hardware_accel);
        assert!(s.last_export_dir.is_empty());
    }

    /// 配置文件字段是 camelCase（与前端 LazyStore / settings 一致），往返序列化不丢字段
    #[test]
    fn settings_json_uses_camel_case_and_round_trips() {
        let s = WallpaperSettings {
            enabled: true,
            video_path: "C:\\videos\\a.mp4".to_string(),
            fps_cap: 30,
            policy_battery: "stop".to_string(),
            ..Default::default()
        };

        let text = serde_json::to_string(&s).expect("序列化应成功");
        for key in ["fpsCap", "fitMode", "policyBattery", "keepAfterMainExit", "lastExportDir", "hardwareAccel"] {
            assert!(text.contains(key), "JSON 应包含 camelCase 字段 {key}: {text}");
        }
        for snake in ["fps_cap", "fit_mode", "policy_battery"] {
            assert!(!text.contains(snake), "JSON 不应出现 snake_case 字段 {snake}: {text}");
        }

        let back: WallpaperSettings = serde_json::from_str(&text).expect("反序列化应成功");
        assert_eq!(
            serde_json::to_string(&back).unwrap(),
            text,
            "往返序列化应无损"
        );
    }

    /// 旧配置缺字段时用默认值补全：只写 enabled / videoPath 的半截配置也能安全读入
    #[test]
    fn settings_json_missing_fields_fall_back_to_defaults() {
        let s: WallpaperSettings =
            serde_json::from_str(r#"{"enabled":true,"videoPath":"D:/v.mp4"}"#)
                .expect("缺字段配置应能读入");
        assert!(s.enabled);
        assert_eq!(s.video_path, "D:/v.mp4");
        let d = WallpaperSettings::default();
        assert_eq!(s.fps_cap, d.fps_cap);
        assert_eq!(s.muted, d.muted);
        assert_eq!(s.policy_battery, d.policy_battery);
        assert_eq!(s.policy_audio, d.policy_audio);
        assert_eq!(s.hardware_accel, d.hardware_accel);
    }

    /// 多余字段（未来版本或前端附加字段）不应导致读取失败
    #[test]
    fn settings_json_ignores_unknown_fields() {
        let s: WallpaperSettings =
            serde_json::from_str(r#"{"enabled":false,"someFutureField":{"a":1}}"#)
                .expect("未知字段不应导致解析失败");
        assert!(!s.enabled);
    }

    /// 引擎窗口 label / 路由 / 浏览器参数是与前端、capabilities/default.json 的三方契约
    #[test]
    fn window_label_url_and_browser_args_match_frontend_contract() {
        assert_eq!(WINDOW_LABEL, "wallpaper-engine", "label 须与 capabilities 登记一致");
        assert_eq!(WINDOW_URL, "/wallpaper-engine-window");
        // 浏览器参数是全窗口一致的硬契约（WebView2 环境共享，参数不一致会导致窗口创建失败），
        // 必须逐字符相等，只验 contains 会漏掉多余/缺失/顺序错误的参数
        assert_eq!(
            ENGINE_BROWSER_ARGS,
            "--disable-features=MediaSessionService,HardwareMediaKeyHandling,msWebOOUI,msPdfOOUI,msSmartScreenProtection,msEdgeAutofill,msEdgeShopping,msEdgeWallet --autoplay-policy=no-user-gesture-required --disable-background-networking --disable-client-side-phishing-detection --disable-component-update --disable-default-apps --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-extensions --disable-sync",
            "引擎窗口浏览器参数必须与其它窗口逐字符一致"
        );
        assert!(
            ENGINE_BROWSER_ARGS.contains("--autoplay-policy=no-user-gesture-required"),
            "壁纸视频需无手势自动播放: {ENGINE_BROWSER_ARGS}"
        );
    }

    /// wide() 输出 UTF-16 且以 NUL 结尾（Win32 宽字符串约定）
    #[cfg(windows)]
    #[test]
    fn wide_encodes_utf16_with_trailing_null() {
        assert_eq!(wide(""), vec![0]);
        assert_eq!(wide("AB"), vec![65, 66, 0]);
        assert_eq!(wide("中"), vec![0x4E2D, 0]);
    }

    /// keep_alive_on_exit = 启用 && 保留开关 && 有视频，三个条件缺一不可
    #[test]
    fn keep_alive_on_exit_requires_enabled_keep_flag_and_video() {
        let _g = lock_state();
        let saved = SETTINGS.lock().unwrap_or_else(|e| e.into_inner()).take();
        let _restore = Restore(Some(move || {
            *SETTINGS.lock().unwrap_or_else(|e| e.into_inner()) = saved;
        }));

        let mut s = WallpaperSettings::default();
        *SETTINGS.lock().unwrap_or_else(|e| e.into_inner()) = Some(s.clone());
        assert!(!keep_alive_on_exit(), "默认关闭");

        s.enabled = true;
        s.keep_after_main_exit = true;
        s.video_path = "D:/v.mp4".to_string();
        *SETTINGS.lock().unwrap_or_else(|e| e.into_inner()) = Some(s.clone());
        assert!(keep_alive_on_exit(), "启用 + 保留 + 有视频时退出应保留");

        s.keep_after_main_exit = false;
        *SETTINGS.lock().unwrap_or_else(|e| e.into_inner()) = Some(s.clone());
        assert!(!keep_alive_on_exit(), "未开保留开关时不保留");

        s.keep_after_main_exit = true;
        s.video_path = String::new();
        *SETTINGS.lock().unwrap_or_else(|e| e.into_inner()) = Some(s);
        assert!(!keep_alive_on_exit(), "没有视频时不保留");
    }

    /// 导出分片：base64 解码后按序追加到导出文件
    #[test]
    fn export_chunk_appends_decoded_bytes_in_order() {
        use base64::Engine as _;
        let _g = lock_state();
        let dir = TempDir::new("chunk");
        let file = dir.path().join("out.mp4");

        let saved = EXPORT_PATH.lock().unwrap_or_else(|e| e.into_inner()).take();
        let _restore = Restore(Some(move || {
            *EXPORT_PATH.lock().unwrap_or_else(|e| e.into_inner()) = saved;
        }));
        std::fs::File::create(&file).expect("创建导出文件应成功");
        *EXPORT_PATH.lock().unwrap_or_else(|e| e.into_inner()) =
            Some(file.to_string_lossy().into_owned());

        let enc = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
        wallpaper_export_chunk(enc(b"hello")).expect("第一片应写入");
        wallpaper_export_chunk(enc(&[0u8, 1, 255])).expect("二进制片应写入");
        wallpaper_export_chunk(enc(b"world")).expect("第三片应写入");

        let bytes = std::fs::read(&file).expect("读取导出文件应成功");
        let mut expect = b"hello".to_vec();
        expect.extend_from_slice(&[0u8, 1, 255]);
        expect.extend_from_slice(b"world");
        assert_eq!(bytes, expect, "分片应按序完整拼接");
    }

    /// 非法 base64 直接报错，且不落盘
    #[test]
    fn export_chunk_rejects_invalid_base64() {
        let _g = lock_state();
        let dir = TempDir::new("badbase64");
        let file = dir.path().join("out.mp4");

        let saved = EXPORT_PATH.lock().unwrap_or_else(|e| e.into_inner()).take();
        let _restore = Restore(Some(move || {
            *EXPORT_PATH.lock().unwrap_or_else(|e| e.into_inner()) = saved;
        }));
        std::fs::File::create(&file).expect("创建导出文件应成功");
        *EXPORT_PATH.lock().unwrap_or_else(|e| e.into_inner()) =
            Some(file.to_string_lossy().into_owned());

        let err = wallpaper_export_chunk("!!!not-base64!!!".to_string())
            .expect_err("非法 base64 应报错");
        assert!(!err.is_empty());
        assert_eq!(
            std::fs::read(&file).unwrap(),
            Vec::<u8>::new(),
            "非法数据不应写入文件"
        );
    }

    /// 没点「开始导出」就发分片：报「导出未开始」
    #[test]
    fn export_chunk_before_begin_reports_not_started() {
        let _g = lock_state();
        let saved = EXPORT_PATH.lock().unwrap_or_else(|e| e.into_inner()).take();
        let _restore = Restore(Some(move || {
            *EXPORT_PATH.lock().unwrap_or_else(|e| e.into_inner()) = saved;
        }));
        *EXPORT_PATH.lock().unwrap_or_else(|e| e.into_inner()) = None;

        let err = wallpaper_export_chunk("aGVsbG8=".to_string())
            .expect_err("未开始导出时应报错");
        assert!(err.contains("导出未开始"), "错误信息应说明原因: {err}");
    }

    /// 转码失败（0 字节）：报错并删掉空文件
    #[test]
    fn export_finish_removes_empty_file_and_reports_failure() {
        let _g = lock_state();
        let dir = TempDir::new("empty");
        let file = dir.path().join("empty.mp4");

        let saved = EXPORT_PATH.lock().unwrap_or_else(|e| e.into_inner()).take();
        let _restore = Restore(Some(move || {
            *EXPORT_PATH.lock().unwrap_or_else(|e| e.into_inner()) = saved;
        }));
        std::fs::File::create(&file).expect("创建空文件应成功");
        *EXPORT_PATH.lock().unwrap_or_else(|e| e.into_inner()) =
            Some(file.to_string_lossy().into_owned());

        let err = wallpaper_export_finish().expect_err("空文件应判为失败");
        assert!(err.contains("空"), "错误信息应说明文件为空: {err}");
        assert!(!file.exists(), "空文件应被清理");
    }

    /// metadata 读取失败（如文件根本不存在）不能混同「文件为空」：
    /// 应报读取失败而不是转码失败，也不得触发删除
    #[test]
    fn export_finish_distinguishes_metadata_failure_from_empty_file() {
        let _g = lock_state();
        let dir = TempDir::new("metafail");
        let file = dir.path().join("missing.mp4");

        let saved = EXPORT_PATH.lock().unwrap_or_else(|e| e.into_inner()).take();
        let _restore = Restore(Some(move || {
            *EXPORT_PATH.lock().unwrap_or_else(|e| e.into_inner()) = saved;
        }));
        // 故意不创建文件：metadata() 会失败，与「0 字节」是两种不同状态
        *EXPORT_PATH.lock().unwrap_or_else(|e| e.into_inner()) =
            Some(file.to_string_lossy().into_owned());

        let err = wallpaper_export_finish().expect_err("metadata 失败应判为失败");
        assert!(
            err.contains("无法读取导出文件信息"),
            "metadata 失败应报读取错误而非转码失败: {err}"
        );
        assert!(
            !err.contains("转码失败"),
            "metadata 失败不得混同「文件为空，转码失败」: {err}"
        );
    }

    /// 正常导出：返回路径、清掉「导出中」标记（再次 finish 报未开始）
    #[test]
    fn export_finish_returns_path_and_clears_pending_export() {
        let _g = lock_state();
        let dir = TempDir::new("finish");
        let file = dir.path().join("ok.mp4");

        let saved = EXPORT_PATH.lock().unwrap_or_else(|e| e.into_inner()).take();
        let _restore = Restore(Some(move || {
            *EXPORT_PATH.lock().unwrap_or_else(|e| e.into_inner()) = saved;
        }));
        std::fs::write(&file, b"data").expect("写入导出内容应成功");
        *EXPORT_PATH.lock().unwrap_or_else(|e| e.into_inner()) =
            Some(file.to_string_lossy().into_owned());

        let got = wallpaper_export_finish().expect("有内容时应成功");
        assert_eq!(got, file.to_string_lossy().into_owned());
        assert!(file.exists(), "正常导出不应删除文件");
        let err = wallpaper_export_finish().expect_err("结束后应无待完成导出");
        assert!(err.contains("导出未开始"), "错误信息应说明原因: {err}");
    }
}

