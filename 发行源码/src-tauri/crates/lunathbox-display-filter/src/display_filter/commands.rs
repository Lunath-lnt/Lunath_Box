// 自 display_filter.rs 拆出：自定义设置/用户预设/ICC 命令与 ICC 导出

use super::*;

// ─── Custom filter settings commands ───

#[tauri::command]
pub async fn get_custom_filter_settings(
    display_index: Option<usize>,
) -> Result<CustomFilterSettings, String> {
    let idx = resolve_display_index(display_index);
    Ok(get_or_load_custom_settings()
        .get(&idx)
        .cloned()
        .unwrap_or_default())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn save_custom_filter_settings(
    display_index: Option<usize>,
    temperature: i32,
    brightness: i32,
    contrast: i32,
    saturation: i32,
    r_gamma: Option<f64>,
    g_gamma: Option<f64>,
    b_gamma: Option<f64>,
) -> Result<CustomFilterSettings, String> {
    let idx = resolve_display_index(display_index);
    let settings = CustomFilterSettings {
        temperature: temperature.clamp(1000, 10000),
        brightness: brightness.clamp(50, 150),
        contrast: contrast.clamp(50, 150),
        saturation: saturation.clamp(50, 150),
        r_gamma: r_gamma.unwrap_or(1.0).clamp(0.50, 2.00),
        g_gamma: g_gamma.unwrap_or(1.0).clamp(0.50, 2.00),
        b_gamma: b_gamma.unwrap_or(1.0).clamp(0.50, 2.00),
    };
    let mut all_settings = get_or_load_custom_settings();
    all_settings.insert(idx, settings.clone());
    save_custom_settings_to_file(&all_settings)?;
    *CUSTOM_SETTINGS.lock().unwrap() = Some(all_settings);
    Ok(settings)
}

#[tauri::command]
pub async fn export_custom_filter(display_index: Option<usize>) -> Result<Option<String>, String> {
    #[cfg(target_os = "windows")]
    {
        let idx = resolve_display_index(display_index);
        let settings = get_or_load_custom_settings()
            .get(&idx)
            .cloned()
            .unwrap_or_default();

        let ramp = build_gamma_ramp(
            settings.temperature,
            settings.brightness,
            settings.contrast,
            settings.saturation,
            FilterMode::Normal,
            Some((settings.r_gamma, settings.g_gamma, settings.b_gamma)),
        );
        let default_name = "LunathBox_Custom.icc";
        let result = rfd::FileDialog::new()
            .set_title("导出自定义滤镜为 ICC")
            .add_filter("ICC 文件", &["icc", "icm"])
            .set_file_name(default_name)
            .save_file();
        let path = match result {
            Some(p) => p,
            None => return Ok(None),
        };
        let icc_data = build_icc_profile(&ramp, "LunathBox Custom Filter");
        fs::write(&path, &icc_data).map_err(|e| format!("无法保存文件: {}", e))?;
        log::info!(
            "Custom ICC exported: {} ({} bytes)",
            path.display(),
            icc_data.len()
        );
        Ok(path.to_str().map(|s| s.to_string()))
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("此功能仅支持 Windows 系统".to_string())
    }
}

// ─── User filter preset commands ───

#[tauri::command]
pub async fn get_user_filter_presets() -> Result<Vec<UserFilterPresetInfo>, String> {
    let presets = {
        let mut lock = USER_FILTER_PRESETS.lock().unwrap();
        if lock.is_none() {
            let loaded = load_user_filter_presets_from_file();
            *lock = Some(loaded.clone());
            loaded
        } else {
            lock.as_ref().unwrap().clone()
        }
    };
    Ok(presets
        .iter()
        .map(|p| UserFilterPresetInfo {
            id: p.id.clone(),
            name: p.name.clone(),
            temperature: p.temperature,
            brightness: p.brightness,
            contrast: p.contrast,
            saturation: p.saturation,
            r_gamma: p.r_gamma,
            g_gamma: p.g_gamma,
            b_gamma: p.b_gamma,
        })
        .collect())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn save_user_filter_preset(
    id: Option<String>,
    name: String,
    temperature: i32,
    brightness: i32,
    contrast: i32,
    saturation: i32,
    r_gamma: Option<f64>,
    g_gamma: Option<f64>,
    b_gamma: Option<f64>,
) -> Result<UserFilterPresetInfo, String> {
    let mut presets = {
        let mut lock = USER_FILTER_PRESETS.lock().unwrap();
        if lock.is_none() {
            let loaded = load_user_filter_presets_from_file();
            *lock = Some(loaded.clone());
            loaded
        } else {
            lock.as_ref().unwrap().clone()
        }
    };

    let new_id = id.unwrap_or_else(|| format!("preset_{}", chrono::Utc::now().timestamp()));
    let r_gamma = r_gamma.unwrap_or(1.0);
    let g_gamma = g_gamma.unwrap_or(1.0);
    let b_gamma = b_gamma.unwrap_or(1.0);

    let preset = UserFilterPreset {
        id: new_id.clone(),
        name: name.clone(),
        temperature: temperature.clamp(1000, 10000),
        brightness: brightness.clamp(50, 150),
        contrast: contrast.clamp(50, 150),
        saturation: saturation.clamp(50, 150),
        r_gamma: r_gamma.clamp(0.50, 2.00),
        g_gamma: g_gamma.clamp(0.50, 2.00),
        b_gamma: b_gamma.clamp(0.50, 2.00),
    };

    if let Some(existing) = presets.iter_mut().find(|p| p.id == new_id) {
        *existing = preset.clone();
    } else {
        presets.push(preset.clone());
    }

    save_user_filter_presets_to_file(&presets)?;
    *USER_FILTER_PRESETS.lock().unwrap() = Some(presets.clone());

    Ok(UserFilterPresetInfo {
        id: new_id,
        name,
        temperature: preset.temperature,
        brightness: preset.brightness,
        contrast: preset.contrast,
        saturation: preset.saturation,
        r_gamma: preset.r_gamma,
        g_gamma: preset.g_gamma,
        b_gamma: preset.b_gamma,
    })
}

#[tauri::command]
pub async fn apply_user_filter_preset(
    display_index: Option<usize>,
    id: String,
    is_active: bool,
) -> Result<FilterResult, String> {
    let presets = {
        let mut lock = USER_FILTER_PRESETS.lock().unwrap();
        if lock.is_none() {
            let loaded = load_user_filter_presets_from_file();
            *lock = Some(loaded.clone());
            loaded
        } else {
            lock.as_ref().unwrap().clone()
        }
    };
    let preset = presets
        .iter()
        .find(|p| p.id == id)
        .ok_or("未找到自定义预设".to_string())?;

    set_filter_settings(
        display_index,
        preset.temperature,
        preset.brightness,
        preset.contrast,
        preset.saturation,
        0,
        is_active,
        Some(preset.r_gamma),
        Some(preset.g_gamma),
        Some(preset.b_gamma),
    )
    .await
}

#[tauri::command]
pub async fn delete_user_filter_preset(id: String) -> Result<(), String> {
    let mut presets = {
        let mut lock = USER_FILTER_PRESETS.lock().unwrap();
        if lock.is_some() {
            lock.take().unwrap()
        } else {
            load_user_filter_presets_from_file()
        }
    };
    let len_before = presets.len();
    presets.retain(|p| p.id != id);
    if presets.len() == len_before {
        *USER_FILTER_PRESETS.lock().unwrap() = Some(presets);
        return Err("未找到要删除的自定义滤镜预设".to_string());
    }
    save_user_filter_presets_to_file(&presets)?;
    *USER_FILTER_PRESETS.lock().unwrap() = Some(presets);
    Ok(())
}

// ─── ICC profile commands ───

// 必须是同步命令：Tauri 只把非 async 命令放在主线程执行，而 rfd 的 Windows 文件对话框
// 要有消息泵的线程来创建。写成 async 就被丢到 tokio 工作线程，对话框可能根本不弹，
// 前端 await 永远不返回，用户看到的就是"点选择按钮没反应"。
#[tauri::command]
pub fn select_icc_file() -> Result<Option<String>, String> {
    #[cfg(target_os = "windows")]
    {
        let result = rfd::FileDialog::new()
            .set_title("选择 ICC 色彩配置文件")
            .add_filter("ICC 文件", &["icc", "icm"])
            .pick_file();
        Ok(result.and_then(|p| p.to_str().map(|s| s.to_string())))
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("此功能仅支持 Windows 系统".to_string())
    }
}

#[tauri::command]
pub async fn import_icc_profile(path: String) -> Result<IccImportResult, String> {
    #[cfg(target_os = "windows")]
    {
        let preset = parse_icc_file(&path)?;
        let info = IccPresetInfo {
            id: preset.id.clone(),
            name: preset.name.clone(),
            description: preset.description.clone(),
        };
        let mut presets = {
            let mut lock = ICC_PRESETS.lock().unwrap();
            if lock.is_some() {
                lock.take().unwrap()
            } else {
                load_icc_presets_from_file()
            }
        };
        presets.push(preset);
        save_icc_presets_to_file(&presets)?;
        *ICC_PRESETS.lock().unwrap() = Some(presets);
        Ok(IccImportResult {
            success: true,
            message: "ICC 文件已导入".to_string(),
            preset: Some(info),
        })
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("此功能仅支持 Windows 系统".to_string())
    }
}

#[tauri::command]
pub async fn get_icc_presets() -> Result<Vec<IccPresetInfo>, String> {
    #[cfg(target_os = "windows")]
    {
        // Combine builtin ICC presets + user-imported ICC presets
        let mut result = load_builtin_icc_preset_infos();

        let user_presets = get_or_load_icc_presets();
        for p in &user_presets {
            result.push(IccPresetInfo {
                id: p.id.clone(),
                name: p.name.clone(),
                description: p.description.clone(),
            });
        }
        Ok(result)
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(Vec::new())
    }
}

#[tauri::command]
pub async fn apply_icc_preset(
    display_index: Option<usize>,
    id: String,
    is_active: bool,
) -> Result<FilterResult, String> {
    #[cfg(target_os = "windows")]
    {
        ensure_not_shutting_down()?;
        let idx = resolve_display_index(display_index);

        // Determine the ICC file path
        let icc_path: PathBuf = if id.starts_with("builtin_") {
            // Builtin ICC preset from resources
            let filename = get_builtin_icc_filename(&id)
                .ok_or_else(|| format!("无法解析内置 ICC 预设 ID: {}", id))?;
            get_builtin_icc_path(&filename)?
        } else {
            // User-imported ICC preset: find in icc_presets.json, write to temp file
            let presets = get_or_load_icc_presets();
            let preset = presets
                .iter()
                .find(|p| p.id == id)
                .ok_or("未找到 ICC 预设".to_string())?;
            let temp_path = get_temp_icc_path(idx, "icc_preset");
            let ramp = preset.to_ramp_array();
            let icc_data = build_icc_profile(&ramp, &preset.name);
            fs::write(&temp_path, &icc_data).map_err(|e| format!("无法写入 ICC 文件: {}", e))?;
            temp_path
        };

        log::info!(
            "apply_icc_preset[{}]: applying ICC '{}' via xcalib",
            idx,
            icc_path.display()
        );

        // Store ICC ramp in state for CSS preview
        let ramp_array = if id.starts_with("builtin_") {
            // Parse the builtin ICC file to get the ramp for preview
            match parse_icc_file(icc_path.to_str().unwrap_or("")) {
                Ok(preset) => preset.to_ramp_array(),
                Err(_) => [[0u16; 256]; 3], // Fallback to identity
            }
        } else {
            // For user presets, get ramp from stored data
            let presets = get_or_load_icc_presets();
            presets
                .iter()
                .find(|p| p.id == id)
                .map(|p| p.to_ramp_array())
                .unwrap_or([[0u16; 256]; 3])
        };

        let (actually_active, operation_generation) = with_display_state(idx, |state| {
            state.icc_ramp = Some(ramp_array);
            state.icc_active = true;
            state.active_icc_id = Some(id.clone());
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
            let generated_temp_icc = !id.starts_with("builtin_");
            // 不阻塞返回：后台应用 ICC，避免切换 ICC 预设时 UI 卡顿
            tauri::async_runtime::spawn(async move {
                let path_for_cleanup = icc_path_clone.clone();
                let task_result = tauri::async_runtime::spawn_blocking(move || {
                    let ops = global_ops();
                    ops.run_if_current(
                        idx_move,
                        operation_generation,
                        "apply_icc_preset",
                        false,
                        || {
                            // 捕获失败会以内层 Err 返回，不得静默吞掉。
                            // 捕获完成后复查版本：捕获期间可能被新的关闭意图推进版本，过期则中止写屏。
                            if ops.capture_if_current(
                                idx_move,
                                operation_generation,
                                "apply_icc_preset",
                            )? == CaptureOutcome::Skip
                            {
                                log::info!(
                                    "apply_icc_preset[{}]: 捕获后版本已过期/退出，中止 ICC 写屏",
                                    idx_move
                                );
                                return Ok(RunResult::SkippedStale);
                            }
                            if generated_temp_icc {
                                ops.apply_generated_icc(idx_move, &icc_path_clone)
                                    .map(RunResult::Executed)
                            } else {
                                ops.apply_icc(idx_move, &icc_path_clone)
                                    .map(RunResult::Executed)
                            }
                        },
                    )
                })
                .await;
                if generated_temp_icc {
                    let _ = fs::remove_file(&path_for_cleanup);
                }
                match task_result {
                    Ok(Ok(RunResult::SkippedStale))
                    | Ok(Ok(RunResult::Executed(RunResult::SkippedStale))) => {
                        log::info!("apply_icc_preset[{}]: 应用已过期，未执行写屏", idx_move);
                    }
                    Ok(Ok(RunResult::Executed(RunResult::Executed(())))) => {}
                    Ok(Err(e)) => {
                        log::error!("apply_icc_preset[{}]: 后台应用 ICC 失败: {}", idx_move, e)
                    }
                    Err(join_err) => log::error!(
                        "apply_icc_preset[{}]: 后台任务 join 失败: {}",
                        idx_move,
                        join_err
                    ),
                }
            });
        }

        let (preview_filter, preview_tint_color, preview_tint_opacity) =
            compute_icc_preview(&ramp_array);

        save_all_filter_states();

        Ok(with_display_state(idx, |state| FilterResult {
            success: true,
            message: "ICC 预设已应用".to_string(),
            skipped_stale: false,
            degraded: false,
            settings: Some(FilterSettings::from_display_state(state)),
            preview_filter: if preview_filter.is_empty() {
                None
            } else {
                Some(preview_filter)
            },
            preview_tint_color,
            preview_tint_opacity,
        }))
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("此功能仅支持 Windows 系统".to_string())
    }
}

#[tauri::command]
pub async fn delete_icc_preset(id: String) -> Result<FilterResult, String> {
    #[cfg(target_os = "windows")]
    {
        // Only user-imported ICC presets can be deleted (not builtin)
        if id.starts_with("builtin_") {
            return Err("内置 ICC 预设不可删除".to_string());
        }

        let mut presets = {
            let mut lock = ICC_PRESETS.lock().unwrap();
            if lock.is_some() {
                lock.take().unwrap()
            } else {
                load_icc_presets_from_file()
            }
        };
        let len_before = presets.len();
        presets.retain(|p| p.id != id);
        if presets.len() == len_before {
            *ICC_PRESETS.lock().unwrap() = Some(presets);
            return Err("未找到要删除的 ICC 预设".to_string());
        }
        save_icc_presets_to_file(&presets)?;
        *ICC_PRESETS.lock().unwrap() = Some(presets);

        Ok(FilterResult {
            success: true,
            skipped_stale: false,
            degraded: false,
            message: "ICC 预设已删除".to_string(),
            settings: None,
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

// ─── ICC Profile Export ───

#[tauri::command]
pub async fn export_preset_as_icc(preset_id: String) -> Result<Option<String>, String> {
    #[cfg(target_os = "windows")]
    {
        // If builtin ICC preset, just copy the file
        if preset_id.starts_with("builtin_") {
            let filename = get_builtin_icc_filename(&preset_id)
                .ok_or_else(|| format!("无法解析内置 ICC 预设 ID: {}", preset_id))?;
            let src_path = get_builtin_icc_path(&filename)?;

            let default_name = filename.clone();
            let result = rfd::FileDialog::new()
                .set_title("保存 ICC 色彩配置文件")
                .add_filter("ICC 文件", &["icc", "icm"])
                .set_file_name(&default_name)
                .save_file();
            let path = match result {
                Some(p) => p,
                None => return Ok(None),
            };
            fs::copy(&src_path, &path).map_err(|e| format!("无法复制文件: {}", e))?;
            log::info!(
                "Builtin ICC exported: {} -> {}",
                src_path.display(),
                path.display()
            );
            return Ok(path.to_str().map(|s| s.to_string()));
        }

        // 若预设映射了内置 ICC 文件（如去曝光Pro参数为中性值，参数化导出无效），
        // 直接复制内置文件导出，与应用时的效果保持一致。
        if let Some(icc_filename) = preset_id_to_builtin_icc(&preset_id) {
            let src_path = get_builtin_icc_path(&icc_filename)?;

            let default_name = icc_filename.clone();
            let result = rfd::FileDialog::new()
                .set_title("保存 ICC 色彩配置文件")
                .add_filter("ICC 文件", &["icc", "icm"])
                .set_file_name(&default_name)
                .save_file();
            let path = match result {
                Some(p) => p,
                None => return Ok(None),
            };
            fs::copy(&src_path, &path).map_err(|e| format!("无法复制文件: {}", e))?;
            log::info!(
                "Builtin ICC exported: {} -> {}",
                src_path.display(),
                path.display()
            );
            return Ok(path.to_str().map(|s| s.to_string()));
        }

        // For parametric presets, generate ICC from parameters
        let presets = get_filter_presets().await?;
        let preset = presets
            .iter()
            .find(|p| p.id == preset_id)
            .ok_or(format!("未找到预设: {}", preset_id))?;

        let mode = FilterMode::from_i32(preset.mode);
        let ramp = build_gamma_ramp(
            preset.temperature,
            preset.brightness,
            preset.contrast,
            preset.saturation,
            mode,
            None,
        );

        let default_name = format!("LunathBox_{}.icc", preset.name);
        let result = rfd::FileDialog::new()
            .set_title("保存 ICC 色彩配置文件")
            .add_filter("ICC 文件", &["icc", "icm"])
            .set_file_name(&default_name)
            .save_file();
        let path = match result {
            Some(p) => p,
            None => return Ok(None),
        };

        let description = format!("LunathBox {} Filter", preset.name);
        let icc_data = build_icc_profile(&ramp, &description);
        fs::write(&path, &icc_data).map_err(|e| format!("无法保存文件: {}", e))?;
        log::info!(
            "ICC profile exported: {} ({} bytes) from preset '{}'",
            path.display(),
            icc_data.len(),
            preset.name
        );
        Ok(path.to_str().map(|s| s.to_string()))
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("此功能仅支持 Windows 系统".to_string())
    }
}
