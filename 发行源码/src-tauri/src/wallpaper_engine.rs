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
use tauri::{AppHandle, Emitter, Manager};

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
    /// 视频文件绝对路径（实际播放的成品文件）
    pub video_path: String,
    /// 用户最初选择的源视频；改帧率时用它重新生成成品
    pub source_path: String,
    /// video_path 是否是预生成的成品（预转码后播放时不再实时抽帧）
    pub prepared: bool,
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
    /// 设置结构版本：0 = 13.0.x 及更早。用于一次性迁移旧默认值
    /// （旧版 contain 会在宽高比不符时留黑边，看起来像“壁纸被框在窗口里”）。
    pub settings_rev: u32,
}

impl Default for WallpaperSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            video_path: String::new(),
            source_path: String::new(),
            prepared: false,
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
            settings_rev: 0,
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
    let mut loaded = settings_path()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str::<WallpaperSettings>(&t).ok())
        .unwrap_or_default();
    // 13.0.x 及更早的默认填充是 contain：视频比例和屏幕不一致时四周留黑边，
    // 看起来就像“壁纸被关在窗口里”。升级到 13.1.0 后一次性改成 cover，
    // 之后用户再手动选 contain 会带 settingsRev=1，不再覆盖用户选择。
    if loaded.settings_rev < 1 {
        if loaded.fit_mode == "contain" {
            loaded.fit_mode = "cover".to_string();
        }
        loaded.settings_rev = 1;
        let _ = store_settings(&loaded);
    }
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
// 必须 async：同步命令在主线程执行，WebviewWindowBuilder::build() 又依赖主线程
// 事件循环完成 WebView2 初始化，两者互相等待，表现为导入视频后一直停在
// “处理视频…”、壁纸窗口永不显示。async 命令跑在 tokio 线程，建窗时主线程空出来。
#[tauri::command]
pub async fn wallpaper_save_settings(app: AppHandle, settings: WallpaperSettings) -> Result<(), String> {
    store_settings(&settings)?;
    if settings.enabled && !settings.video_path.is_empty() {
        let _ = ensure_window(&app);
    } else if let Some(w) = app.get_webview_window(WINDOW_LABEL) {
        let _ = w.hide();
        restore_desktop_wallpaper();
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
        .add_filter("常见视频格式", VIDEO_EXTENSIONS)
        .pick_file();
    match picked {
        Some(p) => Ok(p.to_string_lossy().into_owned()),
        None => Err("未选择文件".to_string()),
    }
}

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;

const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "webm", "mkv", "mov", "avi", "wmv", "flv", "m4v", "ts", "m2ts", "mts", "vob", "mpg",
    "mpeg", "3gp", "3g2", "asf", "rm", "rmvb",
];
const PREPARATION_CANCELLED: &str = "WALLPAPER_PREPARATION_CANCELLED";

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PreparedWallpaperVideo {
    pub video_path: String,
    pub converted: bool,
    pub cached: bool,
    /// true = 这是预生成成品（已复制/转码进 Lunath_Box_Wallpaper）
    pub prepared: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WallpaperPreparationProgress {
    stage: String,
    percent: Option<f64>,
}

#[derive(Default)]
struct PreparationState {
    cancelled: bool,
    child_id: Option<u32>,
}

static PREPARATION: Mutex<Option<Arc<Mutex<PreparationState>>>> = Mutex::new(None);

pub fn is_supported_video_extension(extension: &str) -> bool {
    VIDEO_EXTENSIONS.contains(
        &extension
            .trim_start_matches('.')
            .to_ascii_lowercase()
            .as_str(),
    )
}

fn validate_source(path: &Path) -> Result<std::fs::Metadata, String> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default();
    if !is_supported_video_extension(extension) {
        return Err(format!("不支持的视频格式：.{extension}"));
    }
    let metadata = std::fs::metadata(path).map_err(|error| format!("无法读取源视频：{error}"))?;
    if !metadata.is_file() {
        return Err("源路径不是视频文件".to_string());
    }
    Ok(metadata)
}

fn cache_path(cache_dir: &Path, source: &Path, metadata: &std::fs::Metadata) -> PathBuf {
    use sha2::{Digest, Sha256};
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    let identity = format!(
        "wallpaper-mp4-v1|{}|{}|{}",
        source.to_string_lossy(),
        metadata.len(),
        modified
    );
    cache_dir.join(format!("{:x}.mp4", Sha256::digest(identity.as_bytes())))
}

#[derive(Deserialize)]
struct ProbeOutput {
    #[serde(default)]
    streams: Vec<ProbeStream>,
    #[serde(default)]
    format: ProbeFormat,
    #[serde(default)]
    chapters: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
struct ProbeStream {
    codec_type: Option<String>,
    codec_name: Option<String>,
    profile: Option<String>,
    pix_fmt: Option<String>,
}

#[derive(Deserialize, Default)]
struct ProbeFormat {
    format_name: Option<String>,
}

fn bundled_tool(app: Option<&AppHandle>, name: &str) -> Option<PathBuf> {
    let file = format!("{name}.exe");
    let mut candidates = Vec::new();
    if let Some(app) = app {
        if let Ok(directory) = app.path().resource_dir() {
            for base in [
                directory.clone(),
                directory.join("resources"),
                directory.join("_up_").join("resources"),
            ] {
                candidates.push(base.join("binaries").join("ffmpeg").join(&file));
            }
        }
    }
    if let Ok(executable) = std::env::current_exe() {
        if let Some(directory) = executable.parent() {
            candidates.push(directory.join("binaries").join("ffmpeg").join(&file));
            candidates.push(
                directory
                    .join("resources")
                    .join("binaries")
                    .join("ffmpeg")
                    .join(&file),
            );
        }
    }
    candidates.into_iter().find(|path| path.is_file())
}

fn tool(app: Option<&AppHandle>, name: &str) -> PathBuf {
    bundled_tool(app, name).unwrap_or_else(|| PathBuf::from(name))
}

fn command(program: &Path) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    command
}

fn probe(app: Option<&AppHandle>, source: &Path) -> Result<ProbeOutput, String> {
    let output = command(&tool(app, "ffprobe"))
        .args([
            "-v",
            "error",
            "-show_streams",
            "-show_format",
            "-of",
            "json",
        ])
        .arg(source)
        .output()
        .map_err(|error| format!("无法启动 FFprobe（成品需附带 FFmpeg）：{error}"))?;
    if !output.status.success() {
        return Err(format!(
            "无法读取视频：{}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    serde_json::from_slice(&output.stdout).map_err(|error| format!("FFprobe 返回无效信息：{error}"))
}

fn probe_is_compatible(probe: &ProbeOutput) -> bool {
    let container = probe.format.format_name.as_deref().unwrap_or_default();
    let container_ok = container
        .split(',')
        .any(|name| matches!(name, "mp4" | "webm"));
    let video_ok = probe
        .streams
        .iter()
        .filter(|stream| stream.codec_type.as_deref() == Some("video"))
        .all(|stream| {
            let codec_ok = match container
                .split(',')
                .find(|name| matches!(*name, "mp4" | "webm"))
            {
                Some("webm") => matches!(stream.codec_name.as_deref(), Some("vp8") | Some("vp9")),
                _ => stream.codec_name.as_deref() == Some("h264"),
            };
            let pixel_ok = stream
                .pix_fmt
                .as_deref()
                .is_none_or(|format| format == "yuv420p");
            let profile_ok = stream.profile.as_deref() != Some("High 10");
            codec_ok && pixel_ok && profile_ok
        });
    let audio_ok = probe
        .streams
        .iter()
        .filter(|stream| stream.codec_type.as_deref() == Some("audio"))
        .all(|stream| {
            if container.split(',').any(|name| name == "webm") {
                matches!(stream.codec_name.as_deref(), Some("vorbis") | Some("opus"))
            } else {
                matches!(stream.codec_name.as_deref(), Some("aac") | Some("mp3"))
            }
        });
    container_ok
        && video_ok
        && audio_ok
        && probe.chapters.is_empty()
        && probe
            .streams
            .iter()
            .any(|stream| stream.codec_type.as_deref() == Some("video"))
}

fn output_is_compatible_mp4(app: Option<&AppHandle>, path: &Path) -> bool {
    if !path.is_file() || path.metadata().map(|item| item.len() == 0).unwrap_or(true) {
        return false;
    }
    probe(app, path)
        .map(|probe| probe_is_compatible(&probe))
        .unwrap_or(false)
}

fn active_preparation(cancel_previous: bool) -> Result<Arc<Mutex<PreparationState>>, String> {
    let mut slot = PREPARATION
        .lock()
        .map_err(|_| "视频准备状态不可用".to_string())?;
    if let Some(current) = slot.as_ref() {
        if let Ok(mut state) = current.lock() {
            if cancel_previous {
                state.cancelled = true;
                terminate_child(state.child_id);
            } else {
                return Err("已有视频转换正在进行".to_string());
            }
        }
    }
    let next = Arc::new(Mutex::new(PreparationState::default()));
    *slot = Some(next.clone());
    Ok(next)
}

#[cfg(windows)]
fn terminate_child(child_id: Option<u32>) {
    if let Some(id) = child_id {
        // 只终止本次记录的 FFmpeg 进程树，不碰用户原文件。
        let _ = command(Path::new("taskkill"))
            .args(["/PID", &id.to_string(), "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

#[cfg(not(windows))]
fn terminate_child(child_id: Option<u32>) {
    if let Some(id) = child_id {
        let _ = command(Path::new("kill"))
            .arg(id.to_string())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

fn preparation_cancelled(state: &Arc<Mutex<PreparationState>>) -> bool {
    state.lock().map(|state| state.cancelled).unwrap_or(true)
}

fn set_child(state: &Arc<Mutex<PreparationState>>, child_id: Option<u32>) {
    if let Ok(mut state) = state.lock() {
        state.child_id = child_id;
    }
}

fn emit_progress(app: Option<&AppHandle>, stage: &str, percent: Option<f64>) {
    if let Some(app) = app {
        let _ = app.emit(
            "wallpaper-video-preparation-progress",
            WallpaperPreparationProgress {
                stage: stage.to_string(),
                percent,
            },
        );
    }
}

fn wallpaper_library_dir() -> PathBuf {
    dirs::video_dir()
        .unwrap_or_else(|| dirs::config_dir().unwrap_or_default().join("LunathBox"))
        .join("Lunath_Box_Wallpaper")
}

fn sanitize_stem(raw: &str) -> String {
    let mut out: String = raw
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    out = out.trim().trim_end_matches('.').to_string();
    if out.chars().count() > 80 {
        out = out.chars().take(80).collect();
    }
    if out.is_empty() {
        out = "wallpaper".to_string();
    }
    out
}

/// 成品基础命名：{原名}.mp4 / {原名} (converted).mp4 / {原名} (fps-30).mp4。
/// 实际落盘前还会通过 `utils::fs_safe` 避开已存在的同名文件。
fn prepared_target_name(source: &Path, fps_cap: u32, converted: bool) -> String {
    let stem = sanitize_stem(
        source
            .file_stem()
            .and_then(|value| value.to_str())
            .unwrap_or("wallpaper"),
    );
    if fps_cap > 0 {
        format!("{stem} (fps-{fps_cap}).mp4")
    } else if converted {
        format!("{stem} (converted).mp4")
    } else {
        let extension = source
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or("mp4");
        format!("{stem}.{extension}")
    }
}

fn numbered_candidates(dir: &Path, file_name: &str) -> Vec<PathBuf> {
    let path = Path::new(file_name);
    let stem = path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or(file_name);
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| format!(".{value}"))
        .unwrap_or_default();
    let mut candidates = Vec::with_capacity(1001);
    candidates.push(dir.join(file_name));
    for index in 1..=1000u32 {
        candidates.push(dir.join(format!("{stem} ({index}){extension}")));
    }
    candidates
}

fn modified_at(path: &Path) -> Option<std::time::SystemTime> {
    std::fs::metadata(path).ok().and_then(|meta| meta.modified().ok())
}

fn up_to_date(target: &Path, source: &Path) -> bool {
    if !target.is_file() {
        return false;
    }
    match (modified_at(target), modified_at(source)) {
        (Some(t), Some(s)) => t >= s,
        _ => false,
    }
}

fn same_source_copy(candidate: &Path, source: &Path) -> bool {
    let Ok(candidate_meta) = std::fs::metadata(candidate) else {
        return false;
    };
    let Ok(source_meta) = std::fs::metadata(source) else {
        return false;
    };
    candidate_meta.len() == source_meta.len() && up_to_date(candidate, source)
}

fn find_reusable_library_copy(library: &Path, file_name: &str, source: &Path) -> Option<PathBuf> {
    for candidate in numbered_candidates(library, file_name) {
        if !candidate.is_file() {
            break;
        }
        if same_source_copy(&candidate, source) {
            return Some(candidate);
        }
    }
    None
}

fn copy_to_unique_library_file(
    source: &Path,
    library: &Path,
    file_name: &str,
) -> Result<PathBuf, String> {
    std::fs::create_dir_all(library).map_err(|error| format!("无法创建壁纸目录：{error}"))?;
    for _ in 0..32 {
        let dest = crate::utils::fs_safe::unique_file_path(library, file_name);
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&dest)
        {
            Ok(mut output) => {
                let result = (|| -> std::io::Result<()> {
                    let mut input = std::fs::File::open(source)?;
                    std::io::copy(&mut input, &mut output)?;
                    output.sync_all()
                })();
                drop(output);
                match result {
                    Ok(()) => return Ok(dest),
                    Err(error) => {
                        // 只清理本次 create_new 新建的半成品，不碰任何已有壁纸库文件。
                        let _ = std::fs::remove_file(&dest);
                        return Err(format!("复制到壁纸库失败：{error}"));
                    }
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(format!("复制到壁纸库失败：{error}")),
        }
    }
    Err("无法为壁纸分配不冲突的文件名".to_string())
}

/// 把源视频复制进壁纸库（同名同大小则复用），返回库内路径。
fn ensure_in_library(
    app: Option<&AppHandle>,
    source: &Path,
    library: &Path,
    force: bool,
) -> Result<PathBuf, String> {
    if source.parent() == Some(library) {
        return Ok(source.to_path_buf());
    }
    let file_name = source
        .file_name()
        .ok_or_else(|| "源视频没有文件名".to_string())?
        .to_string_lossy()
        .into_owned();
    if !force {
        if let Some(existing) = find_reusable_library_copy(library, &file_name, source) {
            return Ok(existing);
        }
    }
    emit_progress(app, "正在复制到壁纸库", None);
    copy_to_unique_library_file(source, library, &file_name)
}

fn prepare_video_with_cache(
    app: Option<&AppHandle>,
    source_path: String,
    force: bool,
    out_dir: PathBuf,
    cancel_previous: bool,
    fps_cap: u32,
) -> Result<PreparedWallpaperVideo, String> {
    let source = PathBuf::from(source_path);
    let metadata = validate_source(&source)?;
    let state = active_preparation(cancel_previous)?;
    let result = prepare_video_inner(app, &source, &metadata, force, &out_dir, fps_cap, &state);
    set_child(&state, None);
    if let Ok(mut slot) = PREPARATION.lock() {
        if slot
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, &state))
        {
            *slot = None;
        }
    }
    result
}

fn prepare_video_inner(
    app: Option<&AppHandle>,
    source: &Path,
    _metadata: &std::fs::Metadata,
    force: bool,
    library: &Path,
    fps_cap: u32,
    state: &Arc<Mutex<PreparationState>>,
) -> Result<PreparedWallpaperVideo, String> {
    if preparation_cancelled(state) {
        return Err(PREPARATION_CANCELLED.to_string());
    }
    std::fs::create_dir_all(library).map_err(|error| format!("无法创建壁纸目录：{error}"))?;
    emit_progress(app, "正在检查视频编码", None);
    let probe = probe(app, source)?;
    let working = ensure_in_library(app, source, library, force)?;
    if preparation_cancelled(state) {
        return Err(PREPARATION_CANCELLED.to_string());
    }

    let need_transcode = force || fps_cap > 0 || !probe_is_compatible(&probe);
    if !need_transcode {
        return Ok(PreparedWallpaperVideo {
            video_path: working.to_string_lossy().into_owned(),
            converted: false,
            cached: false,
            prepared: true,
        });
    }

    let output_name = prepared_target_name(&working, fps_cap, true);
    if !force {
        for candidate in numbered_candidates(library, &output_name) {
            if !candidate.is_file() {
                break;
            }
            if up_to_date(&candidate, &working) && output_is_compatible_mp4(app, &candidate) {
                return Ok(PreparedWallpaperVideo {
                    video_path: candidate.to_string_lossy().into_owned(),
                    converted: true,
                    cached: true,
                    prepared: true,
                });
            }
        }
    }

    let temporary = library.join(format!(
        ".{}.{}.partial.mp4",
        uuid::Uuid::new_v4(),
        std::process::id()
    ));
    let ffmpeg = tool(app, "ffmpeg");
    let stage = if fps_cap > 0 {
        format!("正在生成成品（fps-{fps_cap}）")
    } else {
        "正在生成成品（兼容 MP4）".to_string()
    };
    emit_progress(app, &stage, None);
    let mut command_builder = command(&ffmpeg);
    command_builder
        .args(["-hide_banner", "-nostdin", "-n", "-i"])
        .arg(&working)
        .args([
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-sn",
            "-dn",
            "-vf",
            "scale=trunc(iw/2)*2:trunc(ih/2)*2",
        ]);
    if fps_cap > 0 {
        let fps_value = fps_cap.to_string();
        command_builder.args(["-r", fps_value.as_str()]);
    }
    let mut child = command_builder
        .args([
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-profile:v",
            "high",
            "-level",
            "4.2",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-ac",
            "2",
            "-movflags",
            "+faststart",
            "-max_muxing_queue_size",
            "1024",
            "-progress",
            "pipe:1",
            "-nostats",
        ])
        .arg(&temporary)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("无法启动 FFmpeg（成品需附带 FFmpeg）：{error}"))?;
    set_child(state, Some(child.id()));

    let stderr = child.stderr.take();
    let stderr_reader = std::thread::spawn(move || {
        let mut buffer = Vec::new();
        if let Some(mut stderr) = stderr {
            let _ = stderr.read_to_end(&mut buffer);
        }
        String::from_utf8_lossy(&buffer).into_owned()
    });
    if let Some(stdout) = child.stdout.take() {
        use std::io::BufRead;
        let reader = std::io::BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            if preparation_cancelled(state) {
                let _ = child.kill();
                break;
            }
            if let Some(progress) = line.strip_prefix("progress=") {
                emit_progress(app, &format!("{stage}（{progress}）"), None);
            }
        }
    }
    let status = child
        .wait()
        .map_err(|error| format!("等待 FFmpeg 结束失败：{error}"));
    let stderr = stderr_reader.join().unwrap_or_default();
    let cancelled = preparation_cancelled(state);
    if cancelled {
        let _ = child.kill();
        terminate_child(Some(child.id()));
    }

    if cancelled || !status.map(|status| status.success()).unwrap_or(false) {
        // 仅删除本次 UUID 命名的受控临时文件；不删除源文件或任何已有成品。
        let _ = std::fs::remove_file(&temporary);
        return if cancelled {
            Err(PREPARATION_CANCELLED.to_string())
        } else {
            let detail = stderr
                .lines()
                .rev()
                .find(|line| !line.trim().is_empty())
                .unwrap_or("未知错误");
            Err(format!("视频转换失败，可重试：{detail}"))
        };
    }
    if !output_is_compatible_mp4(app, &temporary) {
        let _ = std::fs::remove_file(&temporary);
        return Err("转换结果未通过兼容校验，源视频保持不变，可重试".to_string());
    }
    let output = crate::utils::fs_safe::commit_unique_temp(&temporary, library, &output_name)
        .map_err(|error| format!("无法保存壁纸成品：{error}"))?;
    Ok(PreparedWallpaperVideo {
        video_path: output.to_string_lossy().into_owned(),
        converted: true,
        cached: false,
        prepared: true,
    })
}

#[tauri::command]
pub async fn wallpaper_prepare_video(
    app: AppHandle,
    path: String,
    force: Option<bool>,
    fps_cap: Option<u32>,
) -> Result<PreparedWallpaperVideo, String> {
    let cap = fps_cap.unwrap_or_else(|| load_settings().fps_cap);
    let library = wallpaper_library_dir();
    tauri::async_runtime::spawn_blocking(move || {
        prepare_video_with_cache(Some(&app), path, force.unwrap_or(false), library, true, cap)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn wallpaper_cancel_video_preparation() -> Result<(), String> {
    let current = PREPARATION
        .lock()
        .map_err(|_| "视频准备状态不可用".to_string())?
        .clone();
    if let Some(current) = current {
        let mut state = current
            .lock()
            .map_err(|_| "视频准备状态不可用".to_string())?;
        state.cancelled = true;
        terminate_child(state.child_id);
    }
    Ok(())
}

#[tauri::command]
// 同 wallpaper_save_settings：建窗必须在 async 线程上做，避免阻塞主线程事件循环。
pub async fn wallpaper_open_engine(app: AppHandle) -> Result<(), String> {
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
    // 关闭请求是异步的：等窗口真正销毁后再强制重绘一次桌面，
    // 避免壁纸层已移除但桌面仍停留在上一帧（看起来像壁纸没还原）。
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_millis(450));
        restore_desktop_wallpaper();
    });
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
        // setup 阶段事件循环还没启动，直接建窗会等不到主线程回调（窗口永远不出现）。
        // 放到后台线程延迟一点建，此时主循环已经在跑，建窗回调才能被处理。
        let handle = app.clone();
        std::thread::spawn(move || {
            for _ in 0..3 {
                std::thread::sleep(std::time::Duration::from_millis(1200));
                if handle.get_webview_window(WINDOW_LABEL).is_some() {
                    return;
                }
                if ensure_window(&handle).is_ok() {
                    return;
                }
            }
        });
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
    let source = load_settings().video_path;
    if !source.is_empty()
        && source
            .replace('/', "\\")
            .trim_end_matches('\\')
            .eq_ignore_ascii_case(path_str.replace('/', "\\").trim_end_matches('\\'))
    {
        return Err("不能覆盖原视频，请另选导出位置".to_string());
    }
    // 先建空文件：后续 chunk 直接追加，失败由 abort 清理，不留下半截文件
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
        Err(e) => {
            let _ = std::fs::remove_file(&path);
            return Err(format!("无法读取导出文件信息：{}", e));
        }
    };
    if size == 0 {
        let _ = std::fs::remove_file(&path);
        return Err("导出的文件是空的，转码失败".to_string());
    }
    Ok(path)
}

/// 取消/失败时清理本次导出的半截文件。
#[tauri::command]
pub fn wallpaper_export_abort() -> Result<(), String> {
    let path = EXPORT_PATH.lock().ok().and_then(|mut g| g.take());
    if let Some(path) = path {
        let _ = std::fs::remove_file(path);
    }
    Ok(())
}

// ───────────────────────────── Win32 ─────────────────────────────

#[cfg(windows)]
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// 引擎窗口关闭/隐藏后，强制桌面重画当前系统壁纸。
/// 壁纸窗口是挂在桌面图标层下的子窗口，销毁后部分系统不会立即重绘，
/// 表现为“停止壁纸后桌面被替换/黑屏没改回”。
#[cfg(windows)]
pub fn restore_desktop_wallpaper() {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SystemParametersInfoW, SPIF_SENDWININICHANGE, SPIF_UPDATEINIFILE, SPI_SETDESKWALLPAPER,
    };
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let wallpaper = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey("Control Panel\\Desktop")
        .and_then(|key| key.get_value::<String, _>("Wallpaper"))
        .unwrap_or_default();
    if wallpaper.trim().is_empty() {
        return;
    }
    let wide_path = wide(&wallpaper);
    unsafe {
        SystemParametersInfoW(
            SPI_SETDESKWALLPAPER,
            0,
            wide_path.as_ptr() as *mut _,
            SPIF_UPDATEINIFILE | SPIF_SENDWININICHANGE,
        );
    }
}

#[cfg(not(windows))]
pub fn restore_desktop_wallpaper() {}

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
        let defview = FindWindowExW(
            hwnd,
            std::ptr::null_mut(),
            wide("SHELLDLL_DefView").as_ptr(),
            std::ptr::null(),
        );
        if !defview.is_null() {
            ctx.defview_owner = hwnd;
            return 0; // 找到即可停
        }
        1
    }

    let mut ctx = Ctx {
        defview_owner: std::ptr::null_mut(),
    };
    windows_sys::Win32::UI::WindowsAndMessaging::EnumWindows(
        Some(enum_proc),
        &mut ctx as *mut Ctx as LPARAM,
    );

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
    use windows_sys::Win32::System::StationsAndDesktops::{
        CloseDesktop, OpenInputDesktop, DESKTOP_READOBJECTS,
    };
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
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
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
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator,
    };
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
        for key in [
            "fpsCap",
            "fitMode",
            "policyBattery",
            "keepAfterMainExit",
            "lastExportDir",
            "hardwareAccel",
        ] {
            assert!(
                text.contains(key),
                "JSON 应包含 camelCase 字段 {key}: {text}"
            );
        }
        for snake in ["fps_cap", "fit_mode", "policy_battery"] {
            assert!(
                !text.contains(snake),
                "JSON 不应出现 snake_case 字段 {snake}: {text}"
            );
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
        assert_eq!(
            WINDOW_LABEL, "wallpaper-engine",
            "label 须与 capabilities 登记一致"
        );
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

    /// 常见扩展名都能进入选择器，目录里的点不会被误当扩展名。
    #[test]
    fn supported_video_extensions_cover_common_containers() {
        for extension in VIDEO_EXTENSIONS {
            assert!(is_supported_video_extension(extension));
            assert!(is_supported_video_extension(
                &extension.to_ascii_uppercase()
            ));
        }
        assert!(!is_supported_video_extension("jpg"));
        assert!(!is_supported_video_extension(""));
    }

    /// 缓存文件由源路径、大小和修改时间共同决定，源文件变化必须换缓存。
    #[test]
    fn cache_path_changes_when_source_identity_changes() {
        let dir = std::path::Path::new("C:/cache");
        let source = std::path::Path::new("C:/videos/wallpaper.mkv");
        let meta = std::fs::metadata(source).unwrap_or_else(|_| {
            std::fs::metadata(std::env::current_exe().expect("测试可执行文件应存在"))
                .expect("测试可执行文件应可读")
        });
        let a = cache_path(dir, source, &meta);
        let b = cache_path(dir, std::path::Path::new("C:/videos/other.mkv"), &meta);
        assert_ne!(a, b);
        assert_eq!(a.extension().and_then(|e| e.to_str()), Some("mp4"));
    }

    #[test]
    fn wallpaper_import_never_overwrites_existing_library_file() {
        let root = TempDir::new("wallpaper-import");
        let library = root.path().join("library");
        let source_dir = root.path().join("source");
        std::fs::create_dir_all(&library).unwrap();
        std::fs::create_dir_all(&source_dir).unwrap();

        let existing = library.join("clip.mp4");
        let source = source_dir.join("clip.mp4");
        std::fs::write(&existing, b"existing-wallpaper").unwrap();
        std::fs::write(&source, b"new-wallpaper-source").unwrap();

        let imported = ensure_in_library(None, &source, &library, false)
            .expect("同名冲突时应生成不冲突名称");
        assert_eq!(imported.file_name().unwrap(), "clip (1).mp4");
        assert_eq!(
            std::fs::read(&existing).unwrap(),
            b"existing-wallpaper",
            "已有壁纸库文件绝不能被覆盖或删除"
        );
        assert_eq!(std::fs::read(&imported).unwrap(), b"new-wallpaper-source");

        let reused = ensure_in_library(None, &source, &library, false)
            .expect("相同源再次导入应复用已有副本");
        assert_eq!(reused, imported);

        let forced = ensure_in_library(None, &source, &library, true)
            .expect("强制重新导入也应生成新的不冲突名称");
        assert_eq!(forced.file_name().unwrap(), "clip (2).mp4");
        assert_eq!(std::fs::read(&existing).unwrap(), b"existing-wallpaper");
        assert_eq!(std::fs::read(&imported).unwrap(), b"new-wallpaper-source");
    }

    #[test]
    fn wallpaper_fps_output_uses_unique_name_without_overwriting_library() {
        let root = TempDir::new("wallpaper-fps");
        let library = root.path().join("library");
        std::fs::create_dir_all(&library).unwrap();
        let source = Path::new("C:/videos/clip.mp4");
        let base_name = prepared_target_name(source, 30, true);
        assert_eq!(base_name, "clip (fps-30).mp4");

        let existing = library.join(&base_name);
        let existing_numbered = library.join("clip (fps-30) (1).mp4");
        std::fs::write(&existing, b"existing-fps-output").unwrap();
        std::fs::write(&existing_numbered, b"existing-numbered-output").unwrap();

        let temp = library.join(".new-output.partial.mp4");
        std::fs::write(&temp, b"new-fps-output").unwrap();
        let saved = crate::utils::fs_safe::commit_unique_temp(&temp, &library, &base_name)
            .expect("改帧率成品应使用不冲突名称");
        assert_eq!(saved.file_name().unwrap(), "clip (fps-30) (2).mp4");
        assert_eq!(std::fs::read(&existing).unwrap(), b"existing-fps-output");
        assert_eq!(
            std::fs::read(&existing_numbered).unwrap(),
            b"existing-numbered-output"
        );
        assert_eq!(std::fs::read(&saved).unwrap(), b"new-fps-output");
        assert!(!temp.exists());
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

        let err =
            wallpaper_export_chunk("!!!not-base64!!!".to_string()).expect_err("非法 base64 应报错");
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

        let err = wallpaper_export_chunk("aGVsbG8=".to_string()).expect_err("未开始导出时应报错");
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
