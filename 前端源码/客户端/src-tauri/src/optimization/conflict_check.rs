// 新增：注册表键值冲突检测
//
// 背景：aq_registry 下 125 个 .reg 由批量优化按 CPU 数分片并发下发。
// 若两个 .reg 把同一个 (hive\key | valueName) 写成不同值，那么"最终值"
// 取决于哪个线程最后写入 —— 结果随机、不可复现，用户侧表现为"有时生效有时不生效"。
// 本模块负责：① 静态遍历 aq_registry 找出这类冲突（含 #[cfg(test)] 回归测试）；
// ② 给前端提供扫描命令，批量执行前把冲突项显式提示给用户。

use super::*;
use std::collections::BTreeMap;

/// 一条注册表值写入记录（键签名与值名均已归一化）
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RegValueWrite {
    /// 归一化键签名：hive\key（小写）
    pub key: String,
    /// 值名（小写；空串表示键的默认值）
    pub name: String,
    /// 归一化目标值：dword:<十进制> / "字符串" / -
    pub value: String,
}

/// 同一个 (key,name) 被写成不同值时的冲突组
#[derive(Debug, Clone, serde::Serialize)]
pub struct RegValueConflict {
    /// 冲突目标，形如 "hive\key|valueName"
    pub target: String,
    /// 涉及的 .reg 名（不含扩展名）
    pub names: Vec<String>,
    /// 各自写入的值
    pub values: Vec<String>,
}

/// 已登记的「单选组」：同一时刻只允许一个生效，因此值天然不同，不算意外冲突。
/// 每一项是一组互斥的 .reg 名（不带扩展名）。新增单选组必须登记到这里，
/// 否则 aq_registry_has_no_unregistered_value_conflicts 测试会失败。
/// 注：白名单只在回归测试里消费（生产路径只返回冲突、不做过滤），
/// 因此对非测试构建显式放行 dead_code，避免"未使用"告警掩盖真实问题。
#[allow(dead_code)]
pub(crate) const SINGLE_CHOICE_GROUPS: &[&[&str]] = &[&[
    "win32Priority_program",
    "win32Priority_background",
    "win32Priority_extreme",
]];

/// 归一化目标值：dword 统一成十进制以便 "dword:0000002a" 与 "dword:2a" 等价比较；
/// 字符串去掉 .reg 转义；"-"（删值）原样保留（它与任何写入值都不同，从而被识别为冲突）。
fn normalize_reg_value(raw: &str) -> String {
    let v = raw.trim();
    let lower_prefix = v.to_ascii_lowercase();
    if lower_prefix.starts_with("dword:") {
        let hex = v[6..].trim();
        return match u32::from_str_radix(hex, 16) {
            Ok(n) => format!("dword:{}", n),
            Err(_) => format!("dword:{}", hex),
        };
    }
    v.replace("\\\"", "\"")
}

/// 解析一段 .reg 内容，提取它写入/删除的全部值。
/// 跳过注释与文件头；[-KEY] 删键行不产生 (key,value) 记录（整键删除另行处理）。
pub(crate) fn collect_value_writes(content: &str) -> Vec<RegValueWrite> {
    let mut out: Vec<RegValueWrite> = Vec::new();
    let mut current_key: Option<String> = None;

    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with(';') || line.starts_with("Windows Registry Editor") {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            let path = line[1..line.len() - 1].trim();
            current_key = if path.starts_with('-') {
                None
            } else {
                Some(reg_key_signature(path))
            };
            continue;
        }
        let Some(ref key) = current_key else { continue };

        if let Some(value) = line.strip_prefix("@=") {
            out.push(RegValueWrite {
                key: key.clone(),
                name: String::new(),
                value: normalize_reg_value(value),
            });
        } else if let Some(rest) = line.strip_prefix('"') {
            if let Some(eq_pos) = rest.find("\"=") {
                let name = rest[..eq_pos].replace("\\\"", "\"").to_lowercase();
                let value = normalize_reg_value(&rest[eq_pos + 2..]);
                out.push(RegValueWrite {
                    key: key.clone(),
                    name,
                    value,
                });
            }
        }
    }
    out
}

/// 求冲突：files 为 (名字, .reg 内容)，返回同一 (key,name) 出现多个不同值的分组。
/// 用 BTreeMap 保证输出顺序稳定（测试断言与前端展示都依赖确定性）。
pub(crate) fn find_value_conflicts(files: &[(String, String)]) -> Vec<RegValueConflict> {
    let mut map: BTreeMap<(String, String), BTreeMap<String, Vec<String>>> = BTreeMap::new();
    for (file, content) in files {
        for w in collect_value_writes(content) {
            map.entry((w.key, w.name))
                .or_default()
                .entry(w.value)
                .or_default()
                .push(file.clone());
        }
    }

    map.into_iter()
        .filter(|(_, values)| values.len() > 1)
        .map(|((key, name), values)| {
            let target = if name.is_empty() {
                format!("{}|(默认值)", key)
            } else {
                format!("{}|{}", key, name)
            };
            let mut names: Vec<String> = values.values().flatten().cloned().collect();
            names.sort();
            names.dedup();
            RegValueConflict {
                target,
                names,
                values: values.keys().cloned().collect(),
            }
        })
        .collect()
}

/// 该冲突是否属于已登记的「单选组」（成员集合完全一致才算，避免漏判/误判）。
/// 同样只在回归测试里消费，非测试构建放行 dead_code。
#[allow(dead_code)]
pub(crate) fn is_single_choice_conflict(conflict: &RegValueConflict) -> bool {
    SINGLE_CHOICE_GROUPS.iter().any(|group| {
        let mut expected: Vec<&str> = group.to_vec();
        expected.sort();
        expected.dedup();
        let mut actual: Vec<&str> = conflict.names.iter().map(|s| s.as_str()).collect();
        actual.sort();
        actual.dedup();
        expected == actual
    })
}

/// 读取 aq_registry 下全部 .reg（名字去扩展名 + 解码后的内容）
pub(crate) fn load_aq_registry_files() -> Result<Vec<(String, String)>, String> {
    let dir = aq_registry_dir().ok_or("未找到 aq_registry 目录")?;
    let mut files: Vec<(String, String)> = Vec::new();
    let entries = fs::read_dir(&dir).map_err(|e| format!("读取 aq_registry 目录失败: {}", e))?;
    for entry in entries {
        let path = entry
            .map_err(|e| format!("读取 aq_registry 目录项失败: {}", e))?
            .path();
        // 用字符串比较而不是 OsStr::eq_ignore_ascii_case，避免依赖较新的标准库 API
        let is_reg = path
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase() == "reg")
            .unwrap_or(false);
        if !is_reg {
            continue;
        }
        let name = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let content = read_reg_file_at(&path)?;
        files.push((name, content));
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(files)
}

/// 遍历 aq_registry 找同键不同值的冲突（供前端执行前提示）
pub(crate) fn scan_aq_registry_conflicts() -> Result<Vec<RegValueConflict>, String> {
    let files = load_aq_registry_files()?;
    Ok(find_value_conflicts(&files))
}

/// 扫描 aq_registry 里的同键值冲突，供前端批量执行前判断"同一键被多个项写不同值"
#[tauri::command]
pub async fn scan_registry_conflicts() -> Result<Vec<RegValueConflict>, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }
    // 遍历目录 + 读文件是阻塞操作，放后台线程避免卡 UI
    tokio::task::spawn_blocking(scan_aq_registry_conflicts)
        .await
        .map_err(|e| format!("注册表冲突检测线程异常: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    /// 关键回归测试：aq_registry 下同一个 (hive\key|valueName) 不允许出现不同值。
    /// 唯一例外是已登记的「三档单选组」（win32Priority_*），那是有意为之的单选。
    /// 这条断言直接覆盖了本次修复的 AllowInputPersonalization 冲突：
    /// disableInputPersonalization.reg 写 0、disableOnlineSpeechRecognition.reg 写 "-"，
    /// 两者同批下发时结果随机。
    #[test]
    fn aq_registry_has_no_unregistered_value_conflicts() {
        let files = load_aq_registry_files().expect("应能读取 aq_registry 目录");
        assert!(
            files.len() > 100,
            "aq_registry 应包含全部优化项 .reg，实际只读到 {} 个",
            files.len()
        );

        let conflicts = find_value_conflicts(&files);
        let unexpected: Vec<String> = conflicts
            .iter()
            .filter(|c| !is_single_choice_conflict(c))
            .map(|c| format!("{} <- {:?} = {:?}", c.target, c.names, c.values))
            .collect();
        assert!(
            unexpected.is_empty(),
            "发现未登记的注册表键值冲突（同一键被写成不同值，批量下发结果随机）:\n{}",
            unexpected.join("\n")
        );
    }

    /// 反向断言：登记的每组单选组必须真实存在，且确实产生"同键不同值"。
    /// 否则白名单会随着 .reg 被删改而形同虚设（测试变成永远通过）。
    #[test]
    fn single_choice_groups_are_still_effective() {
        let files = load_aq_registry_files().expect("应能读取 aq_registry 目录");
        let names: HashSet<&str> = files.iter().map(|(n, _)| n.as_str()).collect();

        for group in SINGLE_CHOICE_GROUPS {
            for member in group.iter() {
                assert!(
                    names.contains(*member),
                    "单选组成员 {} 在 aq_registry 中不存在",
                    member
                );
            }
            let members: Vec<(String, String)> = files
                .iter()
                .filter(|(n, _)| group.contains(&n.as_str()))
                .cloned()
                .collect();
            let conflicts = find_value_conflicts(&members);
            assert_eq!(
                conflicts.len(),
                1,
                "单选组 {:?} 应恰好产生 1 组同键不同值，实际: {:#?}",
                group,
                conflicts
            );
            assert!(
                is_single_choice_conflict(&conflicts[0]),
                "单选组 {:?} 未被识别为已登记单选组",
                group
            );
        }
    }

    /// 归一化：大小写/前导零不同的等价 dword 不应被判成冲突
    #[test]
    fn normalize_reg_value_treats_equivalent_dwords_as_equal() {
        assert_eq!(normalize_reg_value("dword:0000002a"), normalize_reg_value("dword:2A"));
        assert_eq!(normalize_reg_value("dword:00000000"), "dword:0");
        // 删值("-")与任何写入值都不同，必须被保留为独立取值
        assert_eq!(normalize_reg_value("-"), "-");
        assert_ne!(normalize_reg_value("-"), normalize_reg_value("dword:0"));
        // 字符串值保留原样（大小写有意义，如 "False" / "High"）
        assert_eq!(normalize_reg_value("\"False\""), "\"False\"");
    }

    /// 键签名归一化：SYSTEM 与 System 必须归并到同一把锁/同一个键
    #[test]
    fn reg_key_signature_is_case_and_slash_insensitive() {
        assert_eq!(
            reg_key_signature(r"HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\PriorityControl"),
            reg_key_signature(r"hkey_local_machine\System\CurrentControlSet\Control\PriorityControl\")
        );
    }

    /// collect_value_writes 只认键行之后的值行，跳过注释/文件头/删键行
    #[test]
    fn collect_value_writes_skips_comments_and_key_deletions() {
        let content = "Windows Registry Editor Version 5.00\n\n; 注释\n\
                       [HKEY_LOCAL_MACHINE\\SOFTWARE\\LunathBoxTest]\n\
                       \"A\"=dword:00000001\n\
                       @=\"def\"\n\
                       [-HKEY_LOCAL_MACHINE\\SOFTWARE\\LunathBoxGone]\n\
                       \"B\"=dword:00000002\n";
        let writes = collect_value_writes(content);
        assert_eq!(writes.len(), 2, "删键行之后的值行不应被计入: {:#?}", writes);
        assert_eq!(writes[0].name, "a");
        assert_eq!(writes[0].value, "dword:1");
        assert_eq!(writes[1].name, "");
        assert_eq!(writes[1].value, "\"def\"");
    }

    /// 冲突分组：同一键不同值会被识别，不同键不误报
    #[test]
    fn find_value_conflicts_detects_same_key_different_value_only() {
        let files = vec![
            (
                "a".to_string(),
                "[HKEY_LOCAL_MACHINE\\SOFTWARE\\T]\n\"V\"=dword:00000000\n".to_string(),
            ),
            (
                "b".to_string(),
                "[HKEY_LOCAL_MACHINE\\SOFTWARE\\T]\n\"V\"=-\n".to_string(),
            ),
            (
                "c".to_string(),
                "[HKEY_LOCAL_MACHINE\\SOFTWARE\\T]\n\"W\"=dword:00000001\n".to_string(),
            ),
        ];
        let conflicts = find_value_conflicts(&files);
        assert_eq!(conflicts.len(), 1, "只应报出 V 的冲突: {:#?}", conflicts);
        assert_eq!(conflicts[0].target, "hkey_local_machine\\software\\t|v");
        assert_eq!(conflicts[0].names, vec!["a".to_string(), "b".to_string()]);
        assert!(!is_single_choice_conflict(&conflicts[0]), "该组未登记为单选组");
    }

    /// 端到端：aq_registry 扫描命令返回的冲突必须全部是已登记单选组
    #[test]
    fn scan_aq_registry_conflicts_only_reports_registered_single_choice_groups() {
        let conflicts = scan_aq_registry_conflicts().expect("应能扫描 aq_registry");
        for c in &conflicts {
            assert!(
                is_single_choice_conflict(c),
                "扫描到未登记的冲突: {} <- {:?} = {:?}",
                c.target,
                c.names,
                c.values
            );
        }
    }
}
