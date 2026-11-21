//! 电池保护：健康度、损耗、循环次数、温度、满电插电提醒与厂商充电阈值接口探测。
//!
//! 只读系统数据。写入充电阈值需要厂商 SDK 或 EC 访问，本机探测不到接口就不提供写入口，
//! 界面会直说原因，不假装能改。历史采样（每小时一条）存在
//! %LOCALAPPDATA%/LunathBox/battery/history.json，用于看损耗趋势。

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn data_dir() -> PathBuf {
    // 测试重定向：本机安全软件会拒写测试进程对用户配置目录的写入（os error 5），
    // 测试期改走可写临时目录；#[cfg(test)] 不参与发行编译，不影响产品行为。
    #[cfg(test)]
    let base = std::env::temp_dir()
        .join("lunathbox_test_data")
        .join("LunathBox");
    #[cfg(not(test))]
    let base = dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("LunathBox");
    base.join("battery")
}

fn history_path() -> PathBuf {
    data_dir().join("history.json")
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatteryPoint {
    pub t: i64,
    pub charge: Option<u32>,
    pub health_pct: Option<f64>,
    pub cycles: Option<u32>,
    pub on_ac: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatteryInfo {
    pub present: bool,
    pub name: String,
    pub manufacturer: String,
    pub device_id: String,
    pub charge_pct: Option<u32>,
    /// 放电中 / 交流供电 / 已充满 / 充电中 等
    pub status: String,
    pub on_ac: bool,
    pub design_mwh: Option<u64>,
    pub full_mwh: Option<u64>,
    /// 满充容量占设计容量的百分比
    pub health_pct: Option<f64>,
    /// 100 减去健康度
    pub wear_pct: Option<f64>,
    pub cycles: Option<u32>,
    pub temperature_c: Option<f64>,
    /// 是否探测到厂商充电阈值接口
    pub threshold_supported: bool,
    pub threshold_note: String,
    /// 探测到接口时列出可读属性名，供用户判断
    pub vendor_properties: Vec<String>,
    /// 本机感受到的保养建议
    pub advisories: Vec<String>,
}

/// 厂商充电阈值接口候选。命中就把可读属性列出来，命中不了就直说。
const THRESHOLD_CANDIDATES: [(&str, &str); 6] = [
    ("root\\wmi", "Lenovo_BatteryChargeThreshold"),
    ("root\\wmi", "Lenovo_BatteryInformation"),
    ("root\\wmi", "ASUSWMI"),
    ("root\\wmi", "HP_BIOSSettingInterface"),
    ("root\\dcim\\sysman\\biosattributes", "EnumerationAttribute"),
    ("root\\wmi", "MSBatteryClass"),
];

fn status_text(code: u32) -> &'static str {
    match code {
        1 => "放电中",
        2 => "交流供电",
        3 => "已充满",
        4 => "电量低",
        5 => "电量临界",
        6 => "充电中",
        7 => "充电中（电量高）",
        8 => "充电中（电量低）",
        9 => "充电中（电量临界）",
        11 => "部分充电",
        _ => "未知",
    }
}

fn query_one(ns: &str, wql: &str) -> Option<std::collections::HashMap<String, wmi::Variant>> {
    let list = crate::wmi_query::wmi_query_ns(ns, wql).ok()?;
    list.into_iter().next()
}

fn collect_advisories(info: &BatteryInfo) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if !info.present {
        return out;
    }
    if info.on_ac {
        if let Some(charge) = info.charge_pct {
            if charge >= 98 {
                out.push("长时间满电接着电源会加速电芯老化，厂商的养护模式或充电上限（常见 60% 与 80%）就是为这个场景准备的；出差前再充到 100% 更划算".into());
            }
        }
    }
    if let Some(wear) = info.wear_pct {
        if wear >= 40.0 {
            out.push(format!(
                "设计容量已损耗 {:.0}%，续航下降明显，换电池通常比继续用更划算",
                wear
            ));
        } else if wear >= 25.0 {
            out.push(format!(
                "设计容量已损耗 {:.0}%，属于正常使用区间，注意别长期高温与满电存放",
                wear
            ));
        }
    }
    if let Some(t) = info.temperature_c {
        if t >= 45.0 {
            out.push(format!(
                "电池温度 {:.0} 摄氏度偏高，充电时发热会明显加快老化，先改善散热",
                t
            ));
        }
    }
    if let Some(c) = info.cycles {
        if c >= 800 {
            out.push(format!("循环次数 {c} 已偏高，容量衰减会变快"));
        }
    }
    if !info.threshold_supported {
        out.push("本机没有探测到厂商的充电阈值接口，写充电上限需要厂商工具或厂商 SDK；这里只能做只读监控与提醒".into());
    }
    out
}

fn append_history(info: &BatteryInfo) {
    let dir = data_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let mut list: Vec<BatteryPoint> = std::fs::read_to_string(history_path())
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    let now = now_ms();
    let need = match list.last() {
        Some(last) => now - last.t >= 60 * 60 * 1000,
        None => true,
    };
    if !need {
        return;
    }
    list.push(BatteryPoint {
        t: now,
        charge: info.charge_pct,
        health_pct: info.health_pct,
        cycles: info.cycles,
        on_ac: info.on_ac,
    });
    // 只留最近 90 天
    let cutoff = now - 90 * 24 * 60 * 60 * 1000;
    list.retain(|p| p.t >= cutoff);
    if let Ok(text) = serde_json::to_string(&list) {
        let tmp = dir.join("history.json.tmp");
        if std::fs::write(&tmp, text).is_ok() {
            let _ = std::fs::rename(&tmp, history_path());
        }
    }
}

fn read_info() -> BatteryInfo {
    let mut info = BatteryInfo {
        present: false,
        name: String::new(),
        manufacturer: String::new(),
        device_id: String::new(),
        charge_pct: None,
        status: String::new(),
        on_ac: false,
        design_mwh: None,
        full_mwh: None,
        health_pct: None,
        wear_pct: None,
        cycles: None,
        temperature_c: None,
        threshold_supported: false,
        threshold_note: String::new(),
        vendor_properties: Vec::new(),
        advisories: Vec::new(),
    };

    if let Some(row) = query_one("root\\cimv2", "SELECT * FROM Win32_Battery") {
        info.present = true;
        info.name = row
            .get("Name")
            .and_then(crate::wmi_query::v_str)
            .unwrap_or_default();
        info.device_id = row
            .get("DeviceID")
            .and_then(crate::wmi_query::v_str)
            .unwrap_or_default();
        info.charge_pct = row
            .get("EstimatedChargeRemaining")
            .and_then(crate::wmi_query::v_u32);
        if let Some(code) = row.get("BatteryStatus").and_then(crate::wmi_query::v_u32) {
            info.status = status_text(code).to_string();
            // 2 交流供电、3 已充满、6/7/8/9 充电中 都算接着电源
            info.on_ac = matches!(code, 2 | 3 | 6 | 7 | 8 | 9);
        }
    }
    if !info.present {
        info.threshold_note = "没有检测到电池，台式机不需要充电保护".into();
        return info;
    }

    // 静态数据：设计容量与厂商
    if let Some(row) = query_one("root\\wmi", "SELECT * FROM BatteryStaticData") {
        info.design_mwh = row
            .get("DesignedCapacity")
            .and_then(crate::wmi_query::v_u64);
        if let Some(m) = row.get("ManufactureName").and_then(crate::wmi_query::v_str) {
            info.manufacturer = m;
        }
    }
    if let Some(row) = query_one("root\\wmi", "SELECT * FROM BatteryFullChargedCapacity") {
        info.full_mwh = row
            .get("FullChargedCapacity")
            .and_then(crate::wmi_query::v_u64);
    }
    if info.full_mwh.is_none() {
        if let Some(row) = query_one("root\\cimv2", "SELECT * FROM Win32_Battery") {
            info.full_mwh = row.get("DesignCapacity").and_then(crate::wmi_query::v_u64);
        }
    }
    if let (Some(design), Some(full)) = (info.design_mwh, info.full_mwh) {
        if design > 0 {
            let health = full as f64 * 100.0 / design as f64;
            info.health_pct = Some(health.min(100.0));
            info.wear_pct = Some((100.0 - health).max(0.0));
        }
    }
    if let Some(row) = query_one("root\\wmi", "SELECT * FROM BatteryCycleCount") {
        info.cycles = row.get("CycleCount").and_then(crate::wmi_query::v_u32);
    }
    if let Some(row) = query_one("root\\wmi", "SELECT * FROM BatteryTemperature") {
        if let Some(raw) = row.get("Temperature").and_then(crate::wmi_query::v_u32) {
            // WMI 给的是开尔文的十倍，换算成摄氏度
            let c = raw as f64 / 10.0 - 273.15;
            if c > -40.0 && c < 120.0 {
                info.temperature_c = Some(c);
            }
        }
    }

    // 厂商充电阈值接口探测：只读，能读到什么就报什么
    for (ns, class) in THRESHOLD_CANDIDATES {
        let wql = format!("SELECT * FROM {class}");
        if let Ok(rows) = crate::wmi_query::wmi_query_ns(ns, &wql) {
            if rows.is_empty() {
                continue;
            }
            info.threshold_supported = true;
            let mut props: Vec<String> = Vec::new();
            for (k, v) in rows[0].iter() {
                if let Some(text) = crate::wmi_query::v_str(v) {
                    props.push(format!("{k}={text}"));
                }
            }
            props.sort();
            props.truncate(12);
            info.vendor_properties = props;
            let text = info
                .vendor_properties
                .iter()
                .find(|p| {
                    let lower = p.to_ascii_lowercase();
                    lower.contains("threshold")
                        || lower.contains("chargelimit")
                        || lower.contains("chargebehavior")
                        || lower.contains("conservation")
                })
                .cloned()
                .unwrap_or_else(|| {
                    "（属性里没有明显的阈值字段，可能要通过厂商方法调用）".to_string()
                });
            info.threshold_note = format!("在 {ns} 的 {class} 里探测到厂商接口；可读字段：{text}");
            break;
        }
    }
    if info.threshold_note.is_empty() {
        info.threshold_supported = false;
        info.threshold_note =
            "没有探测到联想、华硕、惠普、戴尔这几类厂商充电阈值接口，本机不能用标准方式设置充电上限".into();
    }
    info.advisories = collect_advisories(&info);
    info
}

/// 读电池健康与厂商接口探测结果（顺带按小时记一条历史）。
#[tauri::command]
pub fn battery_info() -> BatteryInfo {
    let info = read_info();
    if info.present {
        append_history(&info);
    }
    info
}

/// 电池历史采样，用于看损耗趋势。
#[tauri::command]
pub fn battery_history() -> Vec<BatteryPoint> {
    std::fs::read_to_string(history_path())
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

// ====================== 软件层充电阈值保护 ======================
//
// 实测结论（本机 Win32_Battery 属性列表核对过）：Windows 没有 ChargeRateThreshold /
// ChargeStopThreshold 这类可写属性，写充电上下限必须走厂商 SDK 或 EC 寄存器，各家不通用。
// 所以这里的「阈值保护」是软件层的：用户设上下限，程序实时判定电量是否越界，
// 越界时给出该做什么的明确建议并在通知里点出来。不假装能改硬件参数。

/// 阈值配置；上下限都夹在 20..=100，避免用户填出没意义的值
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ChargeGuard {
    pub enabled: bool,
    /// 低于此值提醒（避免长期亏电）
    pub warn_low: u32,
    /// 高于此值提醒（避免长期满电）
    pub stop_high: u32,
    /// 最近一次越界的说明，用于界面显示
    pub last_notice: String,
    pub last_at: i64,
}

impl Default for ChargeGuard {
    fn default() -> Self {
        Self {
            enabled: false,
            warn_low: 20,
            stop_high: 80,
            last_notice: String::new(),
            last_at: 0,
        }
    }
}

fn guard_path() -> PathBuf {
    data_dir().join("charge_guard.json")
}

fn load_guard() -> ChargeGuard {
    std::fs::read_to_string(guard_path())
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn save_guard(g: &ChargeGuard) -> Result<(), String> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建电池目录失败：{e}"))?;
    let tmp = dir.join("charge_guard.json.tmp");
    std::fs::write(
        &tmp,
        serde_json::to_string_pretty(g).map_err(|e| format!("序列化阈值配置失败：{e}"))?,
    )
    .map_err(|e| format!("写入阈值配置失败：{e}"))?;
    std::fs::rename(&tmp, guard_path()).map_err(|e| format!("保存阈值配置失败：{e}"))
}

/// 判定当前是否越界。返回中文说明；未越界返回空串。
fn judge_charge(info: &BatteryInfo, g: &ChargeGuard) -> String {
    if !g.enabled || !info.present || !info.on_ac {
        return String::new();
    }
    let pct = match info.charge_pct {
        Some(p) => p,
        None => return String::new(),
    };
    if pct >= g.stop_high {
        format!(
            "已充到 {pct}%，超过你设的 {}% 上限。长期满电接着电源会加速老化，拔掉电源或等降到 {}% 再充",
            g.stop_high, g.stop_high
        )
    } else if pct <= g.warn_low {
        format!(
            "只剩 {pct}%，已低于你设的 {}% 下限，建议尽快插上电源",
            g.warn_low
        )
    } else {
        String::new()
    }
}

/// 读取当前阈值配置与实时判定结果
#[tauri::command]
pub fn charge_guard_get() -> Result<serde_json::Value, String> {
    let g = load_guard();
    let info = read_info();
    Ok(serde_json::json!({
        "config": g,
        "chargePct": info.charge_pct,
        "onAc": info.on_ac,
        "notice": judge_charge(&info, &g),
        "writeNote": "Windows 未提供充电阈值写入属性（Win32_Battery 无 ChargeRateThreshold），因此本项只做提醒与建议，不改硬件参数"
    }))
}

/// 写入阈值配置；上下限会被夹到 20..=100，且下限必须小于上限。
#[tauri::command]
pub fn charge_guard_set(warn_low: u32, stop_high: u32) -> Result<serde_json::Value, String> {
    let lo = warn_low.clamp(20, 95);
    let hi = stop_high.clamp(lo + 1, 100);
    let mut g = load_guard();
    g.warn_low = lo;
    g.stop_high = hi;
    g.enabled = true;
    save_guard(&g)?;
    let info = read_info();
    g.last_notice = judge_charge(&info, &g);
    g.last_at = now_ms();
    let _ = save_guard(&g);
    Ok(serde_json::json!({ "config": g, "notice": judge_charge(&info, &g) }))
}

/// 关闭阈值保护
#[tauri::command]
pub fn charge_guard_off() -> Result<serde_json::Value, String> {
    let mut g = load_guard();
    g.enabled = false;
    g.last_notice.clear();
    save_guard(&g)?;
    Ok(serde_json::json!({ "config": g }))
}

// ====================== 充电阈值判定自检 ======================

#[cfg(test)]
mod guard_tests {
    use super::*;

    fn info(pct: u32, on_ac: bool) -> BatteryInfo {
        BatteryInfo {
            present: true,
            name: "test".into(),
            manufacturer: String::new(),
            device_id: String::new(),
            charge_pct: Some(pct),
            status: String::new(),
            on_ac,
            design_mwh: None,
            full_mwh: None,
            health_pct: None,
            wear_pct: None,
            cycles: None,
            temperature_c: None,
            threshold_supported: false,
            threshold_note: String::new(),
            vendor_properties: Vec::new(),
            advisories: Vec::new(),
        }
    }

    /// 关掉开关或没接电源时不越界，不该打扰用户。
    #[test]
    fn quiet_when_disabled_or_on_battery() {
        let off = ChargeGuard {
            enabled: false,
            warn_low: 20,
            stop_high: 80,
            last_notice: String::new(),
            last_at: 0,
        };
        assert_eq!(judge_charge(&info(95, true), &off), "", "关闭时不该提醒");
        let on = ChargeGuard {
            enabled: true,
            warn_low: 20,
            stop_high: 80,
            last_notice: String::new(),
            last_at: 0,
        };
        assert_eq!(judge_charge(&info(95, false), &on), "", "放电时不该提醒");
        assert_eq!(judge_charge(&info(50, true), &on), "", "区间内不该提醒");
        // 没电池/读不到电量也不能瞎猜着提醒
        let mut absent = info(95, true);
        absent.present = false;
        assert_eq!(judge_charge(&absent, &on), "", "没电池不该提醒");
        let mut unknown = info(95, true);
        unknown.charge_pct = None;
        assert_eq!(judge_charge(&unknown, &on), "", "读不到电量不该提醒");
    }

    /// 边界值：恰好等于上/下限按越界提醒，一格之差不打扰用户
    #[test]
    fn judge_charge_boundaries_are_inclusive() {
        let g = ChargeGuard {
            enabled: true,
            warn_low: 20,
            stop_high: 80,
            last_notice: String::new(),
            last_at: 0,
        };
        assert!(
            judge_charge(&info(80, true), &g).contains("拔掉电源"),
            "恰好等于上限应提醒"
        );
        assert!(
            judge_charge(&info(20, true), &g).contains("插上电源"),
            "恰好等于下限应提醒"
        );
        assert_eq!(judge_charge(&info(79, true), &g), "", "上限内一格不该提醒");
        assert_eq!(judge_charge(&info(21, true), &g), "", "下限内一格不该提醒");
    }

    /// 越界要说清当前值、阈值和该做什么。
    #[test]
    fn notice_explains_action() {
        let g = ChargeGuard {
            enabled: true,
            warn_low: 20,
            stop_high: 80,
            last_notice: String::new(),
            last_at: 0,
        };
        let high = judge_charge(&info(92, true), &g);
        assert!(
            high.contains("92") && high.contains("80"),
            "要带上当前值与上限：{high}"
        );
        assert!(high.contains("拔掉电源"), "要给出可执行动作：{high}");
        let low = judge_charge(&info(12, true), &g);
        assert!(
            low.contains("12") && low.contains("20"),
            "要带上当前值与下限：{low}"
        );
        assert!(low.contains("插上电源"), "要给出可执行动作：{low}");
    }

    /// 阈值越界输入要按 clamp 规则夹出精确值，且下限必须严格小于上限。
    /// 规则（charge_guard_set）：lo = warn_low.clamp(20, 95)；hi = stop_high.clamp(lo + 1, 100)。
    #[test]
    fn thresholds_clamped_on_set() {
        let path = guard_path();
        let existed = path.exists();
        let backup = if existed {
            std::fs::read(&path).ok()
        } else {
            None
        };

        // (输入下限, 输入上限, 期望下限, 期望上限)
        let cases: [(u32, u32, u32, u32); 4] = [
            (999, 5, 95, 96),   // 下限溢出夹到 95，上限被顶到 lo+1
            (5, 5, 20, 21),     // 双双过低：下限夹 20，上限顶到 21
            (50, 500, 50, 100), // 上限溢出夹到 100
            (30, 80, 30, 80),   // 合法值原样保留
        ];
        for (warn_low, stop_high, want_lo, want_hi) in cases {
            let r = charge_guard_set(warn_low, stop_high).expect("写入应成功");
            let g: ChargeGuard =
                serde_json::from_value(r["config"].clone()).expect("配置应可反序列化");
            assert_eq!(g.warn_low, want_lo, "下限输入 {warn_low} 应夹到 {want_lo}");
            assert_eq!(
                g.stop_high, want_hi,
                "上限输入 {stop_high} 应夹到 {want_hi}"
            );
            assert!(g.warn_low < g.stop_high, "下限必须严格小于上限");
            assert!(g.enabled, "设置阈值即视为开启保护");
        }

        if let Some(prev) = backup {
            let _ = std::fs::write(&path, prev);
        } else {
            let _ = std::fs::remove_file(&path);
        }
    }
}
