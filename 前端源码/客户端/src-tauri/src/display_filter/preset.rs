// 自 display_filter.rs 拆出：内置滤镜预设与多滤镜叠加 ramp 复合

use super::*;

// ─── Filter presets ───

#[tauri::command]
pub async fn get_filter_presets() -> Result<Vec<FilterPreset>, String> {
    Ok(vec![
        FilterPreset {
            id: "de-exposure-pro".to_string(),
            name: "去曝光Pro".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "专业去曝光，保护高光细节".to_string(),
        },
        FilterPreset {
            id: "vivid".to_string(),
            name: "鲜艳".to_string(),
            mode: 1,
            temperature: 6800,
            brightness: 102,
            contrast: 105,
            saturation: 115,
            description: "增强色彩饱和度，画面更鲜艳".to_string(),
        },
        FilterPreset {
            id: "movie".to_string(),
            name: "电影".to_string(),
            mode: 2,
            temperature: 5800,
            brightness: 98,
            contrast: 95,
            saturation: 95,
            description: "电影质感，柔和色调".to_string(),
        },
        FilterPreset {
            id: "highlight".to_string(),
            name: "高亮".to_string(),
            mode: 3,
            temperature: 7200,
            brightness: 110,
            contrast: 102,
            saturation: 100,
            description: "提高亮度，适合暗光环境".to_string(),
        },
        FilterPreset {
            id: "soft".to_string(),
            name: "柔和".to_string(),
            mode: 4,
            temperature: 5200,
            brightness: 98,
            contrast: 92,
            saturation: 95,
            description: "柔和画面，减少眼睛疲劳".to_string(),
        },
        FilterPreset {
            id: "gaming".to_string(),
            name: "游戏".to_string(),
            mode: 5,
            temperature: 6800,
            brightness: 103,
            contrast: 108,
            saturation: 110,
            description: "增强对比度和色彩，适合游戏".to_string(),
        },
        FilterPreset {
            id: "reading".to_string(),
            name: "阅读".to_string(),
            mode: 6,
            temperature: 4800,
            brightness: 95,
            contrast: 100,
            saturation: 92,
            description: "暖色调，保护眼睛".to_string(),
        },
        FilterPreset {
            id: "de-exposure".to_string(),
            name: "去曝光".to_string(),
            mode: 7,
            temperature: 6500,
            brightness: 92,
            contrast: 103,
            saturation: 98,
            description: "压暗高光，降低过度曝光，恢复高光细节".to_string(),
        },
        FilterPreset {
            id: "shadow-boost".to_string(),
            name: "暗部增强".to_string(),
            mode: 8,
            temperature: 6500,
            brightness: 106,
            contrast: 94,
            saturation: 104,
            description: "提亮暗部阴影，让黑暗角落的敌人无处遁形".to_string(),
        },
        FilterPreset {
            id: "dam-contrast".to_string(),
            name: "大坝降低对比度".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "降低对比度，保护高光细节，画面更柔和".to_string(),
        },
        FilterPreset {
            id: "aerospace".to_string(),
            name: "航天推荐".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "航天基地专属色彩调教".to_string(),
        },
        FilterPreset {
            id: "whiter".to_string(),
            name: "偏白".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "整体偏白调，亮部更通透".to_string(),
        },
        FilterPreset {
            id: "bluish".to_string(),
            name: "偏蓝".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "冷色偏蓝调，画面更清爽".to_string(),
        },
        FilterPreset {
            id: "cool-tone".to_string(),
            name: "原亮 冷色调".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "保持原亮度，冷色调呈现".to_string(),
        },
        FilterPreset {
            id: "delta-super".to_string(),
            name: "三角洲超级推荐".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "三角洲行动超级推荐调校，压暗画面突出目标".to_string(),
        },
        FilterPreset {
            id: "delta-a".to_string(),
            name: "三角洲推荐A".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "三角洲行动推荐方案A，适度提亮画面".to_string(),
        },
        FilterPreset {
            id: "delta-b".to_string(),
            name: "三角洲推荐B".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "三角洲行动推荐方案B，高亮增强，暗处更清晰".to_string(),
        },
        FilterPreset {
            id: "delta-c".to_string(),
            name: "三角洲推荐C".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "三角洲行动推荐方案C，轻度提亮，观感自然".to_string(),
        },
        FilterPreset {
            id: "delta-d".to_string(),
            name: "三角洲推荐D".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "三角洲行动推荐方案D，压暗画面，减少眩光".to_string(),
        },
        FilterPreset {
            id: "delta-e".to_string(),
            name: "三角洲推荐E".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "三角洲行动推荐方案E，压暗偏冷，久玩舒适".to_string(),
        },
        FilterPreset {
            id: "benq".to_string(),
            name: "明基(仿游戏加加)".to_string(),
            mode: 9,
            temperature: 6700,
            brightness: 110,
            contrast: 110,
            saturation: 140,
            description: "仿游戏加加明基滤镜：暗部提亮+色彩自然饱和，FPS 找人更快".to_string(),
        },
    ])
}

/// Map a parametric preset id to its corresponding builtin ICC filename.
pub(crate) fn preset_id_to_builtin_icc(preset_id: &str) -> Option<String> {
    match preset_id {
        "de-exposure-pro" => Some("LunathBox_DeExposurePro.icc".to_string()),
        "vivid" => Some("LunathBox_Vivid.icc".to_string()),
        "movie" => Some("LunathBox_Movie.icc".to_string()),
        "highlight" => Some("LunathBox_Highlight.icc".to_string()),
        "soft" => Some("LunathBox_Soft.icc".to_string()),
        "gaming" => Some("LunathBox_Game.icc".to_string()),
        "reading" => Some("LunathBox_Reading.icc".to_string()),
        "de-exposure" => Some("LunathBox_DeExposure.icc".to_string()),
        "shadow-boost" => Some("LunathBox_ShadowBoost.icc".to_string()),
        "dam-contrast" => Some("LunathBox_LowerContrast.icc".to_string()),
        "aerospace" => Some("LunathBox_Aerospace.icc".to_string()),
        "whiter" => Some("LunathBox_White.icc".to_string()),
        "bluish" => Some("LunathBox_Blue.icc".to_string()),
        "cool-tone" => Some("LunathBox_OriginalCool.icc".to_string()),
        "delta-super" => Some("LunathBox_DeltaSuper.icc".to_string()),
        "delta-a" => Some("LunathBox_DeltaA.icc".to_string()),
        "delta-b" => Some("LunathBox_DeltaB.icc".to_string()),
        "delta-c" => Some("LunathBox_DeltaC.icc".to_string()),
        "delta-d" => Some("LunathBox_DeltaD.icc".to_string()),
        "delta-e" => Some("LunathBox_DeltaE.icc".to_string()),
        _ => None,
    }
}

// ─── 多滤镜叠加（ramp 复合）───

/// 将一组 Gamma ramp 按顺序复合为一条 ramp（LUT 复合，等价像素依次经过各滤镜曲线）。
/// 从恒等 ramp 出发，对每个滤镜 f：composed[i] = f[composed[i] / 257]（最近邻插值）。
pub(crate) fn compose_ramps(ramps: &[[[u16; 256]; 3]]) -> [[u16; 256]; 3] {
    let mut composed = [[0u16; 256]; 3];
    for chan in composed.iter_mut() {
        for (i, v) in chan.iter_mut().enumerate() {
            *v = (i * 257) as u16;
        }
    }
    for ramp in ramps {
        let mut next = [[0u16; 256]; 3];
        for c in 0..3 {
            for i in 0..256 {
                let idx = ((composed[c][i] as usize) / 257).min(255);
                next[c][i] = ramp[c][idx];
            }
        }
        composed = next;
    }
    // 单调约束 + 端点固定（与 build_gamma_ramp 一致）
    for chan in composed.iter_mut() {
        for i in 1..256 {
            if chan[i] < chan[i - 1] {
                chan[i] = chan[i - 1];
            }
        }
    }
    composed[0][0] = 0;
    composed[1][0] = 0;
    composed[2][0] = 0;
    composed[0][255] = 65535;
    composed[1][255] = 65535;
    composed[2][255] = 65535;
    composed
}

/// 将任意滤镜 id（内置预设 / ICC 配置文件 / 我的滤镜预设）解析为 Gamma ramp。
/// 与前端卡片 id 空间一一对应；任一来源命中即返回。
pub(crate) fn preset_id_to_ramp(id: &str) -> Option<[[u16; 256]; 3]> {
    // 1. 内置参数化预设：优先内置 ICC 文件；解析失败或未配置 ICC 文件（如明基 benq）时回退参数生成
    if let Some(icc_filename) = preset_id_to_builtin_icc(id) {
        if let Ok(icc_path) = get_builtin_icc_path(&icc_filename) {
            if let Ok(parsed) = parse_icc_file(icc_path.to_str().unwrap_or("")) {
                return Some(parsed.to_ramp_array());
            }
            log::warn!(
                "preset_id_to_ramp[{}]: 内置 ICC '{}' 解析失败，回退参数生成",
                id,
                icc_filename
            );
        }
    }
    if let Ok(presets) = get_filter_presets_sync() {
        if let Some(p) = presets.iter().find(|x| x.id == id) {
            return Some(build_gamma_ramp(
                p.temperature,
                p.brightness,
                p.contrast,
                p.saturation,
                FilterMode::from_i32(p.mode),
                None,
            ));
        }
    }
    // 1b. 内置 ICC 文件 id（形如 builtin_LunathBox_*，来自单选预设/重置应用后的 active_icc_id）
    if let Some(stem) = id.strip_prefix("builtin_") {
        let icc_filename = format!("{}.icc", stem);
        if let Ok(icc_path) = get_builtin_icc_path(&icc_filename) {
            if let Ok(parsed) = parse_icc_file(icc_path.to_str().unwrap_or("")) {
                return Some(parsed.to_ramp_array());
            }
        }
    }
    // 2. ICC 配置文件（用户导入，id 由导入时生成）
    if let Some((_id, ramp)) = get_or_load_icc_presets()
        .iter()
        .find(|p| p.id == id)
        .map(|p| (p.id.clone(), p.to_ramp_array()))
    {
        return Some(ramp);
    }
    // 3. 我的滤镜预设（参数化）
    let user_presets = {
        let mut lock = USER_FILTER_PRESETS.lock().unwrap();
        if lock.is_none() {
            let loaded = load_user_filter_presets_from_file();
            *lock = Some(loaded.clone());
            loaded
        } else {
            lock.as_ref().unwrap().clone()
        }
    };
    if let Some(p) = user_presets.iter().find(|x| x.id == id) {
        return Some(build_gamma_ramp(
            p.temperature,
            p.brightness,
            p.contrast,
            p.saturation,
            FilterMode::Normal,
            Some((p.r_gamma, p.g_gamma, p.b_gamma)),
        ));
    }
    None
}

/// 同步取内置预设列表（供 ramp 解析器使用，避免在同步上下文 `await`）。
fn get_filter_presets_sync() -> Result<Vec<FilterPreset>, String> {
    Ok(vec![
        FilterPreset {
            id: "de-exposure-pro".to_string(),
            name: "去曝光Pro".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "专业去曝光，保护高光细节".to_string(),
        },
        FilterPreset {
            id: "vivid".to_string(),
            name: "鲜艳".to_string(),
            mode: 1,
            temperature: 6800,
            brightness: 102,
            contrast: 105,
            saturation: 115,
            description: "增强色彩饱和度，画面更鲜艳".to_string(),
        },
        FilterPreset {
            id: "movie".to_string(),
            name: "电影".to_string(),
            mode: 2,
            temperature: 5800,
            brightness: 98,
            contrast: 95,
            saturation: 95,
            description: "电影质感，柔和色调".to_string(),
        },
        FilterPreset {
            id: "highlight".to_string(),
            name: "高亮".to_string(),
            mode: 3,
            temperature: 7200,
            brightness: 110,
            contrast: 102,
            saturation: 100,
            description: "提高亮度，适合暗光环境".to_string(),
        },
        FilterPreset {
            id: "soft".to_string(),
            name: "柔和".to_string(),
            mode: 4,
            temperature: 5200,
            brightness: 98,
            contrast: 92,
            saturation: 95,
            description: "柔和画面，减少眼睛疲劳".to_string(),
        },
        FilterPreset {
            id: "gaming".to_string(),
            name: "游戏".to_string(),
            mode: 5,
            temperature: 6800,
            brightness: 103,
            contrast: 108,
            saturation: 110,
            description: "增强对比度和色彩，适合游戏".to_string(),
        },
        FilterPreset {
            id: "reading".to_string(),
            name: "阅读".to_string(),
            mode: 6,
            temperature: 4800,
            brightness: 95,
            contrast: 100,
            saturation: 92,
            description: "暖色调，保护眼睛".to_string(),
        },
        FilterPreset {
            id: "de-exposure".to_string(),
            name: "去曝光".to_string(),
            mode: 7,
            temperature: 6500,
            brightness: 92,
            contrast: 103,
            saturation: 98,
            description: "压暗高光，降低过度曝光，恢复高光细节".to_string(),
        },
        FilterPreset {
            id: "shadow-boost".to_string(),
            name: "暗部增强".to_string(),
            mode: 8,
            temperature: 6500,
            brightness: 106,
            contrast: 94,
            saturation: 104,
            description: "提亮暗部阴影，让黑暗角落的敌人无处遁形".to_string(),
        },
        FilterPreset {
            id: "dam-contrast".to_string(),
            name: "大坝降低对比度".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "降低对比度，保护高光细节，画面更柔和".to_string(),
        },
        FilterPreset {
            id: "aerospace".to_string(),
            name: "航天推荐".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "航天基地专属色彩调教".to_string(),
        },
        FilterPreset {
            id: "whiter".to_string(),
            name: "偏白".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "整体偏白调，亮部更通透".to_string(),
        },
        FilterPreset {
            id: "bluish".to_string(),
            name: "偏蓝".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "冷色偏蓝调，画面更清爽".to_string(),
        },
        FilterPreset {
            id: "cool-tone".to_string(),
            name: "原亮 冷色调".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "保持原亮度，冷色调呈现".to_string(),
        },
        FilterPreset {
            id: "delta-super".to_string(),
            name: "三角洲超级推荐".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "三角洲行动超级推荐调校，压暗画面突出目标".to_string(),
        },
        FilterPreset {
            id: "delta-a".to_string(),
            name: "三角洲推荐A".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "三角洲行动推荐方案A，适度提亮画面".to_string(),
        },
        FilterPreset {
            id: "delta-b".to_string(),
            name: "三角洲推荐B".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "三角洲行动推荐方案B，高亮增强，暗处更清晰".to_string(),
        },
        FilterPreset {
            id: "delta-c".to_string(),
            name: "三角洲推荐C".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "三角洲行动推荐方案C，轻度提亮，观感自然".to_string(),
        },
        FilterPreset {
            id: "delta-d".to_string(),
            name: "三角洲推荐D".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "三角洲行动推荐方案D，压暗画面，减少眩光".to_string(),
        },
        FilterPreset {
            id: "delta-e".to_string(),
            name: "三角洲推荐E".to_string(),
            mode: 0,
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            description: "三角洲行动推荐方案E，压暗偏冷，久玩舒适".to_string(),
        },
        FilterPreset {
            id: "benq".to_string(),
            name: "明基(仿游戏加加)".to_string(),
            mode: 9,
            temperature: 6700,
            brightness: 110,
            contrast: 110,
            saturation: 140,
            description: "仿游戏加加明基滤镜：暗部提亮+色彩自然饱和，FPS 找人更快".to_string(),
        },
    ])
}

/// 应用叠加组合的协调层实现见 [`DisplayOps::apply_stack`]（要求调用方已持有操作锁）。
/// Clear the gamma ramp via xcalib (reset to system default / linear).
/// 仅在无法恢复捕获的原始 ramp 时作为兜底；系统关机/注销时跳过（外部子进程会
/// 因运行库被拆除而初始化失败 0xc0000142）。
pub(crate) fn clear_gamma_ramp_via_xcalib(display_index: usize) -> Result<(), String> {
    if is_system_shutting_down() {
        // 系统关机/注销：外部子进程会因运行库被拆除而初始化失败 0xc0000142。
        // 不得假装“清除成功”：
        // - restore() 会保留 restore_pending（Err 分支不清标记）；
        // - 调用方/cleanup 会把该显示器计入失败，而不是 restored/degraded。
        log::warn!(
            "clear_gamma_ramp[{}]: 系统关机/注销中，跳过 xcalib 恢复（未执行清除）",
            display_index
        );
        return Err("系统关机/注销中，已跳过 xcalib 清除，未执行清除".to_string());
    }
    let tool = get_tool_path("xcalib.exe")?;
    log::info!(
        "clear_gamma_ramp[{}]: resetting via xcalib -c",
        display_index
    );

    let mut cmd = Command::new(&tool);
    cmd.arg("-screen").arg(display_index.to_string());
    cmd.arg("-c");

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }

    let output = cmd
        .output()
        .map_err(|e| format!("xcalib reset 失败: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        log::error!("xcalib reset 失败: {}", stderr);
        return Err(format!("xcalib reset 失败: {}", stderr));
    }
    log::info!("xcalib reset 成功");
    Ok(())
}
