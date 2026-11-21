// 自 display_filter.rs 拆出：滤镜模式/设置类型与状态持久化

use super::*;

// ─── Filter mode and setting types ───

#[derive(serde::Serialize, Clone, Copy, PartialEq)]
pub enum FilterMode {
    Normal = 0,
    Vivid = 1,
    Movie = 2,
    Highlight = 3,
    Soft = 4,
    Gaming = 5,
    Reading = 6,
    DeExposure = 7,
    ShadowBoost = 8,
    BenQ = 9,
}

impl FilterMode {
    pub fn from_i32(value: i32) -> Self {
        match value {
            1 => FilterMode::Vivid,
            2 => FilterMode::Movie,
            3 => FilterMode::Highlight,
            4 => FilterMode::Soft,
            5 => FilterMode::Gaming,
            6 => FilterMode::Reading,
            7 => FilterMode::DeExposure,
            8 => FilterMode::ShadowBoost,
            9 => FilterMode::BenQ,
            _ => FilterMode::Normal,
        }
    }
}

#[derive(serde::Serialize, Clone)]
pub struct FilterSettings {
    pub temperature: i32,
    pub brightness: i32,
    pub contrast: i32,
    pub saturation: i32,
    pub r_gamma: f64,
    pub g_gamma: f64,
    pub b_gamma: f64,
    pub s_curve: f64,
    pub r_boost: f64,
    pub g_boost: f64,
    pub b_boost: f64,
    pub mode: i32,
    pub is_active: bool,
    pub icc_active: bool,
    pub active_icc_id: Option<String>,
    pub preview_filter_icc: Option<String>,
    pub preview_tint_color_icc: Option<String>,
    pub preview_tint_opacity_icc: Option<f64>,
    /// 是否多滤镜叠加模式
    pub stacked: bool,
    /// 已应用的叠加组合 id 列表（应用顺序）
    pub stack_preset_ids: Vec<String>,
}

impl FilterSettings {
    pub(crate) fn from_display_state(state: &DisplayState) -> Self {
        let (preview_filter_icc, preview_tint_color_icc, preview_tint_opacity_icc) =
            if state.icc_active || state.stacked {
                if let Some(ref ramp) = state.icc_ramp {
                    let (pf, ptc, pto) = compute_icc_preview(ramp);
                    (if pf.is_empty() { None } else { Some(pf) }, ptc, pto)
                } else {
                    (None, None, None)
                }
            } else {
                (None, None, None)
            };

        // ICC 激活时从真实 ramp 反推显示数值（温度/亮度/对比度/饱和度/gamma/S曲线/RGB增强），
        // 避免显示预设卡片上的硬编码参数。非 ICC 时使用 state 中已保存的参数。
        let (
            temperature,
            brightness,
            contrast,
            saturation,
            r_gamma,
            g_gamma,
            b_gamma,
            s_curve,
            r_boost,
            g_boost,
            b_boost,
        ) = if state.icc_active {
            if let Some(ref ramp) = state.icc_ramp {
                let (t, b, c, s, g, sc, rb, gb, bb) = derive_params_from_icc_ramp(ramp);
                (t, b, c, s, g, g, g, sc, rb, gb, bb)
            } else {
                (
                    state.temperature,
                    state.brightness,
                    state.contrast,
                    state.saturation,
                    state.r_gamma,
                    state.g_gamma,
                    state.b_gamma,
                    0.0,
                    1.0,
                    1.0,
                    1.0,
                )
            }
        } else {
            (
                state.temperature,
                state.brightness,
                state.contrast,
                state.saturation,
                state.r_gamma,
                state.g_gamma,
                state.b_gamma,
                0.0,
                1.0,
                1.0,
                1.0,
            )
        };

        FilterSettings {
            temperature,
            brightness,
            contrast,
            saturation,
            r_gamma,
            g_gamma,
            b_gamma,
            s_curve,
            r_boost,
            g_boost,
            b_boost,
            mode: state.mode,
            is_active: state.filter_active,
            icc_active: state.icc_active,
            active_icc_id: state.active_icc_id.clone(),
            preview_filter_icc,
            preview_tint_color_icc,
            preview_tint_opacity_icc,
            stacked: state.stacked,
            stack_preset_ids: state.stack_preset_ids.clone(),
        }
    }
}

#[derive(serde::Serialize)]
pub struct FilterResult {
    pub success: bool,
    pub message: String,
    /// 是否走了降级恢复（线性清除兜底，未保证还原原校色）。
    pub degraded: bool,
    /// 本次命令是否因被更新的操作取代而**未执行**写屏（版本过期跳过）。
    /// 语义：请求已正常处理（success=true），但操作本身没有发生；
    /// 调用方不能据此显示“已开启/已关闭/已清除成功”。
    #[serde(default)]
    pub skipped_stale: bool,
    pub settings: Option<FilterSettings>,
    pub preview_filter: Option<String>,
    pub preview_tint_color: Option<String>,
    pub preview_tint_opacity: Option<f64>,
}

#[derive(serde::Serialize)]
pub struct FilterPreset {
    pub id: String,
    pub name: String,
    pub mode: i32,
    pub temperature: i32,
    pub brightness: i32,
    pub contrast: i32,
    pub saturation: i32,
    pub description: String,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct CustomFilterSettings {
    pub temperature: i32,
    pub brightness: i32,
    pub contrast: i32,
    pub saturation: i32,
    #[serde(default = "default_one_f64")]
    pub r_gamma: f64,
    #[serde(default = "default_one_f64")]
    pub g_gamma: f64,
    #[serde(default = "default_one_f64")]
    pub b_gamma: f64,
}

pub(crate) fn default_one_f64() -> f64 {
    1.0
}

impl Default for CustomFilterSettings {
    fn default() -> Self {
        Self {
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            r_gamma: 1.0,
            g_gamma: 1.0,
            b_gamma: 1.0,
        }
    }
}

pub(crate) static CUSTOM_SETTINGS: Mutex<Option<HashMap<usize, CustomFilterSettings>>> =
    Mutex::new(None);

fn get_settings_file_path() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("LunathBox")
        .join("filter-settings.json")
}

// ─── Filter state persistence (survives app restart) ───

#[derive(serde::Serialize, serde::Deserialize, Clone, Default)]
pub(crate) struct PersistentFilterState {
    pub(crate) filter_active: bool,
    pub(crate) temperature: i32,
    pub(crate) brightness: i32,
    pub(crate) contrast: i32,
    pub(crate) saturation: i32,
    pub(crate) r_gamma: f64,
    pub(crate) g_gamma: f64,
    pub(crate) b_gamma: f64,
    pub(crate) mode: i32,
    pub(crate) icc_active: bool,
    pub(crate) active_icc_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) icc_ramp: Option<Vec<Vec<u16>>>,
    #[serde(default)]
    pub(crate) stacked: bool,
    #[serde(default)]
    pub(crate) stack_preset_ids: Vec<String>,
}

pub(crate) fn save_all_filter_states() {
    ensure_display_states();
    let lock = DISPLAY_STATES.lock().unwrap();
    let states = lock.as_ref().unwrap();

    let mut data: HashMap<usize, PersistentFilterState> = HashMap::new();
    for (i, mtx) in states.iter().enumerate() {
        let s = mtx.lock().unwrap();
        data.insert(
            i,
            PersistentFilterState {
                filter_active: s.filter_active,
                temperature: s.temperature,
                brightness: s.brightness,
                contrast: s.contrast,
                saturation: s.saturation,
                r_gamma: s.r_gamma,
                g_gamma: s.g_gamma,
                b_gamma: s.b_gamma,
                mode: s.mode,
                icc_active: s.icc_active,
                active_icc_id: s.active_icc_id.clone(),
                icc_ramp: s.icc_ramp.map(|r| r.iter().map(|ch| ch.to_vec()).collect()),
                stacked: s.stacked,
                stack_preset_ids: s.stack_preset_ids.clone(),
            },
        );
    }

    let path = get_settings_file_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let string_map: HashMap<String, &PersistentFilterState> =
        data.iter().map(|(k, v)| (k.to_string(), v)).collect();
    let mut existing: serde_json::Value = if path.exists() {
        fs::read_to_string(&path)
            .ok()
            .and_then(|c| serde_json::from_str(&c).ok())
            .unwrap_or(serde_json::json!({}))
    } else {
        serde_json::json!({})
    };
    existing["filter-state"] = serde_json::to_value(&string_map).unwrap();
    if let Err(e) = fs::write(&path, serde_json::to_string_pretty(&existing).unwrap()) {
        log::error!("save_all_filter_states: failed to write: {}", e);
    }
}

pub(crate) fn load_all_filter_states() -> HashMap<usize, PersistentFilterState> {
    let path = get_settings_file_path();
    if path.exists() {
        if let Ok(content) = fs::read_to_string(&path) {
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&content) {
                if let Some(state_value) = json.get("filter-state") {
                    if let Ok(map) = serde_json::from_value::<HashMap<String, PersistentFilterState>>(
                        state_value.clone(),
                    ) {
                        return map
                            .into_iter()
                            .filter_map(|(k, v)| k.parse::<usize>().ok().map(|idx| (idx, v)))
                            .collect();
                    }
                }
            }
        }
    }
    HashMap::new()
}

/// Called once on startup: loads saved filter state into memory and re-applies
/// the ICC if the filter was active when the app last closed.
pub fn restore_state_on_startup() {
    #[cfg(target_os = "windows")]
    {
        ensure_display_states();
        let saved = load_all_filter_states();
        if saved.is_empty() {
            return;
        }

        for (idx, pstate) in &saved {
            with_display_state(*idx, |state| {
                state.filter_active = false; // don't auto-apply on startup
                state.temperature = pstate.temperature;
                state.brightness = pstate.brightness;
                state.contrast = pstate.contrast;
                state.saturation = pstate.saturation;
                state.r_gamma = pstate.r_gamma;
                state.g_gamma = pstate.g_gamma;
                state.b_gamma = pstate.b_gamma;
                state.mode = pstate.mode;
                state.icc_active = pstate.icc_active;
                state.active_icc_id = pstate.active_icc_id.clone();
                state.icc_ramp = pstate.icc_ramp.as_ref().map(|r| {
                    let mut arr = [[0u16; 256]; 3];
                    for ch in 0..3.min(r.len()) {
                        for (i, &v) in r[ch].iter().enumerate().take(256) {
                            arr[ch][i] = v;
                        }
                    }
                    arr
                });
            });
            log::info!(
                "restore_state_on_startup[{}]: loaded state (icc={}, toggle=OFF)",
                idx,
                pstate.icc_active
            );
        }
    }
}

fn load_custom_settings_from_file() -> HashMap<usize, CustomFilterSettings> {
    let path = get_settings_file_path();
    if path.exists() {
        if let Ok(content) = fs::read_to_string(&path) {
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&content) {
                if let Some(settings_value) = json.get("custom-filter-settings") {
                    if let Ok(map) = serde_json::from_value::<HashMap<String, CustomFilterSettings>>(
                        settings_value.clone(),
                    ) {
                        return map
                            .into_iter()
                            .filter_map(|(k, v)| k.parse::<usize>().ok().map(|idx| (idx, v)))
                            .collect();
                    }
                }
            }
        }
    }
    HashMap::new()
}

pub(crate) fn save_custom_settings_to_file(
    settings: &HashMap<usize, CustomFilterSettings>,
) -> Result<(), String> {
    let path = get_settings_file_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let string_map: HashMap<String, &CustomFilterSettings> =
        settings.iter().map(|(k, v)| (k.to_string(), v)).collect();
    let mut existing: serde_json::Value = if path.exists() {
        fs::read_to_string(&path)
            .ok()
            .and_then(|c| serde_json::from_str(&c).ok())
            .unwrap_or(serde_json::json!({}))
    } else {
        serde_json::json!({})
    };
    existing["custom-filter-settings"] = serde_json::to_value(&string_map).unwrap();
    fs::write(&path, serde_json::to_string_pretty(&existing).unwrap())
        .map_err(|e| format!("无法保存设置: {}", e))?;
    Ok(())
}

pub(crate) fn get_or_load_custom_settings() -> HashMap<usize, CustomFilterSettings> {
    let mut settings_lock = CUSTOM_SETTINGS.lock().unwrap();
    if settings_lock.is_none() {
        let settings = load_custom_settings_from_file();
        *settings_lock = Some(settings.clone());
        settings
    } else {
        settings_lock.as_ref().unwrap().clone()
    }
}
