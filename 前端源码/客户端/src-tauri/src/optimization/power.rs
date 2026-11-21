// 自 optimization.rs 拆出：高性能电源计划

use super::*;

#[derive(serde::Serialize)]
pub struct PowerPlanResult {
    success: bool,
    message: String,
    previous_plan: Option<String>,
    current_plan: String,
}

/// 已知的高性能/Normal GUID（系统内置计划）。
const KNOWN_HIGH_PERF_GUID: &str = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c";

/// 通过名称关键词匹配，在系统电源计划中查找高性能方案。
fn find_high_performance_guid(plans: &[(String, String, bool)]) -> Option<String> {
    // 优先级：卓越性能 > 高性能/Ultimate
    let candidates: &[&[&str]] = &[
        &["卓越性能", "Ultimate Performance"],
        &["高性能", "High performance", "Ultimate"],
    ];
    for keywords in candidates {
        for (guid, name, _) in plans {
            let lower = name.to_lowercase();
            if keywords.iter().any(|kw| lower.contains(&kw.to_lowercase())) {
                return Some(guid.clone());
            }
        }
    }
    None
}

#[tauri::command]
pub async fn set_high_performance_power_plan() -> Result<PowerPlanResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    // 1. 记录当前计划（直接调 powercfg，不经过 PowerShell）
    let previous_plan =
        get_active_plan_internal().map(|(guid, name)| format!("{} ({})", name, guid));

    // 2. 枚举所有系统计划，尝试按名称匹配高性能方案
    let system_plans = get_system_plans_internal();
    let target_guid = find_high_performance_guid(&system_plans)
        .unwrap_or_else(|| KNOWN_HIGH_PERF_GUID.to_string());

    // 3. 直接调用 powercfg /setactive
    let result = run_powercfg(&["/setactive", &target_guid]);

    match result {
        Ok(output) if output.status.success() => {
            // 4. 验证切换结果（直接调 powercfg）
            let current_plan = match get_active_plan_internal() {
                Some((guid, name)) => format!("{} ({})", name, guid),
                None => "高性能".to_string(),
            };

            Ok(PowerPlanResult {
                success: true,
                message: "已切换到高性能电源计划".to_string(),
                previous_plan,
                current_plan,
            })
        }
        Ok(output) => {
            let error_msg = String::from_utf8_lossy(&output.stderr).to_string();
            Err(format!("切换电源计划失败: {}", error_msg))
        }
        Err(e) => Err(format!("执行电源计划切换命令失败: {}", e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan(guid: &str, name: &str, active: bool) -> (String, String, bool) {
        (guid.to_string(), name.to_string(), active)
    }

    /// 关键词优先级：卓越性能 / Ultimate Performance 必须排在 高性能 之前。
    #[test]
    fn ultimate_performance_wins_over_high_performance() {
        let plans = vec![
            plan("g-balanced", "平衡", false),
            plan("g-high", "高性能", false),
            plan("g-ultimate", "Ultimate Performance", false),
        ];
        assert_eq!(
            find_high_performance_guid(&plans).as_deref(),
            Some("g-ultimate")
        );

        let plans = vec![
            plan("g-high", "高性能", false),
            plan("g-ultimate", "卓越性能", false),
        ];
        assert_eq!(
            find_high_performance_guid(&plans).as_deref(),
            Some("g-ultimate")
        );
    }

    #[test]
    fn high_performance_matched_by_chinese_and_english() {
        let plans = vec![plan("g1", "节能", false), plan("g2", "高性能", false)];
        assert_eq!(find_high_performance_guid(&plans).as_deref(), Some("g2"));

        let plans = vec![
            plan("g1", "Power saver", false),
            plan("g2", "High performance", false),
        ];
        assert_eq!(find_high_performance_guid(&plans).as_deref(), Some("g2"));

        // 关键词大小写不敏感
        let plans = vec![plan("g1", "HIGH PERFORMANCE", false)];
        assert_eq!(find_high_performance_guid(&plans).as_deref(), Some("g1"));
    }

    #[test]
    fn no_high_performance_plan_returns_none() {
        let plans = vec![plan("g1", "平衡", false), plan("g2", "节能", false)];
        assert_eq!(find_high_performance_guid(&plans), None);
        assert_eq!(find_high_performance_guid(&[]), None);
    }

    /// 兜底 GUID 必须是 Windows 内置高性能计划的正确 UUID（8-4-4-4-12 十六进制）。
    #[test]
    fn known_high_perf_guid_is_windows_builtin() {
        assert_eq!(KNOWN_HIGH_PERF_GUID, "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c");
        let parts: Vec<&str> = KNOWN_HIGH_PERF_GUID.split('-').collect();
        assert_eq!(parts.len(), 5);
        assert_eq!(
            (
                parts[0].len(),
                parts[1].len(),
                parts[2].len(),
                parts[3].len(),
                parts[4].len()
            ),
            (8, 4, 4, 4, 12)
        );
        assert!(parts
            .iter()
            .all(|s| s.chars().all(|c| c.is_ascii_hexdigit())));
    }
}
