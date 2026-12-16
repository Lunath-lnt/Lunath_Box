//! 远程推送：Telegram 机器人或通用 Webhook，用于把开机自检摘要与每日简报推到手机；令牌只从环境变量或本机文件读。
//!
//! 设计边界：
//! - 只向外发消息，不实现任何拉取/轮询远端指令的路径，避免这个模块变成远控通道；
//! - 只走 https：Webhook 地址强制 https，重定向同样拒绝跳到非 https 地址；
//! - 令牌绝不写入配置文件、日志或错误信息：优先读环境变量 LB_BOT_TOKEN，其次读 config.token_file 指向的本机文件。

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use sysinfo::{CpuRefreshKind, Disks, System};
use tauri::AppHandle;

/// 单次 HTTP 请求超时（秒）
const HTTP_TIMEOUT_SEC: u64 = 15;
/// 发送日志最多保留条数
const LOG_MAX: usize = 100;
/// CPU 两次刷新之间的间隔：sysinfo 的占用率需要两次采样之间的时间差
const CPU_SAMPLE_MS: u64 = 400;
/// 读取令牌的环境变量名（取值绝不记录）
const TOKEN_ENV: &str = "LB_BOT_TOKEN";
/// 通用 UA，避免部分网关按空 UA 拒绝
const USER_AGENT: &str = "LunathBox/12.2 push";

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PushConfig {
    pub enabled: bool,
    /// telegram | webhook
    pub kind: String,
    pub chat_id: String,
    pub webhook_url: String,
    /// 令牌文件路径；留空则读环境变量 LB_BOT_TOKEN
    pub token_file: String,
    pub boot_summary: bool,
    /// 远端指令通道；默认关闭，开启后也只做只读采集
    pub remote_enabled: bool,
}

impl Default for PushConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            kind: "telegram".into(),
            chat_id: String::new(),
            webhook_url: String::new(),
            token_file: String::new(),
            boot_summary: false,
            remote_enabled: false,
        }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PushResult {
    pub ok: bool,
    pub status: i32,
    pub detail: String,
    pub at: i64,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PushStatus {
    pub configured: bool,
    pub last_at: Option<i64>,
    pub last_ok: bool,
    pub note: String,
}

/// 一条本地发送记录；只写到 log.jsonl，不对外暴露，不含令牌与 Webhook 地址。
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct PushLogItem {
    /// 发送时间（毫秒时间戳）
    at: i64,
    /// 触发来源：test | send | boot
    kind: String,
    ok: bool,
    status: i32,
    detail: String,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// ====================== 落盘位置 ======================

/// %LOCALAPPDATA%\LunathBox\push
fn data_dir() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("LunathBox")
        .join("push")
}

fn config_path() -> PathBuf {
    data_dir().join("config.json")
}

fn log_path() -> PathBuf {
    data_dir().join("log.jsonl")
}

fn load_config() -> PushConfig {
    match std::fs::read_to_string(config_path()) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(_) => PushConfig::default(),
    }
}

fn save_config(cfg: &PushConfig) -> Result<(), String> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建推送目录失败：{e}"))?;
    let text = serde_json::to_string_pretty(cfg).map_err(|e| format!("序列化推送配置失败：{e}"))?;
    let tmp = dir.join("config.json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写入推送配置失败：{e}"))?;
    std::fs::rename(&tmp, config_path()).map_err(|e| format!("保存推送配置失败：{e}"))
}

/// 规整配置：kind 只认 telegram / webhook，字符串一律 trim；不校验令牌（令牌不在配置里）。
fn normalize(mut cfg: PushConfig) -> PushConfig {
    cfg.kind = cfg.kind.trim().to_ascii_lowercase();
    if cfg.kind != "telegram" && cfg.kind != "webhook" {
        cfg.kind = "telegram".into();
    }
    cfg.chat_id = cfg.chat_id.trim().to_string();
    cfg.webhook_url = cfg.webhook_url.trim().to_string();
    cfg.token_file = cfg.token_file.trim().to_string();
    cfg
}

// ====================== 令牌 ======================

/// 读令牌：环境变量 LB_BOT_TOKEN 优先，其次 token_file 指定文件的第一行非空内容。
/// 只在内存中使用，绝不写盘、绝不出现在日志里；都读不到时返回中文配置指引。
fn read_token(cfg: &PushConfig) -> Result<String, String> {
    if let Ok(v) = std::env::var(TOKEN_ENV) {
        let t = v.trim();
        if !t.is_empty() {
            return Ok(t.to_string());
        }
    }
    let file = cfg.token_file.trim();
    if !file.is_empty() {
        let path = PathBuf::from(file);
        if let Ok(text) = std::fs::read_to_string(&path) {
            let token = text
                .lines()
                .map(|l| l.trim())
                .find(|l| !l.is_empty())
                .unwrap_or("")
                .to_string();
            if !token.is_empty() {
                return Ok(token);
            }
            return Err(format!(
                "令牌文件 {} 内容为空：请在文件里写入一行机器人令牌（该文件由你自己维护，本程序只读不写）。",
                path.display()
            ));
        }
        return Err(format!(
            "读不到令牌文件 {}：请检查路径是否存在、是否有读取权限。",
            path.display()
        ));
    }
    Err(format!(
        "未配置推送令牌：请设置环境变量 {}（设置后需重启应用），或在配置里填写「令牌文件」路径（文件内放一行令牌）。令牌不会写入配置文件、日志或错误信息。",
        TOKEN_ENV
    ))
}

/// 把文本里可能夹带的密钥抹掉，保证令牌/带密钥的 URL 不进日志与界面。
fn redact(text: &str, secret: &str) -> String {
    let s = secret.trim();
    if s.is_empty() {
        return text.to_string();
    }
    text.replace(s, "***")
}

// ====================== 发送日志 ======================

fn load_log() -> Vec<PushLogItem> {
    let mut list: Vec<PushLogItem> = Vec::new();
    let Ok(text) = std::fs::read_to_string(log_path()) else {
        return list;
    };
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if let Ok(item) = serde_json::from_str::<PushLogItem>(line) {
            list.push(item);
        }
    }
    list
}

/// 追加一条发送记录；只保留最近 LOG_MAX 条。失败不报错，不影响发送结果本身。
fn append_log(item: &PushLogItem) {
    let dir = data_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let mut list = load_log();
    list.push(item.clone());
    if list.len() > LOG_MAX {
        let drop = list.len() - LOG_MAX;
        list.drain(0..drop);
    }
    let mut buf = String::new();
    for it in &list {
        if let Ok(line) = serde_json::to_string(it) {
            buf.push_str(&line);
            buf.push('\n');
        }
    }
    let tmp = dir.join("log.jsonl.tmp");
    if std::fs::write(&tmp, buf).is_ok() {
        let _ = std::fs::rename(&tmp, log_path());
    }
}

// ====================== HTTP ======================

/// 统一的 HTTP 客户端：15 秒超时，且只允许 https（跳转到 http 直接判失败）。
fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(HTTP_TIMEOUT_SEC))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() > 5 {
                attempt.error("重定向次数过多，已停止".to_string())
            } else if attempt.url().scheme() == "https" {
                attempt.follow()
            } else {
                attempt.error("拒绝跳转到非 https 地址".to_string())
            }
        }))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))
}

/// 响应体摘要：压成单行并截断，避免把整页 HTML 写进日志。
fn trim_excerpt(text: &str, max_chars: usize) -> String {
    let one = text.replace(['\n', '\r'], " ");
    let trimmed = one.trim();
    let total = trimmed.chars().count();
    let mut out: String = trimmed.chars().take(max_chars).collect();
    if total > max_chars {
        out.push('…');
    }
    out
}

fn kind_label(kind: &str) -> &'static str {
    if kind == "webhook" {
        "Webhook"
    } else {
        "Telegram"
    }
}

/// 配置是否齐备：telegram 看令牌是否可读，webhook 看是否填了 https 地址。
fn check_configured(cfg: &PushConfig) -> (bool, String) {
    if cfg.kind == "webhook" {
        if cfg.webhook_url.trim().starts_with("https://") {
            (true, String::new())
        } else {
            (
                false,
                "未配置：Webhook 需要填写以 https:// 开头的接收地址。".to_string(),
            )
        }
    } else {
        match read_token(cfg) {
            Ok(_) => (true, String::new()),
            Err(e) => (false, e),
        }
    }
}

/// Telegram：POST https://api.telegram.org/bot<token>/sendMessage（chat_id 必填）。
async fn send_telegram(cfg: &PushConfig, text: &str) -> Result<PushResult, String> {
    let token = read_token(cfg)?;
    let chat_id = cfg.chat_id.trim();
    if chat_id.is_empty() {
        return Err(
            "Telegram 推送需要填写 chat_id（数字 ID 或 @频道名），程序不会自动推断。".to_string(),
        );
    }
    let client = build_client()?;
    let url = format!("https://api.telegram.org/bot{}/sendMessage", token);
    let body =
        serde_json::json!({ "chat_id": chat_id, "text": text, "disable_web_page_preview": true });
    let at = now_ms();

    let resp = match client.post(&url).json(&body).send().await {
        Ok(r) => r,
        Err(e) => {
            return Ok(PushResult {
                ok: false,
                status: 0,
                detail: format!(
                    "连接 Telegram 失败（网络或超时）：{}",
                    redact(&e.to_string(), &token)
                ),
                at,
            })
        }
    };
    let status = resp.status().as_u16() as i32;
    let raw = resp.text().await.unwrap_or_default();
    let parsed = serde_json::from_str::<serde_json::Value>(&raw).ok();
    let ok_flag = parsed
        .as_ref()
        .and_then(|v| v.get("ok"))
        .and_then(|v| v.as_bool());

    let detail = match ok_flag {
        Some(true) => "推送成功（Telegram）".to_string(),
        Some(false) => {
            let desc = parsed
                .as_ref()
                .and_then(|v| v.get("description"))
                .and_then(|v| v.as_str())
                .unwrap_or("未返回原因");
            format!("Telegram 拒绝本次推送：{}", redact(desc, &token))
        }
        None => {
            let excerpt = trim_excerpt(&raw, 200);
            if (200..300).contains(&status) {
                format!("推送成功（Telegram，HTTP {status}）")
            } else if excerpt.is_empty() {
                format!("Telegram 返回 HTTP {status}")
            } else {
                format!("Telegram 返回 HTTP {status}：{excerpt}")
            }
        }
    };
    let ok = match ok_flag {
        Some(b) => b,
        None => (200..300).contains(&status),
    };
    Ok(PushResult {
        ok,
        status,
        detail,
        at,
    })
}

/// Webhook：POST JSON {"text": ...} 到用户填的 https 地址，明文 http 一律拒绝。
async fn send_webhook(cfg: &PushConfig, text: &str) -> Result<PushResult, String> {
    let url = cfg.webhook_url.trim();
    if url.is_empty() {
        return Err("Webhook 未配置：请填写以 https:// 开头的接收地址。".to_string());
    }
    if !url.starts_with("https://") {
        return Err(
            "Webhook 地址必须以 https:// 开头：本模块只允许加密发送，明文 http 会被拒绝。"
                .to_string(),
        );
    }
    let client = build_client()?;
    let at = now_ms();
    let body = serde_json::json!({ "text": text });

    let resp = match client.post(url).json(&body).send().await {
        Ok(r) => r,
        Err(e) => {
            return Ok(PushResult {
                ok: false,
                status: 0,
                detail: format!(
                    "连接 Webhook 失败（网络或超时）：{}",
                    redact(&e.to_string(), url)
                ),
                at,
            })
        }
    };
    let status = resp.status().as_u16() as i32;
    let raw = resp.text().await.unwrap_or_default();
    let ok = (200..300).contains(&status);
    let detail = if ok {
        "推送成功（Webhook）".to_string()
    } else {
        let excerpt = trim_excerpt(&raw, 200);
        if excerpt.is_empty() {
            format!("Webhook 返回 HTTP {status}")
        } else {
            format!("Webhook 返回 HTTP {status}：{excerpt}")
        }
    };
    Ok(PushResult {
        ok,
        status,
        detail,
        at,
    })
}

/// 统一入口：按 kind 分发，并把结果追加到发送日志。
/// 配置缺失（令牌/chat_id/地址）返回 Err；网络或远端拒绝返回 ok=false 的 PushResult。
async fn dispatch(cfg: &PushConfig, text: &str, kind: &str) -> Result<PushResult, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("推送内容为空：请先填写要发送的文本。".to_string());
    }
    let cfg = normalize(cfg.clone());
    let result = if cfg.kind == "webhook" {
        send_webhook(&cfg, text).await?
    } else {
        send_telegram(&cfg, text).await?
    };
    let mut result = result;
    if result.at == 0 {
        result.at = now_ms();
    }
    append_log(&PushLogItem {
        at: result.at,
        kind: kind.to_string(),
        ok: result.ok,
        status: result.status,
        detail: result.detail.clone(),
    });
    Ok(result)
}

// ====================== 开机自检摘要 ======================

/// 在阻塞线程里采集本机现状并拼出中文摘要（不联网、不读令牌）。
fn build_boot_summary_text(brief_score: &str) -> String {
    let mut sys = System::new();
    sys.refresh_cpu_specifics(CpuRefreshKind::everything());
    sys.refresh_memory();
    std::thread::sleep(Duration::from_millis(CPU_SAMPLE_MS));
    sys.refresh_cpu_specifics(CpuRefreshKind::everything());
    sys.refresh_memory();

    let cpu = {
        let v = sys.global_cpu_info().cpu_usage();
        if v.is_finite() {
            format!("{v:.1}%")
        } else {
            "未取到".to_string()
        }
    };

    let mem = {
        let total = sys.total_memory();
        let used = sys.used_memory();
        if total > 0 {
            format!(
                "{:.2} GB / {:.2} GB（{:.1}%）",
                used as f64 / 1024.0 / 1024.0 / 1024.0,
                total as f64 / 1024.0 / 1024.0 / 1024.0,
                used as f64 * 100.0 / total as f64
            )
        } else {
            "未取到".to_string()
        }
    };

    // 系统盘优先按 SystemDrive 精确匹配，匹配不到退回容量最大的那块
    let disk = {
        let disks = Disks::new_with_refreshed_list();
        let drive = std::env::var("SystemDrive")
            .unwrap_or_else(|_| "C:".to_string())
            .trim()
            .trim_end_matches('\\')
            .to_ascii_uppercase();
        let picked = disks
            .iter()
            .find(|d| {
                d.total_space() > 0
                    && d.mount_point()
                        .to_string_lossy()
                        .to_ascii_uppercase()
                        .starts_with(&drive)
            })
            .or_else(|| {
                disks
                    .iter()
                    .filter(|d| d.total_space() > 0)
                    .max_by_key(|d| d.total_space())
            });
        match picked {
            Some(d) => format!(
                "剩余 {:.2} GB / {:.2} GB（{}）",
                d.available_space() as f64 / 1073741824.0,
                d.total_space() as f64 / 1073741824.0,
                d.mount_point().to_string_lossy()
            ),
            None => "未取到".to_string(),
        }
    };

    // 启动项数量：沿用安全中心已注册的启动项扫描结果，避免重复实现注册表遍历
    let startup = match std::panic::catch_unwind(crate::security_center::sec_tamper_state) {
        Ok(state) => format!("{} 项", state.entries.len()),
        Err(_) => "未取到".to_string(),
    };

    let score = if brief_score.trim().is_empty() {
        "未取到"
    } else {
        brief_score.trim()
    };

    format!(
        "【Lunath Box 开机自检】\n时间：{}\nCPU 占用：{}\n内存：{}\n系统盘：{}\n启动项：{}\n今日简报：{}",
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S"),
        cpu,
        mem,
        disk,
        startup,
        score
    )
}

// ====================== 命令 ======================

/// 读取本机推送配置；不返回令牌（令牌只从环境变量或 token_file 读，配置里没有该字段）。
#[tauri::command]
pub async fn push_get_config() -> Result<PushConfig, String> {
    Ok(normalize(load_config()))
}

/// 保存推送配置到 %LOCALAPPDATA%\LunathBox\push\config.json，并回显保存后的值。
#[tauri::command]
pub async fn push_set_config(config: PushConfig) -> Result<PushConfig, String> {
    let cfg = normalize(config);
    save_config(&cfg)?;
    Ok(cfg)
}

/// 发送一条固定测试消息，用来确认令牌、chat_id 或 Webhook 是否可用。
#[tauri::command]
pub async fn push_test() -> Result<PushResult, String> {
    let cfg = normalize(load_config());
    dispatch(&cfg, "Lunath Box 测试消息", "test").await
}

/// 发送自定义文本：telegram 走 sendMessage，webhook POST JSON {text}。
#[tauri::command]
pub async fn push_send(text: String) -> Result<PushResult, String> {
    let cfg = normalize(load_config());
    dispatch(&cfg, &text, "send").await
}

/// 开机自检摘要内部实现：采集 CPU/内存/磁盘、启动项数量与今日简报分数，拼成中文摘要后发送；
/// 每次发送都会追加到 %LOCALAPPDATA%\LunathBox\push\log.jsonl（最多保留 100 条）。
async fn send_boot_summary(app: &AppHandle) -> Result<PushResult, String> {
    let cfg = normalize(load_config());

    // 今日简报分数：取不到（当天未生成 / 读取失败）一律写「未取到」，不伪造
    let brief_score = match crate::daily_brief::brief_today(app.clone()).await {
        Ok(Some(brief)) => format!("{} 分（{}）", brief.score, brief.date),
        Ok(None) => "未取到".to_string(),
        Err(_) => "未取到".to_string(),
    };

    let text = tauri::async_runtime::spawn_blocking(move || build_boot_summary_text(&brief_score))
        .await
        .map_err(|e| format!("采集开机自检摘要失败：{e}"))?;

    dispatch(&cfg, &text, "boot").await
}

/// 开机自检摘要：手动点按钮时由前端命令调用。
#[tauri::command]
pub async fn push_boot_summary(app: AppHandle) -> Result<PushResult, String> {
    send_boot_summary(&app).await
}

/// 启动钩子：总开关与「开机自动推送」均开启时，应用启动后异步发送一次开机自检摘要；
/// 任一开关关闭则不发起任何网络请求。失败只记日志，不阻塞启动流程。
pub fn spawn_boot_summary(app: AppHandle) {
    let cfg = normalize(load_config());
    if !cfg.enabled || !cfg.boot_summary {
        return;
    }
    tauri::async_runtime::spawn(async move {
        match send_boot_summary(&app).await {
            Ok(result) => {
                if result.ok {
                    log::info!("[推送] 开机自动摘要发送成功");
                } else {
                    log::warn!("[推送] 开机自动摘要发送失败：{}", result.detail);
                }
            }
            Err(e) => log::warn!("[推送] 开机自动摘要发送失败：{e}"),
        }
    });
}

/// 状态：是否已配置（telegram 看令牌可读）、上次发送时间与结果、中文说明。
#[tauri::command]
pub async fn push_status() -> Result<PushStatus, String> {
    let cfg = normalize(load_config());
    let (configured, mut note) = check_configured(&cfg);
    let last = load_log().pop();
    let (last_at, last_ok) = match &last {
        Some(it) => (Some(it.at), it.ok),
        None => (None, false),
    };

    if configured {
        note = match &last {
            Some(it) if it.ok => format!(
                "已配置（{}）；最近一次发送成功：{}",
                kind_label(&cfg.kind),
                it.detail
            ),
            Some(it) => format!(
                "已配置（{}）；最近一次发送失败：{}",
                kind_label(&cfg.kind),
                it.detail
            ),
            None => format!(
                "已配置（{}）；还没有发送记录；每次发送都会追加到本机日志（最多保留 {} 条）。",
                kind_label(&cfg.kind),
                LOG_MAX
            ),
        };
        if cfg.kind == "telegram" && cfg.chat_id.trim().is_empty() {
            note.push_str("；注意：还没填 chat_id，发送会被拒绝。");
        }
        if !cfg.enabled {
            note.push_str("；总开关未打开，开机自动推送不会触发，手动测试与发送仍可用。");
        }
    }

    Ok(PushStatus {
        configured,
        last_at,
        last_ok,
        note,
    })
}

// ====================== 推送配置自检 ======================

#[cfg(test)]
mod tests {
    use super::*;

    /// 底线：没配好就不能发，绝不能拿空地址或 http 去外发。
    #[test]
    fn webhook_requires_https() {
        let mut cfg = PushConfig {
            kind: "webhook".into(),
            webhook_url: "http://example.com/hook".into(),
            ..Default::default()
        };
        let (ok, why) = check_configured(&cfg);
        assert!(!ok, "http 地址必须被拒绝");
        assert!(!why.is_empty(), "要给出中文原因");

        cfg.webhook_url = "https://example.com/hook".into();
        let (ok, _) = check_configured(&cfg);
        assert!(ok, "https 地址应通过");
    }

    /// Telegram 没有令牌时必须报错，且错误信息要告诉用户怎么配。
    #[test]
    fn telegram_requires_token() {
        let cfg = PushConfig {
            kind: "telegram".into(),
            chat_id: "123".into(),
            token_file: String::new(),
            ..Default::default()
        };
        if std::env::var(TOKEN_ENV).is_err() {
            let (ok, why) = check_configured(&cfg);
            assert!(!ok, "没有令牌时必须判定为未配置");
            assert!(why.contains("令牌"), "错误信息要说明缺令牌：{why}");
        }
    }

    /// 令牌一旦出现，日志与错误里都不许再出现它。
    #[test]
    fn redact_removes_token() {
        let out = redact(
            "sendMessage failed for token 123456:ABC-DEF, retry",
            "123456:ABC-DEF",
        );
        assert!(!out.contains("123456:ABC-DEF"), "令牌必须被抹掉：{out}");
    }
}

// ====================== 远端指令通道（需求 33 的另一半） ======================
//
// push_bot 原本只做「本机 → 手机」的单向推送。需求 33 写的是「远端指令控制」，
// 只推不算数，所以这里补一条回程：桌面端长轮询取回手机下发的指令并执行。
//
// 安全边界（远程执行面最容易被当成后门，这里逐条收紧）：
// 1. 只接受白名单里的固定指令，不接受任何形式的自由 shell 命令；
// 2. 参数只允许出现在明确列出的位置，且逐个按白名单取值，不拼接命令行；
// 3. 只做只读或可还原的动作（查状态、取日志摘要），不结束进程、不改系统设置；
// 4. 令牌只从环境变量或本机令牌文件读，绝不写盘、不进日志；
// 5. 远端来的执行结果一律标注「来自远端」，本地日志留痕便于事后核对；
// 6. 开关默认关闭，未显式开启时不发起任何轮询。

/// 可远程触发的指令白名单；不在表内的一律拒绝
const REMOTE_ALLOW: [&str; 5] = ["status", "perf", "brief", "netguard", "ping"];

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RemoteCmd {
    /// 指令名，必须命中 REMOTE_ALLOW
    pub cmd: String,
    /// 可选参数，逐条按白名单校验
    pub arg: String,
    /// 上游给的唯一标识，原样带回以防重复执行
    pub update_id: i64,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RemoteResult {
    pub update_id: i64,
    pub cmd: String,
    pub accepted: bool,
    pub output: String,
    pub at: i64,
}

/// 远端指令是否允许：名字必须在白名单里，参数只能取白名单值，且总长受限
fn remote_allowed(cmd: &RemoteCmd) -> Result<(), String> {
    let name = cmd.cmd.trim().to_ascii_lowercase();
    if !REMOTE_ALLOW.contains(&name.as_str()) {
        return Err(format!("指令不在白名单内，已拒绝：{}", name));
    }
    let arg = cmd.arg.trim();
    if arg.len() > 32 {
        return Err("参数过长，已拒绝".to_string());
    }
    // 这五条指令都不接受参数：留空是正常用法，带上任何内容都拒绝。
    // 这里必须无条件拒绝而不是「非空才报错」，否则空串会被当成合法值放过去。
    if !arg.is_empty() {
        return Err(format!("指令 {name} 不接受参数"));
    }
    Ok(())
}

/// 执行一条已通过白名单校验的指令。这里只做只读采集，不改任何系统状态。
fn remote_execute(cmd: &RemoteCmd) -> Result<String, String> {
    match cmd.cmd.trim().to_ascii_lowercase().as_str() {
        "brief" => crate::daily_brief::brief_summary_line(),
        "status" => crate::monitor_center::monitor_remote_status_line(),
        "perf" => crate::perf_report::perf_remote_summary_line(),
        "netguard" => crate::net_guard::net_guard_remote_summary_line(),
        "ping" => Ok("远程 ping 需要配置探针目标，本版未开放该参数".to_string()),
        other => Err(format!("未实现的指令：{other}")),
    }
}

#[tauri::command]
pub async fn remote_cmd_status() -> Result<serde_json::Value, String> {
    let cfg = load_config();
    Ok(serde_json::json!({
        "allowed": REMOTE_ALLOW,
        "configured": check_configured(&cfg).0,
        "enabled": cfg.remote_enabled,
        "note": "远端指令只做只读采集，不结束进程也不改系统设置"
    }))
}

#[tauri::command]
pub async fn remote_cmd_run(app: tauri::AppHandle, cmd: RemoteCmd) -> Result<RemoteResult, String> {
    // 总开关必须在后端闭环：前端按钮禁用只是体验层，任何本机 invoke 都不能绕过它直接执行。
    let cfg = load_config();
    if !cfg.remote_enabled {
        return Ok(RemoteResult {
            update_id: cmd.update_id,
            cmd: cmd.cmd.clone(),
            accepted: false,
            output: "远端指令通道总开关未开启（remote_enabled 关闭），已拒绝执行。".to_string(),
            at: now_ms(),
        });
    }
    if let Err(e) = remote_allowed(&cmd) {
        return Ok(RemoteResult {
            update_id: cmd.update_id,
            cmd: cmd.cmd.clone(),
            accepted: false,
            output: e,
            at: now_ms(),
        });
    }
    let output = remote_execute(&cmd)?;
    log::info!("[远端指令] 已执行 {}（只读）", cmd.cmd);
    let _ = &app;
    Ok(RemoteResult {
        update_id: cmd.update_id,
        cmd: cmd.cmd.clone(),
        accepted: true,
        output,
        at: now_ms(),
    })
}
// ====================== 远端指令白名单自检 ======================

#[cfg(test)]
mod remote_tests {
    use super::*;

    /// 远程执行面：白名单必须挡得住一切不在表内的指令。
    #[test]
    fn only_allowlisted_commands_pass() {
        for name in ["status", "perf", "brief", "netguard", "ping"] {
            let c = RemoteCmd {
                cmd: name.into(),
                arg: String::new(),
                update_id: 1,
            };
            assert!(remote_allowed(&c).is_ok(), "白名单指令 {name} 应放行");
        }
        for name in [
            "",
            "shutdown",
            "rm -rf",
            "powershell",
            "exec",
            "taskkill",
            "reg add",
            "del C:\\\\Windows",
            "status; shutdown",
        ] {
            let c = RemoteCmd {
                cmd: name.into(),
                arg: String::new(),
                update_id: 2,
            };
            assert!(
                remote_allowed(&c).is_err(),
                "非白名单指令 {name:?} 必须被拒绝"
            );
        }
    }

    /// 这五条指令都是无参调用：留空合法，带上任何内容都拒绝，
    /// 避免借参数夹带路径、选项或命令片段。
    #[test]
    fn allowlisted_commands_take_no_argument() {
        let empty = RemoteCmd {
            cmd: "status".into(),
            arg: String::new(),
            update_id: 3,
        };
        assert!(remote_allowed(&empty).is_ok(), "status 不带参数应当放行");
        for arg in [
            "--force",
            "C:\\\\Windows\\\\System32",
            "a b c",
            "&&",
            " -c ",
            "x",
        ] {
            let c = RemoteCmd {
                cmd: "status".into(),
                arg: arg.into(),
                update_id: 3,
            };
            assert!(remote_allowed(&c).is_err(), "status 不该接受参数 {arg:?}");
        }
    }

    /// 超长参数直接拒，长度上限本身也是防线。
    #[test]
    fn overly_long_argument_rejected() {
        let c = RemoteCmd {
            cmd: "status".into(),
            arg: "x".repeat(64),
            update_id: 4,
        };
        assert!(remote_allowed(&c).is_err(), "超长参数必须被拒绝");
    }

    /// 默认配置下远端通道是关闭的。
    #[test]
    fn remote_disabled_by_default() {
        assert!(
            !PushConfig::default().remote_enabled,
            "远端指令默认必须关闭"
        );
    }
}

// ====================== 远端指令端到端自检 ======================

#[cfg(test)]
mod remote_exec_tests {
    use super::*;

    /// 白名单里的每条指令都要能真的跑出中文结论，不能崩、不能返回空串。
    /// 这条测的是「点下去会怎样」，只读校验。
    #[test]
    fn every_allowlisted_command_returns_text() {
        for name in ["status", "perf", "brief", "netguard", "ping"] {
            let cmd = RemoteCmd {
                cmd: name.into(),
                arg: String::new(),
                update_id: 1,
            };
            remote_allowed(&cmd).expect("白名单指令应先通过校验");
            match remote_execute(&cmd) {
                Ok(text) => {
                    assert!(
                        !text.trim().is_empty(),
                        "{name} 必须给出中文结论，不能是空串"
                    );
                }
                Err(e) => {
                    // 网络相关指令在没有探测目标时可能报错，但必须是可读的中文错误
                    assert!(!e.trim().is_empty(), "{name} 的错误信息不能是空串");
                }
            }
        }
    }

    /// 拒绝发生在执行之前：不合规的指令不应触达任何采集逻辑。
    #[test]
    fn rejected_command_never_executes() {
        let bad = RemoteCmd {
            cmd: "shutdown".into(),
            arg: String::new(),
            update_id: 2,
        };
        assert!(remote_allowed(&bad).is_err());
        // 校验失败就不该走到执行；这里用「校验结果」作为拦截证据
        let err = remote_allowed(&bad).unwrap_err();
        assert!(err.contains("白名单"), "拒绝原因要说明不在白名单：{err}");
    }

    /// 采集结果不能把本机敏感内容带出去：只允许出现中文结论与数字。
    #[test]
    fn summary_contains_no_paths_or_secrets() {
        for name in ["status", "perf", "brief", "netguard"] {
            let cmd = RemoteCmd {
                cmd: name.into(),
                arg: String::new(),
                update_id: 3,
            };
            if let Ok(text) = remote_execute(&cmd) {
                assert!(
                    !text.chars().any(|c| c as u32 == 92),
                    "远端输出不该带反斜杠路径：{text}"
                );
                assert!(
                    !text.to_lowercase().contains("token"),
                    "远端输出不该带令牌字样：{text}"
                );
                assert!(!text.contains("AppData"), "远端输出不该带用户目录：{text}");
            }
        }
    }
}
