//! 一键游戏加速（Game Boost）
//!
//! 把「进游戏前要手动点的一堆开关」合成一次编排：压制后台（游戏模式）、
//! 提升游戏进程优先级、网络低延迟参数、游戏 DNS、高性能电源计划、清 DNS 缓存，
//! 并把「真正生效过的步骤」记进 state.json，供一键还原逐项回滚。
//!
//! 定位：只做编排，不重复造轮子。所有底层动作都调用既有模块：
//! - crate::game_mode：后台压制 / 释放（只调它的既有能力，绝不结束进程）
//! - crate::game_process_optimize::optimize_game_priority：按已配置游戏提升进程优先级
//! - crate::network_optimize：批量网络调优、DNS 切换与还原、清 DNS 缓存
//! - crate::optimization：电源计划（powercfg /getactivescheme、/setactive 的既有封装）
//!
//! 边界（硬约束）：
//! - 绝不结束任何进程；绝不停止或禁用任何服务；绝不改防火墙。
//! - 每一步独立执行、独立记录：某一步失败只写 detail，继续跑后面的步骤；
//!   boost_apply 本身不因单步失败返回 Err（只有读写配置/状态失败才 Err）。
//! - 还原严格逐项对应：没生效过的步骤（applied 标记为 false）一律不动，
//!   避免把用户原本就没改过的系统状态改坏。
//! - 写状态前先探明并落盘原值（prevPowerPlanGuid 等），任何写操作失败都不 panic、不 unwrap 用户数据。
//!
//! 落盘位置：%LOCALAPPDATA%\LunathBox\boost\config.json（配置，用户可改）
//! 与同目录 state.json（运行状态 + 还原所需原值）。

use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::game_mode;
use crate::game_process_optimize;
use crate::network_optimize;
use crate::optimization::{self, CREATE_NO_WINDOW};

/// 未配置 DNS 时使用的推荐公共 DNS（阿里 / DNSPod，国内可达、公开可用）
const DEFAULT_DNS_PRIMARY: &str = "223.5.5.5";
const DEFAULT_DNS_SECONDARY: &str = "119.29.29.29";

/// 高性能电源计划的候选名称（按顺序匹配系统中已存在的计划）
const PERFORMANCE_PLAN_NAMES: &[&str] = &["高性能", "High performance", "High Performance"];
/// Windows 内置「高性能」计划的公开 GUID（被隐藏时用它把计划拉回系统）
const PERFORMANCE_PLAN_GUID: &str = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c";

// ─── 数据结构 ───

/// 一键加速配置
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BoostConfig {
    /// 压制后台（交给游戏模式的既有能力，不结束进程）
    pub suppress_background: bool,
    /// 提升游戏进程优先级
    pub prioritize_game: bool,
    /// 网络低延迟调优（批量网络优化）
    pub network_tweaks: bool,
    /// 游戏 DNS（关闭则跳过，不改 DNS）
    pub dns_boost: bool,
    /// DNS 主用；留空表示自动使用推荐值
    pub dns_primary: String,
    /// DNS 备用；留空表示自动使用推荐值
    pub dns_secondary: String,
    /// 切换到高性能电源计划（还原时切回原计划）
    pub power_plan: bool,
    /// 清空 DNS 解析缓存
    pub clear_dns_cache: bool,
}

impl Default for BoostConfig {
    fn default() -> Self {
        Self {
            suppress_background: true,
            prioritize_game: true,
            network_tweaks: true,
            dns_boost: false,
            dns_primary: String::new(),
            dns_secondary: String::new(),
            power_plan: true,
            clear_dns_cache: true,
        }
    }
}

/// 单个加速步骤的执行结果（key 供前端定位，label / detail 为中文展示）
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoostStep {
    pub key: String,
    pub label: String,
    pub ok: bool,
    pub detail: String,
}

impl BoostStep {
    fn done(key: &str, label: &str, ok: bool, detail: impl Into<String>) -> Self {
        Self {
            key: key.to_string(),
            label: label.to_string(),
            ok,
            detail: detail.into(),
        }
    }
}

/// 加速状态
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
#[derive(Default)]
pub struct BoostStatus {
    pub active: bool,
    pub applied_at: Option<i64>,
    pub steps: Vec<BoostStep>,
    pub game_exe: Option<String>,
}

/// state.json：状态 + 还原所需的原值。
/// applied 标记与 prevPowerPlanGuid 是还原的唯一依据：
/// 只有真正生效过的步骤才会在还原时被处理。
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
#[derive(Default)]
struct BoostState {
    status: BoostStatus,
    /// 加速前的电源计划 GUID；None = 没动过电源计划，还原时跳过
    prev_power_plan_guid: Option<String>,
    /// 网络批量调优是否真正生效
    network_applied: bool,
    /// DNS 是否真正生效
    dns_applied: bool,
    /// 加速前游戏模式是否已在生效（已生效则加速时不动它，还原时也不动）
    game_mode_was_on: bool,
    /// CPU 调度规则是否真正下发过
    scheduler_applied: bool,
}

// ─── 落盘 ───

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn boost_dir() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("LunathBox")
        .join("boost")
}

fn config_path() -> PathBuf {
    boost_dir().join("config.json")
}

fn state_path() -> PathBuf {
    boost_dir().join("state.json")
}

/// 原子写：先写临时文件再改名，避免写一半留下坏 JSON
fn write_atomic(path: &PathBuf, text: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建加速配置目录失败: {}", e))?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写入加速配置失败: {}", e))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("保存加速配置失败: {}", e))
}

fn load_config() -> BoostConfig {
    match std::fs::read_to_string(config_path()) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(_) => BoostConfig::default(),
    }
}

fn save_config(cfg: &BoostConfig) -> Result<(), String> {
    let text =
        serde_json::to_string_pretty(cfg).map_err(|e| format!("序列化加速配置失败: {}", e))?;
    write_atomic(&config_path(), &text)
}

fn load_state() -> BoostState {
    match std::fs::read_to_string(state_path()) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(_) => BoostState::default(),
    }
}

fn save_state(state: &BoostState) -> Result<(), String> {
    let text =
        serde_json::to_string_pretty(state).map_err(|e| format!("序列化加速状态失败: {}", e))?;
    write_atomic(&state_path(), &text)
}

// ─── 小工具 ───

/// 规范化配置：DNS 地址去掉非法字符，避免把脏参数喂给网络命令
fn normalize_config(mut cfg: BoostConfig) -> BoostConfig {
    cfg.dns_primary = sanitize_dns(&cfg.dns_primary);
    cfg.dns_secondary = sanitize_dns(&cfg.dns_secondary);
    if !cfg.dns_primary.is_empty() && cfg.dns_secondary.is_empty() {
        cfg.dns_secondary = DEFAULT_DNS_SECONDARY.to_string();
    }
    cfg
}

/// 只保留数字与 . / :（IPv4 / IPv6 字符集），其余一律剔除
fn sanitize_dns(raw: &str) -> String {
    raw.trim()
        .chars()
        .filter(|c| c.is_ascii_digit() || *c == '.' || *c == ':')
        .collect::<String>()
        .trim_matches('.')
        .to_string()
}

/// 取可执行文件名（不含路径、不含 .exe，便于与游戏配置的进程名比较）
fn exe_stem(exe: &str) -> String {
    let file = exe
        .trim()
        .trim_matches('"')
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or("")
        .trim();
    file.strip_suffix(".exe")
        .or_else(|| file.strip_suffix(".EXE"))
        .unwrap_or(file)
        .trim()
        .to_string()
}

/// 读取当前电源计划 GUID（失败返回 None，调用方据此优雅降级）
fn current_power_plan_guid() -> Option<String> {
    let out = Command::new("powercfg")
        .args(["/getactivescheme"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    parse_power_plan_guid(&String::from_utf8_lossy(&out.stdout))
}

/// 从 powercfg /getactivescheme 输出里取第一个 {GUID}
fn parse_power_plan_guid(text: &str) -> Option<String> {
    let start = text.find('{')?;
    let rest = &text[start..];
    let end = rest.find('}')?;
    Some(rest[..=end].to_string())
}

/// 解析高性能电源计划 GUID：先在系统已有计划里按名称找（只读 powercfg /list，不写系统状态）。
/// 找不到时返回 None，由调用方决定是否用内置 GUID 兜底。
fn resolve_performance_plan_guid() -> Option<String> {
    list_power_plans()
        .into_iter()
        .find(|(_, name)| PERFORMANCE_PLAN_NAMES.iter().any(|w| name.trim() == *w))
        .map(|(guid, _)| guid)
}

/// 只读列出系统电源计划（powercfg /list），返回 (GUID, 名称)
fn list_power_plans() -> Vec<(String, String)> {
    let mut plans = Vec::new();
    let out = match Command::new("powercfg")
        .args(["/list"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        Ok(o) => o,
        Err(_) => return plans,
    };
    let text = String::from_utf8_lossy(&out.stdout);
    for line in text.lines() {
        let Some(guid) = extract_guid(line) else {
            continue;
        };
        let Some(pos) = line.find('}') else { continue };
        let name = line[pos + 1..]
            .trim()
            .trim_start_matches('(')
            .trim_end_matches(')')
            .trim()
            .to_string();
        if !name.is_empty() {
            plans.push((guid, name));
        }
    }
    plans
}

/// 从一行文本里取出第一个形如 {GUID} 的电源计划标识
fn extract_guid(line: &str) -> Option<String> {
    let start = line.find('{')?;
    let rest = &line[start..];
    let end = rest.find('}')?;
    let candidate = &rest[..=end];
    let inner = &candidate[1..candidate.len() - 1];
    let valid = inner.len() == 36 && inner.chars().all(|c| c.is_ascii_hexdigit() || c == '-');
    if valid {
        Some(candidate.to_string())
    } else {
        None
    }
}

// ─── 加速步骤 ───

/// 步骤 1：压制后台。只调 game_mode 的既有能力（把后台进程降到省电 / 隔离级，保留可用），
/// 绝不结束进程。档位为「默认」时无法直接开启，如实记录失败原因，不改用户档位设置。
async fn step_suppress_background(app: &tauri::AppHandle, prev_on: bool) -> BoostStep {
    const KEY: &str = "suppressBackground";
    const LABEL: &str = "压制后台进程";
    if prev_on {
        return BoostStep::done(
            KEY,
            LABEL,
            true,
            "游戏模式此前已在生效，本步未改动，保持原状（还原时同样不动）",
        );
    }
    match game_mode::game_mode_get_status(app.clone()).await {
        Ok(status) if status.active => BoostStep::done(
            KEY,
            LABEL,
            true,
            "游戏模式此前已生效，本步未改动（还原时同样不动）",
        ),
        Ok(status) => {
            if status.preset == "default" {
                return BoostStep::done(
                    KEY,
                    LABEL,
                    false,
                    "游戏模式档位为「默认」，无法开启压制；请先在游戏模式里选择「常规」或「竞技」档，再执行一键加速",
                );
            }
            match game_mode::game_mode_set_manual(app.clone(), true).await {
                Ok(()) => BoostStep::done(
                    KEY,
                    LABEL,
                    true,
                    "已开启游戏模式压制（后台进程降级，未结束任何进程）",
                ),
                Err(e) => BoostStep::done(
                    KEY,
                    LABEL,
                    false,
                    format!(
                        "开启游戏模式压制失败，已跳过本步；可稍后在游戏模式面板重试（原因: {}）",
                        e
                    ),
                ),
            }
        }
        Err(e) => BoostStep::done(
            KEY,
            LABEL,
            false,
            format!("读取游戏模式状态失败，已跳过本步（原因: {}）", e),
        ),
    }
}

/// 步骤 2：提升游戏进程优先级。
/// 复用 game_process_optimize::optimize_game_priority（它按「已配置游戏 ID」工作），
/// 所以先拿游戏 exe 名去匹配用户已配置的游戏；没传 exe 或没匹配上就跳过并写中文说明。
async fn step_prioritize_game(app: &tauri::AppHandle, game_exe: Option<&str>) -> BoostStep {
    const KEY: &str = "prioritizeGame";
    const LABEL: &str = "提升游戏进程优先级";

    let Some(exe) = game_exe.map(str::trim).filter(|s| !s.is_empty()) else {
        return BoostStep::done(
            KEY,
            LABEL,
            false,
            "未指定游戏程序，本步未执行；请先在「游戏进程优化」中添加该游戏，或运行游戏后再执行加速",
        );
    };
    let stem = exe_stem(exe);
    if stem.is_empty() {
        return BoostStep::done(KEY, LABEL, false, "游戏程序路径无法解析出进程名，本步跳过");
    }

    let configs = match game_process_optimize::get_game_optimize_configs(app.clone()).await {
        Ok(list) => list,
        Err(e) => {
            return BoostStep::done(
                KEY,
                LABEL,
                false,
                format!("读取游戏进程优化配置失败，本步跳过（原因: {}）", e),
            );
        }
    };

    let matched = configs.iter().find(|c| {
        c.process_names
            .iter()
            .any(|n| n.trim().eq_ignore_ascii_case(&stem))
    });

    let Some(game) = matched else {
        return BoostStep::done(
            KEY,
            LABEL,
            false,
            format!(
                "游戏进程「{}」尚未在「游戏进程优化」里配置，本步跳过；可先添加该游戏后重试",
                stem
            ),
        );
    };

    match game_process_optimize::optimize_game_priority(app.clone(), game.id.clone()).await {
        Ok(res) => BoostStep::done(KEY, LABEL, res.success, res.message),
        Err(e) => BoostStep::done(
            KEY,
            LABEL,
            false,
            format!(
                "提升「{}」进程优先级失败，本步跳过（原因: {}）",
                game.name, e
            ),
        ),
    }
}

/// 步骤 3：网络低延迟调优（TCP 拥塞控制 / Chimney / Nagle / 网卡省电）。
/// 批量接口内部逐项执行并汇总错误；只要没整体生效就按「未生效」记录，还原时不会去动网络。
async fn step_network_tweaks() -> BoostStep {
    const KEY: &str = "networkTweaks";
    const LABEL: &str = "网络低延迟调优";
    match network_optimize::batch_network_enable().await {
        Ok(res) => BoostStep::done(KEY, LABEL, res.success, res.message),
        Err(e) => BoostStep::done(
            KEY,
            LABEL,
            false,
            format!("网络调优未完全生效，还原时不会改动网络设置（原因: {}）", e),
        ),
    }
}

/// 步骤 4：切换游戏 DNS。配置留空表示自动使用推荐值。
async fn step_dns_boost(cfg: &BoostConfig) -> BoostStep {
    const KEY: &str = "dnsBoost";
    const LABEL: &str = "游戏 DNS";
    let (primary, secondary) = resolve_dns(cfg);
    if primary.is_empty() {
        return BoostStep::done(KEY, LABEL, false, "DNS 地址为空，本步跳过");
    }
    match network_optimize::set_dns_servers(primary.clone(), secondary.clone()).await {
        Ok(res) => BoostStep::done(KEY, LABEL, res.success, res.message),
        Err(e) => BoostStep::done(
            KEY,
            LABEL,
            false,
            format!("DNS 切换失败，本步跳过（原因: {}）", e),
        ),
    }
}

/// 步骤 5：高性能电源计划。先记录原 GUID 再切换；
/// 解析不到当前计划或目标计划时优雅降级：不改电源计划，并把该步标为失败。
async fn step_power_plan() -> (BoostStep, Option<String>) {
    const KEY: &str = "powerPlan";
    const LABEL: &str = "高性能电源计划";

    let Some(prev) = current_power_plan_guid() else {
        return (
            BoostStep::done(
                KEY,
                LABEL,
                false,
                "无法读取当前电源计划，已跳过本步（不会在拿不到原值的情况下改电源计划）",
            ),
            None,
        );
    };

    // 先按名称找；找不到（计划被隐藏）再用内置高性能计划 GUID，切换后校验是否真的生效
    let by_name = resolve_performance_plan_guid();
    let fallback = by_name.is_none();

    if let Some(target) = by_name.as_ref() {
        if target.eq_ignore_ascii_case(&prev) {
            return (
                BoostStep::done(KEY, LABEL, true, "当前已是高性能电源计划，无需切换"),
                None,
            );
        }
    }

    let target = by_name.unwrap_or_else(|| PERFORMANCE_PLAN_GUID.to_string());
    match optimization::activate_power_plan(target).await {
        Ok(r) if r.success => {
            // 兜底路径必须校验：确认当前计划确实变了，才认为本步生效
            if fallback {
                match current_power_plan_guid() {
                    Some(now) if now.eq_ignore_ascii_case(&prev) => (
                        BoostStep::done(
                            KEY,
                            LABEL,
                            false,
                            "系统未提供「高性能」电源计划，尝试按内置计划切换未生效，本步跳过",
                        ),
                        None,
                    ),
                    _ => (BoostStep::done(KEY, LABEL, true, r.message), Some(prev)),
                }
            } else {
                (BoostStep::done(KEY, LABEL, true, r.message), Some(prev))
            }
        }
        Ok(r) => (
            BoostStep::done(
                KEY,
                LABEL,
                false,
                format!("切换电源计划未成功: {}", r.message),
            ),
            None,
        ),
        Err(e) => (
            BoostStep::done(
                KEY,
                LABEL,
                false,
                format!("切换电源计划失败，已跳过本步（原因: {}）", e),
            ),
            None,
        ),
    }
}

/// 步骤 6：清空 DNS 解析缓存（一次性动作）
async fn step_clear_dns_cache() -> BoostStep {
    const KEY: &str = "clearDnsCache";
    const LABEL: &str = "清理 DNS 缓存";
    match network_optimize::clear_dns_cache().await {
        Ok(res) => BoostStep::done(KEY, LABEL, res.success, res.message),
        Err(e) => BoostStep::done(
            KEY,
            LABEL,
            false,
            format!("清理 DNS 缓存失败，本步跳过（原因: {}）", e),
        ),
    }
}

/// 配置留空时回落到推荐 DNS
fn resolve_dns(cfg: &BoostConfig) -> (String, String) {
    let primary = if cfg.dns_primary.trim().is_empty() {
        DEFAULT_DNS_PRIMARY.to_string()
    } else {
        cfg.dns_primary.trim().to_string()
    };
    let secondary = if cfg.dns_secondary.trim().is_empty() {
        DEFAULT_DNS_SECONDARY.to_string()
    } else {
        cfg.dns_secondary.trim().to_string()
    };
    (primary, secondary)
}

// ─── 还原 ───

/// 判断 apply 时某个步骤是否真正生效过（还原的唯一依据）
fn step_applied(state: &BoostState, key: &str) -> bool {
    state.status.steps.iter().any(|s| s.key == key && s.ok)
}

/// 还原：只回滚 apply 时真正生效过的项（依据 state.json 里的生效标记与原值），
/// 没生效过的一律不动。返回的 active=true 表示仍有项没还原成功。
async fn restore_from_state(state: &BoostState) -> BoostStatus {
    let mut steps: Vec<BoostStep> = Vec::new();
    let mut still_active = false;

    // 1. 后台压制：加速前它本来就没开、且本次真的开启过，才关掉
    if !state.game_mode_was_on && step_applied(state, "suppressBackground") {
        steps.push(BoostStep::done(
            "suppressBackground",
            "还原后台压制",
            true,
            "待确认（结果由 boost_restore 用真实接口填写）",
        ));
    }

    // 2. 网络调优：只有 apply 时真正生效过才恢复
    if state.scheduler_applied {
        match crate::cpu_scheduler::restore_process_affinity(0).await {
            Ok(_) => steps.push(BoostStep::done(
                "scheduler",
                "还原 CPU 调度",
                true,
                "已请求还原调度规则",
            )),
            Err(e) => steps.push(BoostStep::done(
                "scheduler",
                "还原 CPU 调度",
                false,
                format!("还原失败：{e}"),
            )),
        }
    }
    if state.network_applied {
        match network_optimize::batch_network_disable().await {
            Ok(res) => steps.push(BoostStep::done(
                "networkTweaks",
                "还原网络设置",
                res.success,
                res.message,
            )),
            Err(e) => {
                still_active = true;
                steps.push(BoostStep::done(
                    "networkTweaks",
                    "还原网络设置",
                    false,
                    format!(
                        "网络设置还原失败，可能与系统默认值有差异，可稍后重试（原因: {}）",
                        e
                    ),
                ));
            }
        }
    }

    // 3. DNS：只有 apply 时真正改过才恢复为自动获取
    if state.dns_applied {
        match network_optimize::restore_dns_servers().await {
            Ok(res) => steps.push(BoostStep::done(
                "dnsBoost",
                "还原 DNS",
                res.success,
                res.message,
            )),
            Err(e) => {
                still_active = true;
                steps.push(BoostStep::done(
                    "dnsBoost",
                    "还原 DNS",
                    false,
                    format!(
                        "DNS 还原失败，可稍后在网络优化里手动恢复自动获取（原因: {}）",
                        e
                    ),
                ));
            }
        }
    }

    // 4. 电源计划：只有记录到原 GUID 才切回
    if let Some(prev) = state
        .prev_power_plan_guid
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        match optimization::activate_power_plan(prev.to_string()).await {
            Ok(res) => steps.push(BoostStep::done(
                "powerPlan",
                "还原电源计划",
                res.success,
                res.message,
            )),
            Err(e) => {
                still_active = true;
                steps.push(BoostStep::done(
                    "powerPlan",
                    "还原电源计划",
                    false,
                    format!(
                        "电源计划还原失败，可稍后在系统电源选项里手动切换（原因: {}）",
                        e
                    ),
                ));
            }
        }
    }

    // 5. 清缓存属一次性动作，本就无需还原，仅在说明里列出
    if step_applied(state, "clearDnsCache") {
        steps.push(BoostStep::done(
            "clearDnsCache",
            "DNS 缓存",
            true,
            "清缓存为一次性动作，无需还原",
        ));
    }

    BoostStatus {
        active: still_active,
        applied_at: if still_active {
            state.status.applied_at
        } else {
            None
        },
        steps,
        game_exe: None,
    }
}

// ─── Tauri 命令 ───

/// 读取一键加速配置（首次返回默认值，不写盘）
#[tauri::command]
pub async fn boost_get_config() -> Result<BoostConfig, String> {
    Ok(load_config())
}

/// 保存一键加速配置，返回规范化后真正落盘的配置
#[tauri::command]
pub async fn boost_set_config(config: BoostConfig) -> Result<BoostConfig, String> {
    let normalized = normalize_config(config);
    save_config(&normalized)?;
    Ok(normalized)
}

/// 读取一键加速状态
#[tauri::command]
pub async fn boost_status() -> Result<BoostStatus, String> {
    Ok(load_state().status)
}

/// 一键加速：按配置顺序执行各步骤，单步失败不影响后续步骤。
/// 先探明原值、逐步执行，最后把状态与还原原值一起落盘；
/// 只有真正生效过的步骤才会被记进状态供还原使用。
#[tauri::command]
pub async fn boost_apply(
    app: tauri::AppHandle,
    game_exe: Option<String>,
) -> Result<BoostStatus, String> {
    let cfg = normalize_config(load_config());
    let mut previous = load_state();
    let applied_at = now_ms();

    // 先探明原值：游戏模式是否已在生效
    let game_mode_was_on = game_mode::game_mode_get_status(app.clone())
        .await
        .map(|s| s.active)
        .unwrap_or(false);

    let mut steps: Vec<BoostStep> = Vec::new();
    let mut network_applied = false;
    let mut dns_applied = false;
    let mut prev_power_plan_guid: Option<String> = None;

    // 帧时间与 CPU 调度接入：给游戏进程套已有的 CPU 调度规则（只写自己的规则文件），
    // 并在采样侧把帧时间序列记进性能会话，让前后对比里有低帧依据。两者都不结束进程。
    let mut scheduler_touched = false;
    if let Some(exe) = game_exe.as_deref() {
        let name = std::path::Path::new(exe)
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        if !name.is_empty() {
            match crate::cpu_scheduler::apply_rule_by_name(app.clone(), name.clone()).await {
                Ok((_ok, count)) => {
                    scheduler_touched = true;
                    steps.push(BoostStep::done(
                        "scheduler",
                        "CPU 调度规则",
                        true,
                        format!("已给 {count} 个 {name} 进程下发已保存的调度规则"),
                    ));
                }
                Err(e) => steps.push(BoostStep::done(
                    "scheduler",
                    "CPU 调度规则",
                    false,
                    format!("该进程没有可下发或未运行的调度规则：{e}"),
                )),
            }
        } else {
            steps.push(BoostStep::done(
                "scheduler",
                "CPU 调度规则",
                false,
                "从路径里取不到进程名，跳过",
            ));
        }
    } else {
        steps.push(BoostStep::done(
            "scheduler",
            "CPU 调度规则",
            false,
            "没有指定游戏进程，跳过 CPU 调度规则；可在「CPU 调度」页先把规则存好",
        ));
    }

    if cfg.suppress_background {
        steps.push(step_suppress_background(&app, game_mode_was_on).await);
    }
    if cfg.prioritize_game {
        steps.push(step_prioritize_game(&app, game_exe.as_deref()).await);
    }
    if cfg.network_tweaks {
        let step = step_network_tweaks().await;
        network_applied = step.ok;
        steps.push(step);
    }
    if cfg.dns_boost {
        let step = step_dns_boost(&cfg).await;
        dns_applied = step.ok;
        steps.push(step);
    }
    if cfg.power_plan {
        let (step, prev) = step_power_plan().await;
        prev_power_plan_guid = prev;
        steps.push(step);
    }
    if cfg.clear_dns_cache {
        steps.push(step_clear_dns_cache().await);
    }

    let status = BoostStatus {
        active: true,
        applied_at: Some(applied_at),
        steps,
        game_exe: game_exe.filter(|s| !s.trim().is_empty()),
    };

    // 原值 + 生效标记先落盘，保证还原有据可依
    previous.status = status.clone();
    previous.prev_power_plan_guid = prev_power_plan_guid;
    previous.network_applied = network_applied;
    previous.dns_applied = dns_applied;
    previous.game_mode_was_on = game_mode_was_on;
    previous.scheduler_applied = scheduler_touched;
    save_state(&previous)?;

    log::info!(
        "[一键加速] 已应用（共 {} 步，生效 {} 步）",
        status.steps.len(),
        status.steps.iter().filter(|s| s.ok).count()
    );
    Ok(status)
}

/// 一键还原：严格按 apply 时真正生效过的步骤逐项回滚，没生效过的一律不动。
/// 单步还原失败只记录 detail 并保持 active，便于用户重试，不中断其它步骤。
#[tauri::command]
pub async fn boost_restore(app: tauri::AppHandle) -> Result<BoostStatus, String> {
    let state = load_state();

    if !state.status.active {
        return Ok(BoostStatus {
            active: false,
            applied_at: None,
            steps: vec![BoostStep::done(
                "restore",
                "一键还原",
                true,
                "当前没有处于加速生效状态，未做任何改动",
            )],
            game_exe: None,
        });
    }

    let mut status = restore_from_state(&state).await;

    // 后台压制需要 AppHandle：用真实接口补上这一步的真实结果
    if !state.game_mode_was_on && step_applied(&state, "suppressBackground") {
        let step = match game_mode::game_mode_set_manual(app.clone(), false).await {
            Ok(()) => BoostStep::done(
                "suppressBackground",
                "还原后台压制",
                true,
                "已关闭游戏模式压制，被降级的后台进程恢复正常调度（未结束任何进程）",
            ),
            Err(e) => {
                status.active = true;
                BoostStep::done(
                    "suppressBackground",
                    "还原后台压制",
                    false,
                    format!(
                        "关闭游戏模式压制失败，可稍后在游戏模式面板手动关闭（原因: {}）",
                        e
                    ),
                )
            }
        };
        // 用真实结果替换占位步骤，保持与 apply 的步骤一一对应
        if let Some(slot) = status
            .steps
            .iter_mut()
            .find(|s| s.key == "suppressBackground")
        {
            *slot = step;
        } else {
            status.steps.push(step);
        }
    }

    let mut next = state;
    next.status = status.clone();
    next.prev_power_plan_guid = None;
    next.network_applied = false;
    next.dns_applied = false;
    next.game_mode_was_on = false;
    next.scheduler_applied = false;
    save_state(&next)?;

    log::info!(
        "[一键加速] 已还原（共 {} 步，成功 {} 步）",
        status.steps.len(),
        status.steps.iter().filter(|s| s.ok).count()
    );
    Ok(status)
}
