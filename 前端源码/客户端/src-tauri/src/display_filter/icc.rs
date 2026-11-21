// 自 display_filter.rs 拆出：ICC 预设与用户滤镜预设管理

use super::*;

// ─── ICC preset management ───

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct IccPreset {
    pub id: String,
    pub name: String,
    pub ramp: Vec<Vec<u16>>,
    pub description: String,
}

impl IccPreset {
    pub(crate) fn to_ramp_array(&self) -> [[u16; 256]; 3] {
        let mut ramp = [[0u16; 256]; 3];
        for (c, chan) in ramp.iter_mut().enumerate() {
            chan.copy_from_slice(&self.ramp[c][..256]);
        }
        ramp
    }
}

#[derive(serde::Serialize, Clone)]
pub struct IccPresetInfo {
    pub id: String,
    pub name: String,
    pub description: String,
}

#[derive(serde::Serialize)]
pub struct IccImportResult {
    pub success: bool,
    pub message: String,
    pub preset: Option<IccPresetInfo>,
}

pub(crate) static ICC_PRESETS: Mutex<Option<Vec<IccPreset>>> = Mutex::new(None);

fn get_icc_file_path() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("LunathBox")
        .join("icc_presets.json")
}

pub(crate) fn load_icc_presets_from_file() -> Vec<IccPreset> {
    let path = get_icc_file_path();
    if let Ok(content) = fs::read_to_string(&path) {
        if let Ok(presets) = serde_json::from_str::<Vec<IccPreset>>(&content) {
            return presets;
        }
    }
    Vec::new()
}

pub(crate) fn save_icc_presets_to_file(presets: &[IccPreset]) -> Result<(), String> {
    let path = get_icc_file_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(
        &path,
        serde_json::to_string_pretty(presets).map_err(|e| format!("序列化失败: {}", e))?,
    )
    .map_err(|e| format!("无法保存: {}", e))?;
    Ok(())
}

pub(crate) fn get_or_load_icc_presets() -> Vec<IccPreset> {
    let mut lock = ICC_PRESETS.lock().unwrap();
    if lock.is_none() {
        let presets = load_icc_presets_from_file();
        *lock = Some(presets.clone());
        presets
    } else {
        lock.as_ref().unwrap().clone()
    }
}

/// Load builtin ICC presets from resources/icc-presets/ directory.
pub(crate) fn load_builtin_icc_preset_infos() -> Vec<IccPresetInfo> {
    let mut result = Vec::new();

    // Scan all possible icc-presets directories
    let search_dirs = [
        PathBuf::from("src-tauri/resources/icc-presets"),
        PathBuf::from("resources/icc-presets"),
    ];

    let mut icc_dir: Option<PathBuf> = None;
    for dir in &search_dirs {
        if dir.exists() {
            icc_dir = Some(dir.clone());
            break;
        }
    }

    if icc_dir.is_none() {
        if let Ok(p) = std::env::current_exe() {
            if let Some(parent) = p.parent() {
                let dir = parent.join("resources/icc-presets");
                if dir.exists() {
                    icc_dir = Some(dir);
                }
            }
        }
    }

    if let Some(dir) = icc_dir {
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("icc") || e.eq_ignore_ascii_case("icm"))
                    .unwrap_or(false)
                {
                    if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                        // Skip preset ICCs that already appear in the filter preset grid.
                        // These are the LunathBox_* files (鲜艳, 电影, 去曝光Pro, etc.).
                        if stem.starts_with("LunathBox_") {
                            continue;
                        }
                        let description = format!("内置 ICC 预设: {}", stem);
                        result.push(IccPresetInfo {
                            id: format!("builtin_{}", stem),
                            name: stem.to_string(),
                            description,
                        });
                    }
                }
            }
        }
    }

    // Sort by name for consistent ordering
    result.sort_by(|a, b| a.name.cmp(&b.name));
    result
}

/// Get the file path for a builtin ICC preset by its filename.
pub(crate) fn get_builtin_icc_filename(preset_id: &str) -> Option<String> {
    // preset_id format: "builtin_LunathBox_游戏"
    let filename = preset_id.strip_prefix("builtin_")?;
    Some(format!("{}.icc", filename))
}

// ─── User filter presets (复用) ───

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct UserFilterPreset {
    pub id: String,
    pub name: String,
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

#[derive(serde::Serialize, Clone)]
pub struct UserFilterPresetInfo {
    pub id: String,
    pub name: String,
    pub temperature: i32,
    pub brightness: i32,
    pub contrast: i32,
    pub saturation: i32,
    pub r_gamma: f64,
    pub g_gamma: f64,
    pub b_gamma: f64,
}

pub(crate) static USER_FILTER_PRESETS: Mutex<Option<Vec<UserFilterPreset>>> = Mutex::new(None);

fn get_user_filter_presets_file_path() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("LunathBox")
        .join("user-filter-presets.json")
}

pub(crate) fn load_user_filter_presets_from_file() -> Vec<UserFilterPreset> {
    let path = get_user_filter_presets_file_path();
    if let Ok(content) = fs::read_to_string(&path) {
        if let Ok(presets) = serde_json::from_str::<Vec<UserFilterPreset>>(&content) {
            return presets;
        }
    }
    Vec::new()
}

pub(crate) fn save_user_filter_presets_to_file(presets: &[UserFilterPreset]) -> Result<(), String> {
    let path = get_user_filter_presets_file_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(
        &path,
        serde_json::to_string_pretty(presets).map_err(|e| format!("序列化失败: {}", e))?,
    )
    .map_err(|e| format!("无法保存: {}", e))?;
    Ok(())
}
