// 新增：注册表键值冲突检测
//
// 背景：aq_registry 下 125 个 .reg 由批量优化按 CPU 数分片并发下发。
// 若两个 .reg 把同一个 (hive\key | valueName) 写成不同值，那么"最终值"
// 取决于哪个线程最后写入 —— 结果随机、不可复现，用户侧表现为"有时生效有时不生效"。
// 例外：「分号键值表」字符串值（见 registry::parse_kv_table，如 UserGpuPreferences 的
// DirectXUserGlobalSettings）由多个 .reg 各写各的条目、语义可叠加，写入端按条目合并，
// 因此只有「同一条目键写成不同值」才算冲突；条目键不同的贡献可合并，不算冲突。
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
    /// 出现过的不同目标值（升序去重；与 names 无一一对应关系）
    pub values: Vec<String>,
}

/// 已登记的「单选组」：同一时刻只允许一个生效，因此值天然不同，不算意外冲突。
/// 每一项是一组互斥的 .reg 名（不带扩展名）。新增单选组必须登记到这里，
/// 否则 aq_registry_has_no_unregistered_value_conflicts 测试会失败。
/// 生产扫描（scan_aq_registry_conflicts）也消费它：把「设计上的单选」从真实冲突里
/// 剔除，前端卡片只标记真实冲突，单选组由前端拦截索引兜底（保证批量只能选一个）。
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

/// 把 .reg 值的 hex 续行拼回完整值：hex 系列值（hex: / hex(2): / hex(5): …）行尾的 "\"
/// 表示数据段延续到下一行，须去掉行尾 "\" 并直接拼接下一行内容（数据段以逗号分隔）。
/// 字符串值结尾的 "\" 是转义内容而非续行符，不参与拼接。
fn join_continuations(first: &str, lines: &[&str], i: &mut usize) -> String {
    let mut value = first.trim().to_string();
    if !value.to_ascii_lowercase().starts_with("hex") {
        return value;
    }
    while value.ends_with('\\') {
        value.pop();
        if *i >= lines.len() {
            break;
        }
        value.push_str(lines[*i].trim());
        *i += 1;
    }
    value
}

/// 解析一段 .reg 内容，提取它写入/删除的全部值。
/// 跳过注释与文件头；[-KEY] 删键行不产生 (key,value) 记录（整键删除另行处理）；
/// hex 值的续行（行尾 "\"）拼回完整值，避免值被截断导致漏判/误判冲突。
pub(crate) fn collect_value_writes(content: &str) -> Vec<RegValueWrite> {
    let mut out: Vec<RegValueWrite> = Vec::new();
    let mut current_key: Option<String> = None;
    let lines: Vec<&str> = content.lines().collect();
    let mut i = 0;

    while i < lines.len() {
        let line = lines[i].trim();
        i += 1;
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
            let value = join_continuations(value, &lines, &mut i);
            out.push(RegValueWrite {
                key: key.clone(),
                name: String::new(),
                value: normalize_reg_value(&value),
            });
        } else if let Some(rest) = line.strip_prefix('"') {
            if let Some(eq_pos) = rest.find("\"=") {
                let name = rest[..eq_pos].replace("\\\"", "\"").to_lowercase();
                let value = join_continuations(&rest[eq_pos + 2..], &lines, &mut i);
                out.push(RegValueWrite {
                    key: key.clone(),
                    name,
                    value: normalize_reg_value(&value),
                });
            }
        }
    }
    out
}

/// 把「分号键值表」值组拆成 条目键(小写) -> (条目值 -> 文件) 的对照。
/// 组内出现任何非表值（含 "-" 删除）时返回 None —— 表与非表混写无法按条目合并。
fn table_entry_values(
    values: &BTreeMap<String, Vec<String>>,
) -> Option<BTreeMap<String, BTreeMap<String, Vec<String>>>> {
    let mut entries: BTreeMap<String, BTreeMap<String, Vec<String>>> = BTreeMap::new();
    for (value, files) in values {
        // 归一化后的字符串值保留首尾引号，先剥引号再按表解析
        let raw = value.strip_prefix('"').and_then(|s| s.strip_suffix('"'))?;
        for (k, v) in parse_kv_table(raw)? {
            let slot = entries.entry(k.to_lowercase()).or_default();
            slot.entry(v).or_default().extend(files.iter().cloned());
        }
    }
    Some(entries)
}

/// 求冲突：files 为 (名字, .reg 内容)，返回同一 (key,name) 出现多个不同值的分组。
/// 用 BTreeMap 保证输出顺序稳定（测试断言与前端展示都依赖确定性）。
/// 「分号键值表」值（见 registry::parse_kv_table）写入端按条目合并，因此只有
/// 「同一条目键写成不同值」才算冲突（目标细到 "值名#条目键"）；条目键不同的
/// 贡献可合并，不算冲突。组内混入任何非表值时退回整值判定（无法按条目合并）。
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

    let mut conflicts = Vec::new();
    for ((key, name), values) in map {
        let target = if name.is_empty() {
            format!("{}|(默认值)", key)
        } else {
            format!("{}|{}", key, name)
        };
        if let Some(entries) = table_entry_values(&values) {
            for (entry, entry_values) in entries {
                // 同一条目键出现多个不同值才是争用（写入端后写者覆盖，结果随机）
                if entry_values.len() > 1 {
                    let mut names: Vec<String> = entry_values.values().flatten().cloned().collect();
                    names.sort();
                    names.dedup();
                    conflicts.push(RegValueConflict {
                        target: format!("{}#{}", target, entry),
                        names,
                        values: entry_values.keys().cloned().collect(),
                    });
                }
            }
            continue;
        }
        if values.len() > 1 {
            let mut names: Vec<String> = values.values().flatten().cloned().collect();
            names.sort();
            names.dedup();
            conflicts.push(RegValueConflict {
                target,
                names,
                values: values.keys().cloned().collect(),
            });
        }
    }
    conflicts
}

/// 该冲突是否属于已登记的「单选组」（成员集合完全一致才算，避免漏判/误判）。
/// 生产扫描用它剔除「设计上的单选」，回归测试用它区分两类冲突。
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

/// 剔除已登记的「单选组」，只留真实冲突（扫描命令的对外契约）。
/// 只有成员集合完全一致的整组才剔除；子集/超集属于真实冲突，必须保留。
pub(crate) fn exclude_single_choice_groups(
    conflicts: Vec<RegValueConflict>,
) -> Vec<RegValueConflict> {
    conflicts
        .into_iter()
        .filter(|c| !is_single_choice_conflict(c))
        .collect()
}

/// 遍历 aq_registry 找同键不同值的真实冲突（供前端执行前提示/卡片标记）。
/// 已登记的「单选组」不返回：那是设计上的互斥而非意外冲突，
/// 前端拦截索引会另行并入单选组，保证批量执行时同样只能选一个。
pub(crate) fn scan_aq_registry_conflicts() -> Result<Vec<RegValueConflict>, String> {
    let files = load_aq_registry_files()?;
    Ok(exclude_single_choice_groups(find_value_conflicts(&files)))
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
            let mut expect_names: Vec<String> = group.iter().map(|s| s.to_string()).collect();
            expect_names.sort();
            assert_eq!(
                conflicts[0].names, expect_names,
                "单选组全体成员都应参与该冲突"
            );
            assert_eq!(
                conflicts[0].values.len(),
                group.len(),
                "单选组每档应写互不相同的值，实际: {:?}",
                conflicts[0].values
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
        assert_eq!(
            normalize_reg_value("dword:0000002a"),
            normalize_reg_value("dword:2A")
        );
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
            reg_key_signature(
                r"HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\PriorityControl"
            ),
            reg_key_signature(
                r"hkey_local_machine\System\CurrentControlSet\Control\PriorityControl\"
            )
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

    /// 「分号键值表」值条目键不同 → 写入端按条目合并，语义可叠加，不算冲突
    /// （即 preferDedicatedGpu 的 GpuPreference 与 directXFlipModel 的
    /// SwapEffectUpgradeEnable 争写 DirectXUserGlobalSettings 的真实形态）
    #[test]
    fn find_value_conflicts_table_values_with_disjoint_entries_merge() {
        let files = vec![
            (
                "preferDedicatedGpu".to_string(),
                "[HKEY_CURRENT_USER\\Software\\Microsoft\\DirectX\\UserGpuPreferences]
\"DirectXUserGlobalSettings\"=\"GpuPreference=2;\"
"
                .to_string(),
            ),
            (
                "directXFlipModel".to_string(),
                "[HKEY_CURRENT_USER\\Software\\Microsoft\\DirectX\\UserGpuPreferences]
\"DirectXUserGlobalSettings\"=\"SwapEffectUpgradeEnable=1;\"
"
                .to_string(),
            ),
        ];
        let conflicts = find_value_conflicts(&files);
        assert!(conflicts.is_empty(), "不同条目应按合并处理: {:#?}", conflicts);
    }

    /// 表值同一条目键写成不同值仍是真实冲突（写入端后写者覆盖，结果随机），
    /// 目标细到 "值名#条目键"，values 为各条目值
    #[test]
    fn find_value_conflicts_table_entry_with_different_values_is_a_conflict() {
        let files = vec![
            (
                "a".to_string(),
                "[HKEY_CURRENT_USER\\Software\\T]
\"V\"=\"GpuPreference=2;\"
"
                .to_string(),
            ),
            (
                "b".to_string(),
                "[HKEY_CURRENT_USER\\Software\\T]
\"V\"=\"GpuPreference=1;\"
"
                .to_string(),
            ),
        ];
        let conflicts = find_value_conflicts(&files);
        assert_eq!(conflicts.len(), 1);
        assert_eq!(
            conflicts[0].target,
            "hkey_current_user\\software\\t|v#gpupreference"
        );
        assert_eq!(conflicts[0].names, vec!["a".to_string(), "b".to_string()]);
        assert_eq!(conflicts[0].values, vec!["1".to_string(), "2".to_string()]);
    }

    /// 表值条目部分重叠但一致 → 可合并；只有值不同才算争用
    #[test]
    fn find_value_conflicts_table_entries_consistent_overlap_merges() {
        let files = vec![
            (
                "a".to_string(),
                "[HKEY_CURRENT_USER\\Software\\T]
\"V\"=\"A=1;B=2;\"
"
                .to_string(),
            ),
            (
                "b".to_string(),
                "[HKEY_CURRENT_USER\\Software\\T]
\"V\"=\"A=1;\"
"
                .to_string(),
            ),
        ];
        assert!(find_value_conflicts(&files).is_empty());
    }

    /// 表值与非表值（含 "-" 删除）混写无法按条目合并，仍按整值判定为冲突
    #[test]
    fn find_value_conflicts_table_mixed_with_delete_is_whole_value_conflict() {
        let files = vec![
            (
                "a".to_string(),
                "[HKEY_CURRENT_USER\\Software\\T]
\"V\"=\"GpuPreference=2;\"
"
                .to_string(),
            ),
            (
                "b".to_string(),
                "[HKEY_CURRENT_USER\\Software\\T]
\"V\"=-
"
                .to_string(),
            ),
        ];
        let conflicts = find_value_conflicts(&files);
        assert_eq!(conflicts.len(), 1, "混合写法应按整值冲突上报: {:#?}", conflicts);
        assert_eq!(conflicts[0].target, "hkey_current_user\\software\\t|v");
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
        // values 是升序去重的全部不同目标值（a 写 dword:0、b 删值 "-"）
        assert_eq!(
            conflicts[0].values,
            vec!["-".to_string(), "dword:0".to_string()],
            "应记录全部不同的目标值"
        );
        assert!(
            !is_single_choice_conflict(&conflicts[0]),
            "该组未登记为单选组"
        );
    }

    /// 端到端：扫描命令只返回「真实冲突」，已登记的单选组必须被剔除
    /// （前端卡片只标记真实冲突；单选组由前端拦截索引兜底，保证批量只能选一个）
    #[test]
    fn scan_aq_registry_conflicts_excludes_registered_single_choice_groups() {
        let files = load_aq_registry_files().expect("应能读取 aq_registry 目录");
        let all = find_value_conflicts(&files);
        let scanned = scan_aq_registry_conflicts().expect("应能扫描 aq_registry");

        // 过滤输入必须非空：win32Priority 三档确实产生「同键不同值」，否则过滤是空转
        assert!(
            all.iter().any(is_single_choice_conflict),
            "win32Priority 三档应产生被过滤的单选组冲突: {:#?}",
            all
        );
        // 剔除的恰是已登记单选组：剩余数量与逐条核对都要对得上
        assert_eq!(
            scanned.len(),
            all.iter().filter(|c| !is_single_choice_conflict(c)).count(),
            "扫描应只剔除已登记单选组: {:#?}",
            scanned
        );
        for c in &scanned {
            assert!(
                !is_single_choice_conflict(c),
                "已登记单选组不应作为冲突返回: {} <- {:?} = {:?}",
                c.target,
                c.names,
                c.values
            );
        }
        // 当前 aq_registry 不应存在真实冲突；此断言变红说明引入了未登记的冲突，需修复或登记
        assert!(
            scanned.is_empty(),
            "aq_registry 存在未登记的真实冲突: {:#?}",
            scanned
        );
    }
}

/// 补充边界用例：归一化、.reg 解析与冲突判定的边角输入（与上方 tests 回归用例互补）
#[cfg(test)]
mod edge_case_tests {
    use super::*;

    /// dword 边角输入：空前缀、大小写前缀、非法十六进制都按"原样保留"处理
    #[test]
    fn normalize_reg_value_handles_unusual_dwords() {
        assert_eq!(
            normalize_reg_value("dword:"),
            "dword:",
            "空十六进制按原样保留"
        );
        assert_eq!(
            normalize_reg_value("DWORD:10"),
            "dword:16",
            "前缀大小写不敏感，十六进制 0x10 归一为十进制 16"
        );
        assert_eq!(
            normalize_reg_value(" dword:16 "),
            "dword:22",
            "前后空白先裁剪，十六进制按值归一"
        );
        assert_eq!(
            normalize_reg_value("dword:zz"),
            "dword:zz",
            "非法十六进制按原样保留"
        );
    }

    /// 字符串值里的 .reg 转义引号要还原，其余内容（大小写）原样保留
    #[test]
    fn normalize_reg_value_unescapes_quoted_string_values() {
        let raw = String::from("\"He said \\\"hi\\\"\"");
        let expected = String::from("\"He said \"hi\"\"");
        assert_eq!(normalize_reg_value(&raw), expected);
        assert_eq!(normalize_reg_value("\"False\""), "\"False\"");
    }

    /// 多键段解析：值归属到"当前键"；hex 续行并入上一条记录，注释/空行/文件头都不产生记录
    #[test]
    fn collect_value_writes_attributes_values_to_current_key_and_skips_noise() {
        let content = "Windows Registry Editor Version 5.00\n\n; 注释\n\
                       [HKEY_LOCAL_MACHINE\\SOFTWARE\\Alpha]\n\
                       \"V1\"=dword:00000001\n\
                       \"Long\"=hex(2):41,42,43,\\\n\
                         44,45\n\
                       \"V2\"=\"x\"\n\
                       [HKEY_CURRENT_USER\\SOFTWARE\\Beta]\n\
                       @=\"root\"\n\
                       \"V1\"=dword:00000002\n";
        let writes = collect_value_writes(content);
        assert_eq!(
            writes.len(),
            5,
            "续行并入上一条、不产生新记录: {:#?}",
            writes
        );
        assert_eq!(writes[0].key, "hkey_local_machine\\software\\alpha");
        assert_eq!(writes[0].name, "v1");
        assert_eq!(writes[0].value, "dword:1");
        // hex 续行必须拼回完整值：只记首段会截断值，导致漏判/误判冲突
        assert_eq!(writes[1].name, "long");
        assert_eq!(
            writes[1].value, "hex(2):41,42,43,44,45",
            "行尾反斜杠续行应拼回完整值: {:#?}",
            writes[1]
        );
        assert_eq!(writes[2].name, "v2");
        assert_eq!(writes[2].value, "\"x\"");
        assert_eq!(
            writes[3].key, "hkey_current_user\\software\\beta",
            "切换键段后归属新键"
        );
        assert_eq!(writes[3].name, "", "默认值名字为空串");
        assert_eq!(writes[3].value, "\"root\"");
        assert_eq!(writes[4].name, "v1");
        assert_eq!(writes[4].value, "dword:2");
    }

    /// 同值多文件不算冲突：只有"同键不同值"才是批量下发的随机性来源
    #[test]
    fn find_value_conflicts_same_value_from_two_files_is_not_a_conflict() {
        let files = vec![
            (
                "a".to_string(),
                "[HKEY_LOCAL_MACHINE\\SOFTWARE\\T]
\"V\"=dword:00000001
"
                .to_string(),
            ),
            (
                "b".to_string(),
                "[HKEY_LOCAL_MACHINE\\SOFTWARE\\T]
\"V\"=dword:1
"
                .to_string(),
            ),
        ];
        let conflicts = find_value_conflicts(&files);
        assert!(
            conflicts.is_empty(),
            "等价 dword 的同值写入不应报冲突: {:#?}",
            conflicts
        );
    }

    /// 默认值（@=）冲突时目标展示为 |(默认值)，与具名值区分
    #[test]
    fn find_value_conflicts_marks_default_value_target() {
        let files = vec![
            (
                "a".to_string(),
                "[HKEY_LOCAL_MACHINE\\SOFTWARE\\T]
@=dword:0
"
                .to_string(),
            ),
            (
                "b".to_string(),
                "[HKEY_LOCAL_MACHINE\\SOFTWARE\\T]
@=dword:1
"
                .to_string(),
            ),
        ];
        let conflicts = find_value_conflicts(&files);
        assert_eq!(conflicts.len(), 1);
        assert_eq!(
            conflicts[0].target, "hkey_local_machine\\software\\t|(默认值)",
            "默认值冲突应有专门展示: {:#?}",
            conflicts[0]
        );
        assert_eq!(conflicts[0].names, vec!["a".to_string(), "b".to_string()]);
        assert_eq!(
            conflicts[0].values,
            vec!["dword:0".to_string(), "dword:1".to_string()],
            "应记录全部不同的目标值"
        );
    }

    /// 多组冲突按目标稳定排序（前端展示与测试断言都依赖确定性）
    #[test]
    fn find_value_conflicts_orders_output_by_target() {
        let files = vec![
            (
                "b".to_string(),
                "[HKEY_LOCAL_MACHINE\\SOFTWARE\\Z]
\"W\"=dword:1
"
                .to_string(),
            ),
            (
                "c".to_string(),
                "[HKEY_LOCAL_MACHINE\\SOFTWARE\\Z]
\"W\"=dword:2
"
                .to_string(),
            ),
            (
                "d".to_string(),
                "[HKEY_LOCAL_MACHINE\\SOFTWARE\\A]
\"V\"=dword:1
"
                .to_string(),
            ),
            (
                "e".to_string(),
                "[HKEY_LOCAL_MACHINE\\SOFTWARE\\A]
\"V\"=dword:2
"
                .to_string(),
            ),
        ];
        let conflicts = find_value_conflicts(&files);
        assert_eq!(conflicts.len(), 2);
        // 目标升序且具体到条：SOFTWARE\A 排在 SOFTWARE\Z 之前
        assert_eq!(
            conflicts[0].target, "hkey_local_machine\\software\\a|v",
            "输出应按目标升序稳定排列: {:#?}",
            conflicts
        );
        assert_eq!(conflicts[1].target, "hkey_local_machine\\software\\z|w");
        assert_eq!(
            conflicts[0].names,
            vec!["d".to_string(), "e".to_string()],
            "文件名应排序去重"
        );
        assert_eq!(
            conflicts[0].values,
            vec!["dword:1".to_string(), "dword:2".to_string()],
            "应记录全部不同的目标值"
        );
        assert_eq!(conflicts[1].names, vec!["b".to_string(), "c".to_string()]);
    }

    /// 单选组白名单只认"成员集合完全一致"，子集/超集都不算，避免漏判误判
    #[test]
    fn is_single_choice_conflict_requires_exact_member_set() {
        let mk = |names: &[&str]| RegValueConflict {
            target: "t|v".to_string(),
            names: names.iter().map(|s| s.to_string()).collect(),
            values: vec!["dword:0".to_string()],
        };
        let full: Vec<&str> = SINGLE_CHOICE_GROUPS[0].to_vec();
        assert!(
            is_single_choice_conflict(&mk(&full)),
            "完全一致应识别为单选组"
        );

        let mut subset = full.clone();
        subset.pop();
        assert!(
            !is_single_choice_conflict(&mk(&subset)),
            "缺员不应被当作单选组"
        );

        let mut superset = full.clone();
        superset.push("extra_reg");
        assert!(
            !is_single_choice_conflict(&mk(&superset)),
            "多员不应被当作单选组"
        );
    }

    /// 扫描过滤只剔除「成员集合完全一致」的已登记单选组；
    /// 真实冲突与单选组子集冲突都必须保留（合成数据，不依赖磁盘上的 .reg 现状）
    #[test]
    fn exclude_single_choice_groups_keeps_real_conflicts_only() {
        let single = RegValueConflict {
            target: "hkey_local_machine\\system\\currentcontrolset\\control\\prioritycontrol|win32priorityseparation".to_string(),
            names: vec![
                "win32Priority_background".to_string(),
                "win32Priority_extreme".to_string(),
                "win32Priority_program".to_string(),
            ],
            values: vec![
                "dword:24".to_string(),
                "dword:38".to_string(),
                "dword:42".to_string(),
            ],
        };
        let real = RegValueConflict {
            target: "hkey_local_machine\\software\\x|v".to_string(),
            names: vec!["a".to_string(), "b".to_string()],
            values: vec!["dword:0".to_string(), "dword:1".to_string()],
        };
        let mut subset_names = single.names.clone();
        subset_names.pop();
        let subset = RegValueConflict {
            target: single.target.clone(),
            names: subset_names,
            values: vec!["dword:38".to_string(), "dword:42".to_string()],
        };
        let kept = exclude_single_choice_groups(vec![single, real.clone(), subset.clone()]);
        assert_eq!(kept.len(), 2, "只应剔除完整的已登记单选组: {:#?}", kept);
        assert_eq!(kept[0].target, real.target, "真实冲突必须保留");
        assert_eq!(
            kept[1].target, subset.target,
            "单选组子集属真实冲突，必须保留"
        );
    }
}
