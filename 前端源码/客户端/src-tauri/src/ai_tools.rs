//! AI 助手：日志解读、性能诊断、可疑行为评分与代码审查。
//!
//! 设计口径：
//! - 全部能力都能离线跑（本地规则），AI 只是可选增强；结果里的 source 字段
//!   明确写 "offline" 或 "ai"，界面上据此显示结论来源，绝不含糊。
//! - 密钥只从环境变量 LB_AI_KEY 或 %LOCALAPPDATA%\LunathBox\ai\key.txt 读取，
//!   绝不写进源码、配置与日志；配置里也没有密钥字段。
//! - 只发用户点开的那一份文本，不批量外传本机文件；所有请求只走 https。
//! - 只给结论与建议，不自动隔离或结束任何进程（那要用户自己在运维中心确认）。

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::AppHandle;

/// 配置与密钥所在目录
fn data_dir() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("LunathBox")
        .join("ai")
}

fn config_path() -> PathBuf {
    data_dir().join("config.json")
}

fn key_file() -> PathBuf {
    data_dir().join("key.txt")
}

/// 读取密钥：环境变量优先，其次本机文件。读不到就返回 None，不报错。
fn read_key() -> Option<String> {
    if let Ok(k) = std::env::var("LB_AI_KEY") {
        let t = k.trim().to_string();
        if !t.is_empty() {
            return Some(t);
        }
    }
    if let Ok(t) = std::fs::read_to_string(key_file()) {
        let t = t.trim().to_string();
        if !t.is_empty() {
            return Some(t);
        }
    }
    None
}

/// 日志与错误里出现的疑似密钥一律抹掉，避免外传或落盘
fn redact(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for line in text.lines() {
        let low = line.to_ascii_lowercase();
        if low.contains("api_key")
            || low.contains("apikey")
            || low.contains("authorization")
            || low.contains("bearer ")
            || low.contains("password")
            || low.contains("secret")
            || low.contains("token")
        {
            out.push_str("[已隐去疑似密钥的一行]");
        } else {
            out.push_str(line);
        }
        out.push('\n');
    }
    out
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiConfig {
    pub enabled: bool,
    pub base_url: String,
    pub model: String,
    pub timeout_sec: u64,
}

impl Default for AiConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            base_url: "https://api.openai.com/v1".into(),
            model: "gpt-4o-mini".into(),
            timeout_sec: 45,
        }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiFinding {
    /// info | warn | high
    pub level: String,
    pub title: String,
    pub detail: String,
    pub evidence: String,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiResult {
    /// ai | offline
    pub source: String,
    pub title: String,
    pub summary: String,
    pub findings: Vec<AiFinding>,
    pub notes: Vec<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProcessScore {
    pub pid: u32,
    pub name: String,
    pub path: String,
    pub score: i32,
    pub reasons: Vec<String>,
}

fn load_config() -> AiConfig {
    match std::fs::read_to_string(config_path()) {
        Ok(t) => serde_json::from_str(&t).unwrap_or_default(),
        Err(_) => AiConfig::default(),
    }
}

fn save_config(cfg: &AiConfig) -> Result<(), String> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建配置目录失败：{e}"))?;
    let text = serde_json::to_string_pretty(cfg).map_err(|e| format!("序列化配置失败：{e}"))?;
    let tmp = dir.join("config.json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写入配置失败：{e}"))?;
    std::fs::rename(&tmp, config_path()).map_err(|e| format!("替换配置失败：{e}"))
}

/// 调一次 OpenAI 兼容端点。返回 None 表示没配好或调用失败，调用方回退离线。
async fn ask_ai(
    cfg: &AiConfig,
    system: &str,
    user: &str,
    notes: &mut Vec<String>,
) -> Option<String> {
    if !cfg.enabled {
        notes.push("未启用 AI 端点，已用离线规则。".into());
        return None;
    }
    if !cfg.base_url.starts_with("https://") {
        notes.push("AI 端点必须是 https，已回退离线规则。".into());
        return None;
    }
    let key = match read_key() {
        Some(k) => k,
        None => {
            notes.push("未配置密钥（环境变量 LB_AI_KEY 或本机 key.txt），已用离线规则。".into());
            return None;
        }
    };
    let url = format!("{}/chat/completions", cfg.base_url.trim_end_matches('/'));
    let body = serde_json::json!({
        "model": cfg.model,
        "messages": [
            { "role": "system", "content": system },
            { "role": "user", "content": redact(user) }
        ],
        "temperature": 0.2
    });
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(cfg.timeout_sec.max(5)))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            notes.push(format!("创建网络客户端失败，已回退离线规则：{e}"));
            return None;
        }
    };
    match client
        .post(&url)
        .header("authorization", format!("Bearer {key}"))
        .json(&body)
        .send()
        .await
    {
        Ok(r) => {
            let status = r.status();
            match r.text().await {
                Ok(text) => {
                    if !status.is_success() {
                        notes.push(format!("AI 端点返回 HTTP {status}，已回退离线规则。"));
                        return None;
                    }
                    let v: serde_json::Value = match serde_json::from_str(&text) {
                        Ok(v) => v,
                        Err(_) => {
                            notes.push("AI 返回不是合法 JSON，已回退离线规则。".into());
                            return None;
                        }
                    };
                    let content = v["choices"][0]["message"]["content"]
                        .as_str()
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if content.is_empty() {
                        notes.push("AI 返回内容为空，已回退离线规则。".into());
                        return None;
                    }
                    Some(content)
                }
                Err(e) => {
                    notes.push(format!("读取 AI 响应失败，已回退离线规则：{e}"));
                    None
                }
            }
        }
        Err(e) => {
            notes.push(format!(
                "调用 AI 失败（{}），已回退离线规则。",
                e.without_url()
            ));
            None
        }
    }
}

#[tauri::command]
pub async fn ai_get_config() -> Result<AiConfig, String> {
    let cfg = load_config();
    Ok(cfg)
}

#[tauri::command]
pub async fn ai_set_config(config: AiConfig) -> Result<AiConfig, String> {
    let mut next = config;
    next.base_url = next.base_url.trim().to_string();
    next.model = next.model.trim().to_string();
    next.timeout_sec = next.timeout_sec.clamp(5, 180);
    if !next.base_url.is_empty() && !next.base_url.starts_with("https://") {
        return Err("端点必须以 https:// 开头".into());
    }
    save_config(&next)?;
    Ok(next)
}

/// 按关键字表给日志一句人话解释（离线规则，命中即列）
fn explain_logs_offline(text: &str, findings: &mut Vec<AiFinding>) {
    let rules: [(&str, &str, &str); 12] = [
        ("0x0000007e", "high", "系统线程异常：常见于驱动版本不匹配或驱动自身缺陷，优先回退最近更新的显卡与网卡驱动。"),
        ("driver_irql", "high", "驱动在不该访问内存的时机访问了内存：按最近安装的驱动逐个回退排查。"),
        ("ntoskrnl", "warn", "内核本体被点名：通常不是内核坏了，而是某个第三方驱动把内核拖下水，看同一段里的驱动名。"),
        ("whea", "high", "硬件错误记录：内存或 CPU 报错，先跑内存诊断，再确认没有超频。"),
        ("memory_management", "high", "内存管理出错：优先怀疑内存条与超频设置，其次是驱动内存泄漏。"),
        ("page_fault", "warn", "缺页异常：可能是内存条问题，也可能是驱动访问了已释放的内存。"),
        ("0xc0000005", "warn", "访问冲突：应用层崩溃最常见的原因，看是哪个模块地址出错。"),
        ("dxgkrnl", "warn", "图形内核参与：显卡驱动或覆盖层软件（录屏、悬浮窗）常见。"),
        ("disk", "warn", "磁盘相关：看 SMART 是否报警、数据线是否松动。"),
        ("dpc_watchdog", "warn", "DPC 超时：多半是驱动或磁盘固件响应太慢。"),
        ("overclock", "warn", "日志里出现超频字样：先把 CPU 与内存恢复默认再复现。"),
        ("thermal", "warn", "温度字样：散热不足也会造成随机蓝屏，先看温度曲线。")
    ];
    let low = text.to_ascii_lowercase();
    let mut hits = 0;
    for (kw, level, advice) in rules {
        if low.contains(kw) {
            hits += 1;
            findings.push(AiFinding {
                level: level.into(),
                title: format!("命中特征 {kw}"),
                detail: advice.into(),
                evidence: format!("日志中出现 {kw}（离线关键字表）"),
            });
        }
    }
    if hits == 0 {
        findings.push(AiFinding {
            level: "info".into(),
            title: "没有命中已知特征".into(),
            detail: "这份日志里没有匹配本机内置关键字表的特征；建议把完整日志贴给更专业的分析工具，或配置 AI 端点后再试。".into(),
            evidence: "离线关键字表未命中".into(),
        });
    }
}

#[tauri::command]
pub async fn ai_explain_logs(app: AppHandle) -> Result<AiResult, String> {
    // AppHandle 只是为了让前端调用签名与其它命令一致，本命令不需要它
    let _ = &app;
    let cfg = load_config();
    let mut notes: Vec<String> = Vec::new();
    // 复用蓝屏证据采集（只读；取不到就退化到本机小转储目录列表）
    let mut text = String::new();
    match crate::bsod_log::bsod_collect_evidence().await {
        Ok(ev) => {
            text.push_str(&format!("{:?}\n", ev));
            notes.push("日志来自本机蓝屏证据采集（只读）。".into());
        }
        Err(e) => {
            notes.push(format!("采集蓝屏证据失败：{e}"));
        }
    }
    if text.trim().is_empty() {
        notes.push("本机没有可读的崩溃日志；下面只给离线关键字结论。".into());
    }

    let mut findings: Vec<AiFinding> = Vec::new();
    explain_logs_offline(&text, &mut findings);
    let mut source = "offline".to_string();

    if let Some(answer) = ask_ai(&cfg, "你是 Windows 崩溃日志分析助手。只根据用户给出的日志说话，用简体中文，先给结论再给依据，不许编造日志里没有的内容。", &text, &mut notes).await {
        source = "ai".into();
        findings.insert(0, AiFinding {
            level: "info".into(),
            title: "模型解读".into(),
            detail: answer,
            evidence: format!("{}（模型 {}）", cfg.base_url, cfg.model),
        });
    }

    Ok(AiResult {
        source,
        title: "崩溃日志解读".into(),
        summary: format!(
            "命中 {} 条特征，共 {} 条结论。",
            findings.len(),
            findings.len()
        ),
        findings,
        notes,
    })
}

#[tauri::command]
pub async fn ai_perf_diagnose() -> Result<AiResult, String> {
    let cfg = load_config();
    let mut notes: Vec<String> = Vec::new();
    let mut findings: Vec<AiFinding> = Vec::new();

    // 1 体检分项（离线规则直接读现场）
    let mut pack: Vec<String> = Vec::new();
    match crate::syscheck::syscheck_boot() {
        Ok(b) => pack.push(format!("开机自启：{:?}", b)),
        Err(e) => notes.push(format!("开机自启体检失败：{e}")),
    }
    match crate::syscheck::syscheck_memory() {
        Ok(m) => pack.push(format!("内存检查：{:?}", m)),
        Err(e) => notes.push(format!("内存检查失败：{e}")),
    }
    match crate::syscheck::syscheck_gpu_link() {
        Ok(g) => pack.push(format!("显卡链路：{:?}", g)),
        Err(e) => notes.push(format!("显卡链路检查失败：{e}")),
    }
    match crate::syscheck::syscheck_hags() {
        Ok(h) => pack.push(format!("HAGS：{:?}", h)),
        Err(e) => notes.push(format!("HAGS 检查失败：{e}")),
    }

    // 2 性能会话（有就带上）
    match crate::perf_report::perf_list(Some(20)).await {
        Ok(list) => {
            if list.is_empty() {
                notes.push(
                    "还没有性能会话记录，建议先录一段「加速前」再录「加速中」做对比。".into(),
                );
            } else {
                let mut with_fps = 0;
                let mut low = 0;
                for s in &list {
                    if s.avg_fps.is_some() {
                        with_fps += 1;
                    }
                    if let (Some(l1), Some(avg)) = (s.low1, s.avg_fps) {
                        if avg > 0.0 && l1 / avg < 0.6 {
                            low += 1;
                        }
                    }
                }
                pack.push(format!(
                    "性能会话 {} 条，其中 {} 条有帧率数据，{} 条 1% 低帧不足平均帧的 60%",
                    list.len(),
                    with_fps,
                    low
                ));
                if low > 0 {
                    findings.push(AiFinding {
                        level: "warn".into(),
                        title: "1% 低帧偏低".into(),
                        detail: "低帧只有平均帧的六成以下，通常是后台程序抢占用或显卡驱动/散热触发降频；建议先跑一次一键加速，再录一段对比。".into(),
                        evidence: format!("{low} 条会话命中"),
                    });
                }
            }
        }
        Err(e) => notes.push(format!("读取性能会话失败：{e}")),
    }

    findings.push(AiFinding {
        level: "info".into(),
        title: "离线诊断依据".into(),
        detail: "以上结论来自本机体检分项与性能会话的实测数据，逐条可在对应页面复核。".into(),
        evidence: format!("{} 项现场数据", pack.len()),
    });

    let joined = pack.join("\n");
    let mut source = "offline".to_string();
    if let Some(answer) = ask_ai(&cfg, "你是 Windows 游戏性能调优助手。根据用户给的本机体检数据给按优先级排序的调参建议，用简体中文，每条说明为什么，不要编造数据。", &joined, &mut notes).await {
        source = "ai".into();
        findings.insert(0, AiFinding {
            level: "info".into(),
            title: "模型建议".into(),
            detail: answer,
            evidence: format!("{}（模型 {}）", cfg.base_url, cfg.model),
        });
    }

    Ok(AiResult {
        source,
        title: "性能诊断建议".into(),
        summary: format!(
            "采集 {} 项现场数据，给出 {} 条结论。",
            pack.len(),
            findings.len()
        ),
        findings,
        notes,
    })
}

/// 目录扫描的硬上限，避免一次读太多
const REVIEW_MAX_FILES: usize = 60;
const REVIEW_MAX_BYTES: u64 = 256 * 1024;

fn scan_code_one(path: &std::path::Path, findings: &mut Vec<AiFinding>, notes: &mut Vec<String>) {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(_) => return,
    };
    if text.len() as u64 > REVIEW_MAX_BYTES {
        notes.push(format!("{} 超过 256 KB，跳过", path.display()));
        return;
    }
    let rel = path.to_string_lossy().to_string();
    let mut in_unsafe = 0usize;
    for (idx, line) in text.lines().enumerate() {
        let n = idx + 1;
        let trim = line.trim();
        let low = trim.to_ascii_lowercase();

        if low.starts_with("password")
            || low.contains("password =")
            || low.contains("password=")
            || low.contains("api_key")
            || low.contains("apikey")
            || low.contains("secret =")
            || low.contains("secret=")
            || low.contains("token =")
            || low.contains("token=")
        {
            let looks_real = trim.contains('"') || trim.contains('\'');
            if looks_real {
                findings.push(AiFinding {
                    level: "high".into(),
                    title: "疑似硬编码凭据".into(),
                    detail: "源码里出现带字面量的口令或密钥赋值，这类值一旦入库就会随仓库外泄；改成从环境变量或服务端下发读取。".into(),
                    evidence: format!("{rel}:{n}"),
                });
            }
        }
        if low.contains(".join(")
            && (low.contains("..") || low.contains("user input") || low.contains("req."))
        {
            findings.push(AiFinding {
                level: "warn".into(),
                title: "可疑路径拼接".into(),
                detail: "用外部输入拼路径而没有规范化，可能被 ../ 穿越；拼接前用 canonicalize 并确认仍在允许的根目录内。".into(),
                evidence: format!("{rel}:{n}"),
            });
        }
        if low.contains("eval(")
            || low.contains("exec(")
            || low.contains("child_process")
            || low.contains("system(")
        {
            findings.push(AiFinding {
                level: "warn".into(),
                title: "动态执行".into(),
                detail: "出现动态执行或系统命令调用；如果参数来自外部，就是命令注入的首要入口，必须白名单校验。".into(),
                evidence: format!("{rel}:{n}"),
            });
        }
        if low.contains("unsafe ") || low.ends_with("unsafe{") {
            in_unsafe += 1;
        }
    }
    if in_unsafe > 0 {
        findings.push(AiFinding {
            level: "info".into(),
            title: "unsafe 块".into(),
            detail:
                "含 unsafe 代码，需要人工确认每个块的不变量说明；自动审查只能计数，不能判断正确性。"
                    .into(),
            evidence: format!("{rel} 共 {in_unsafe} 处"),
        });
    }
}

#[tauri::command]
pub async fn ai_code_review(path: String) -> Result<AiResult, String> {
    let cfg = load_config();
    let mut notes: Vec<String> = Vec::new();
    let mut findings: Vec<AiFinding> = Vec::new();
    let root = std::path::Path::new(&path);
    if !root.exists() {
        return Err("路径不存在".into());
    }
    let mut files: Vec<PathBuf> = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let entries = match std::fs::read_dir(&dir) {
            Ok(e) => e,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            if files.len() >= REVIEW_MAX_FILES {
                break;
            }
            let p = entry.path();
            if p.is_dir() {
                let name = p
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default();
                if name == "node_modules"
                    || name == "target"
                    || name == "dist"
                    || name.starts_with('.')
                {
                    continue;
                }
                stack.push(p);
            } else {
                let ext = p
                    .extension()
                    .map(|e| e.to_string_lossy().to_string())
                    .unwrap_or_default();
                if matches!(
                    ext.as_str(),
                    "rs" | "ts" | "tsx" | "js" | "jsx" | "cjs" | "mjs" | "py" | "ps1" | "sh"
                ) {
                    files.push(p);
                }
            }
        }
    }
    if files.len() >= REVIEW_MAX_FILES {
        notes.push(format!(
            "文件数达到上限 {REVIEW_MAX_FILES}，只审了前一批，剩余目录待下一轮。"
        ));
    }
    for f in &files {
        scan_code_one(f, &mut findings, &mut notes);
    }
    if findings.is_empty() {
        findings.push(AiFinding {
            level: "info".into(),
            title: "离线规则未发现问题".into(),
            detail: "扫过的文件里没有命中硬编码凭据、路径拼接、动态执行这几类模式；这不代表没有漏洞，只代表这几条规则没命中。".into(),
            evidence: format!("扫描 {} 个文件", files.len()),
        });
    }

    let mut source = "offline".to_string();
    if let Some(answer) = ask_ai(&cfg, "你是代码安全审查助手。根据用户给的静态扫描结果与代码片段，用简体中文按严重程度列出问题与修复建议，必须给出文件与行号；不确定就说不确定。", &format!("扫描文件 {}\n{}", files.len(), findings.iter().map(|f| format!("{} {} {}", f.level, f.title, f.evidence)).collect::<Vec<_>>().join("\n")), &mut notes).await {
        source = "ai".into();
        findings.insert(0, AiFinding {
            level: "info".into(),
            title: "模型审查".into(),
            detail: answer,
            evidence: format!("{}（模型 {}）", cfg.base_url, cfg.model),
        });
    }

    Ok(AiResult {
        source,
        title: "代码安全审查".into(),
        summary: format!("扫描 {} 个文件，命中 {} 条。", files.len(), findings.len()),
        findings,
        notes,
    })
}

/// 进程风险评分：规则写在 reasons 里，逐条可复核（不结束任何进程）
#[tauri::command]
pub async fn ai_score_processes() -> Result<Vec<ProcessScore>, String> {
    let mut sys = sysinfo::System::new_all();
    sys.refresh_all();
    std::thread::sleep(std::time::Duration::from_millis(300));
    sys.refresh_all();

    let self_pid = std::process::id();
    let mut out: Vec<ProcessScore> = Vec::new();
    for (pid, proc_) in sys.processes() {
        let pid_u = pid.as_u32();
        if pid_u == self_pid {
            continue;
        }
        let name = proc_.name().to_string();
        let path = proc_
            .exe()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        let mut score = 0i32;
        let mut reasons: Vec<String> = Vec::new();
        let low = path.to_ascii_lowercase();
        if low.contains("\\temp\\") || low.contains("/temp/") || low.contains("\\downloads\\") {
            score += 30;
            reasons.push("可执行文件位于临时或下载目录（+30）".into());
        }
        if !path.is_empty()
            && (low.starts_with("c:\\windows\\") || low.contains("\\windows\\system32\\"))
        {
            score -= 20;
            reasons.push("位于系统目录，降权（-20）".into());
        }
        let cpu = proc_.cpu_usage();
        if cpu > 25.0 {
            score += 15;
            reasons.push(format!("CPU 占用 {cpu:.1}%（+15）"));
        }
        let mem = proc_.memory() as f64 / 1048576.0;
        if mem > 1024.0 {
            score += 10;
            reasons.push(format!("内存占用 {mem:.0} MB（+10）"));
        }
        if path.is_empty() {
            score += 10;
            reasons.push("读不到可执行文件路径（+10）".into());
        }
        if reasons.is_empty() {
            reasons.push("没有命中任何加分规则".into());
        }
        out.push(ProcessScore {
            pid: pid_u,
            name,
            path,
            score,
            reasons,
        });
    }
    out.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.name.cmp(&b.name)));
    out.truncate(40);
    Ok(out)
}
