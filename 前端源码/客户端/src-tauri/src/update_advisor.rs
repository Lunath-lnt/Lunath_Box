//! 服务与驱动更新提醒（需求 6）
//!
//! 职责与边界：
//! - 只做「读取 + 比对 + 建议」，是纯只读模块：从不修改服务启动类型、不安装驱动、不下载任何文件；
//!   界面上的「建议手动 / 建议自动 / 建议禁用」只是一句文案，实际改动由用户在系统或既有模块里自行完成。
//! - 应用的更新信息来自远端清单 GET https://lunath.top:8445/config/update_manifest.json（超时 8 秒），
//!   清单 404、超时或 JSON 解析失败一律优雅降级：manifest 记为 None 并在 notes 里留一条中文说明，
//!   本模块不因为网络问题返回 Err，更不会退出进程。
//! - 显卡驱动版本沿用 crate::nvapi::get_nvidia_driver_version()；非 NVIDIA 显卡时该接口返回 0 或
//!   调用失败，此时不做驱动版本判定，只在 notes 里说明「不是 N 卡」。
//! - 服务现状来自 crate::service_manager::scan_services()，只读调用，绝不触碰其写接口。

use serde::{Deserialize, Deserializer, Serialize};
use tauri::AppHandle;

/// 远端更新清单地址（公开域名，不含任何账号/密钥/服务器路径）
const MANIFEST_URL: &str = "https://lunath.top:8445/config/update_manifest.json";

/// 清单请求超时（秒）
const MANIFEST_TIMEOUT_SEC: u64 = 8;

/// 与服务实现相同的 UA，避免被简单拦截
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) \
    AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// ---------------------------------------------------------------------------
// 远端清单
// ---------------------------------------------------------------------------

/// 应用更新条目
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ManifestApp {
    /// 清单里的最新版本号
    #[serde(default, deserialize_with = "de_flexible_string")]
    pub version: Option<String>,
    /// 下载/更新页地址
    #[serde(default, deserialize_with = "de_flexible_string")]
    pub url: Option<String>,
    /// 更新说明
    #[serde(default, deserialize_with = "de_flexible_string")]
    pub notes: Option<String>,
}

/// 显卡驱动更新条目
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ManifestGpu {
    /// 清单里的最新驱动版本
    #[serde(default, deserialize_with = "de_flexible_string")]
    pub latest: Option<String>,
    /// 驱动下载页地址
    #[serde(default, deserialize_with = "de_flexible_string")]
    pub url: Option<String>,
    /// 更新说明
    #[serde(default, deserialize_with = "de_flexible_string")]
    pub notes: Option<String>,
    /// 本应用支持的最低驱动版本，低于它只做提醒
    #[serde(default, deserialize_with = "de_flexible_string")]
    pub min_supported: Option<String>,
}

/// 远端清单（字段全部可缺失，缺字段按 None 兜底，不产生反序列化错误）
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateManifest {
    /// 清单生成时间
    #[serde(default, deserialize_with = "de_flexible_string")]
    pub updated_at: Option<String>,
    /// 清单级公告
    #[serde(default, deserialize_with = "de_flexible_string")]
    pub note: Option<String>,
    /// 应用更新信息
    #[serde(default)]
    pub app: Option<ManifestApp>,
    /// 显卡驱动更新信息
    #[serde(default)]
    pub gpu: Option<ManifestGpu>,
}

/// 把可能是字符串或数字的 JSON 值统一读成 String（清单字段可能写成 12.2.2 或 610.88）
fn de_flexible_string<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let raw = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(raw.and_then(|v| match v {
        serde_json::Value::Null => None,
        serde_json::Value::String(s) => {
            let t = s.trim().to_string();
            if t.is_empty() {
                None
            } else {
                Some(t)
            }
        }
        serde_json::Value::Number(n) => Some(n.to_string()),
        serde_json::Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }))
}

// ---------------------------------------------------------------------------
// 对外结果
// ---------------------------------------------------------------------------

/// 单条服务建议
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceAdvice {
    /// 服务键名
    pub name: String,
    /// 中文显示名
    pub display: String,
    /// 现状：running / stopped / disabled / 扫描未返回（未安装或手动启动）
    pub state: String,
    /// 启动类型：auto / disabled / unknown
    pub start_type: String,
    /// 建议手动 / 建议自动 / 建议禁用 / 无建议
    pub recommended: String,
    /// 是否与建议明显冲突（仅可关名单会为 true）
    pub deviates: bool,
    /// 本条的补充说明
    pub note: String,
}

/// 更新提醒汇总
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAdvice {
    /// 当前应用版本
    pub app_version: String,
    /// 清单里的最新应用版本
    pub app_latest: Option<String>,
    /// 是否有应用更新（无清单时为 false）
    pub app_has_update: bool,
    /// 当前 NVIDIA 驱动版本（非 N 卡为 None）
    pub gpu_driver: Option<String>,
    /// 清单里的最新驱动版本
    pub gpu_latest: Option<String>,
    /// 是否建议更新驱动
    pub gpu_has_update: bool,
    /// 驱动下载页
    pub gpu_url: Option<String>,
    /// 关注名单的服务建议
    pub services: Vec<ServiceAdvice>,
    /// 清单更新时间
    pub manifest_updated_at: Option<String>,
    /// 全部中文说明（降级原因、非 N 卡说明等）
    pub notes: Vec<String>,
}

// ---------------------------------------------------------------------------
// 服务关注名单
// ---------------------------------------------------------------------------

/// 单条固定推荐
struct WatchRecommend {
    /// 服务键名
    name: &'static str,
    /// 中文显示名
    display: &'static str,
    /// 建议自动 | 建议手动 | 建议禁用 | 无建议
    recommended: &'static str,
    /// 是否属于「公认可关」名单（只有这些才会给出改动建议并判定偏离）
    closable: bool,
    /// 只读报告的说明
    note: &'static str,
}

/// 关注名单。只有 dmwappushservice / mapsbroker / diagtrack 属于公认可关，
/// 其余服务仅报告现状，不引导用户改动，避免影响系统功能。
const SERVICE_WATCH: &[WatchRecommend] = &[
    WatchRecommend {
        name: "wuauserv",
        display: "Windows 更新",
        recommended: "无建议",
        closable: false,
        note: "系统更新通道，关闭会失去安全补丁，不建议改动。",
    },
    WatchRecommend {
        name: "bits",
        display: "后台智能传输",
        recommended: "无建议",
        closable: false,
        note: "负责后台下载更新与商店内容，不建议改动。",
    },
    WatchRecommend {
        name: "sysmain",
        display: "SysMain 预读",
        recommended: "无建议",
        closable: false,
        note: "机械盘上可关、固态盘影响小，取决于硬件，不给出统一建议。",
    },
    WatchRecommend {
        name: "diagtrack",
        display: "连接用户体验与遥测",
        recommended: "建议禁用",
        closable: true,
        note: "遥测上报服务，公认可关；禁用后不影响正常使用。",
    },
    WatchRecommend {
        name: "spooler",
        display: "打印后台",
        recommended: "无建议",
        closable: false,
        note: "不打印机时占用极低，是否关闭取决于是否有打印需求。",
    },
    WatchRecommend {
        name: "themes",
        display: "主题",
        recommended: "无建议",
        closable: false,
        note: "关闭会导致界面主题异常，不建议改动。",
    },
    WatchRecommend {
        name: "audiosrv",
        display: "音频",
        recommended: "无建议",
        closable: false,
        note: "关闭会导致没有声音，不建议改动。",
    },
    WatchRecommend {
        name: "wsearch",
        display: "Windows 搜索",
        recommended: "无建议",
        closable: false,
        note: "关闭会失去开始菜单与资源管理器搜索，按使用习惯自行决定。",
    },
    WatchRecommend {
        name: "dmwappushservice",
        display: "WAP 推送",
        recommended: "建议禁用",
        closable: true,
        note: "设备管理推送服务，公认可关。",
    },
    WatchRecommend {
        name: "mapsbroker",
        display: "下载地图",
        recommended: "建议禁用",
        closable: true,
        note: "离线地图下载服务，公认可关；禁用后地图应用无法下载离线地图。",
    },
];

// ---------------------------------------------------------------------------
// 只读读取
// ---------------------------------------------------------------------------

/// 读取当前应用版本（来自 tauri 的包信息）
fn app_version_of(app: &AppHandle) -> String {
    app.package_info().version.to_string()
}

/// 读取当前 NVIDIA 驱动版本。非 N 卡 / 查询失败时返回 None 并给出中文说明。
fn read_nvidia_driver() -> (Option<String>, Vec<String>) {
    let mut notes: Vec<String> = Vec::new();
    match crate::nvapi::get_nvidia_driver_version() {
        Ok(info) => {
            if info.version == 0 {
                notes.push(
                    "未检测到可用的 NVIDIA 显卡，跳过驱动版本比对（非 N 卡不做驱动判定）。"
                        .to_string(),
                );
                (None, notes)
            } else {
                // NVAPI 把驱动版本压成一个整数，如 610088 表示 610.88
                let major = info.version / 100;
                let minor = info.version % 100;
                (Some(format!("{}.{}", major, minor)), notes)
            }
        }
        Err(e) => {
            notes.push(format!(
                "读取 NVIDIA 驱动版本失败（{e}），跳过驱动版本比对；非 N 卡属正常情况。"
            ));
            (None, notes)
        }
    }
}

/// 拉取远端清单：超时 / 404 / 解析失败全部降级为 (None, 说明)，不返回 Err。
async fn fetch_manifest() -> (Option<UpdateManifest>, Vec<String>) {
    let mut notes: Vec<String> = Vec::new();

    let client = match reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(std::time::Duration::from_secs(MANIFEST_TIMEOUT_SEC))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            notes.push(format!("创建 HTTP 客户端失败（{e}），本次不检查更新。"));
            return (None, notes);
        }
    };

    let resp = match client.get(MANIFEST_URL).send().await {
        Ok(r) => r,
        Err(e) => {
            notes.push(format!(
                "连接更新服务器失败（{e}），本次不检查更新，仅报告本地现状。"
            ));
            return (None, notes);
        }
    };

    let status = resp.status();
    if status.as_u16() == 404 {
        notes.push("更新服务器暂无清单（404），本次不提示应用更新。".to_string());
        return (None, notes);
    }
    if !status.is_success() {
        notes.push(format!(
            "更新服务器返回异常状态码 {}，本次不提示应用更新。",
            status
        ));
        return (None, notes);
    }

    match resp.json::<UpdateManifest>().await {
        Ok(m) => (Some(m), notes),
        Err(e) => {
            notes.push(format!(
                "更新清单解析失败（{e}），本次不提示应用更新，其余检查照常。"
            ));
            (None, notes)
        }
    }
}

/// 扫描服务现状并套用关注名单，全程只读。
async fn collect_service_advice() -> (Vec<ServiceAdvice>, Vec<String>) {
    let mut notes: Vec<String> = Vec::new();

    let scanned = match crate::service_manager::scan_services().await {
        Ok(list) => list,
        Err(e) => {
            notes.push(format!(
                "服务扫描失败（{e}），本次无法给出服务现状，其余检查照常。"
            ));
            Vec::new()
        }
    };

    let mut out: Vec<ServiceAdvice> = Vec::with_capacity(SERVICE_WATCH.len());
    for w in SERVICE_WATCH {
        let hit = scanned.iter().find(|s| s.name.eq_ignore_ascii_case(w.name));

        let (state, start_type, deviates, extra) = match hit {
            Some(item) => {
                let start_type = if item.is_disabled {
                    "disabled"
                } else {
                    "auto"
                };
                let state = if item.is_disabled {
                    "已禁用"
                } else if item.is_running {
                    "正在运行"
                } else {
                    "已停止"
                };
                // 只有可关名单才判定偏离：建议禁用却仍在自动启动才算明显冲突
                let deviates = w.closable && w.recommended == "建议禁用" && !item.is_disabled;
                let extra = if deviates {
                    format!(
                        "{} 目前是自动启动，可考虑改为禁用。",
                        w.display
                    )
                } else if item.is_disabled && w.closable {
                    "当前已禁用，与建议一致。".to_string()
                } else {
                    String::new()
                };
                (state.to_string(), start_type.to_string(), deviates, extra)
            }
            None => (
                "扫描未返回".to_string(),
                "unknown".to_string(),
                false,
                "当前扫描没有返回该服务，可能未安装、可能被策略隐藏，或已是手动启动（只读扫描只列出自动启动与已禁用的服务）。"
                    .to_string(),
            ),
        };

        let mut note = w.note.to_string();
        if !extra.is_empty() {
            note = format!("{} {}", note, extra);
        }

        out.push(ServiceAdvice {
            name: w.name.to_string(),
            display: w.display.to_string(),
            state,
            start_type,
            recommended: w.recommended.to_string(),
            deviates,
            note,
        });
    }

    if !scanned.is_empty() {
        notes.push(
            "服务扫描为只读：只列出自动启动与已禁用的服务，因此「扫描未返回」不代表服务不存在。"
                .to_string(),
        );
    }

    (out, notes)
}

// ---------------------------------------------------------------------------
// 版本比较
// ---------------------------------------------------------------------------

/// 取出版本号里的数字段，忽略 v 前缀、-beta 之类的后缀，最多比 4 段
fn version_segments(v: &str) -> Vec<u64> {
    let mut out: Vec<u64> = Vec::new();
    let mut cur = String::new();
    for ch in v.chars() {
        if ch.is_ascii_digit() {
            cur.push(ch);
        } else if !cur.is_empty() {
            out.push(cur.parse::<u64>().unwrap_or(0));
            cur.clear();
            if out.len() >= 4 {
                break;
            }
        }
    }
    if out.len() < 4 && !cur.is_empty() {
        out.push(cur.parse::<u64>().unwrap_or(0));
    }
    while out.len() < 4 {
        out.push(0);
    }
    out
}

/// 比较版本：返回 Ordering，用于判断「远端是否更新」
fn version_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    version_segments(a).cmp(&version_segments(b))
}

/// 远端版本是否比本地版本新
fn is_newer(remote: &str, local: &str) -> bool {
    version_cmp(remote, local) == std::cmp::Ordering::Greater
}

// ---------------------------------------------------------------------------
// 命令
// ---------------------------------------------------------------------------

/// 汇总「应用更新 + 驱动更新 + 服务现状」。纯只读，网络失败只降级不报错。
#[tauri::command]
pub async fn update_advisor_scan(app: AppHandle) -> Result<UpdateAdvice, String> {
    let mut notes: Vec<String> = Vec::new();
    let app_version = app_version_of(&app);

    // 1) 本地只读信息（服务、驱动），不依赖网络
    let (services, service_notes) = collect_service_advice().await;
    notes.extend(service_notes);
    let (gpu_driver, driver_notes) = read_nvidia_driver();
    notes.extend(driver_notes);

    // 2) 远端清单，失败即降级
    let (manifest, manifest_notes) = fetch_manifest().await;
    notes.extend(manifest_notes);

    let manifest_updated_at = manifest.as_ref().and_then(|m| m.updated_at.clone());
    if let Some(note) = manifest.as_ref().and_then(|m| m.note.clone()) {
        notes.push(format!("服务器公告：{}", note));
    }

    // 3) 应用版本比对
    let mut app_latest: Option<String> = None;
    let mut app_has_update = false;
    if let Some(app_info) = manifest.as_ref().and_then(|m| m.app.clone()) {
        if let Some(latest) = app_info.version.clone() {
            if is_newer(&latest, &app_version) {
                app_has_update = true;
                if let Some(u) = app_info.url.clone() {
                    notes.push(format!("发现新版本 {}，更新地址：{}", latest, u));
                } else {
                    notes.push(format!("发现新版本 {}。", latest));
                }
            } else {
                notes.push("当前已是最新版本。".to_string());
            }
            app_latest = Some(latest);
        }
        if let Some(n) = app_info.notes.clone() {
            notes.push(format!("应用更新说明：{}", n));
        }
    }

    // 4) 驱动版本比对（只在确认是 N 卡时才判）
    let mut gpu_latest: Option<String> = None;
    let mut gpu_has_update = false;
    let mut gpu_url: Option<String> = None;
    if let Some(gpu_info) = manifest.as_ref().and_then(|m| m.gpu.clone()) {
        gpu_latest = gpu_info.latest.clone();
        gpu_url = gpu_info.url.clone();
        if let Some(n) = gpu_info.notes.clone() {
            notes.push(format!("驱动更新说明：{}", n));
        }
        match (&gpu_driver, &gpu_latest) {
            (Some(local), Some(latest)) => {
                if is_newer(latest, local) {
                    gpu_has_update = true;
                    notes.push(format!("驱动可更新：当前 {} → 最新 {}。", local, latest));
                } else {
                    notes.push(format!("驱动已是最新（当前 {}）。", local));
                }
                if let Some(min) = &gpu_info.min_supported {
                    if version_cmp(local, min) == std::cmp::Ordering::Less {
                        notes.push(format!(
                            "当前驱动 {} 低于本应用要求的最低版本 {}，建议尽快更新。",
                            local, min
                        ));
                    }
                }
            }
            (None, Some(_)) => {
                notes.push(
                    "不是 N 卡或未取到驱动版本，仅展示清单中的最新驱动，不做判定。".to_string(),
                );
            }
            _ => {}
        }
    }

    Ok(UpdateAdvice {
        app_version,
        app_latest,
        app_has_update,
        gpu_driver,
        gpu_latest,
        gpu_has_update,
        gpu_url,
        services,
        manifest_updated_at,
        notes,
    })
}

/// 只扫描服务现状，不联网、不改任何配置。
#[tauri::command]
pub async fn update_advisor_services() -> Result<Vec<ServiceAdvice>, String> {
    let (services, _notes) = collect_service_advice().await;
    Ok(services)
}
