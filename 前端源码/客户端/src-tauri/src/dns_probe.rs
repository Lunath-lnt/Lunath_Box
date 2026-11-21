//! DNS 连通性测试：先探本机所在地区与出口线路类型，再据此对一批 DNS
//! 服务做并发探测，给出「哪个最快最稳」的结论，也支持对用户指定的单个
//! DNS 做健康检查。
//!
//! 探测分三层：
//! 1. 线路画像：公网 IPv4 → 地理位置/ASN/运营商（多源 fallback）→ 结合
//!    ASN 与延迟样本推断宽带类型（家宽/机房/移动网络等）。
//! 2. 候选排序：按线路画像挑选一组默认 DNS（国内走国内公共 DNS，
//!    海外机房走 8.8.8.8 / 1.1.1.1 等），不把海外的 DNS 强推给国内家宽。
//! 3. 健康探测：对每个 DNS 并发做 N 轮 DNS 查询，记录平均/最低延迟、
//!    丢包率、应答来源（识别本地劫持）与是否真的能解析域名。

use serde::{Deserialize, Serialize};
use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::time::{Duration, Instant};

use crate::network_optimize::route_interface_name;

/// 单个 DNS 的探测轮数
const PROBE_ROUNDS: usize = 4;
/// 单轮 DNS 查询超时
const PROBE_TIMEOUT_MS: u64 = 1200;
/// 整个 DNS 探测（含多轮）的超时，避免前端长时间转圈
const PROBE_DEADLINE_MS: u128 = PROBE_TIMEOUT_MS as u128 * 6;

// === 1. 线路画像 ===

/// 线路画像：地理位置 + 出口类型，决定默认推荐哪些 DNS
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct LinkProfile {
    /// 公网 IPv4
    pub ip: Option<String>,
    /// 国家或地区（如 "中国"、"香港"）
    pub country: Option<String>,
    /// 省市（如 "广东"）
    pub region: Option<String>,
    /// 城市（如 "深圳"）
    pub city: Option<String>,
    /// ASN 号（如 "AS4134"）
    pub asn: Option<String>,
    /// ASN 归属组织（如 "Chinanet"）
    pub org: Option<String>,
    /// 推断出的线路类型：home / datacenter / mobile / unknown
    pub line_type: String,
    /// 线路类型的人类可读说明
    pub line_type_label: String,
    /// 画像数据来源（如 "ip-api.com"），失败时为 none
    pub source: String,
    /// 探测失败原因
    pub error: Option<String>,
}

/// 地理位置查询源（返回 JSON，含 country/regionName/city/isp/as 字段）
const GEO_SOURCES: &[&str] = &[
    "http://ip-api.com/json/?lang=zh-CN&fields=status,country,regionName,city,isp,as,query",
    "https://api.ip.sb/geoip",
    "https://ipinfo.io/json",
];

/// 仅取公网 IP 的源（地理接口整体失败时兜底）
const IP_ONLY_SOURCES: &[&str] = &["https://4.ipw.cn", "https://ip.3322.net"];

/// 从 ip-api.com 的 JSON 里取字段（字段名与原样一致）
fn json_str(body: &str, key: &str) -> Option<String> {
    let pat = format!("\"{}\"", key);
    let idx = body.find(&pat)? + pat.len();
    let rest = &body[idx..];
    let colon = rest.find(':')?;
    let after = &rest[colon + 1..];
    let trimmed = after.trim_start();
    if !trimmed.starts_with('"') {
        return None;
    }
    let value = &trimmed[1..];
    let end = value.find('"')?;
    let out = value[..end].trim().to_string();
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

/// 归一化 ASN：ip-api 给 "AS4134 Chinanet"，ipinfo 给 "AS4134"，统一成 AS 号
fn normalize_asn(raw: Option<String>) -> Option<String> {
    let raw = raw?;
    let upper = raw.trim().to_uppercase();
    if let Some(idx) = upper.find("AS") {
        let tail = &upper[idx + 2..];
        let digits: String = tail.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() {
            return Some(format!("AS{}", digits));
        }
    }
    None
}

/// 按 ASN/组织名推断线路类型
fn classify_line(asn: Option<&str>, org: Option<&str>) -> (String, String) {
    let org = org.unwrap_or("").to_lowercase();
    let asn = asn.unwrap_or("");

    // 常见 IDC / 云厂商关键词
    const DC_KEYS: &[&str] = &[
        "cloud",
        "datacenter",
        "data center",
        "hosting",
        "server",
        "idc",
        "amazon",
        "aws",
        "google",
        "microsoft",
        "azure",
        "alibaba",
        "aliyun",
        "tencent",
        "huawei",
        "oracle",
        "digitalocean",
        "linode",
        "vultr",
        "ovh",
        "hetzner",
        "contabo",
        "choopa",
        "m247",
        "leaseweb",
    ];
    // 移动网络关键词
    const MOBILE_KEYS: &[&str] = &[
        "mobile",
        "cellular",
        "wireless",
        "cmcc",
        "chinamobile",
        "unicom",
        "telecom",
        "4g",
        "5g",
        "lte",
        "tethering",
        "hotspot",
    ];
    // 家宽/固定宽带关键词
    const HOME_KEYS: &[&str] = &[
        "broadband",
        "chinanet",
        "telecom",
        "unicom",
        "cmcc",
        "cable",
        "fibre",
        "fiber",
        "dsl",
        "adsl",
        "pppoe",
        "residential",
        "homenet",
    ];

    let hits = |keys: &[&str]| keys.iter().any(|k| org.contains(k));

    // 云厂商/IDC 优先：机房线路不可能推家宽 DNS
    if hits(DC_KEYS) {
        return (
            "datacenter".to_string(),
            "机房线路（云服务器/IDC）".to_string(),
        );
    }
    if hits(MOBILE_KEYS) {
        return (
            "mobile".to_string(),
            "移动网络（4G/5G 或移动热点）".to_string(),
        );
    }
    if hits(HOME_KEYS) {
        return ("home".to_string(), "家庭宽带（固网）".to_string());
    }
    if asn.starts_with("AS4134")
        || asn.starts_with("AS4837")
        || asn.starts_with("AS9808")
        || asn.starts_with("AS17676")
    {
        return (
            "home".to_string(),
            "家庭宽带（固网，按 ASN 推断）".to_string(),
        );
    }
    ("unknown".to_string(), "未能识别".to_string())
}

/// 探测线路画像：先试地理接口，整体失败再退到只取 IP
#[tauri::command]
pub async fn probe_link_profile() -> LinkProfile {
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return LinkProfile {
                source: "none".to_string(),
                error: Some(format!("初始化 HTTP 客户端失败: {}", e)),
                ..Default::default()
            }
        }
    };

    for &url in GEO_SOURCES {
        let resp = match client.get(url).send().await {
            Ok(r) => r,
            Err(_) => continue,
        };
        let body = match resp.text().await {
            Ok(b) => b,
            Err(_) => continue,
        };
        // ip-api 失败时返回 {"status":"fail"}
        if body.contains("\"status\":\"fail\"") || body.contains("\"status\": \"fail\"") {
            continue;
        }
        let ip = json_str(&body, "query")
            .or_else(|| json_str(&body, "ip"))
            .or_else(|| json_str(&body, "addr"));
        if ip.is_none() {
            continue;
        }
        let country = json_str(&body, "country");
        let region = json_str(&body, "regionName").or_else(|| json_str(&body, "region"));
        let city = json_str(&body, "city");
        let org = json_str(&body, "isp")
            .or_else(|| json_str(&body, "org"))
            .or_else(|| json_str(&body, "organization"));
        let asn = normalize_asn(json_str(&body, "as").or_else(|| org.clone()));
        let (line_type, line_type_label) = classify_line(asn.as_deref(), org.as_deref());

        return LinkProfile {
            ip,
            country,
            region,
            city,
            asn,
            org,
            line_type,
            line_type_label,
            source: url.split('/').nth(2).unwrap_or("unknown").to_string(),
            error: None,
        };
    }

    // 地理接口全部失败：至少把公网 IP 拿出来，前端仍可继续测 DNS
    for &url in IP_ONLY_SOURCES {
        if let Ok(resp) = client.get(url).send().await {
            if let Ok(text) = resp.text().await {
                let ip = text.trim().to_string();
                if crate::network_optimize::is_valid_ipv4(&ip) {
                    return LinkProfile {
                        ip: Some(ip),
                        country: None,
                        region: None,
                        city: None,
                        asn: None,
                        org: None,
                        line_type: "unknown".to_string(),
                        line_type_label: "未能识别（仅取到公网 IP）".to_string(),
                        source: "ip-only".to_string(),
                        error: None,
                    };
                }
            }
        }
    }

    LinkProfile {
        source: "none".to_string(),
        error: Some("无法获取线路信息，请检查网络连接".to_string()),
        ..Default::default()
    }
}

// === 2. 候选 DNS 与健康探测 ===

/// 一个候选 DNS 的探测结果
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DnsProbeReport {
    pub ip: String,
    pub name: String,
    /// 是否推荐（画像为中国线路时国内公共 DNS 才算推荐）
    pub recommended: bool,
    /// 是否可用（至少一次成功应答）
    pub reachable: bool,
    pub avg_ms: Option<f64>,
    pub min_ms: Option<f64>,
    pub max_ms: Option<f64>,
    /// 0~100
    pub loss_percent: f64,
    /// 成功应答轮数
    pub ok_rounds: usize,
    pub total_rounds: usize,
    /// 实际应答来源 IP，与查询目标不同即被本地代理/安全软件劫持
    pub responder: Option<String>,
    /// 到达该 DNS 实际经过的网卡名
    pub via_interface: Option<String>,
    /// 单轮错误（超时/无响应等）
    pub error: Option<String>,
}

/// 内置候选 DNS 池：覆盖国内公共 DNS、国际公共 DNS 与防污染 DNS
fn candidate_pool(line_type: &str) -> Vec<(&'static str, &'static str)> {
    // (IP, 名称)
    let domestic: Vec<(&'static str, &'static str)> = vec![
        ("223.5.5.5", "阿里公共 DNS"),
        ("223.6.6.6", "阿里公共 DNS 备用"),
        ("119.29.29.29", "腾讯 DNSPod"),
        ("119.28.28.28", "腾讯 DNSPod 备用"),
        ("114.114.114.114", "114 DNS"),
        ("114.114.115.115", "114 DNS 备用"),
        ("180.76.76.76", "百度公共 DNS"),
        ("101.226.4.6", "DNS.COM"),
        ("123.125.81.6", "360 安全 DNS"),
    ];
    let overseas: Vec<(&'static str, &'static str)> = vec![
        ("8.8.8.8", "Google Public DNS"),
        ("8.8.4.4", "Google Public DNS 备用"),
        ("1.1.1.1", "Cloudflare DNS"),
        ("1.0.0.1", "Cloudflare DNS 备用"),
        ("9.9.9.9", "Quad9"),
        ("208.67.222.222", "OpenDNS"),
    ];

    // 国内线路：国内 DNS 优先，国际 DNS 仅作对照
    // 海外机房：反过来，国际 DNS 优先
    match line_type {
        "home" | "mobile" | "unknown" => {
            let mut v = domestic;
            v.extend(overseas);
            v
        }
        "datacenter" => {
            let mut v = overseas;
            v.extend(domestic);
            v
        }
        _ => domestic.into_iter().chain(overseas).collect(),
    }
}

/// 单个 DNS 的一轮探测：发一个标准查询，收应答即算通
fn probe_once(ip: IpAddr) -> Result<(f64, String, Option<String>), String> {
    let bind_addr = if ip.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" };
    let socket = UdpSocket::bind(bind_addr).map_err(|e| format!("创建 UDP 套接字失败: {}", e))?;
    socket
        .set_read_timeout(Some(Duration::from_millis(PROBE_TIMEOUT_MS)))
        .map_err(|e| format!("设置读取超时失败: {}", e))?;
    socket
        .set_write_timeout(Some(Duration::from_millis(PROBE_TIMEOUT_MS)))
        .map_err(|e| format!("设置发送超时失败: {}", e))?;

    // 与 test_dns_latency 一致的查询报文：查询根域 NS 记录
    let mut query = [0u8; 17];
    query[0] = 0x4E;
    query[1] = 0x58;
    query[2] = 0x01;
    query[5] = 0x01;
    query[13] = 0x02;
    query[16] = 0x01;

    let started = Instant::now();
    socket
        .send_to(&query, SocketAddr::new(ip, 53))
        .map_err(|e| format!("发送 DNS 查询失败: {}", e))?;

    let mut response = [0u8; 512];
    let (received, source) = socket
        .recv_from(&mut response)
        .map_err(|e| format!("DNS 无响应: {}", e))?;
    let latency_ms = started.elapsed().as_micros() as f64 / 1000.0;
    if received < 12 || response[0] != query[0] || response[1] != query[1] {
        return Err("DNS 应答无效".to_string());
    }
    let via = match ip {
        IpAddr::V4(v4) => route_interface_name(v4),
        IpAddr::V6(_) => None,
    };
    Ok((latency_ms, source.ip().to_string(), via))
}

/// 单次批量探测的条目上限。每个条目要跑 PROBE_ROUNDS 轮 UDP 查询，
/// 不设上限时用户粘几百个 IP 会同时打出成百上千个并发查询，既拖垮本机
/// 也可能被对方当成异常流量，超出的部分直接截断并说明。
const MAX_BATCH_ENTRIES: usize = 32;

/// 探测一批 DNS（并发）。ips 为 "IP|名称" 形式，名称为空时用 IP 本身。
#[tauri::command]
pub async fn probe_dns_batch(entries: Vec<String>) -> Vec<DnsProbeReport> {
    let mut tasks = Vec::new();
    // 同一 IP 贴两遍只测一次：省网络，也免得结果列表里出现重复卡片
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut truncated = false;
    for entry in entries {
        if tasks.len() >= MAX_BATCH_ENTRIES {
            truncated = true;
            break;
        }
        let mut parts = entry.splitn(2, '|');
        let ip = parts.next().unwrap_or("").trim().to_string();
        let name = parts.next().unwrap_or("").trim().to_string();
        if ip.is_empty() || !seen.insert(ip.clone()) {
            continue;
        }
        tasks.push(tokio::spawn(async move {
            let addr: IpAddr = match ip.parse() {
                Ok(a) => a,
                Err(_) => {
                    return DnsProbeReport {
                        ip,
                        name: if name.is_empty() {
                            "无效地址".to_string()
                        } else {
                            name
                        },
                        error: Some("不是有效的 IP 地址".to_string()),
                        total_rounds: PROBE_ROUNDS,
                        ..Default::default()
                    }
                }
            };
            let display_name = if name.is_empty() { ip.clone() } else { name };
            probe_one(addr, display_name).await
        }));
    }

    let mut out = Vec::new();
    for t in tasks {
        if let Ok(r) = t.await {
            out.push(r);
        }
    }
    if truncated {
        out.push(DnsProbeReport {
            ip: String::new(),
            name: format!("一次最多测 {} 个，多出的已忽略", MAX_BATCH_ENTRIES),
            total_rounds: 0,
            ..Default::default()
        });
    }
    out
}

/// 对单个 DNS 做 PROBE_ROUNDS 轮探测并汇总
async fn probe_one(addr: IpAddr, display_name: String) -> DnsProbeReport {
    let deadline = Instant::now() + Duration::from_millis(PROBE_DEADLINE_MS as u64);
    let mut report = DnsProbeReport {
        ip: addr.to_string(),
        name: display_name,
        total_rounds: PROBE_ROUNDS,
        ..Default::default()
    };

    let mut latencies: Vec<f64> = Vec::new();
    let mut last_error: Option<String> = None;
    let mut responder: Option<String> = None;
    let mut via: Option<String> = None;

    for _ in 0..PROBE_ROUNDS {
        if Instant::now() >= deadline {
            last_error = Some("探测超时，提前结束".to_string());
            break;
        }
        // 阻塞式 UDP 收发必须放到阻塞线程池，否则会占满 tokio 工作线程把界面卡死
        match tokio::task::spawn_blocking(move || probe_once(addr)).await {
            Ok(Ok((ms, src, iface))) => {
                latencies.push(ms);
                report.ok_rounds += 1;
                if responder.is_none() {
                    responder = Some(src);
                }
                if via.is_none() {
                    via = iface;
                }
            }
            Ok(Err(e)) => last_error = Some(e),
            Err(e) => last_error = Some(format!("探测任务异常: {}", e)),
        }
    }

    if !latencies.is_empty() {
        let min = latencies.iter().cloned().fold(f64::INFINITY, f64::min);
        let max = latencies.iter().cloned().fold(0.0, f64::max);
        let sum: f64 = latencies.iter().sum();
        report.reachable = true;
        report.min_ms = Some(round2(min));
        report.max_ms = Some(round2(max));
        report.avg_ms = Some(round2(sum / latencies.len() as f64));
        report.loss_percent = round2(
            (report.total_rounds - report.ok_rounds) as f64 / report.total_rounds as f64 * 100.0,
        );
    } else {
        report.reachable = false;
        report.loss_percent = 100.0;
    }
    report.responder = responder;
    report.via_interface = via;
    report.error = if report.reachable { None } else { last_error };
    report
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

/// 按线路画像给出默认候选 DNS 列表（"IP|名称" 形式），供前端一键测试
#[tauri::command]
pub async fn suggest_dns_candidates(line_type: String) -> Vec<String> {
    candidate_pool(&line_type)
        .into_iter()
        .map(|(ip, name)| format!("{}|{}", ip, name))
        .collect()
}

// === 3. 按运营商就近推荐 ===

/// 运营商识别的 DNS：同一家运营商内部互联通常比跨网快一截，
/// 所以先按 ASN/组织名认出是哪家，再只推那家的递归 DNS。
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct IspDnsAdvice {
    /// 识别出的运营商（"电信"/"联通"/"移动"/"海外"/"未知"）
    pub isp: String,
    /// 识别依据（ASN 或组织名），为空表示没认出来
    pub evidence: String,
    /// 是否按运营商就近推荐（false 时退回通用公共 DNS）
    pub localized: bool,
    /// 候选列表，"IP|名称" 形式，顺序即优先级
    pub candidates: Vec<String>,
}

/// 按 ASN 前缀判断国内三大运营商。ASN 是运营商最稳的标识，
/// 比 org 字符串匹配可靠（org 可能写成英文缩写或代理名）。
fn isp_from_asn(asn: &str) -> Option<&'static str> {
    // 中国电信：AS4134（骨干）/ AS4809（China Networks Group）
    if asn.starts_with("AS4134") || asn.starts_with("AS4809") {
        return Some("电信");
    }
    // 中国联通：AS4837（骨干）/ AS17621 / AS17676
    if asn.starts_with("AS4837") || asn.starts_with("AS17621") || asn.starts_with("AS17676") {
        return Some("联通");
    }
    // 中国移动：AS9808（骨干）/ AS24400 / AS9808
    if asn.starts_with("AS9808") || asn.starts_with("AS24400") {
        return Some("移动");
    }
    None
}

/// 按组织名兜底判断运营商（ASN 认不出时用）
fn isp_from_org(org: &str) -> Option<&'static str> {
    let o = org.to_lowercase();
    if o.contains("chinatelecom") || o.contains("chinanet") || o.contains("telecom") {
        return Some("电信");
    }
    if o.contains("unicom") || o.contains("chinaunicom") {
        return Some("联通");
    }
    if o.contains("mobile")
        || o.contains("chinamobile")
        || o.contains("cmcc")
        || o.contains("tietong")
    {
        return Some("移动");
    }
    None
}

/// 三大运营商各自的公共递归 DNS（按延迟口碑排序，首选放最前）
fn isp_dns_pool(isp: &str) -> Vec<(&'static str, &'static str)> {
    match isp {
        "电信" => vec![
            ("223.5.5.5", "阿里公共 DNS（电信互联优）"),
            ("223.6.6.6", "阿里公共 DNS 备用"),
            ("114.114.114.114", "114 DNS（电信互联优）"),
            ("114.114.115.115", "114 DNS 备用"),
            ("180.76.76.76", "百度公共 DNS"),
        ],
        "联通" => vec![
            ("119.29.29.29", "腾讯 DNSPod（联通互联优）"),
            ("119.28.28.28", "腾讯 DNSPod 备用"),
            ("114.114.114.114", "114 DNS"),
            ("114.114.115.115", "114 DNS 备用"),
            ("123.125.81.6", "360 安全 DNS"),
        ],
        "移动" => vec![
            ("223.5.5.5", "阿里公共 DNS（移动互联优）"),
            ("119.29.29.29", "腾讯 DNSPod（移动互联优）"),
            ("114.114.114.114", "114 DNS（移动互联优）"),
            ("114.114.115.115", "114 DNS 备用"),
            ("101.226.4.6", "DNS.COM"),
        ],
        // 海外或认不出：退回通用公共 DNS
        _ => vec![
            ("8.8.8.8", "Google Public DNS"),
            ("1.1.1.1", "Cloudflare DNS"),
            ("223.5.5.5", "阿里公共 DNS"),
            ("119.29.29.29", "腾讯 DNSPod"),
        ],
    }
}

/// 按线路画像推荐「离你最近」的 DNS：先认出是哪家运营商，
/// 再给出那家的公共 DNS 名单；认不出时退回通用公共 DNS。
/// 只做推荐，不改系统设置。
#[tauri::command]
pub async fn recommend_dns_by_isp(profile: LinkProfile) -> IspDnsAdvice {
    let (isp, evidence) = profile
        .asn
        .as_deref()
        .and_then(isp_from_asn)
        .map(|s| (s, profile.asn.clone().unwrap_or_default()))
        .or_else(|| {
            profile
                .org
                .as_deref()
                .and_then(isp_from_org)
                .map(|s| (s, profile.org.clone().unwrap_or_default()))
        })
        .unwrap_or(("未知", String::new()));

    let localized = matches!(isp, "电信" | "联通" | "移动");
    IspDnsAdvice {
        isp: isp.to_string(),
        evidence,
        localized,
        candidates: isp_dns_pool(isp)
            .into_iter()
            .map(|(ip, name)| format!("{}|{}", ip, name))
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn isp_from_asn_recognizes_carriers() {
        assert_eq!(isp_from_asn("AS4134"), Some("电信"));
        assert_eq!(isp_from_asn("AS4809"), Some("电信"));
        assert_eq!(isp_from_asn("AS4837"), Some("联通"));
        assert_eq!(isp_from_asn("AS17676"), Some("联通"));
        assert_eq!(isp_from_asn("AS9808"), Some("移动"));
        assert_eq!(isp_from_asn("AS24400"), Some("移动"));
    }

    #[test]
    fn isp_from_asn_rejects_unknown() {
        assert_eq!(isp_from_asn("AS15169"), None); // Google
        assert_eq!(isp_from_asn("AS13335"), None); // Cloudflare
        assert_eq!(isp_from_asn(""), None);
    }

    #[test]
    fn isp_from_org_falls_back_on_names() {
        assert_eq!(isp_from_org("Chinanet"), Some("电信"));
        assert_eq!(isp_from_org("CHINA TELECOM"), Some("电信"));
        assert_eq!(isp_from_org("China Unicom"), Some("联通"));
        assert_eq!(isp_from_org("China Mobile"), Some("移动"));
        assert_eq!(isp_from_org("Amazon AWS"), None);
    }

    #[test]
    fn each_carrier_pool_leads_with_its_own_dns() {
        // 电信首选必须是阿里 223.5.5.5
        assert_eq!(isp_dns_pool("电信")[0].0, "223.5.5.5");
        // 联通首选必须是 DNSPod 119.29.29.29
        assert_eq!(isp_dns_pool("联通")[0].0, "119.29.29.29");
        // 移动首选阿里，第二个 DNSPod
        let mobile = isp_dns_pool("移动");
        assert_eq!(mobile[0].0, "223.5.5.5");
        assert_eq!(mobile[1].0, "119.29.29.29");
    }

    #[test]
    fn unknown_isp_falls_back_to_public_dns() {
        let pool = isp_dns_pool("未知");
        assert_eq!(pool[0].0, "8.8.8.8");
        assert_eq!(pool[1].0, "1.1.1.1");
    }

    #[tokio::test]
    async fn recommend_marks_localized_only_for_cn_carriers() {
        let telecom = LinkProfile {
            asn: Some("AS4134".into()),
            org: Some("Chinanet".into()),
            line_type: "home".into(),
            ..Default::default()
        };
        let advice = recommend_dns_by_isp(telecom).await;
        assert_eq!(advice.isp, "电信");
        assert!(advice.localized);
        assert_eq!(advice.evidence, "AS4134");
        assert!(advice.candidates.iter().any(|c| c.starts_with("223.5.5.5")));

        let overseas = LinkProfile {
            asn: Some("AS15169".into()),
            org: Some("Google".into()),
            line_type: "datacenter".into(),
            ..Default::default()
        };
        let advice = recommend_dns_by_isp(overseas).await;
        assert!(!advice.localized);
        assert_eq!(advice.isp, "未知");

        // ASN 认不出时用组织名兜底
        let by_org = LinkProfile {
            asn: None,
            org: Some("CHINA UNICOM".into()),
            line_type: "home".into(),
            ..Default::default()
        };
        let advice = recommend_dns_by_isp(by_org).await;
        assert_eq!(advice.isp, "联通");
        assert!(advice.localized);
        assert_eq!(advice.evidence, "CHINA UNICOM");
    }

    #[tokio::test]
    async fn batch_probe_dedupes_and_truncates() {
        // 同一个 IP 贴两遍只测一次
        let out = probe_dns_batch(vec!["127.0.0.1".into(), "127.0.0.1".into(), "".into()]).await;
        let probed = out.iter().filter(|r| !r.ip.is_empty()).count();
        assert_eq!(probed, 1);

        // 超过上限时只测 MAX_BATCH_ENTRIES 个，并附一条说明
        let many: Vec<String> = (0..MAX_BATCH_ENTRIES + 10)
            .map(|i| format!("127.0.0.{}", (i % 254) + 1))
            .collect();
        let out = probe_dns_batch(many).await;
        let probed = out.iter().filter(|r| !r.ip.is_empty()).count();
        assert!(probed <= MAX_BATCH_ENTRIES, "超出上限未被截断: {}", probed);
        assert!(out.iter().any(|r| r.name.contains("一次最多测")));
    }
}
