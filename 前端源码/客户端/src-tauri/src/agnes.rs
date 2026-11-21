//! Agnes（国内版 agnes-ai.cn）图像生成接入。
//!
//! 接口（按官方 wiki 的模型手册实测确认，不是照记忆写的）：
//!   POST https://api.agnes-ai.cn/v1/images/generations
//!   GET  https://api.agnes-ai.cn/v1/models
//!
//! 实测要点（2026-10-04 本机直连验证）：
//!   1. 必填是 `model` / `prompt` / `size` 三项；`size` 用档位 `1K|2K|3K|4K`，
//!      宽高比走独立的 `ratio` 字段。把 `1920x1080` 这类精确像素写进 `size`
//!      会被服务自行归到最接近档位，尺寸和预期对不上，别当成模型不稳定。
//!   2. `response_format` **不能放在请求体顶层** —— 顶层放它连同 `n` 一起会被网关判成
//!      `401 无效的令牌`（密钥本身是好的，实测很误导人）。要 URL 就写
//!      `extra_body.response_format: "url"`。
//!   3. 成功响应里 `data[0].url` 与 `b64_json` 两种载荷都要认：只给 url 时我们再把图
//!      取回来转 base64，前端拿到的一律是可用的 base64，避免在 WebView 里直连第三方域名。
//!   4. 模型名没有渠道时返回 **503**（不是 404），body 是 OpenAI 风格 error 对象。
//!      当前账号实测可用：`agnes-image-2.5-flash`、`agnes-image-2.1-flash`；
//!      `agnes-image-2.0-flash` 文档里有写，实际 503 无渠道，所以不放开给用户选。
//!
//! 密钥：优先环境变量 `AGNES_API_KEY`，其次前端传入（设置页输入，落在本机 settings.json）。
//! 任何情况下都不写进仓库、日志与公开配置。

use base64::Engine as _;
use serde::Deserialize;
use serde::Serialize;

const GENERATIONS_URL: &str = "https://api.agnes-ai.cn/v1/images/generations";
const MODELS_URL: &str = "https://api.agnes-ai.cn/v1/models";
const API_KEY_ENV_VAR: &str = "AGNES_API_KEY";

const CONNECT_TIMEOUT_SECS: u64 = 10;
/// 出图比取网页慢得多，2K/4K 档位实测十秒上下，留足余量
const REQUEST_TIMEOUT_SECS: u64 = 180;
const DOWNLOAD_TIMEOUT_SECS: u64 = 90;

/// 实测有渠道的图像模型，顺序即默认顺序
pub const SUPPORTED_MODELS: &[&str] = &["agnes-image-2.5-flash", "agnes-image-2.1-flash"];
pub const SUPPORTED_SIZES: &[&str] = &["1K", "2K", "3K", "4K"];
pub const SUPPORTED_RATIOS: &[&str] = &["1:1", "3:4", "4:3", "16:9", "9:16", "2:3", "3:2", "21:9"];
/// 提示词上限，超出直接拒，避免用户把整篇文档塞进去还纳闷为什么效果飘
const MAX_PROMPT_CHARS: usize = 1500;

#[derive(Debug, Deserialize)]
struct GenerationResponse {
    data: Option<Vec<GenerationItem>>,
    error: Option<ApiError>,
}

#[derive(Debug, Deserialize)]
struct GenerationItem {
    url: Option<String>,
    b64_json: Option<String>,
    #[allow(dead_code)]
    revised_prompt: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ApiError {
    message: Option<String>,
    r#type: Option<String>,
    code: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ModelsResponse {
    data: Option<Vec<ModelEntry>>,
}

#[derive(Debug, Deserialize)]
struct ModelEntry {
    id: String,
}

#[derive(Clone, Serialize)]
pub struct GeneratedImage {
    /// 图片二进制 base64（不含 data URL 前缀）
    pub image_base64: String,
    /// 由文件头嗅出来的 MIME，服务给的 content-type 不一定准
    pub mime: String,
    pub width: u32,
    pub height: u32,
    /// 载荷来自 b64_json 还是又去 url 取了一次
    pub source: String,
    pub model: String,
    pub size: String,
    pub ratio: String,
    /// 耗时毫秒，前端用它解释"为什么等了这么久"
    pub elapsed_ms: u64,
}

fn resolve_api_key(frontend_key: Option<String>) -> Option<String> {
    if let Ok(v) = std::env::var(API_KEY_ENV_VAR) {
        let trimmed = v.trim().to_string();
        if !trimmed.is_empty() {
            return Some(trimmed);
        }
    }
    frontend_key
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty())
}

fn build_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(CONNECT_TIMEOUT_SECS))
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .user_agent(concat!("LunathBox/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("CLIENT_INIT|初始化网络客户端失败: {e}"))
}

/// 从文件头认图片类型，顺带读出宽高（PNG/JPEG/GIF/WebP）
fn sniff_image(bytes: &[u8]) -> Option<(String, u32, u32)> {
    if bytes.len() >= 24 && bytes[0..8] == [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a] {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        return Some(("image/png".to_string(), w, h));
    }
    if bytes.len() >= 4 && bytes[0] == 0xff && bytes[1] == 0xd8 {
        // 扫 SOF0/SOF2 取尺寸
        let mut i = 2usize;
        while i + 9 < bytes.len() {
            if bytes[i] != 0xff {
                i += 1;
                continue;
            }
            let marker = bytes[i + 1];
            let len = u16::from_be_bytes([bytes[i + 2], bytes[i + 3]]) as usize;
            if (0xc0..=0xcf).contains(&marker) && marker != 0xc4 && marker != 0xc8 && marker != 0xcc
            {
                let h = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
                let w = u16::from_be_bytes([bytes[i + 7], bytes[i + 8]]) as u32;
                return Some(("image/jpeg".to_string(), w, h));
            }
            if marker == 0xd8 || marker == 0x01 || (0xd0..=0xd9).contains(&marker) {
                i += 2;
            } else {
                i += 2 + len.max(2);
            }
        }
        return Some(("image/jpeg".to_string(), 0, 0));
    }
    if bytes.len() >= 30 && &bytes[0..6] == b"GIF87a"
        || bytes.len() >= 30 && &bytes[0..6] == b"GIF89a"
    {
        let w = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
        let h = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
        return Some(("image/gif".to_string(), w, h));
    }
    if bytes.len() >= 30 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(("image/webp".to_string(), 0, 0));
    }
    None
}

fn describe_error(status: reqwest::StatusCode, body: &str) -> String {
    if let Ok(j) = serde_json::from_str::<GenerationResponse>(body) {
        if let Some(err) = j.error {
            let msg = err.message.unwrap_or_default();
            let code = err.code.unwrap_or_default();
            let tag = if err.r#type.as_deref().unwrap_or("").is_empty() {
                String::new()
            } else {
                format!(" [{}]", err.r#type.unwrap_or_default())
            };
            return match status.as_u16() {
                401 => format!("INVALID_KEY|密钥无效或已被重置：{msg}{tag}"),
                402 | 403 => format!("NO_QUOTA|额度或权限不足：{msg}{tag}"),
                429 => format!("RATE_LIMITED|请求过于频繁，稍后再试：{msg}{tag}"),
                503 => format!(
                    "MODEL_UNAVAILABLE|该模型当前没有可用渠道（{code}{tag}），换模型或稍后再试：{msg}"
                ),
                other => format!("API_ERROR|接口返回 {other}{tag}：{msg}"),
            };
        }
    }
    let preview: String = body.chars().take(160).collect();
    format!("BAD_RESPONSE|接口返回 {}：{preview}", status.as_u16())
}

/// 生成一张图。错误一律 `CODE|中文说明`，前端 parseAgnesError 负责再包一层。
#[tauri::command]
pub async fn agnes_generate_image(
    prompt: String,
    model: Option<String>,
    size: Option<String>,
    ratio: Option<String>,
    api_key: Option<String>,
) -> Result<GeneratedImage, String> {
    let prompt = prompt.trim().to_string();
    if prompt.is_empty() {
        return Err("INVALID_PROMPT|提示词是空的，先选一条内置提示词或自己写一句".to_string());
    }
    if prompt.chars().count() > MAX_PROMPT_CHARS {
        return Err(format!(
            "PROMPT_TOO_LONG|提示词 {}/{} 字符，太长的描述会互相打架，砍到 {} 字以内更好",
            prompt.chars().count(),
            MAX_PROMPT_CHARS,
            MAX_PROMPT_CHARS
        ));
    }
    let model = model
        .filter(|m| !m.trim().is_empty())
        .unwrap_or_else(|| SUPPORTED_MODELS[0].to_string());
    if !SUPPORTED_MODELS.contains(&model.as_str()) {
        return Err(format!(
            "INVALID_MODEL|不支持的模型「{model}」，可选：{}",
            SUPPORTED_MODELS.join("、")
        ));
    }
    let size = size
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "2K".to_string());
    if !SUPPORTED_SIZES.contains(&size.as_str()) {
        return Err(format!(
            "INVALID_SIZE|不支持的尺寸档位「{size}」，可选：{}",
            SUPPORTED_SIZES.join("、")
        ));
    }
    let ratio = ratio
        .filter(|r| !r.trim().is_empty())
        .unwrap_or_else(|| "16:9".to_string());
    if !SUPPORTED_RATIOS.contains(&ratio.as_str()) {
        return Err(format!(
            "INVALID_RATIO|不支持的宽高比「{ratio}」，可选：{}",
            SUPPORTED_RATIOS.join("、")
        ));
    }
    let key = resolve_api_key(api_key).ok_or_else(|| {
        format!(
            "NO_API_KEY|还没有 Agnes 密钥：在设置里填一次（只存本机），或给本机加环境变量 {API_KEY_ENV_VAR}"
        )
    })?;

    let client = build_client(REQUEST_TIMEOUT_SECS)?;
    let started = std::time::Instant::now();
    // 注意 response_format 只在 extra_body 里放，顶层放会被网关判成 401
    let body = serde_json::json!({
        "model": model,
        "prompt": prompt,
        "size": size,
        "ratio": ratio,
        "extra_body": { "response_format": "url" },
    });
    let resp = client
        .post(GENERATIONS_URL)
        .header("Authorization", format!("Bearer {key}"))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("NETWORK_ERROR|连接 Agnes 失败：{e}"))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("READ_ERROR|读取响应失败：{e}"))?;
    if !status.is_success() {
        return Err(describe_error(status, &text));
    }
    let parsed: GenerationResponse =
        serde_json::from_str(&text).map_err(|e| format!("BAD_RESPONSE|解析响应失败：{e}"))?;
    let item = parsed
        .data
        .and_then(|d| d.into_iter().next())
        .ok_or_else(|| "EMPTY_RESPONSE|接口没返回图片，可能是额度或内容审核问题".to_string())?;

    let (bytes, source) = match item.b64_json.filter(|b| !b.trim().is_empty()) {
        Some(b64) => (
            base64::engine::general_purpose::STANDARD
                .decode(b64.trim())
                .map_err(|e| format!("BAD_BASE64|解码失败：{e}"))?,
            "b64_json".to_string(),
        ),
        None => {
            let url = item
                .url
                .filter(|u| !u.trim().is_empty())
                .ok_or_else(|| "EMPTY_PAYLOAD|响应里既没有 b64_json 也没有 url".to_string())?;
            let dl = build_client(DOWNLOAD_TIMEOUT_SECS)?
                .get(&url)
                .send()
                .await
                .map_err(|e| format!("DOWNLOAD_ERROR|取回图片失败：{e}"))?;
            let dl_status = dl.status();
            if !dl_status.is_success() {
                return Err(format!(
                    "DOWNLOAD_ERROR|取回图片返回 {}",
                    dl_status.as_u16()
                ));
            }
            (
                dl.bytes()
                    .await
                    .map_err(|e| format!("DOWNLOAD_ERROR|下载图片中断：{e}"))?
                    .to_vec(),
                "url".to_string(),
            )
        }
    };
    if bytes.is_empty() {
        return Err("EMPTY_RESPONSE|拿到的图片是 0 字节".to_string());
    }
    let (mime, width, height) =
        sniff_image(&bytes).unwrap_or_else(|| ("application/octet-stream".to_string(), 0, 0));
    if mime == "application/octet-stream" {
        return Err("NOT_IMAGE|返回内容不是可识别的图片（可能是一次错误页）".to_string());
    }

    Ok(GeneratedImage {
        image_base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
        mime,
        width,
        height,
        source,
        model,
        size,
        ratio,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

/// 把生成结果落到截图页同一个目录（用户在设置里选的那个），返回完整路径。
/// 不弹保存对话框：同步对话框要占住消息循环，而生图本来就在等网络，多一次卡顿不值。
#[derive(Clone, Serialize)]
pub struct SavedImage {
    pub file_name: String,
    pub full_path: String,
    pub size_bytes: u64,
}

#[tauri::command]
pub fn save_agnes_image(image_base64: String, ext: Option<String>) -> Result<SavedImage, String> {
    use std::path::Path;

    let bytes = base64::engine::general_purpose::STANDARD
        .decode(image_base64.trim())
        .map_err(|e| format!("BAD_BASE64|解码失败：{e}"))?;
    if bytes.is_empty() {
        return Err("EMPTY_RESPONSE|没有可保存的图片数据".to_string());
    }
    let sniffed = sniff_image(&bytes).map(|(m, _, _)| m).unwrap_or_default();
    // 先落两个 String 再取 &str：直接在 match 元组里写临时量的 as_str() 会借用已释放的临时值
    let want_ext = ext.unwrap_or_default().to_lowercase();
    let want_ext = want_ext.as_str();
    let ext = match (want_ext, sniffed.as_str()) {
        (e, _) if e == "png" || e == "jpg" || e == "jpeg" || e == "webp" || e == "gif" => e,
        (_, m) if m.contains("jpeg") => "jpg",
        (_, m) if m.contains("webp") => "webp",
        (_, m) if m.contains("gif") => "gif",
        _ => "png",
    };

    let dir = crate::screenshot::current_dir();
    let dir_path = Path::new(&dir);
    std::fs::create_dir_all(dir_path).map_err(|e| format!("创建目录失败: {e}"))?;
    let stamp = crate::screenshot::local_stamp();
    let stem = format!(
        "LunathBox_AI生图_{}",
        stamp.replace(' ', "_").replace(':', "-")
    );
    let path = crate::screenshot::unique_path(dir_path, &stem, ext);
    std::fs::write(&path, &bytes).map_err(|e| format!("写入失败：{e}"))?;

    Ok(SavedImage {
        file_name: path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default(),
        full_path: path.to_string_lossy().replace('/', "\\"),
        size_bytes: bytes.len() as u64,
    })
}

/// 列账号实际可用的图像模型；网关挂了也不报错，返回空表让前端回退到内置清单。
#[tauri::command]
pub async fn agnes_list_models(api_key: Option<String>) -> Vec<String> {
    let Some(key) = resolve_api_key(api_key) else {
        return Vec::new();
    };
    let Ok(client) = build_client(20) else {
        return Vec::new();
    };
    let Ok(resp) = client
        .get(MODELS_URL)
        .header("Authorization", format!("Bearer {key}"))
        .send()
        .await
    else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let Ok(text) = resp.text().await else {
        return Vec::new();
    };
    serde_json::from_str::<ModelsResponse>(&text)
        .ok()
        .and_then(|m| m.data)
        .map(|list| {
            list.into_iter()
                .map(|e| e.id)
                .filter(|id| id.starts_with("agnes-image-"))
                .collect()
        })
        .unwrap_or_default()
}
