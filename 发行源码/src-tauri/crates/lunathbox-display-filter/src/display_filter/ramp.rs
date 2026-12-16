// 自 display_filter.rs 拆出：原始 gamma ramp 捕获与恢复

use super::*;

// ─── Original gamma ramp capture/restore（进程内 API，避免 xcalib -c 抹掉 sRGB 校色）───

// windows-sys 0.59 / windows 0.58 未导出 GetDeviceGammaRamp / SetDeviceGammaRamp，
// 这里直接声明 gdi32 导出，无需新增依赖。
#[cfg(target_os = "windows")]
#[link(name = "gdi32")]
extern "system" {
    fn GetDeviceGammaRamp(hdc: *mut core::ffi::c_void, lp_ramp: *mut u16) -> i32;
    fn SetDeviceGammaRamp(hdc: *mut core::ffi::c_void, lp_ramp: *const u16) -> i32;
}

/// 根据显示器 index 取 GDI 设备名（如 \\.\DISPLAY1）创建屏幕 DC。
/// 与 get_gdi_device_resolution 一致地处理有无 `\\\\.\\` 前缀两种情况。
fn get_display_hdc(idx: usize) -> Option<windows_sys::Win32::Graphics::Gdi::HDC> {
    use std::ptr;
    use windows_sys::Win32::Graphics::Gdi::CreateDCW;

    let device_names = DISPLAY_DEVICES.lock().unwrap();
    let device_name = device_names.as_ref()?.get(idx)?;
    let trimmed = device_name.trim_start_matches("\\\\.\\");
    for name in [trimmed, device_name.as_str()] {
        if name.is_empty() {
            continue;
        }
        let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
        let dc = unsafe { CreateDCW(ptr::null(), wide.as_ptr(), ptr::null(), ptr::null()) };
        if !dc.is_null() {
            return Some(dc);
        }
    }
    None
}

/// 读取当前硬件 gamma ramp（读不到返回 None）。
pub(crate) fn read_gamma_ramp(idx: usize) -> Option<[[u16; 256]; 3]> {
    use windows_sys::Win32::Graphics::Gdi::DeleteDC;
    let dc = get_display_hdc(idx)?;
    let mut ramp = [[0u16; 256]; 3];
    let ok = unsafe { GetDeviceGammaRamp(dc, ramp.as_mut_ptr() as *mut u16) };
    unsafe {
        let _ = DeleteDC(dc);
    }
    if ok != 0 {
        Some(ramp)
    } else {
        None
    }
}

/// 写入 gamma ramp（SetDeviceGammaRamp，进程内 API，不产生子进程，退出/关机时也安全）。
pub(crate) fn write_gamma_ramp(idx: usize, ramp: &[[u16; 256]; 3]) -> Result<(), String> {
    use windows_sys::Win32::Graphics::Gdi::DeleteDC;
    let dc = get_display_hdc(idx)
        .ok_or_else(|| format!("write_gamma_ramp[{}]: 无法获取显示器 DC", idx))?;
    let ok = unsafe { SetDeviceGammaRamp(dc, ramp.as_ptr() as *const u16) };
    unsafe {
        let _ = DeleteDC(dc);
    }
    if ok != 0 {
        log::info!("write_gamma_ramp[{}]: 原始 ramp 恢复成功", idx);
        Ok(())
    } else {
        Err(format!(
            "write_gamma_ramp[{}]: SetDeviceGammaRamp 失败",
            idx
        ))
    }
}

// 捕获 / 原始 ramp / 待恢复标记的协调层实现见 [`DisplayOps`]（capture / peek_ramp /
// clear_ramp / set_restore_pending），要求调用方持有该显示器操作锁时再读取判断。

#[tauri::command]
pub async fn apply_preset(
    display_index: Option<usize>,
    preset_id: String,
    is_active: bool,
) -> Result<FilterResult, String> {
    ensure_not_shutting_down()?;
    let idx = resolve_display_index(display_index);
    let presets = get_filter_presets().await?;
    let preset = presets
        .iter()
        .find(|p| p.id == preset_id)
        .ok_or_else(|| format!("未找到预设: {}", preset_id))?;

    // Parametric presets → try to apply the matching builtin ICC file directly.
    if let Some(icc_filename) = preset_id_to_builtin_icc(&preset_id) {
        if let Ok(icc_path) = get_builtin_icc_path(&icc_filename) {
            log::info!(
                "apply_preset[{}]: preset '{}' → builtin ICC '{}'",
                idx,
                preset_id,
                icc_path.display()
            );

            // Parse the ICC to get ramp for CSS preview
            let ramp_array = match parse_icc_file(icc_path.to_str().unwrap_or("")) {
                Ok(parsed) => parsed.to_ramp_array(),
                Err(_) => [[0u16; 256]; 3],
            };

            let (actually_active, operation_generation) = with_display_state(idx, |state| {
                state.temperature = preset.temperature;
                state.brightness = preset.brightness;
                state.contrast = preset.contrast;
                state.saturation = preset.saturation;
                state.r_gamma = 1.0;
                state.g_gamma = 1.0;
                state.b_gamma = 1.0;
                state.mode = preset.mode;
                state.icc_ramp = Some(ramp_array);
                state.icc_active = true;
                state.active_icc_id =
                    Some(format!("builtin_{}", icc_filename.trim_end_matches(".icc")));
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
                let icc_path_clone = icc_path.clone();
                let idx_move = idx;
                // 不阻塞返回：在后台线程应用 ICC，避免切换预设时因等待 xcalib
                // 应用 gamma（显示器会短暂刷新）而导致 UI“卡一下”。
                // 但用户可能在后台应用完成前关闭滤镜；再次确认开关仍为开启，
                // 避免“已关闭但后台任务随后又把该滤镜写回屏幕”的竞态。
                tauri::async_runtime::spawn(async move {
                    // 捕获失败会以内层 Err 返回，必须显式提取，避免被静默吞掉。
                    // 捕获后版本复查发现过期：以 SkippedStale 传播（不登记成功、不报完成）。
                    let task_result = tauri::async_runtime::spawn_blocking(move || {
                        let ops = global_ops();
                        ops.run_if_current(
                            idx_move,
                            operation_generation,
                            "apply_preset",
                            false,
                            || {
                                // 捕获完成后复查版本：捕获期间可能被新的关闭意图推进版本，
                                // 过期则中止写屏（避免“已关闭但滤镜随后被写回屏幕”）。
                                if ops.capture_if_current(
                                    idx_move,
                                    operation_generation,
                                    "apply_preset",
                                )? == CaptureOutcome::Skip
                                {
                                    log::info!(
                                        "apply_preset[{}]: 捕获后版本已过期/退出，中止 ICC 写屏",
                                        idx_move
                                    );
                                    return Ok(RunResult::SkippedStale);
                                }
                                ops.apply_icc(idx_move, &icc_path_clone)
                                    .map(RunResult::Executed)
                            },
                        )
                    })
                    .await;
                    match task_result {
                        Ok(Ok(RunResult::SkippedStale))
                        | Ok(Ok(RunResult::Executed(RunResult::SkippedStale))) => {
                            log::info!("apply_preset[{}]: 应用已过期，未执行写屏", idx_move);
                        }
                        Ok(Ok(RunResult::Executed(RunResult::Executed(())))) => {}
                        Ok(Err(e)) => {
                            log::error!("apply_preset[{}]: 后台应用 ICC 失败: {}", idx_move, e)
                        }
                        Err(join_err) => log::error!(
                            "apply_preset[{}]: 后台任务 join 失败: {}",
                            idx_move,
                            join_err
                        ),
                    }
                });
            }

            let (preview_filter, preview_tint_color, preview_tint_opacity) =
                compute_icc_preview(&ramp_array);

            save_all_filter_states();

            return Ok(with_display_state(idx, |state| FilterResult {
                success: true,
                skipped_stale: false,
                degraded: false,
                message: format!("已应用预设: {}", preset.name),
                settings: Some(FilterSettings::from_display_state(state)),
                preview_filter: if preview_filter.is_empty() {
                    None
                } else {
                    Some(preview_filter)
                },
                preview_tint_color,
                preview_tint_opacity,
            }));
        }
        // ICC file not found → fall through to parameter-based generation
        log::warn!(
            "apply_preset[{}]: builtin ICC '{}' not found, falling back to icc_gen",
            idx,
            icc_filename
        );
    }

    // Fallback: generate ICC from parameters (legacy / custom behavior)
    set_filter_settings(
        display_index,
        preset.temperature,
        preset.brightness,
        preset.contrast,
        preset.saturation,
        preset.mode,
        is_active,
        None,
        None,
        None,
    )
    .await
}

/// 应用多滤镜叠加组合。`preset_ids` 按点选顺序排列（首个作用在输入层，末个作用在输出层）。
/// - 非空：校验每个滤镜可解析 → 复合 ramp → 落屏（filter_active=true）并持久化。
/// - 空：若此前处于叠加模式，则清除叠加并恢复默认显示；否则 no-op。
#[tauri::command]
pub async fn apply_filter_stack(
    display_index: Option<usize>,
    preset_ids: Vec<String>,
) -> Result<FilterResult, String> {
    #[cfg(target_os = "windows")]
    {
        ensure_not_shutting_down()?;
        let idx = resolve_display_index(display_index);

        if preset_ids.is_empty() {
            let was_stacked = with_display_state(idx, |s| s.stacked);
            if was_stacked {
                let operation_generation = with_display_state(idx, |s| {
                    s.stacked = false;
                    s.stack_preset_ids.clear();
                    s.icc_active = false;
                    s.active_icc_id = None;
                    s.icc_ramp = None;
                    s.filter_active = false;
                    bump_operation_generation(s)
                });
                let idx_move = idx;
                let outcome = tauri::async_runtime::spawn_blocking(move || {
                    restore_display_default_if_current(idx_move, operation_generation)
                })
                .await
                .map_err(|e| format!("清除叠加失败: {}", e))?;
                let (message, degraded, skipped_stale) = match outcome {
                    Ok(RunResult::Executed(RestoreOutcome::Restored)) => {
                        ("叠加滤镜已清除".to_string(), false, false)
                    }
                    Ok(RunResult::Executed(RestoreOutcome::DegradedCleared)) => {
                        log::warn!(
                            "apply_filter_stack[{}]: 降级清除成功，原有校色未保证恢复",
                            idx
                        );
                        (
                            "叠加滤镜已清除（降级清除：未能恢复原有校色）".to_string(),
                            true,
                            false,
                        )
                    }
                    Ok(RunResult::Executed(RestoreOutcome::NothingToDo)) => {
                        ("叠加滤镜已清除".to_string(), false, false)
                    }
                    Ok(RunResult::SkippedStale) => {
                        log::info!("apply_filter_stack[{}]: 清除任务已过期，跳过", idx);
                        ("操作已被更新的操作取代，未执行".to_string(), false, true)
                    }
                    Err(e) => return Err(format!("清除叠加滤镜恢复失败: {}", e)),
                };
                save_all_filter_states();
                return Ok(with_display_state(idx, |state| FilterResult {
                    success: true,
                    message,
                    degraded,
                    skipped_stale,
                    settings: Some(FilterSettings::from_display_state(state)),
                    preview_filter: None,
                    preview_tint_color: None,
                    preview_tint_opacity: None,
                }));
            }
            save_all_filter_states();
            return Ok(with_display_state(idx, |state| FilterResult {
                success: true,
                skipped_stale: false,
                degraded: false,
                message: "叠加滤镜已清除".to_string(),
                settings: Some(FilterSettings::from_display_state(state)),
                preview_filter: None,
                preview_tint_color: None,
                preview_tint_opacity: None,
            }));
        }

        // 全校验：任一滤镜解析失败则整体报错，不污染状态
        let mut ramps = Vec::with_capacity(preset_ids.len());
        for id in &preset_ids {
            match preset_id_to_ramp(id) {
                Some(ramp) => ramps.push(ramp),
                None => return Err(format!("找不到滤镜: {}", id)),
            }
        }
        let composed = compose_ramps(&ramps);

        let operation_generation = with_display_state(idx, |state| {
            state.stack_preset_ids = preset_ids.clone();
            state.stacked = true;
            state.icc_ramp = Some(composed);
            state.icc_active = false;
            state.active_icc_id = None;
            state.filter_active = true;
            bump_operation_generation(state)
        });

        // 后台应用，避免等待 xcalib 导致 UI 卡顿
        let idx_move = idx;
        tauri::async_runtime::spawn(async move {
            let task_result = tauri::async_runtime::spawn_blocking(move || {
                let ops = global_ops();
                ops.run_if_current(
                    idx_move,
                    operation_generation,
                    "apply_filter_stack",
                    false,
                    || ops.apply_stack(idx_move, operation_generation, "apply_filter_stack"),
                )
            })
            .await;
            match task_result {
                Ok(Ok(RunResult::SkippedStale))
                | Ok(Ok(RunResult::Executed(RunResult::SkippedStale))) => {
                    log::info!("apply_filter_stack[{}]: 应用已过期，未执行写屏", idx_move);
                }
                Ok(Ok(RunResult::Executed(RunResult::Executed(())))) => {}
                Ok(Err(e)) => log::error!(
                    "apply_filter_stack[{}]: 后台应用叠加滤镜失败: {}",
                    idx_move,
                    e
                ),
                Err(join_err) => log::error!(
                    "apply_filter_stack[{}]: 后台任务 join 失败: {}",
                    idx_move,
                    join_err
                ),
            }
        });

        save_all_filter_states();

        Ok(with_display_state(idx, |state| FilterResult {
            success: true,
            skipped_stale: false,
            degraded: false,
            message: format!("已应用 {} 个叠加滤镜", preset_ids.len()),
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
