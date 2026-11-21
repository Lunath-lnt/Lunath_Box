//! 后门与扩展审计：计划任务、WMI 事件订阅持久化、浏览器扩展权限。
//!
//! 全部只读：只解析系统里已有的计划任务 XML、WMI 订阅与浏览器 manifest.json，
//! 不写入任何系统位置，也不自动禁用或删除任务。命中可疑特征只做标注与建议。

use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

// ====================== 计划任务与 WMI 持久化 ======================

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRow {
    pub name: String,
    /// tasks = 计划任务文件，wmi = WMI 事件订阅
    pub source: String,
    pub action: String,
    pub trigger: String,
    pub user: String,
    pub author: String,
    pub hidden: bool,
    pub run_level: String,
    /// 微软或系统自带，默认折叠
    pub built_in: bool,
    pub suspicious: bool,
    pub reasons: Vec<String>,
}

fn tasks_dir() -> PathBuf {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    PathBuf::from(root).join("System32").join("Tasks")
}

fn pick(re: &regex::Regex, text: &str) -> String {
    re.captures(text)
        .and_then(|c| c.get(1))
        .map(|m| {
            m.as_str()
                .replace("&quot;", "\"")
                .replace("&amp;", "&")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .trim()
                .to_string()
        })
        .unwrap_or_default()
}

/// 判断一条命令是否落在用户可写目录，或借助脚本宿主隐藏执行。
fn judge_command(command: &str, args: &str, hidden: bool, run_level: &str) -> (bool, Vec<String>) {
    let mut reasons: Vec<String> = Vec::new();
    let cmd = command.to_ascii_lowercase();
    let all = format!("{} {}", command, args).to_ascii_lowercase();
    for dir in [
        "\\appdata\\local\\temp",
        "\\windows\\temp",
        "\\users\\public",
        "\\downloads",
        "\\programdata\\",
        "\\appdata\\roaming\\",
    ] {
        if all.contains(dir) {
            reasons.push("执行文件来自用户可写目录".into());
            break;
        }
    }
    let hosts = [
        "powershell",
        "pwsh",
        "cmd.exe",
        "mshta",
        "wscript",
        "cscript",
        "rundll32",
        "regsvr32",
        "bitsadmin",
        "curl",
    ];
    let host_hit = hosts.iter().find(|h| cmd.contains(*h));
    if let Some(h) = host_hit {
        if all.contains("-enc")
            || all.contains("-encodedcommand")
            || all.contains("frombase64string")
            || all.contains("-windowstyle hidden")
            || all.contains("-w hidden")
            || all.contains("javascript:")
            || all.contains("vbscript:")
        {
            reasons.push(format!("借助 {h} 隐藏执行编码或脚本载荷"));
        } else if all.contains("http://") || all.contains("https://") {
            reasons.push(format!("借助 {h} 从网络拉取内容执行"));
        }
    }
    if hidden {
        reasons.push("任务被设为隐藏".into());
    }
    if run_level.eq_ignore_ascii_case("HighestAvailable")
        && (all.contains("\\users\\") || all.contains("\\appdata\\") || all.contains("\\temp"))
    {
        reasons.push("以最高权限运行用户目录下的程序".into());
    }
    let suspicious = !reasons.is_empty();
    (suspicious, reasons)
}

/// 遍历计划任务目录，解析每个 XML。
fn scan_task_files() -> Vec<TaskRow> {
    let dir = tasks_dir();
    if !dir.exists() {
        return Vec::new();
    }
    let re_uri = regex::Regex::new(r"<URI>(.*?)</URI>").unwrap();
    let re_cmd = regex::Regex::new(r"<Command>(.*?)</Command>").unwrap();
    let re_args = regex::Regex::new(r"<Arguments>(.*?)</Arguments>").unwrap();
    let re_user = regex::Regex::new(r"<UserId>(.*?)</UserId>").unwrap();
    let re_hidden = regex::Regex::new(r"<Hidden>(.*?)</Hidden>").unwrap();
    let re_level = regex::Regex::new(r"<RunLevel>(.*?)</RunLevel>").unwrap();
    let re_author = regex::Regex::new(r"<Author>(.*?)</Author>").unwrap();
    let re_start = regex::Regex::new(r"<StartBoundary>(.*?)</StartBoundary>").unwrap();

    let mut rows: Vec<TaskRow> = Vec::new();
    let mut stack: Vec<PathBuf> = vec![dir.clone()];
    while let Some(current) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&current) else {
            continue;
        };
        for e in entries.flatten() {
            let path = e.path();
            let Ok(meta) = e.metadata() else { continue };
            if meta.is_dir() {
                stack.push(path);
                continue;
            }
            if path
                .extension()
                .map(|x| x != "xml" && x != "XML")
                .unwrap_or(true)
            {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&path) else {
                continue;
            };
            let relative = path
                .strip_prefix(&dir)
                .map(|p| p.to_string_lossy().replace('/', "\\"))
                .unwrap_or_default();
            let uri = pick(&re_uri, &text);
            let name = if uri.is_empty() {
                relative.trim_end_matches(".xml").to_string()
            } else {
                uri
            };
            let command = pick(&re_cmd, &text);
            let args = pick(&re_args, &text);
            let hidden = pick(&re_hidden, &text).eq_ignore_ascii_case("true");
            let run_level = pick(&re_level, &text);
            let user = pick(&re_user, &text);
            let author = pick(&re_author, &text);
            let start = pick(&re_start, &text);
            let (suspicious, reasons) = judge_command(&command, &args, hidden, &run_level);
            let built_in = name.starts_with("\\Microsoft\\") || name.starts_with("Microsoft\\");
            rows.push(TaskRow {
                name,
                source: "tasks".into(),
                action: format!("{} {}", command, args).trim().to_string(),
                trigger: start,
                user,
                author,
                hidden,
                run_level,
                built_in,
                suspicious,
                reasons,
            });
        }
    }
    rows
}

/// WMI 事件订阅持久化：__EventFilter 加 __EventConsumer 加 __FilterToConsumerBinding。
fn scan_wmi_persistence() -> Vec<TaskRow> {
    let mut rows: Vec<TaskRow> = Vec::new();
    let mut consumer_names: BTreeMap<String, (String, String)> = BTreeMap::new();
    if let Ok(list) =
        crate::wmi_query::wmi_query_ns("root\\subscription", "SELECT * FROM __EventConsumer")
    {
        for item in list {
            let name = item
                .get("Name")
                .and_then(crate::wmi_query::v_str)
                .unwrap_or_default();
            let class = item
                .get("__CLASS")
                .and_then(crate::wmi_query::v_str)
                .unwrap_or_default();
            let mut detail = String::new();
            for key in [
                "CommandLineTemplate",
                "ScriptText",
                "ExecutablePath",
                "ScriptFileName",
            ] {
                if let Some(v) = item.get(key).and_then(crate::wmi_query::v_str) {
                    detail = v;
                    break;
                }
            }
            let (suspicious, reasons) = judge_command(&detail, "", false, "");
            rows.push(TaskRow {
                name: format!("WMI 消费者 {name}"),
                source: "wmi".into(),
                action: format!("{class} {detail}").trim().to_string(),
                trigger: String::new(),
                user: String::new(),
                author: String::new(),
                hidden: false,
                run_level: String::new(),
                built_in: false,
                suspicious: suspicious || !detail.is_empty(),
                reasons: if reasons.is_empty() {
                    vec!["WMI 事件订阅可长期驻留，常见于无文件落地后门".into()]
                } else {
                    reasons
                },
            });
            consumer_names.insert(name.clone(), (class.clone(), detail));
        }
    }
    if let Ok(list) =
        crate::wmi_query::wmi_query_ns("root\\subscription", "SELECT * FROM __EventFilter")
    {
        for item in list {
            let name = item
                .get("Name")
                .and_then(crate::wmi_query::v_str)
                .unwrap_or_default();
            let query = item
                .get("Query")
                .and_then(crate::wmi_query::v_str)
                .unwrap_or_default();
            rows.push(TaskRow {
                name: format!("WMI 过滤器 {name}"),
                source: "wmi".into(),
                action: query,
                trigger: String::new(),
                user: String::new(),
                author: String::new(),
                hidden: false,
                run_level: String::new(),
                built_in: false,
                suspicious: true,
                reasons: vec!["存在 WMI 事件过滤器，配合消费者即构成持久化".into()],
            });
        }
    }
    if let Ok(list) = crate::wmi_query::wmi_query_ns(
        "root\\subscription",
        "SELECT * FROM __FilterToConsumerBinding",
    ) {
        for item in list {
            let filter = item
                .get("Filter")
                .and_then(crate::wmi_query::v_str)
                .unwrap_or_default();
            let consumer = item
                .get("Consumer")
                .and_then(crate::wmi_query::v_str)
                .unwrap_or_default();
            rows.push(TaskRow {
                name: "WMI 绑定".into(),
                source: "wmi".into(),
                action: format!("{filter} -> {consumer}"),
                trigger: String::new(),
                user: String::new(),
                author: String::new(),
                hidden: false,
                run_level: String::new(),
                built_in: false,
                suspicious: true,
                reasons: vec!["过滤器已绑定消费者，事件触发时会执行".into()],
            });
        }
    }
    // 消费者名称回填，便于对照
    for row in rows.iter_mut() {
        for (name, (class, _)) in &consumer_names {
            if row.name.contains(name) && !class.is_empty() && !row.action.contains(class) {
                row.action = format!("{class} {}", row.action);
            }
        }
    }
    rows
}

/// 扫描计划任务与 WMI 持久化，返回按可疑度排序的结果。
#[tauri::command]
pub fn sec_scan_backdoors() -> Vec<TaskRow> {
    let mut rows = scan_task_files();
    rows.extend(scan_wmi_persistence());
    rows.sort_by(|a, b| {
        let ka = (!a.suspicious, a.built_in, a.name.clone());
        let kb = (!b.suspicious, b.built_in, b.name.clone());
        ka.cmp(&kb)
    });
    rows
}

// ====================== 浏览器扩展权限审计 ======================

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtRow {
    pub browser: String,
    pub profile: String,
    pub name: String,
    pub version: String,
    pub ext_id: String,
    pub path: String,
    pub manifest_version: u32,
    pub permissions: Vec<String>,
    pub host_permissions: Vec<String>,
    pub all_urls: bool,
    pub unpacked: bool,
    /// high / medium / low
    pub risk: String,
    pub reasons: Vec<String>,
}

const BROWSER_ROOTS: [(&str, &str); 5] = [
    ("Chrome", "Google\\Chrome\\User Data"),
    ("Edge", "Microsoft\\Edge\\User Data"),
    ("Brave", "BraveSoftware\\Brave-Browser\\User Data"),
    ("Vivaldi", "Vivaldi\\User Data"),
    ("Chromium", "Chromium\\User Data"),
];

fn risk_of(permissions: &[String], hosts: &[String]) -> (String, bool, Vec<String>) {
    let mut reasons: Vec<String> = Vec::new();
    let all_urls = hosts
        .iter()
        .any(|h| h.contains("<all_urls>") || h == "*://*/*")
        || permissions.iter().any(|p| p.contains("<all_urls>"));
    let has = |name: &str| permissions.iter().any(|p| p.eq_ignore_ascii_case(name));
    if has("debugger") {
        reasons.push("可调试其它页面与扩展（debugger）".into());
    }
    if has("nativeMessaging") {
        reasons.push("可与本机程序通信（nativeMessaging）".into());
    }
    if has("proxy") {
        reasons.push("可改写代理设置（proxy）".into());
    }
    if has("webRequestBlocking") {
        reasons.push("可拦截并改写网络请求（webRequestBlocking）".into());
    }
    if has("management") {
        reasons.push("可管理其它扩展（management）".into());
    }
    if has("privacy") {
        reasons.push("可修改隐私相关设置（privacy）".into());
    }
    if has("clipboardRead") {
        reasons.push("可读取剪贴板（clipboardRead）".into());
    }
    if has("cookies") {
        reasons.push("可读取或改写 Cookie（cookies）".into());
    }
    if has("history") {
        reasons.push("可读取浏览历史（history）".into());
    }
    if has("downloads") {
        reasons.push("可管理下载（downloads）".into());
    }
    if all_urls {
        reasons.push("可访问所有网站（<all_urls>）".into());
    }
    let high = has("debugger")
        || has("nativeMessaging")
        || has("proxy")
        || has("webRequestBlocking")
        || (all_urls && (has("cookies") || has("webRequest") || has("scripting")));
    let medium = !high
        && (all_urls || has("cookies") || has("history") || has("management") || has("privacy"));
    let risk = if high {
        "high"
    } else if medium {
        "medium"
    } else {
        "low"
    };
    (risk.to_string(), all_urls, reasons)
}

fn read_manifest(path: &Path) -> Option<serde_json::Value> {
    let text = std::fs::read_to_string(path).ok()?;
    // 有些扩展的 manifest 带 BOM，先去掉再解析
    let text = text.trim_start_matches('\u{feff}');
    serde_json::from_str(text).ok()
}

fn collect_profile(rows: &mut Vec<ExtRow>, browser: &str, profile: &Path) {
    let ext_dir = profile.join("Extensions");
    if !ext_dir.exists() {
        return;
    }
    let profile_name = profile
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let Ok(ids) = std::fs::read_dir(&ext_dir) else {
        return;
    };
    for id_entry in ids.flatten() {
        let id_path = id_entry.path();
        if !id_path.is_dir() {
            continue;
        }
        let ext_id = id_entry.file_name().to_string_lossy().to_string();
        let Ok(versions) = std::fs::read_dir(&id_path) else {
            continue;
        };
        for v in versions.flatten() {
            let vpath = v.path();
            if !vpath.is_dir() {
                continue;
            }
            let manifest = vpath.join("manifest.json");
            let Some(json) = read_manifest(&manifest) else {
                continue;
            };
            let name = match json.get("name").and_then(|v| v.as_str()) {
                Some(s) => s.to_string(),
                None => ext_id.clone(),
            };
            let version = json
                .get("version")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            let manifest_version = json
                .get("manifest_version")
                .and_then(|v| v.as_u64())
                .unwrap_or(2) as u32;
            let perms: Vec<String> = json
                .get("permissions")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            let mut hosts: Vec<String> = json
                .get("host_permissions")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            // manifest v2 把域名权限混在 permissions 里
            if manifest_version == 2 {
                for p in perms.iter() {
                    if p.contains("://") || p.contains("<all_urls>") {
                        hosts.push(p.clone());
                    }
                }
            }
            if let Some(cs) = json.get("content_scripts").and_then(|v| v.as_array()) {
                for item in cs {
                    if let Some(m) = item.get("matches").and_then(|v| v.as_array()) {
                        for one in m {
                            if let Some(s) = one.as_str() {
                                hosts.push(s.to_string());
                            }
                        }
                    }
                }
            }
            let (risk, all_urls, mut reasons) = risk_of(&perms, &hosts);
            let unpacked = ext_id.len() != 32;
            if unpacked {
                reasons.push("扩展 ID 不是商店格式，可能是开发模式加载的本地扩展".into());
            }
            let mut perms_sorted = perms.clone();
            perms_sorted.sort();
            let mut hosts_sorted = hosts.clone();
            hosts_sorted.sort();
            hosts_sorted.dedup();
            rows.push(ExtRow {
                browser: browser.to_string(),
                profile: profile_name.clone(),
                name,
                version,
                ext_id: ext_id.clone(),
                path: vpath.to_string_lossy().to_string(),
                manifest_version,
                permissions: perms_sorted,
                host_permissions: hosts_sorted,
                all_urls,
                unpacked,
                risk: if unpacked && risk == "low" {
                    "medium".to_string()
                } else {
                    risk
                },
                reasons,
            });
        }
    }
}

/// 枚举 Chromium 系浏览器的扩展与其权限。
#[tauri::command]
pub fn sec_scan_extensions() -> Vec<ExtRow> {
    let mut rows: Vec<ExtRow> = Vec::new();
    let Some(local) = dirs::data_local_dir() else {
        return rows;
    };
    for (browser, rel) in BROWSER_ROOTS {
        let user_data = local.join(rel);
        if !user_data.exists() {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&user_data) else {
            continue;
        };
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let is_profile = name == "Default" || name.starts_with("Profile ");
            if e.path().is_dir() && is_profile {
                collect_profile(&mut rows, browser, &e.path());
            }
        }
    }
    let rank = |r: &str| match r {
        "high" => 0,
        "medium" => 1,
        _ => 2,
    };
    rows.sort_by(|a, b| {
        let ka = (rank(&a.risk), a.browser.clone(), a.name.clone());
        let kb = (rank(&b.risk), b.browser.clone(), b.name.clone());
        ka.cmp(&kb)
    });
    rows
}
