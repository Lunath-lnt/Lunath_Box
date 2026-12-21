// 自 display_filter.rs 拆出：滤镜应用 Tauri 命令与协调层封装

use super::*;

// ─── Tauri commands ───

#[tauri::command]
pub async fn get_displays() -> Result<Vec<DisplayInfo>, String> {
    #[cfg(target_os = "windows")]
    {
        let displays = tauri::async_runtime::spawn_blocking(enumerate_displays_inner)
            .await
            .map_err(|e| format!("枚举显示器失败: {}", e))?;

        if !displays.is_empty() && displays.iter().all(|d| d.width <= 0 || d.height <= 0) {
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            let retry = tauri::async_runtime::spawn_blocking(enumerate_displays_inner)
                .await
                .map_err(|e| format!("枚举显示器重试失败: {}", e))?;
            if retry.iter().any(|d| d.width > 0 && d.height > 0) {
                return Ok(retry);
            }
        }
        Ok(displays)
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("此功能仅支持 Windows 系统".to_string())
    }
}

/// 单个显示器的当前模式信息（含权威刷新率与物理位置），供屏幕检测按窗口所在屏匹配。
#[derive(serde::Serialize)]
pub struct ScreenModeInfo {
    pub device_name: String,
    pub model: String,
    pub is_primary: bool,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub refresh_rate: u32,
    pub bits_per_pixel: u32,
    pub color_depth: Option<u32>,
    pub color_encoding: Option<String>,
    pub output_technology: Option<String>,
    pub hdr_supported: Option<bool>,
    pub hdr_enabled: Option<bool>,
    pub wide_color_enabled: Option<bool>,
}

/// 枚举所有活动显示器的当前刷新率（EnumDisplaySettingsW 权威值）与物理边界。
/// 屏幕检测的 rAF 实测在混合刷新率多屏下会被 DWM 锁到主屏节奏而失准，
/// 用此命令拿到窗口所在屏的"设置刷新率"作为对照基准。
#[tauri::command]
pub async fn get_screen_modes() -> Result<Vec<ScreenModeInfo>, String> {
    #[cfg(target_os = "windows")]
    {
        let list = tauri::async_runtime::spawn_blocking(enumerate_screen_modes_inner)
            .await
            .map_err(|e| format!("枚举显示器失败: {}", e))?;
        Ok(list)
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("此功能仅支持 Windows 系统".to_string())
    }
}

#[cfg(target_os = "windows")]
fn enumerate_screen_modes_inner() -> Vec<ScreenModeInfo> {
    use std::collections::HashMap;
    use windows_sys::Win32::Graphics::Gdi::{
        EnumDisplayMonitors, EnumDisplaySettingsW, GetMonitorInfoW, DEVMODEW,
        ENUM_CURRENT_SETTINGS, HDC, HMONITOR, MONITORINFOEXW,
    };

    struct Data {
        items: Vec<ScreenModeInfo>,
        advanced: HashMap<String, AdvancedDisplayInfo>,
    }

    unsafe extern "system" fn proc(
        hmonitor: HMONITOR,
        _hdc: HDC,
        _rect: *mut windows_sys::Win32::Foundation::RECT,
        lparam: isize,
    ) -> i32 {
        let data = &mut *(lparam as *mut Data);
        let mut info: MONITORINFOEXW = std::mem::zeroed();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(hmonitor, &mut info as *mut _ as *mut _) != 0 {
            let device_name = String::from_utf16_lossy(
                &info.szDevice[..info
                    .szDevice
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(info.szDevice.len())],
            );
            let x = info.monitorInfo.rcMonitor.left;
            let y = info.monitorInfo.rcMonitor.top;
            let width = info.monitorInfo.rcMonitor.right - x;
            let height = info.monitorInfo.rcMonitor.bottom - y;
            let is_primary = (info.monitorInfo.dwFlags & 1) != 0;

            let mut refresh_rate = 0u32;
            let mut bits_per_pixel = 0u32;
            let wide: Vec<u16> = device_name
                .encode_utf16()
                .chain(std::iter::once(0))
                .collect();
            let mut dm: DEVMODEW = std::mem::zeroed();
            dm.dmSize = std::mem::size_of::<DEVMODEW>() as u16;
            if EnumDisplaySettingsW(wide.as_ptr(), ENUM_CURRENT_SETTINGS, &mut dm) != 0 {
                refresh_rate = dm.dmDisplayFrequency as u32;
                bits_per_pixel = dm.dmBitsPerPel;
            }

            let model = get_monitor_model_name(&device_name);
            let advanced = data.advanced.get(&device_name).cloned().unwrap_or_default();
            data.items.push(ScreenModeInfo {
                device_name,
                model,
                is_primary,
                x,
                y,
                width,
                height,
                refresh_rate,
                bits_per_pixel,
                color_depth: advanced.color_depth,
                color_encoding: advanced.color_encoding,
                output_technology: advanced.output_technology,
                hdr_supported: advanced.hdr_supported,
                hdr_enabled: advanced.hdr_enabled,
                wide_color_enabled: advanced.wide_color_enabled,
            });
        }
        1
    }

    let mut data = Data {
        items: Vec::new(),
        advanced: query_advanced_display_info(),
    };
    unsafe {
        EnumDisplayMonitors(
            std::ptr::null_mut(),
            std::ptr::null(),
            Some(proc),
            &mut data as *mut _ as isize,
        );
    }
    data.items
}

#[cfg(target_os = "windows")]
#[derive(Clone, Default)]
struct AdvancedDisplayInfo {
    color_depth: Option<u32>,
    color_encoding: Option<String>,
    output_technology: Option<String>,
    hdr_supported: Option<bool>,
    hdr_enabled: Option<bool>,
    wide_color_enabled: Option<bool>,
}

#[cfg(target_os = "windows")]
fn query_advanced_display_info() -> std::collections::HashMap<String, AdvancedDisplayInfo> {
    use std::collections::HashMap;
    use windows_sys::Win32::Devices::Display::{
        DisplayConfigGetDeviceInfo, GetDisplayConfigBufferSizes, QueryDisplayConfig,
        DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO,
        DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO,
        DISPLAYCONFIG_MODE_INFO, DISPLAYCONFIG_PATH_INFO, DISPLAYCONFIG_SOURCE_DEVICE_NAME,
        QDC_ONLY_ACTIVE_PATHS,
    };
    use windows_sys::Win32::Graphics::Gdi::{
        DISPLAYCONFIG_COLOR_ENCODING_INTENSITY, DISPLAYCONFIG_COLOR_ENCODING_RGB,
        DISPLAYCONFIG_COLOR_ENCODING_YCBCR420, DISPLAYCONFIG_COLOR_ENCODING_YCBCR422,
        DISPLAYCONFIG_COLOR_ENCODING_YCBCR444,
    };

    let mut result = HashMap::new();
    let mut path_count = 0u32;
    let mut mode_count = 0u32;
    let status = unsafe {
        GetDisplayConfigBufferSizes(
            QDC_ONLY_ACTIVE_PATHS,
            &mut path_count,
            &mut mode_count,
        )
    };
    if status != 0 || path_count == 0 {
        return result;
    }

    let mut paths: Vec<DISPLAYCONFIG_PATH_INFO> =
        vec![unsafe { std::mem::zeroed() }; path_count as usize];
    let mut modes: Vec<DISPLAYCONFIG_MODE_INFO> =
        vec![unsafe { std::mem::zeroed() }; mode_count as usize];
    let status = unsafe {
        QueryDisplayConfig(
            QDC_ONLY_ACTIVE_PATHS,
            &mut path_count,
            paths.as_mut_ptr(),
            &mut mode_count,
            modes.as_mut_ptr(),
            std::ptr::null_mut(),
        )
    };
    if status != 0 {
        return result;
    }

    for path in paths.into_iter().take(path_count as usize) {
        let mut source_name: DISPLAYCONFIG_SOURCE_DEVICE_NAME = unsafe { std::mem::zeroed() };
        source_name.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME;
        source_name.header.size = std::mem::size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32;
        source_name.header.adapterId = path.sourceInfo.adapterId;
        source_name.header.id = path.sourceInfo.id;
        if unsafe { DisplayConfigGetDeviceInfo(&mut source_name.header) } != 0 {
            continue;
        }
        let device_len = source_name
            .viewGdiDeviceName
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(source_name.viewGdiDeviceName.len());
        let device_name = String::from_utf16_lossy(&source_name.viewGdiDeviceName[..device_len]);
        if device_name.is_empty() {
            continue;
        }

        let mut info = AdvancedDisplayInfo {
            output_technology: Some(output_technology_name(path.targetInfo.outputTechnology)),
            ..Default::default()
        };
        let mut advanced: DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO = unsafe { std::mem::zeroed() };
        advanced.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO;
        advanced.header.size = std::mem::size_of::<DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO>() as u32;
        advanced.header.adapterId = path.targetInfo.adapterId;
        advanced.header.id = path.targetInfo.id;
        if unsafe { DisplayConfigGetDeviceInfo(&mut advanced.header) } == 0 {
            let flags = unsafe { advanced.Anonymous.value };
            info.hdr_supported = Some((flags & 0x1) != 0);
            info.hdr_enabled = Some((flags & 0x2) != 0);
            info.wide_color_enabled = Some((flags & 0x4) != 0);
            info.color_depth = (advanced.bitsPerColorChannel > 0)
                .then_some(advanced.bitsPerColorChannel);
            info.color_encoding = Some(
                match advanced.colorEncoding {
                    DISPLAYCONFIG_COLOR_ENCODING_RGB => "RGB",
                    DISPLAYCONFIG_COLOR_ENCODING_YCBCR444 => "YCbCr 4:4:4",
                    DISPLAYCONFIG_COLOR_ENCODING_YCBCR422 => "YCbCr 4:2:2",
                    DISPLAYCONFIG_COLOR_ENCODING_YCBCR420 => "YCbCr 4:2:0",
                    DISPLAYCONFIG_COLOR_ENCODING_INTENSITY => "Intensity",
                    _ => "Unknown",
                }
                .to_string(),
            );
        }
        result.insert(device_name, info);
    }
    result
}

#[cfg(target_os = "windows")]
fn output_technology_name(value: i32) -> String {
    use windows_sys::Win32::Devices::Display::{
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_COMPONENT_VIDEO,
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_COMPOSITE_VIDEO,
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED,
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EXTERNAL,
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_USB_TUNNEL,
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DVI, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_HD15,
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_HDMI, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INDIRECT_VIRTUAL,
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INDIRECT_WIRED, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL,
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_LVDS, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_MIRACAST,
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_OTHER, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_SDI,
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_SDTVDONGLE, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_SVIDEO,
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED,
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EXTERNAL,
    };

    match value {
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_HDMI => "HDMI",
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EXTERNAL => "DisplayPort",
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED => "eDP",
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_USB_TUNNEL => "DisplayPort (USB)",
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DVI => "DVI",
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_HD15 => "VGA",
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL => "Internal",
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_LVDS => "LVDS",
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_MIRACAST => "Miracast",
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_SVIDEO => "S-Video",
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_COMPOSITE_VIDEO => "Composite",
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_COMPONENT_VIDEO => "Component",
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_SDI => "SDI",
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EXTERNAL => "UDI External",
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED => "UDI Embedded",
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_SDTVDONGLE => "SDTV Dongle",
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INDIRECT_WIRED => "Indirect Wired",
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INDIRECT_VIRTUAL => "Indirect Virtual",
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_OTHER => "Other",
        _ => "Unknown",
    }
    .to_string()
}

#[tauri::command]
pub async fn set_active_display(display_index: usize) -> Result<(), String> {
    ensure_display_states();
    ACTIVE_DISPLAY_INDEX.store(display_index, Ordering::SeqCst);
    Ok(())
}

/// Check filter support (xcalib availability + HDR status)
#[derive(serde::Serialize)]
pub struct GammaSupportInfo {
    pub display_index: usize,
    pub supported: bool,
    pub caps_value: i32,
    pub ramp_readable: bool,
    pub hdr_enabled: bool,
    pub reason: String,
}

#[tauri::command]
pub async fn check_gamma_support(display_index: Option<usize>) -> Result<GammaSupportInfo, String> {
    let idx = resolve_display_index(display_index);

    // Check if xcalib.exe exists
    let xcalib_available = get_tool_path("xcalib.exe").is_ok();
    let hdr_enabled = is_hdr_enabled();

    let supported = xcalib_available && !hdr_enabled;

    let reason = if hdr_enabled {
        "检测到 Windows HDR 已开启，请关闭 HDR 后重试。".to_string()
    } else if xcalib_available {
        "xcalib 工具可用，滤镜应能正常工作".to_string()
    } else {
        "找不到 xcalib.exe 工具程序，请检查安装是否完整".to_string()
    };

    Ok(GammaSupportInfo {
        display_index: idx,
        supported,
        caps_value: 0,
        ramp_readable: xcalib_available,
        hdr_enabled,
        reason,
    })
}

/// 滤镜工具包(icc-tools)安装状态。
#[derive(serde::Serialize)]
pub struct IccToolsStatus {
    pub installed: bool,
    pub path: Option<String>,
}

/// 检测滤镜工具包(icc-tools)是否可用。
/// 商店版(MSIX)不打包这些工具,缺失时由前端引导用户通过 `download_icc_tools` 补装。
#[tauri::command]
pub async fn check_icc_tools() -> Result<IccToolsStatus, String> {
    match get_tool_path("xcalib.exe") {
        Ok(path) => Ok(IccToolsStatus {
            installed: true,
            path: Some(path.to_string_lossy().into_owned()),
        }),
        Err(_) => Ok(IccToolsStatus {
            installed: false,
            path: None,
        }),
    }
}

const ICC_TOOLS_PROGRESS_EVENT: &str = "icc-tools-download-progress";

#[derive(Clone, serde::Serialize)]
struct IccToolsProgress {
    phase: String,
    progress: u8,
    detail: String,
}

fn emit_icc_tools_progress(window: &Window, phase: &str, progress: u8, detail: String) {
    let _ = window.emit(
        ICC_TOOLS_PROGRESS_EVENT,
        IccToolsProgress {
            phase: phase.to_string(),
            progress,
            detail,
        },
    );
}

/// 下载并解压滤镜工具包(icc-tools)到 resources/binaries。
/// 优先写 exe 旁边目录(常规安装版);写入失败自动回退到本地应用数据目录(商店版 MSIX 只读)。
#[tauri::command]
pub async fn download_icc_tools(window: Window) -> Result<String, String> {
    // 已安装则直接返回(前端重复点击或并发调用时的幂等保护)
    if let Ok(path) = get_tool_path("xcalib.exe") {
        return Ok(format!("滤镜工具已就绪: {}", path.display()));
    }

    let client = reqwest::Client::builder()
        .user_agent("LunathBox ICC Tools Downloader")
        .build()
        .map_err(|e| format!("无法创建下载客户端: {}", e))?;

    // 1) 流式下载到系统临时文件
    let response = client
        .get(ICC_TOOLS_DOWNLOAD_URL)
        .send()
        .await
        .map_err(|e| format!("下载滤镜工具包失败: {}", e))?
        .error_for_status()
        .map_err(|e| format!("下载滤镜工具包失败: {}", e))?;
    let total = response.content_length().unwrap_or(0);

    let tmp_zip = crate::app_paths::safe_temp_dir()
        .join(format!("lunathbox_icc_tools_{}.zip", uuid::Uuid::new_v4()));
    let _ = fs::remove_file(&tmp_zip);
    let mut file = fs::File::create(&tmp_zip).map_err(|e| format!("创建临时文件失败: {}", e))?;
    {
        use futures_util::StreamExt;
        let mut stream = response.bytes_stream();
        let mut downloaded = 0u64;
        let mut last_percent = 0u8;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| format!("下载滤镜工具包失败: {}", e))?;
            file.write_all(&chunk)
                .map_err(|e| format!("写入临时文件失败: {}", e))?;
            downloaded += chunk.len() as u64;
            let percent = (downloaded * 100).checked_div(total).unwrap_or(0) as u8;
            if percent != last_percent {
                last_percent = percent;
                emit_icc_tools_progress(
                    &window,
                    "downloading",
                    percent,
                    format!("下载中 {}%", percent),
                );
            }
        }
    }
    file.flush()
        .map_err(|e| format!("写入临时文件失败: {}", e))?;
    drop(file);

    // 2) 解压(阻塞线程,避免卡 UI;临时文件与窗口句柄克隆进闭包满足 'static)
    let zip_path = tmp_zip.clone();
    let extract_window = window.clone();
    tauri::async_runtime::spawn_blocking(move || extract_icc_tools_zip(&zip_path, &extract_window))
        .await
        .map_err(|e| format!("解压任务失败: {}", e))??;

    let _ = fs::remove_file(&tmp_zip);

    // 3) 校验工具可被定位
    let tool = get_tool_path("xcalib.exe")?;
    emit_icc_tools_progress(&window, "done", 100, "滤镜工具包安装完成".to_string());
    Ok(format!("滤镜工具包已安装到 {}", tool.display()))
}

/// 解压滤镜工具包 zip(顶层为 `icc-tools/` 文件夹)到 binaries 根目录。
/// 目标目录探测不可写时自动回退到本地应用数据目录。
fn extract_icc_tools_zip(zip_path: &Path, window: &Window) -> Result<PathBuf, String> {
    use std::path::Component;

    let file = fs::File::open(zip_path).map_err(|e| format!("无法打开下载的压缩包: {}", e))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("压缩包解析失败: {}", e))?;

    let binaries_root = get_binaries_root_dir()?;
    let target_base = if test_writable(&binaries_root) {
        binaries_root
    } else {
        get_writable_binaries_dir()?
    };

    let entry_count = archive.len();
    let tools_prefix = format!("{}/", ICC_TOOLS_DIR);
    for i in 0..entry_count {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("读取压缩包条目失败: {}", e))?;
        // 兼容两种打包方式:zip 顶层是 icc-tools/ 文件夹(打包整个文件夹),或顶层直接是文件夹内的文件(打包时选了内部)。
        // 两者统一落到 <root>/icc-tools/ 下,与 get_tool_path 的查找路径一致。
        let normalized = entry.name().replace('\\', "/");
        let rel = normalized
            .strip_prefix(&tools_prefix)
            .unwrap_or(&normalized);
        if rel.is_empty() {
            continue;
        }
        let rel_path = Path::new(rel);
        // 防路径穿越:跳过绝对路径 / 上级目录引用
        if rel_path.is_absolute()
            || rel_path
                .components()
                .any(|c| matches!(c, Component::ParentDir))
        {
            continue;
        }
        let out_path = target_base.join(ICC_TOOLS_DIR).join(rel_path);
        if entry.is_dir() {
            fs::create_dir_all(&out_path).map_err(|e| format!("创建目录失败: {}", e))?;
        } else {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {}", e))?;
            }
            let mut buffer = Vec::with_capacity(entry.size() as usize);
            Read::read_to_end(&mut entry, &mut buffer)
                .map_err(|e| format!("读取压缩包条目失败: {}", e))?;
            fs::write(&out_path, &buffer)
                .map_err(|e| format!("解压文件失败 {}: {}", out_path.display(), e))?;
            emit_icc_tools_progress(
                window,
                "extracting",
                (i as u64 * 100 / entry_count.max(1) as u64) as u8,
                format!("正在解压 {}/{}", i + 1, entry_count),
            );
        }
    }

    Ok(target_base)
}

#[tauri::command]
pub async fn get_filter_settings(display_index: Option<usize>) -> Result<FilterSettings, String> {
    let idx = resolve_display_index(display_index);
    Ok(with_display_state(idx, |state| {
        FilterSettings::from_display_state(state)
    }))
}

// ─── 协调层：应用滤镜（要求调用方已持有该显示器的操作锁）───

impl<'a> DisplayOps<'a> {
    /// 将当前状态应用到显示器。要求调用方已持有该显示器的操作锁。
    /// 越界索引返回 Err（不夹取到其他显示器）。
    ///
    /// 注意：本函数假定调用方已通过 [`DisplayOps::run_if_current`] 在操作锁内做过
    /// 版本复查，且内部 `capture_if_current` 会在捕获完成后**再次复查版本**——
    /// 捕获是慢操作，期间可能被新的关闭意图推进版本，必须防止“已关闭但滤镜随后
    /// 又被写回屏幕”。
    pub(crate) fn apply(
        &self,
        idx: usize,
        expected_generation: u64,
        operation_name: &str,
    ) -> Result<RunResult<()>, String> {
        // 首次写屏前捕获原始硬件 ramp（每个显示器只捕获一次）。退出/禁用时据此精确
        // 恢复，避免线性清除把图形控制台/颜色管理里的 sRGB 校色清掉。
        // 捕获失败则中止应用，绝不继续写屏；捕获完成后复查版本，过期则中止写屏。
        if self.capture_if_current(idx, expected_generation, operation_name)?
            == CaptureOutcome::Skip
        {
            log::info!("apply_filter[{}]: 捕获后版本已过期/退出，中止应用写屏", idx);
            // 捕获后的版本/退出复查发现过期：必须把“跳过”向外传播为 SkippedStale，
            // 不能包装成 Executed(())——调用方会把未应用的滤镜登记为成功。
            return Ok(RunResult::SkippedStale);
        }

        // 多滤镜叠加模式：优先走叠加组合（ramp 复合 → ICC → 落屏）
        {
            let stacked = self
                .with_state(idx, |s| s.stacked && !s.stack_preset_ids.is_empty())
                .ok_or_else(|| format!("apply_filter[{}]: 显示器状态不存在，已拒绝操作", idx))?;
            if stacked {
                log::info!("apply_filter_to_display[{}]: 叠加模式，应用滤镜组合", idx);
                return self.apply_stack(idx, expected_generation, operation_name);
            }
        }

        let (
            icc_active,
            temperature,
            brightness,
            contrast,
            saturation,
            r_gamma,
            g_gamma,
            b_gamma,
            mode,
        ) = self
            .with_state(idx, |state| {
                (
                    state.icc_active,
                    state.temperature,
                    state.brightness,
                    state.contrast,
                    state.saturation,
                    state.r_gamma,
                    state.g_gamma,
                    state.b_gamma,
                    state.mode,
                )
            })
            .ok_or_else(|| format!("apply_filter[{}]: 显示器状态不存在，已拒绝操作", idx))?;

        if icc_active {
            // ICC 模式：重新应用已保存的 ICC。
            let active_id = self
                .with_state(idx, |s| s.active_icc_id.clone())
                .ok_or_else(|| format!("apply_filter[{}]: 显示器状态不存在，已拒绝操作", idx))?;
            log::info!(
                "apply_filter_to_display[{}]: ICC mode active (id={:?}), re-applying ICC",
                idx,
                active_id
            );

            if let Some(ref id) = active_id {
                if let Some(filename) = id.strip_prefix("builtin_") {
                    let icc_filename = format!("{}.icc", filename);
                    if let Ok(icc_path) = get_builtin_icc_path(&icc_filename) {
                        return self.apply_icc(idx, &icc_path).map(RunResult::Executed);
                    }
                    log::warn!(
                        "apply_filter_to_display[{}]: builtin ICC '{}' not found",
                        idx,
                        icc_filename
                    );
                }
                // 用户导入 ICC —— 从保存的 ramp 重新应用
                if let Some(ramp) = self
                    .with_state(idx, |s| s.icc_ramp)
                    .ok_or_else(|| format!("apply_filter[{}]: 显示器状态不存在，已拒绝操作", idx))?
                {
                    let icc_data = build_icc_profile(&ramp, "LunathBox ICC Preset");
                    let temp_icc = get_temp_icc_path(idx, "icc_reapply");
                    if let Err(e) = fs::write(&temp_icc, &icc_data) {
                        log::error!(
                            "apply_filter_to_display[{}]: failed to write temp ICC: {}",
                            idx,
                            e
                        );
                        return Err(format!("无法写入临时 ICC 文件: {}", e));
                    }
                    return self
                        .apply_generated_icc(idx, &temp_icc)
                        .map(RunResult::Executed);
                }
            }
            return Ok(RunResult::Executed(()));
        }

        // 识别完全中性的参数：重置到默认时恢复原始 ramp，不应用任何特定 ICC。
        let is_identity = temperature == 6500
            && brightness == 100
            && contrast == 100
            && saturation == 100
            && mode == 0  // Normal
            && (r_gamma - 1.0).abs() < 0.001
            && (g_gamma - 1.0).abs() < 0.001
            && (b_gamma - 1.0).abs() < 0.001;

        if is_identity {
            log::info!(
                "apply_filter_to_display[{}]: identity params → restore original ramp",
                idx
            );
            return self.restore(idx).map(|_| RunResult::Executed(()));
        }

        let temp_icc = get_temp_icc_path(idx, "custom_filter");
        let mode_enum = FilterMode::from_i32(mode);
        let custom_gamma = Some((r_gamma, g_gamma, b_gamma));
        let ramp = build_gamma_ramp(
            temperature,
            brightness,
            contrast,
            saturation,
            mode_enum,
            custom_gamma,
        );
        let icc_data = build_icc_profile(&ramp, "LunathBox Custom Filter");
        fs::write(&temp_icc, &icc_data).map_err(|e| format!("无法写入临时 ICC 文件: {}", e))?;
        self.apply_generated_icc(idx, &temp_icc)
            .map(RunResult::Executed)
    }

    /// 应用叠加组合。要求调用方已持有该显示器的操作锁。
    pub(crate) fn apply_stack(
        &self,
        idx: usize,
        expected_generation: u64,
        operation_name: &str,
    ) -> Result<RunResult<()>, String> {
        let ids = self
            .with_state(idx, |s| s.stack_preset_ids.clone())
            .ok_or_else(|| format!("apply_stack[{}]: 显示器状态不存在，已拒绝操作", idx))?;
        if ids.is_empty() {
            return Err("叠加组合为空".to_string());
        }
        // 捕获失败则中止；capture 已持有 ramp 时直接复用，不会重复捕获或覆盖原始值。
        // 捕获完成后复查版本：捕获期间可能被新的关闭意图推进版本，过期则中止写屏。
        if self.capture_if_current(idx, expected_generation, operation_name)?
            == CaptureOutcome::Skip
        {
            log::info!("apply_stack[{}]: 捕获后版本已过期/退出，中止叠加写屏", idx);
            // 与 apply 一致：捕获后的版本复查发现过期，向外传播为 SkippedStale。
            return Ok(RunResult::SkippedStale);
        }
        let mut ramps = Vec::with_capacity(ids.len());
        for id in &ids {
            match preset_id_to_ramp(id) {
                Some(ramp) => ramps.push(ramp),
                None => return Err(format!("叠加滤镜解析失败，找不到滤镜: {}", id)),
            }
        }
        let composed = compose_ramps(&ramps);
        let temp_icc = get_temp_icc_path(idx, "filter_stack");
        let icc_data = build_icc_profile(&composed, "LunathBox Filter Stack");
        fs::write(&temp_icc, &icc_data).map_err(|e| format!("无法写入临时 ICC 文件: {}", e))?;
        self.apply_generated_icc(idx, &temp_icc)
            .map(RunResult::Executed)
    }
}

// ─── 生产路径薄封装（委托到全局协调层）───

/// 生产使用的应用包装逻辑（可在测试中用独立 DisplayOps 实例驱动）：
/// 捕获后版本复查发现过期时，向调用方返回**单层** `SkippedStale`。
pub(crate) fn apply_filter_if_current_with(
    ops: &DisplayOps,
    idx: usize,
    generation: u64,
) -> Result<RunResult<()>, String> {
    ops.run_if_current(idx, generation, "apply_filter", false, || {
        ops.apply(idx, generation, "apply_filter")
    })
    .map(|r| match r {
        RunResult::Executed(inner) => inner,
        RunResult::SkippedStale => RunResult::SkippedStale,
    })
}

pub fn apply_filter_to_display_if_current(
    idx: usize,
    generation: u64,
) -> Result<RunResult<()>, String> {
    apply_filter_if_current_with(&global_ops(), idx, generation)
}

/// 版本化恢复执行器（可在测试中用独立 DisplayOps 实例驱动）。
pub(crate) fn restore_display_default_if_current_with(
    ops: &DisplayOps,
    idx: usize,
    generation: u64,
) -> Result<RunResult<RestoreOutcome>, String> {
    ops.run_if_current(idx, generation, "restore_filter", false, || {
        ops.restore(idx)
    })
}

pub fn restore_display_default_if_current(
    idx: usize,
    generation: u64,
) -> Result<RunResult<RestoreOutcome>, String> {
    restore_display_default_if_current_with(&global_ops(), idx, generation)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn set_filter_settings(
    display_index: Option<usize>,
    temperature: i32,
    brightness: i32,
    contrast: i32,
    saturation: i32,
    mode: i32,
    is_active: bool,
    r_gamma: Option<f64>,
    g_gamma: Option<f64>,
    b_gamma: Option<f64>,
) -> Result<FilterResult, String> {
    #[cfg(target_os = "windows")]
    {
        ensure_not_shutting_down()?;
        let idx = resolve_display_index(display_index);
        let temperature = temperature.clamp(1000, 10000);
        let brightness = brightness.clamp(50, 150);
        let contrast = contrast.clamp(50, 150);
        let saturation = saturation.clamp(50, 150);
        let mode = mode.clamp(0, 9);
        let r_gamma = r_gamma.unwrap_or(1.0).clamp(0.50, 2.00);
        let g_gamma = g_gamma.unwrap_or(1.0).clamp(0.50, 2.00);
        let b_gamma = b_gamma.unwrap_or(1.0).clamp(0.50, 2.00);

        let (actually_active, operation_generation) = with_display_state(idx, |state| {
            state.temperature = temperature;
            state.brightness = brightness;
            state.contrast = contrast;
            state.saturation = saturation;
            state.r_gamma = r_gamma;
            state.g_gamma = g_gamma;
            state.b_gamma = b_gamma;
            state.mode = mode;
            state.icc_active = false;
            state.active_icc_id = None;
            state.stacked = false;
            state.stack_preset_ids.clear();
            if is_active && !state.filter_active {
                state.filter_active = true;
            }
            let generation = if state.filter_active {
                bump_operation_generation(state)
            } else {
                state.operation_generation
            };
            (state.filter_active, generation)
        });

        if actually_active {
            let idx_move = idx;
            let outcome = tauri::async_runtime::spawn_blocking(move || {
                apply_filter_to_display_if_current(idx_move, operation_generation)
            })
            .await
            .map_err(|e| format!("Filter apply error: {}", e))?;
            match outcome {
                Ok(RunResult::Executed(())) => {}
                Ok(RunResult::SkippedStale) => {
                    // 已被更新意图接管：如实返回，不得报“已更新”。
                    log::info!("set_filter_settings[{}]: 应用任务已过期，未执行写屏", idx);
                    save_all_filter_states();
                    return Ok(with_display_state(idx, |state| FilterResult {
                        success: true,
                        message: "操作已被更新的操作取代，未执行".to_string(),
                        skipped_stale: true,
                        degraded: false,
                        settings: Some(FilterSettings::from_display_state(state)),
                        preview_filter: None,
                        preview_tint_color: None,
                        preview_tint_opacity: None,
                    }));
                }
                Err(e) => {
                    // 统一条件回滚：状态锁内原子核验版本，仍当前才关闭并恢复默认显示。
                    // 恢复结果必须记录，不能静默丢弃（可能部分写屏）。
                    match rollback_failed_apply(idx, operation_generation) {
                        RollbackOutcome::Restored => {
                            log::warn!("滤镜应用失败，已精确恢复默认显示: {}", e);
                        }
                        RollbackOutcome::DegradedCleared => {
                            log::warn!("滤镜应用失败，已降级清除滤镜: {}", e);
                        }
                        RollbackOutcome::NoRestoreNeeded => {}
                        RollbackOutcome::Superseded => {
                            log::info!("滤镜应用失败，恢复意图已被更新的操作取代（未执行）: {}", e);
                        }
                        RollbackOutcome::RestoreFailed(re) => {
                            log::error!(
                                "滤镜应用失败且回滚恢复也失败（保留待恢复标记）: {}; {}",
                                e,
                                re
                            );
                        }
                    }
                    save_all_filter_states();
                    return Err(format!("滤镜应用失败: {}", e));
                }
            }
        }

        save_all_filter_states();

        Ok(FilterResult {
            success: true,
            message: "滤镜设置已更新".to_string(),
            skipped_stale: false,
            degraded: false,
            settings: Some(FilterSettings {
                temperature,
                brightness,
                contrast,
                saturation,
                r_gamma,
                g_gamma,
                b_gamma,
                s_curve: 0.0,
                r_boost: 1.0,
                g_boost: 1.0,
                b_boost: 1.0,
                mode,
                is_active: actually_active,
                icc_active: false,
                active_icc_id: None,
                preview_filter_icc: None,
                preview_tint_color_icc: None,
                preview_tint_opacity_icc: None,
                stacked: false,
                stack_preset_ids: Vec::new(),
            }),
            preview_filter: None,
            preview_tint_color: None,
            preview_tint_opacity: None,
        })
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("此功能仅支持 Windows 系统".to_string())
    }
}

#[tauri::command]
pub async fn enable_filter(display_index: Option<usize>) -> Result<FilterResult, String> {
    #[cfg(target_os = "windows")]
    {
        ensure_not_shutting_down()?;
        let idx = resolve_display_index(display_index);
        let (already_active, operation_generation) = with_display_state(idx, |state| {
            if state.filter_active {
                (true, state.operation_generation)
            } else {
                state.filter_active = true;
                let generation = bump_operation_generation(state);
                (false, generation)
            }
        });

        if already_active {
            return Ok(with_display_state(idx, |state| FilterResult {
                success: true,
                message: "滤镜已处于启用状态".to_string(),
                skipped_stale: false,
                degraded: false,
                settings: Some(FilterSettings::from_display_state(state)),
                preview_filter: None,
                preview_tint_color: None,
                preview_tint_opacity: None,
            }));
        }

        let idx_move = idx;
        let outcome = tauri::async_runtime::spawn_blocking(move || {
            apply_filter_to_display_if_current(idx_move, operation_generation)
        })
        .await
        .map_err(|e| format!("Filter apply error: {}", e))?;
        // 应用被更新的意图接管（SkippedStale）：如实返回，不得报“已启用”。
        let (message, skipped_stale) = match outcome {
            Ok(RunResult::Executed(())) => ("滤镜已启用".to_string(), false),
            Ok(RunResult::SkippedStale) => {
                log::info!("enable_filter[{}]: 应用任务已过期，未执行写屏", idx);
                ("操作已被更新的操作取代，未执行".to_string(), true)
            }
            Err(e) => {
                // 统一条件回滚：状态锁内原子核验版本，仍当前才关闭并恢复默认显示。
                match rollback_failed_apply(idx, operation_generation) {
                    RollbackOutcome::Restored => {
                        log::warn!(
                            "enable_filter[{}]: 应用失败，已精确恢复默认显示: {}",
                            idx,
                            e
                        );
                    }
                    RollbackOutcome::DegradedCleared => {
                        log::warn!("enable_filter[{}]: 应用失败，已降级清除滤镜: {}", idx, e);
                    }
                    RollbackOutcome::NoRestoreNeeded => {}
                    RollbackOutcome::Superseded => {
                        log::info!(
                            "enable_filter[{}]: 应用失败，恢复意图已被更新的操作取代（未执行）: {}",
                            idx,
                            e
                        );
                    }
                    RollbackOutcome::RestoreFailed(re) => {
                        log::error!(
                            "enable_filter[{}]: 应用失败且回滚恢复也失败（保留待恢复标记）: {}; {}",
                            idx,
                            e,
                            re
                        );
                    }
                }
                save_all_filter_states();
                return Err(format!("滤镜应用失败: {}", e));
            }
        };

        save_all_filter_states();

        Ok(with_display_state(idx, |state| FilterResult {
            success: true,
            message,
            skipped_stale,
            degraded: false,
            settings: Some(FilterSettings::from_display_state(state)),
            preview_filter: None,
            preview_tint_color: None,
            preview_tint_opacity: None,
        }))
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("此功能仅支持 Windows 系统".to_string())
    }
}

#[tauri::command]
pub async fn disable_filter(display_index: Option<usize>) -> Result<FilterResult, String> {
    #[cfg(target_os = "windows")]
    {
        ensure_not_shutting_down()?; // 快速检查（权威检查在 submit 的状态锁内）
        let idx = resolve_display_index(display_index);
        // 每个被接受的关闭意图都在同一状态同步边界内：检查退出 + 置 filter_active=false
        // + 递增版本，然后派发一个版本化恢复。恢复是否真正写屏由 restore 在操作锁内
        // 根据 restore_pending / 原始 ramp 决定：未受影响的显示器返回 NothingToDo，不写屏。
        let operation_generation = submit_intent(idx, |state| {
            state.filter_active = false;
            bump_operation_generation(state)
        })?;

        let idx_move = idx;
        let outcome = tauri::async_runtime::spawn_blocking(move || {
            restore_display_default_if_current(idx_move, operation_generation)
        })
        .await
        .map_err(|e| format!("Filter restore error: {}", e))?;
        let (message, degraded, skipped_stale) = match outcome {
            Ok(RunResult::Executed(RestoreOutcome::Restored)) => {
                ("滤镜已禁用".to_string(), false, false)
            }
            Ok(RunResult::Executed(RestoreOutcome::DegradedCleared)) => {
                // 降级清除：滤镜已移除，但原有校色未保证恢复，必须如实告知。
                log::warn!("disable_filter[{}]: 降级清除成功，原有校色未保证恢复", idx);
                (
                    "滤镜已关闭（降级清除：未能恢复原有校色）".to_string(),
                    true,
                    false,
                )
            }
            Ok(RunResult::Executed(RestoreOutcome::NothingToDo)) => {
                ("滤镜已禁用".to_string(), false, false)
            }
            Ok(RunResult::SkippedStale) => {
                // 已有更新意图接管（如重新开启），本次关闭的恢复被正确跳过。
                // 不得报“已禁用”完成：只说明请求已被更新操作取代。
                log::info!("disable_filter[{}]: 恢复任务已过期，跳过", idx);
                ("操作已被更新的操作取代，未执行".to_string(), false, true)
            }
            Err(e) => {
                // 恢复失败必须可见、可重试。restore_pending 保留 true，下次关闭仍会重试。
                log::error!("disable_filter[{}]: 恢复默认显示失败: {}", idx, e);
                save_all_filter_states();
                return Err(format!("滤镜恢复失败: {}", e));
            }
        };

        save_all_filter_states();

        Ok(with_display_state(idx, |state| FilterResult {
            success: true,
            message,
            degraded,
            skipped_stale,
            settings: Some(FilterSettings::from_display_state(state)),
            preview_filter: None,
            preview_tint_color: None,
            preview_tint_opacity: None,
        }))
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("此功能仅支持 Windows 系统".to_string())
    }
}

#[tauri::command]
pub async fn toggle_filter(display_index: Option<usize>) -> Result<FilterResult, String> {
    let idx = resolve_display_index(display_index);
    let is_active = with_display_state(idx, |state| state.filter_active);
    if is_active {
        disable_filter(display_index).await
    } else {
        enable_filter(display_index).await
    }
}

/// Toggle filter on/off. Used by global hotkey.
pub fn toggle_filter_sync(app_handle: &tauri::AppHandle) -> Result<FilterResult, String> {
    #[cfg(target_os = "windows")]
    {
        ensure_not_shutting_down()?;
        let idx = get_active_index();
        let is_active = with_display_state(idx, |state| state.filter_active);
        let result = if is_active {
            // 关闭：每个被接受的关闭意图都在同一状态同步边界内完成（检查退出 + 置关
            // + 递增版本），然后派发版本化恢复；恢复在操作锁内决定是否真正写屏。
            let operation_generation = submit_intent(idx, |state| {
                state.filter_active = false;
                bump_operation_generation(state)
            })?;
            let (message, degraded, skipped_stale) =
                match restore_display_default_if_current(idx, operation_generation) {
                    Ok(RunResult::Executed(RestoreOutcome::Restored)) => {
                        ("滤镜已禁用".to_string(), false, false)
                    }
                    Ok(RunResult::Executed(RestoreOutcome::DegradedCleared)) => {
                        log::warn!(
                            "toggle_filter_sync[{}]: 降级清除成功，原有校色未保证恢复",
                            idx
                        );
                        (
                            "滤镜已关闭（降级清除：未能恢复原有校色）".to_string(),
                            true,
                            false,
                        )
                    }
                    Ok(RunResult::Executed(RestoreOutcome::NothingToDo)) => {
                        ("滤镜已禁用".to_string(), false, false)
                    }
                    Ok(RunResult::SkippedStale) => {
                        log::info!("toggle_filter_sync[{}]: 恢复任务已过期，跳过", idx);
                        ("操作已被更新的操作取代，未执行".to_string(), false, true)
                    }
                    Err(e) => {
                        // 恢复失败必须可见、可重试（restore_pending 保留 true）。
                        log::error!("toggle_filter_sync[{}]: 恢复默认显示失败: {}", idx, e);
                        return Err(format!("滤镜恢复失败: {}", e));
                    }
                };
            Ok(with_display_state(idx, |state| FilterResult {
                success: true,
                message,
                degraded,
                skipped_stale,
                settings: Some(FilterSettings::from_display_state(state)),
                preview_filter: None,
                preview_tint_color: None,
                preview_tint_opacity: None,
            }))
        } else {
            // 启用
            let operation_generation = submit_intent(idx, |state| {
                state.filter_active = true;
                bump_operation_generation(state)
            })?;
            match apply_filter_to_display_if_current(idx, operation_generation) {
                Ok(RunResult::Executed(())) => {}
                Ok(RunResult::SkippedStale) => {
                    log::info!("toggle_filter_sync[{}]: 应用任务已过期，跳过", idx);
                }
                Err(e) => {
                    log::error!("toggle_filter_sync[{}]: 应用滤镜失败: {}", idx, e);
                    // 统一条件回滚：在状态锁内原子核验版本——仍当前才关闭并走
                    // 同一版本化、串行恢复流程（可能已部分写屏，restore_pending 由
                    // 恢复路径保留）；已过期只记录失败，不修改新意图、不写屏。
                    match rollback_failed_apply(idx, operation_generation) {
                        RollbackOutcome::Restored => {
                            log::warn!("toggle_filter_sync[{}]: 应用失败，已精确恢复默认显示", idx);
                        }
                        RollbackOutcome::DegradedCleared => {
                            log::warn!("toggle_filter_sync[{}]: 应用失败，已降级清除滤镜", idx);
                        }
                        RollbackOutcome::NoRestoreNeeded => {}
                        RollbackOutcome::Superseded => {
                            log::info!("toggle_filter_sync[{}]: 应用失败，恢复意图已被更新的操作取代（未执行）", idx);
                        }
                        RollbackOutcome::RestoreFailed(re) => {
                            log::error!("toggle_filter_sync[{}]: 应用失败且回滚恢复也失败（保留待恢复标记）: {}", idx, re);
                        }
                    }
                    return Err(e);
                }
            }
            Ok(with_display_state(idx, |state| FilterResult {
                success: true,
                message: "滤镜已启用".to_string(),
                skipped_stale: false,
                degraded: false,
                settings: Some(FilterSettings::from_display_state(state)),
                preview_filter: None,
                preview_tint_color: None,
                preview_tint_opacity: None,
            }))
        };

        if result.is_ok() {
            let _ = app_handle.emit("filter-status-changed", ());
        }
        result
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("此功能仅支持 Windows 系统".to_string())
    }
}
