//! 自定义 AI 系统优化顾问。
//!
//! 安全边界：
//! - 密钥只在本命令的请求生命周期内使用，不写盘、不进日志、不回传。
//! - 只允许 HTTPS 端点，拒绝 localhost/内网/环回地址，避免把密钥发给本机未知服务。
//! - 只发送用户确认后的硬件摘要与目标，不自动执行注册表、脚本或系统命令。
//! - AI 给出的是带风险、依据与回滚说明的方案，最终由用户自行审核执行。

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::net::IpAddr;
use std::time::Duration;
use url::Url;

const MAX_ENDPOINT_LEN: usize = 2048;
const MAX_KEY_LEN: usize = 4096;
const MAX_MODEL_LEN: usize = 160;
const MAX_HARDWARE_LEN: usize = 24_000;
const MAX_GOAL_LEN: usize = 4_000;
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CustomOptimizeRequest {
    pub endpoint: String,
    pub api_key: String,
    pub model: String,
    /// openai-chat | openai-responses | anthropic | gemini
    pub format: String,
    pub hardware_summary: String,
    #[serde(default)]
    pub extra_goal: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomOptimizeResponse {
    pub content: String,
    pub format: String,
}

fn validate_https_endpoint(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("请填写 API 请求地址".into());
    }
    if trimmed.len() > MAX_ENDPOINT_LEN {
        return Err("API 地址过长".into());
    }
    let url = Url::parse(trimmed).map_err(|_| "API 地址格式不正确".to_string())?;
    if url.scheme() != "https" {
        return Err("为保护密钥，API 地址必须使用 https://".into());
    }
    let host = url.host_str().ok_or_else(|| "API 地址缺少主机名".to_string())?;
    let lower = host.to_ascii_lowercase();
    if lower == "localhost" || lower.ends_with(".localhost") || lower == "localhost.localdomain" {
        return Err("不允许访问 localhost".into());
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        let blocked = match ip {
            IpAddr::V4(v4) => {
                v4.is_loopback()
                    || v4.is_private()
                    || v4.is_link_local()
                    || v4.is_broadcast()
                    || v4.is_documentation()
                    || v4.is_unspecified()
                    || v4.is_multicast()
            }
            IpAddr::V6(v6) => {
                v6.is_loopback()
                    || v6.is_unspecified()
                    || v6.is_multicast()
                    || v6.is_unique_local()
                    || v6.is_unicast_link_local()
            }
        };
        if blocked {
            return Err("不允许访问内网、环回或保留地址".into());
        }
    }
    Ok(url)
}

fn build_system_prompt() -> &'static str {
    r#"你是 Windows 系统性能与稳定性顾问，服务对象是普通玩家但不是小白。你必须基于用户给出的真实硬件、厂商、型号、驱动与平台环境，给出一份“为这台电脑深度定制”的全面优化方案，而不是复述网上通用教程。

硬性要求：
1. 先判断硬件平台与厂商专有能力，再给建议。CPU（Intel/AMD、代数、P/E 核、缓存、功耗墙）、GPU（NVIDIA/AMD/Intel、架构、显存、驱动分支、厂商控制面板）、主板/BIOS（厂商、芯片组、AGESA/ME/微码）、内存（容量、类型、频率、通道、XMP/EXPO）、存储（NVMe/SATA、分区余量）、显示器（分辨率、刷新率）、系统版本都必须纳入考虑。
2. 明确区分“官方支持且可验证”“需要实测的风险项”和“仅适合特定场景”。不确定的型号特性必须标注“需以厂商官方说明为准”，禁止编造 BIOS 项、驱动参数或硬件能力。
3. 覆盖 BIOS/固件、Windows 电源与调度、GPU 驱动与控制面板、存储/文件系统、内存与页面文件、网络与延迟、散热与风扇曲线、音频与 USB、外设、HDR/显示链路、启动项与后台、游戏运行库、稳定性与备份。每项说明适用条件、预期收益、风险、验证方法与回滚方式。
4. 不推荐关闭安全更新、篡改系统文件、禁用 Defender、滥用注册表“一键优化”、无依据超频、关闭所有后台服务、永久修改启动项等高风险做法。不要生成可盲跑的批处理或 PowerShell。
5. 对“必须改”和“可选实测”分组；优先级按收益与风险排序。给出一个 30 分钟、2 小时、长期观察三阶段的执行清单，以及每阶段验收指标（温度、功耗、1% Low、帧时间、延迟、稳定性）。
6. 最后列出必须从厂商官方文档/支持页核实的信息清单。只使用 Markdown，不要寒暄。

输出结构：
# 本机结论
# 硬件与平台判断
# 不建议改的项目
# 推荐优化（按优先级）
每项包含：目标、操作、依据、风险、验收、回滚。
# 30 分钟清单
# 2 小时清单
# 7 天稳定性观察
# 厂商官方资料核实清单"#
}

fn build_user_prompt(req: &CustomOptimizeRequest) -> String {
    let mut out = String::new();
    out.push_str("这是用户确认后允许发送的硬件摘要（已剔除序列号、MAC 等唯一标识）：\n");
    out.push_str(req.hardware_summary.trim());
    out.push_str("\n\n用户额外目标：\n");
    if req.extra_goal.trim().is_empty() {
        out.push_str("在不牺牲稳定性和安全性的前提下，尽可能全面优化游戏、日常响应、温度与噪声。");
    } else {
        out.push_str(req.extra_goal.trim());
    }
    out
}

fn validate(req: &CustomOptimizeRequest) -> Result<(Url, String, String), String> {
    let endpoint = validate_https_endpoint(&req.endpoint)?;
    let key = req.api_key.trim();
    if key.is_empty() {
        return Err("请填写 API 密钥".into());
    }
    if key.len() > MAX_KEY_LEN || key.contains('\n') || key.contains('\r') {
        return Err("API 密钥格式不正确".into());
    }
    let model = req.model.trim();
    if model.is_empty() || model.len() > MAX_MODEL_LEN {
        return Err("请填写有效的模型名".into());
    }
    if req.hardware_summary.trim().is_empty() {
        return Err("硬件摘要为空，请先读取本机硬件".into());
    }
    if req.hardware_summary.len() > MAX_HARDWARE_LEN {
        return Err("硬件摘要过大，请重试".into());
    }
    if req.extra_goal.len() > MAX_GOAL_LEN {
        return Err("额外目标过长（最多 4000 字符）".into());
    }
    if !matches!(req.format.as_str(), "openai-chat" | "openai-responses" | "anthropic" | "gemini") {
        return Err("不支持的请求体格式".into());
    }
    Ok((endpoint, model.to_string(), key.to_string()))
}

fn extract_text(format: &str, value: &serde_json::Value) -> Option<String> {
    let strings = |items: &[serde_json::Value], path: &[&str]| -> Option<String> {
        let mut parts = Vec::new();
        for item in items {
            let mut node = item;
            for key in path {
                node = node.get(*key)?;
            }
            if let Some(text) = node.as_str() {
                if !text.trim().is_empty() {
                    parts.push(text.trim().to_string());
                }
            }
        }
        if parts.is_empty() { None } else { Some(parts.join("\n")) }
    };

    match format {
        "openai-responses" => value
            .get("output_text")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string)
            .or_else(|| {
                let output = value.get("output")?.as_array()?;
                let mut all = Vec::new();
                for item in output {
                    if let Some(content) = item.get("content").and_then(|v| v.as_array()) {
                        if let Some(text) = strings(content, &["text"]) {
                            all.push(text);
                        }
                    }
                }
                if all.is_empty() { None } else { Some(all.join("\n")) }
            }),
        "anthropic" => {
            let content = value.get("content")?.as_array()?;
            strings(content, &["text"])
        }
        "gemini" => {
            let candidates = value.get("candidates")?.as_array()?;
            let parts = candidates.first()?.get("content")?.get("parts")?.as_array()?;
            strings(parts, &["text"])
        }
        _ => value
            .get("choices")?
            .as_array()?
            .first()?
            .get("message")?
            .get("content")?
            .as_str()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string),
    }
}

fn redact_secret(text: &str, secret: &str) -> String {
    if secret.is_empty() {
        return text.to_string();
    }
    text.replace(secret, "[已隐去密钥]")
}

#[tauri::command]
pub async fn custom_optimize_consult(req: CustomOptimizeRequest) -> Result<CustomOptimizeResponse, String> {
    let (mut endpoint, model, key) = validate(&req)?;
    let system_prompt = build_system_prompt();
    let user_prompt = build_user_prompt(&req);

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(150))
        // 不跟随 3xx：否则公网 HTTPS 地址可以 302 到 http://127.0.0.1/内网，
        // 绕过上面的 HTTPS/内网校验，把密钥发到本机或内网服务。
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "创建网络客户端失败".to_string())?;

    let mut builder = match req.format.as_str() {
        "openai-chat" => client
            .post(endpoint.clone())
            .header("authorization", format!("Bearer {key}"))
            .json(&serde_json::json!({
                "model": model,
                "messages": [
                    { "role": "system", "content": system_prompt },
                    { "role": "user", "content": user_prompt }
                ],
                "temperature": 0.2
            })),
        "openai-responses" => client
            .post(endpoint.clone())
            .header("authorization", format!("Bearer {key}"))
            .json(&serde_json::json!({
                "model": model,
                "instructions": system_prompt,
                "input": user_prompt,
                "max_output_tokens": 4096
            })),
        "anthropic" => client
            .post(endpoint.clone())
            .header("x-api-key", key.clone())
            .header("anthropic-version", "2023-06-01")
            .json(&serde_json::json!({
                "model": model,
                "max_tokens": 4096,
                "temperature": 0.2,
                "system": system_prompt,
                "messages": [{ "role": "user", "content": user_prompt }]
            })),
        "gemini" => {
            // Google 的 v1beta 接口把密钥放在查询参数；仅在缺省时追加，避免覆盖用户完整 URL。
            if !endpoint.query_pairs().any(|(key, _)| key == "key") {
                endpoint.query_pairs_mut().append_pair("key", &key);
            }
            client
                .post(endpoint.clone())
                .json(&serde_json::json!({
                    "systemInstruction": { "parts": [{ "text": system_prompt }] },
                    "contents": [{ "role": "user", "parts": [{ "text": user_prompt }] }],
                    "generationConfig": { "temperature": 0.2, "maxOutputTokens": 4096 }
                }))
        }
        _ => return Err("不支持的请求体格式".into()),
    };

    builder = builder.header("accept", "application/json");
    let response = builder
        .send()
        .await
        .map_err(|e| format!("请求失败：{}", redact_secret(&e.without_url().to_string(), &key)))?;

    let status = response.status();
    if response.content_length().is_some_and(|len| len as usize > MAX_RESPONSE_BYTES) {
        return Err("AI 返回内容过大，已中止".into());
    }
    // 分块读取并累计上限：服务端不声明 Content-Length 时也不能无限制往内存里堆。
    let mut buf: Vec<u8> = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("读取响应失败：{}", redact_secret(&e.to_string(), &key)))?;
        if buf.len() + chunk.len() > MAX_RESPONSE_BYTES {
            return Err("AI 返回内容过大，已中止".into());
        }
        buf.extend_from_slice(&chunk);
    }
    let body = String::from_utf8_lossy(&buf);
    if !status.is_success() {
        let snippet = body.chars().take(600).collect::<String>();
        return Err(format!(
            "AI 接口返回 HTTP {}：{}",
            status,
            redact_secret(&snippet, &key)
        ));
    }
    let value: serde_json::Value = serde_json::from_str(&body)
        .map_err(|_| "AI 返回不是合法 JSON，请确认所选请求体格式与接口一致".to_string())?;
    let content = extract_text(&req.format, &value)
        .ok_or_else(|| "AI 返回中没有可读取的文本内容，请确认模型名与请求体格式".to_string())?;
    Ok(CustomOptimizeResponse {
        content,
        format: req.format,
    })
}
#[cfg(test)]
mod tests {
    use super::*;

    fn request(format: &str, endpoint: &str, key: &str) -> CustomOptimizeRequest {
        CustomOptimizeRequest {
            endpoint: endpoint.to_string(),
            api_key: key.to_string(),
            model: "test-model".to_string(),
            format: format.to_string(),
            hardware_summary: "CPU: test".to_string(),
            extra_goal: String::new(),
        }
    }

    #[test]
    fn extracts_all_supported_response_shapes() {
        let chat = serde_json::json!({ "choices": [{ "message": { "content": "chat" } }] });
        let responses = serde_json::json!({
            "output": [{ "content": [{ "type": "output_text", "text": "response" }] }]
        });
        let anthropic = serde_json::json!({ "content": [{ "type": "text", "text": "anthropic" }] });
        let gemini = serde_json::json!({
            "candidates": [{ "content": { "parts": [{ "text": "gemini" }] } }]
        });
        assert_eq!(extract_text("openai-chat", &chat).as_deref(), Some("chat"));
        assert_eq!(extract_text("openai-responses", &responses).as_deref(), Some("response"));
        assert_eq!(extract_text("anthropic", &anthropic).as_deref(), Some("anthropic"));
        assert_eq!(extract_text("gemini", &gemini).as_deref(), Some("gemini"));
    }

    #[test]
    fn endpoint_requires_https_and_public_host() {
        assert!(validate(&request("openai-chat", "http://api.example.com/v1", "k")).is_err());
        assert!(validate(&request("openai-chat", "https://localhost/v1", "k")).is_err());
        assert!(validate(&request("openai-chat", "https://127.0.0.1/v1", "k")).is_err());
        assert!(validate(&request("openai-chat", "https://10.0.0.2/v1", "k")).is_err());
        assert!(validate(&request("openai-chat", "https://api.example.com/v1", "k")).is_ok());
    }

    #[test]
    fn secret_is_removed_from_errors() {
        let text = "authorization: Bearer sk-test-secret";
        assert_eq!(redact_secret(text, "sk-test-secret"), "authorization: Bearer [已隐去密钥]");
    }
}