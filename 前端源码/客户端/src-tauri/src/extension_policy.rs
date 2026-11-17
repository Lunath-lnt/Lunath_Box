//! 浏览器扩展授权（Edge / Chrome 系）
//!
//! 解决的问题：扩展不是从应用商店装的（解压加载或注册表外部安装），
//! Edge/Chrome 会把它标成"不是来自任何已知来源"并禁用，重启后还会再次禁用。
//!
//! 三件武器：
//! 1. `ExtensionInstallForcelist`（用户级策略）：浏览器启动时按更新地址
//!    静默安装并强制启用本扩展，同时接管后续自动更新 —— 这是唯一在新版
//!    Edge/Chrome 上稳定生效的非商店安装通道（拖入 crx、外部安装注册表
//!    在 Chrome 75+/127+ 已分别被限制或移除）。
//! 2. `ExtensionInstallAllowlist`（用户级策略）：把扩展 ID 加进白名单后，
//!    浏览器把它当作"管理员允许的扩展"，不再因来源不明禁用。
//! 3. `Extensions\<id>` 外部安装注册表：把 crx 注册成"来自其他源"的扩展，
//!    浏览器启动时自动装载（老通道，仅 Edge/Chrome 保留作兜底）。
//!
//! 扩展 ID 是稳定值：manifest.json 里写死了公钥（key 字段），无论在
//! 哪台机器、哪个路径加载，ID 都不变 —— 白名单才有效。
//!
//! 全部只写 HKCU（当前用户策略），不动 HKLM，不碰系统级配置。

use serde::Serialize;

/// 扩展稳定 ID（来自 manifest.json 的 key 公钥，sha256 → a-p 映射）
pub const EXTENSION_ID: &str = "edmkffcbijnhfjanpnnpifdgfkfgbini";

/// 强制安装策略的更新地址（自托管 GUpdate protocol 2.0 清单）
/// 必须是 https；扩展包 codebase 就在这里面声明
pub const FORCELIST_UPDATE_URL: &str = "https://lunath.top:8445/extension.xml";

/// 各浏览器的策略根键（HKCU 下）
#[cfg(windows)]
const POLICY_ROOTS: [(&str, &str); 4] = [
    ("Edge", r"Software\Policies\Microsoft\Edge"),
    ("Chrome", r"Software\Policies\Google\Chrome"),
    ("Brave", r"Software\Policies\BraveSoftware\Brave"),
    ("Vivaldi", r"Software\Policies\Vivaldi"),
];

/// 外部安装注册表根键（HKCU 下）；Brave/Vivaldi 的外部安装键名不同源，
/// 只对 Edge/Chrome 做注册表安装（其余走"加载解压缩的扩展"指引）。
#[cfg(windows)]
const EXTERNAL_INSTALL_ROOTS: [(&str, &str); 2] = [
    ("Edge", r"Software\Microsoft\Edge\Extensions"),
    ("Chrome", r"Software\Google\Chrome\Extensions"),
];

#[derive(Debug, Clone, Serialize)]
pub struct BrowserPolicyState {
    pub browser: String,
    /// 白名单里已经有扩展 ID
    pub allowlisted: bool,
    /// 强制安装条目（静默安装 + 自动更新通道）已就位
    pub forcelisted: bool,
    /// 注册表外部安装条目存在（path 指向 crx）
    pub registered: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct BrowserInstallState {
    pub browser: String,
    pub profile: String,
    /// 浏览器扩展配置里找到扩展
    pub installed: bool,
    /// 没有被禁用标记
    pub enabled: bool,
    pub version: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExtensionPolicyStatus {
    pub extension_id: String,
    pub policies: Vec<BrowserPolicyState>,
    pub browsers: Vec<BrowserInstallState>,
}

// ---------------------------------------------------------------------------
// 注册表读写
// ---------------------------------------------------------------------------

/// 读一个 HKCU 字符串值（不存在返回 None）
#[cfg(windows)]
fn reg_get_string(path: &str, value: &str) -> Option<String> {
    let hkcu = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    let key = hkcu.open_subkey(path).ok()?;
    key.get_value::<String, _>(value).ok()
}

/// 确保白名单里包含扩展 ID（保留既有条目，缺了才加）
#[cfg(windows)]
fn allowlist_ensure_one(policy_root: &str) -> Result<bool, String> {
    use winreg::enums::{KEY_QUERY_VALUE, KEY_SET_VALUE};
    let hkcu = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    let full_path = format!("{}\\ExtensionInstallAllowlist", policy_root);
    let key = hkcu
        .create_subkey_with_flags(&full_path, KEY_SET_VALUE | KEY_QUERY_VALUE)
        .map_err(|e| format!("创建 {} 失败: {}", full_path, e))?
        .0;

    // 先看有没有，有就跳过（幂等，重启每次调用也不产生写动作）
    for idx in 1..=64u32 {
        let name = idx.to_string();
        if let Ok(val) = key.get_value::<String, _>(&name) {
            if val.eq_ignore_ascii_case(EXTENSION_ID) {
                return Ok(false);
            }
        }
    }
    // 找个空位写进去（从 1 开始）
    for idx in 1..=64u32 {
        let name = idx.to_string();
        if key.get_value::<String, _>(&name).is_err() {
            key.set_value(&name, &EXTENSION_ID)
                .map_err(|e| format!("写入 {} 失败: {}", full_path, e))?;
            log::info!("[ext-policy] {} 已加入白名单 ({})", EXTENSION_ID, full_path);
            return Ok(true);
        }
    }
    Err(format!("白名单 {} 槽位已满（1-64）", full_path))
}

/// 白名单里是否已包含扩展 ID
#[cfg(windows)]
fn allowlist_has_one(policy_root: &str) -> bool {
    let full_path = format!("{}\\ExtensionInstallAllowlist", policy_root);
    for idx in 1..=64u32 {
        if let Some(val) = reg_get_string(&full_path, &idx.to_string()) {
            if val.eq_ignore_ascii_case(EXTENSION_ID) {
                return true;
            }
        }
    }
    false
}

/// Forcelist 条目标准格式："<扩展ID>;<更新URL>"
pub fn forcelist_entry() -> String {
    format!("{};{}", EXTENSION_ID, FORCELIST_UPDATE_URL)
}

/// 槽位值是否是本扩展的强制安装条目（只认 ID 前缀，URL 可能是旧的需修复）
pub fn forcelist_matches(value: &str) -> bool {
    let prefix = format!("{};", EXTENSION_ID);
    value
        .get(..prefix.len())
        .map(|head| head.eq_ignore_ascii_case(&prefix))
        .unwrap_or(false)
}

/// 确保强制安装条目在位（保留其他扩展条目；本扩展 URL 旧了就地修复）
#[cfg(windows)]
fn forcelist_ensure_one(policy_root: &str) -> Result<bool, String> {
    use winreg::enums::{KEY_QUERY_VALUE, KEY_SET_VALUE};
    let hkcu = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    let full_path = format!("{}\\ExtensionInstallForcelist", policy_root);
    let key = hkcu
        .create_subkey_with_flags(&full_path, KEY_SET_VALUE | KEY_QUERY_VALUE)
        .map_err(|e| format!("创建 {} 失败: {}", full_path, e))?
        .0;
    let want = forcelist_entry();
    for idx in 1..=64u32 {
        let name = idx.to_string();
        if let Ok(val) = key.get_value::<String, _>(&name) {
            if !forcelist_matches(&val) {
                continue;
            }
            if val == want {
                return Ok(false);
            }
            key.set_value(&name, &want)
                .map_err(|e| format!("更新 {} 失败: {}", full_path, e))?;
            log::info!(
                "[ext-policy] {} 强制安装条目已修复更新通道 ({})",
                EXTENSION_ID,
                full_path
            );
            return Ok(true);
        }
    }
    for idx in 1..=64u32 {
        let name = idx.to_string();
        if key.get_value::<String, _>(&name).is_err() {
            key.set_value(&name, &want)
                .map_err(|e| format!("写入 {} 失败: {}", full_path, e))?;
            log::info!("[ext-policy] {} 已加入强制安装 ({})", EXTENSION_ID, full_path);
            return Ok(true);
        }
    }
    Err(format!("强制安装 {} 槽位已满（1-64）", full_path))
}

/// 强制安装条目是否已就位
#[cfg(windows)]
fn forcelist_has_one(policy_root: &str) -> bool {
    let full_path = format!("{}\\ExtensionInstallForcelist", policy_root);
    for idx in 1..=64u32 {
        if let Some(val) = reg_get_string(&full_path, &idx.to_string()) {
            if forcelist_matches(&val) {
                return true;
            }
        }
    }
    false
}

/// 外部安装注册表是否存在（Software\\Microsoft\\Edge\\Extensions\\<id>）
#[cfg(windows)]
fn external_registered(root: &str) -> bool {
    let full_path = format!("{}\\{}", root, EXTENSION_ID);
    if let Some(p) = reg_get_string(&full_path, "path") {
        // 注册表还指着已经删掉的 crx 时视为未注册，status 不再谎报已装
        return std::path::Path::new(&p).is_file();
    }
    reg_get_string(&full_path, "version").is_some()
}

/// 把 crx 注册进浏览器的外部安装注册表。
/// crx 必须用扩展签名密钥打包，浏览器装载后 ID 与注册表键名一致才有效。
#[cfg(windows)]
fn external_register_one(root: &str, crx_path: &str, version: &str) -> Result<(), String> {
    use winreg::enums::KEY_SET_VALUE;
    let hkcu = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    let full_path = format!("{}\\{}", root, EXTENSION_ID);
    let (key, _) = hkcu
        .create_subkey_with_flags(&full_path, KEY_SET_VALUE)
        .map_err(|e| format!("创建 {} 失败: {}", full_path, e))?;
    key.set_value("path", &crx_path)
        .map_err(|e| format!("写入 path 失败: {}", e))?;
    key.set_value("version", &version)
        .map_err(|e| format!("写入 version 失败: {}", e))?;
    log::info!("[ext-policy] {} 已注册外部安装 -> {}", EXTENSION_ID, full_path);
    Ok(())
}

// ---------------------------------------------------------------------------
// 浏览器侧安装状态（读 Preferences / Secure Preferences，尽力而为）
// ---------------------------------------------------------------------------

/// 在浏览器 User Data 下扫描扩展配置，返回本扩展在各 Profile 的启用状态
#[cfg(windows)]
fn scan_browser_profiles(browser: &str, user_data: std::path::PathBuf) -> Vec<BrowserInstallState> {
    let mut out = Vec::new();
    let mut profiles: Vec<(String, std::path::PathBuf)> = Vec::new();
    let default = user_data.join("Default");
    if default.is_dir() {
        profiles.push(("Default".to_string(), default));
    }
    if let Ok(entries) = std::fs::read_dir(&user_data) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with("Profile ") {
                profiles.push((name, entry.path()));
            }
        }
    }

    for (profile, dir) in profiles {
        // 扩展配置可能在 Secure Preferences（主流）或 Preferences（旧版）
        let mut found: Option<serde_json::Value> = None;
        for file in ["Secure Preferences", "Preferences"] {
            let Ok(text) = std::fs::read_to_string(dir.join(file)) else {
                continue;
            };
            let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
                continue;
            };
            if let Some(v) = value
                .pointer(&format!("/extensions/settings/{}", EXTENSION_ID))
                .cloned()
            {
                found = Some(v);
                break;
            }
        }
        let Some(v) = found else { continue };

        // state: 1 = 启用；disable_reasons 非空 = 被浏览器禁用
        let state = v.get("state").and_then(|s| s.as_i64()).unwrap_or(0);
        let disable_reasons = v
            .get("disable_reasons")
            .and_then(|r| r.as_array())
            .map(|a| !a.is_empty())
            .unwrap_or(false);
        let version = v
            .pointer("/manifest/version")
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_string();
        out.push(BrowserInstallState {
            browser: browser.to_string(),
            profile,
            installed: true,
            enabled: state == 1 && !disable_reasons,
            version,
        });
    }
    out
}

#[cfg(windows)]
fn browser_user_data_dirs() -> Vec<(&'static str, std::path::PathBuf)> {
    let Some(local) = dirs::data_local_dir() else {
        return Vec::new();
    };
    let candidates = [
        ("Edge", "Microsoft\\Edge\\User Data"),
        ("Chrome", "Google\\Chrome\\User Data"),
        ("Brave", "BraveSoftware\\Brave-Browser\\User Data"),
        ("Vivaldi", "Vivaldi\\User Data"),
    ];
    candidates
        .into_iter()
        .map(|(b, p)| (b, local.join(p)))
        .filter(|(_, p)| p.is_dir())
        .collect()
}

/// 组合状态：白名单 + 注册表安装 + 浏览器实际装载情况
pub fn policy_status() -> ExtensionPolicyStatus {
    #[cfg(windows)]
    {
        let policies = POLICY_ROOTS
            .iter()
            .map(|(name, root)| BrowserPolicyState {
                browser: name.to_string(),
                allowlisted: allowlist_has_one(root),
                forcelisted: forcelist_has_one(root),
                registered: EXTERNAL_INSTALL_ROOTS
                    .iter()
                    .find(|(n, _)| n == name)
                    .map(|(_, r)| external_registered(r))
                    .unwrap_or(false),
            })
            .collect();

        let mut browsers = Vec::new();
        for (name, dir) in browser_user_data_dirs() {
            browsers.extend(scan_browser_profiles(name, dir));
        }

        ExtensionPolicyStatus {
            extension_id: EXTENSION_ID.to_string(),
            policies,
            browsers,
        }
    }
    #[cfg(not(windows))]
    {
        ExtensionPolicyStatus {
            extension_id: EXTENSION_ID.to_string(),
            policies: Vec::new(),
            browsers: Vec::new(),
        }
    }
}

/// 一键修复：把扩展 ID 写进全部支持浏览器的强制安装策略与安装白名单。
/// 强制安装（Forcelist）负责静默安装 + 强制启用 + 自动更新；白名单兜底防禁用。
/// 返回本次实际新写入的浏览器列表（已经存在的跳过）。
pub fn policy_fix() -> Result<Vec<String>, String> {
    #[cfg(windows)]
    {
        let mut changed = Vec::new();
        let mut errors = Vec::new();
        for (name, root) in POLICY_ROOTS.iter() {
            // 只处理装了的浏览器：给没装的浏览器写策略属于无谓改动
            let installed = browser_user_data_dirs()
                .iter()
                .any(|(b, _)| b == name)
                || (name == &"Edge" || name == &"Chrome");
            if !installed {
                continue;
            }
            let mut touched = false;
            match allowlist_ensure_one(root) {
                Ok(true) => touched = true,
                Ok(false) => {}
                Err(e) => errors.push(format!("{}: {}", name, e)),
            }
            match forcelist_ensure_one(root) {
                Ok(true) => touched = true,
                Ok(false) => {}
                Err(e) => errors.push(format!("{}: {}", name, e)),
            }
            if touched {
                changed.push(name.to_string());
            }
        }
        if errors.is_empty() {
            Ok(changed)
        } else {
            // 聚合报错但已写入的保留：不给用户"全失败"的错觉
            Err(errors.join("；"))
        }
    }
    #[cfg(not(windows))]
    {
        Err("当前平台不支持浏览器扩展授权".to_string())
    }
}

/// 把扩展 crx 注册到 Edge/Chrome 的外部安装注册表（启动时自动装载）。
/// crx_path 必须存在；version 用于展示一致性校验。
pub fn register_install(crx_path: &str, version: &str) -> Result<Vec<String>, String> {
    #[cfg(windows)]
    {
        let path = std::path::Path::new(crx_path);
        if !path.is_file() {
            return Err(format!("扩展包不存在：{}", crx_path));
        }
        let mut done = Vec::new();
        for (name, root) in EXTERNAL_INSTALL_ROOTS.iter() {
            external_register_one(root, crx_path, version)?;
            done.push(name.to_string());
        }
        // 全部浏览器补策略：Forcelist（静默安装+强制启用+自动更新，新版浏览器
        // 唯一稳定通道）+ Allowlist（防"来源不明"禁用）。写策略失败不算安装
        // 失败（外部注册表已生效），只记日志，真实结果由回读决定。
        for (name, policy_root) in POLICY_ROOTS.iter() {
            if let Err(e) = forcelist_ensure_one(policy_root) {
                log::warn!("[ext-policy] {} 强制安装策略写入失败: {}", name, e);
            }
            if let Err(e) = allowlist_ensure_one(policy_root) {
                log::warn!("[ext-policy] {} 白名单写入失败: {}", name, e);
            }
            if !done.iter().any(|n| n == name) {
                done.push(name.to_string());
            }
        }
        Ok(done)
    }
    #[cfg(not(windows))]
    {
        let _ = (crx_path, version);
        Err("当前平台不支持浏览器扩展安装".to_string())
    }
}

/// 启动时静默兜底：白名单缺了就补（写失败只记日志，不打扰用户）。
/// 只在检测到浏览器里真的装着本扩展时才补写，没装就不动注册表。
pub fn ensure_allowlist_quiet() {
    #[cfg(windows)]
    {
        let installed_somewhere = policy_status().browsers.iter().any(|b| b.installed);
        if !installed_somewhere {
            log::debug!("[ext-policy] 启动兜底：未检测到扩展装载，跳过白名单补写");
            return;
        }
        if let Err(e) = policy_fix() {
            log::warn!("[ext-policy] 启动兜底写入白名单失败: {}", e);
        }
    }
    #[cfg(not(windows))]
    {
        log::debug!("[ext-policy] non-windows: skip");
    }
}

// ---------------------------------------------------------------------------
// Tauri 命令
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn extension_policy_status() -> ExtensionPolicyStatus {
    policy_status()
}

#[tauri::command]
pub fn extension_policy_fix() -> Result<Vec<String>, String> {
    policy_fix()
}

#[tauri::command]
pub fn extension_register_install(crx_path: String, version: String) -> Result<Vec<String>, String> {
    register_install(&crx_path, &version)
}

// ---------------------------------------------------------------------------
// 测试（纯逻辑部分，不碰注册表）
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extension_id_is_stable_a_p_encoding() {
        assert_eq!(EXTENSION_ID.len(), 32);
        assert!(EXTENSION_ID.chars().all(|c| ('a'..='p').contains(&c)));
    }

    #[test]
    fn forcelist_entry_matches_policy_spec() {
        let entry = forcelist_entry();
        assert!(entry.starts_with(&format!("{};", EXTENSION_ID)));
        assert!(entry.ends_with("extension.xml"));
        assert_eq!(entry.matches(';').count(), 1, "条目只允许一个分号");
    }

    #[test]
    fn forcelist_matches_recognizes_own_entry_and_repairs_stale_url() {
        assert!(forcelist_matches(&forcelist_entry()));
        // ID 对但更新地址是旧的：判为本扩展条目，交由 ensure 原位修复
        assert!(forcelist_matches(&format!("{};https://旧地址/x.xml", EXTENSION_ID)));
    }

    #[test]
    fn forcelist_matches_rejects_foreign_or_malformed_values() {
        assert!(!forcelist_matches("otherextensionid0123456789abcd;https://x/y.xml"));
        assert!(!forcelist_matches(EXTENSION_ID), "没有 ; 的裸 ID 不是 Forcelist 条目");
        assert!(!forcelist_matches(""));
        assert!(!forcelist_matches(&format!("xx{}", forcelist_entry())));
    }

    #[test]
    fn forcelist_matches_is_case_insensitive_on_id() {
        let upper = format!("{};https://lunath.top:8445/extension.xml", EXTENSION_ID.to_ascii_uppercase());
        assert!(forcelist_matches(&upper));
    }
}
