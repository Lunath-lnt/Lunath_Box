// 自 optimization.rs 拆出：电源方案管理（内置/系统/导入/激活/删除/笔记本电源锁）

use super::*;

#[derive(serde::Serialize, Clone)]
pub struct BuiltinPowerPlan {
    pub id: String,
    pub filename: String,
    pub name: String,
    pub description: String,
    pub is_imported: bool,
    pub guid: Option<String>,
    pub is_active: bool,
}

#[derive(serde::Serialize)]
pub struct SystemPowerPlan {
    pub guid: String,
    pub name: String,
    pub is_active: bool,
}

#[derive(serde::Serialize)]
pub struct ActivePowerPlan {
    pub guid: String,
    pub name: String,
}

#[derive(serde::Serialize)]
pub struct PowerPlanOperationResult {
    pub success: bool,
    pub message: String,
    pub guid: Option<String>,
}

#[derive(serde::Serialize)]
pub struct LaptopPowerLockStatus {
    /// 是否已解锁（PlatformAoAcOverride == 0）
    pub unlocked: bool,
    /// 当前注册表值（None 表示未设置）
    pub value: Option<u32>,
}

/// 读取 PlatformAoAcOverride 注册表值。
/// 该值用于覆盖平台 AoAc（Always On Always Connected）能力：
/// 现代待机（Modern Standby）笔记本厂商通过它锁定电源计划，
/// 设为 0 可解锁，使系统可自由导入/激活电源计划（需重启生效）。
fn read_platform_aoac_override() -> Option<u32> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let power = hklm
        .open_subkey(r"System\CurrentControlSet\Control\Power")
        .ok()?;
    power.get_value("PlatformAoAcOverride").ok()
}

/// 直接写入 PlatformAoAcOverride=0（需要管理员权限）
fn write_platform_aoac_override() -> Result<(), String> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let (power, _) = hklm
        .create_subkey(r"System\CurrentControlSet\Control\Power")
        .map_err(|e| format!("打开注册表键失败: {}", e))?;
    power
        .set_value("PlatformAoAcOverride", &0u32)
        .map_err(|e| format!("写入注册表失败: {}", e))?;
    Ok(())
}

/// 通过 ShellExecuteEx 提权运行 reg.exe 写入（无 PowerShell，启动开销小）。
/// 应用非管理员时弹出 UAC，等待提权进程结束。
fn run_reg_add_elevated() -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
    use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    let system_root = env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    let reg_path = format!(r"{}\System32\reg.exe", system_root);

    let to_w = |s: &str| -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() };
    let verb_w = to_w("runas");
    let file_w = to_w(&reg_path);
    let args_w = to_w(
        "add HKLM\\System\\CurrentControlSet\\Control\\Power /v PlatformAoAcOverride /t REG_DWORD /d 0 /f",
    );

    let mut sei: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    sei.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    sei.fMask = SEE_MASK_NOCLOSEPROCESS;
    sei.lpVerb = PCWSTR(verb_w.as_ptr());
    sei.lpFile = PCWSTR(file_w.as_ptr());
    sei.lpParameters = PCWSTR(args_w.as_ptr());
    sei.nShow = SW_HIDE.0;

    if unsafe { ShellExecuteExW(&mut sei) }.is_err() {
        let code = unsafe { GetLastError() };
        return Err(format!(
            "需要管理员权限：提权失败（错误码 {}），可能是用户取消了授权",
            code
        ));
    }

    // 等待提权的 reg.exe 执行完毕
    unsafe { WaitForSingleObject(sei.hProcess, u32::MAX) };

    let mut exit_code: u32 = 0;
    if unsafe { GetExitCodeProcess(sei.hProcess, &mut exit_code) }.is_err() {
        let _ = unsafe { CloseHandle(sei.hProcess) };
        return Err("无法获取 reg.exe 执行结果".to_string());
    }
    let _ = unsafe { CloseHandle(sei.hProcess) };

    if exit_code != 0 {
        return Err(format!("reg.exe 写入失败（退出码 {}）", exit_code));
    }
    Ok(())
}

/// 获取笔记本电源计划锁定状态
#[tauri::command]
pub async fn get_laptop_power_lock_status() -> Result<LaptopPowerLockStatus, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }
    let value = read_platform_aoac_override();
    Ok(LaptopPowerLockStatus {
        unlocked: value == Some(0),
        value,
    })
}

/// 解锁笔记本电源计划（写入 PlatformAoAcOverride=0，需管理员权限，重启后生效）
#[tauri::command]
pub async fn unlock_laptop_power_plan() -> Result<LaptopPowerLockStatus, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    // 已解锁则直接返回
    if read_platform_aoac_override() == Some(0) {
        return Ok(LaptopPowerLockStatus {
            unlocked: true,
            value: Some(0),
        });
    }

    // 1) 应用以管理员运行时直接写入（纯 winreg，零子进程，速度快）
    if write_platform_aoac_override().is_err() {
        // 2) 非管理员：ShellExecuteEx 提权运行 reg.exe（弹 UAC）
        run_reg_add_elevated()?;
    }

    // 3) 回读验证，以注册表实际值为准
    match read_platform_aoac_override() {
        Some(0) => Ok(LaptopPowerLockStatus {
            unlocked: true,
            value: Some(0),
        }),
        other => Err(format!(
            "解锁未生效（当前注册表值: {:?}）。请以管理员身份运行 LunathBox 后重试",
            other
        )),
    }
}

fn get_builtin_plan_filename(id: &str) -> String {
    match id {
        "ggOSDesktopGaming" => "ggOS Desktop Gaming.pow".to_string(),
        // 资源文件已从中文名批量改为英文名，这里显式映射回磁盘实际文件名
        "AMD电源计划" => "AMD_PowerPlan.pow".to_string(),
        "Intel大核心电源计划" => "Intel_BigCore_PowerPlan.pow".to_string(),
        "卓越性能" => "Ultimate_Performance.pow".to_string(),
        _ => format!("{}.pow", id),
    }
}

fn get_builtin_plan_metadata(id: &str) -> (String, String) {
    match id {
        "ACMEPCAMD" => (
            "ACMEPCAMD".to_string(),
            "AMD平台极致性能优化，最大化CPU/GPU频率与响应".to_string(),
        ),
        "AMD电源计划" => (
            "AMD电源计划".to_string(),
            "AMD官方推荐高性能电源方案，适合Ryzen平台".to_string(),
        ),
        "ggOSDesktopGaming" => (
            "ggOS Desktop Gaming".to_string(),
            "桌面游戏场景深度优化，降低延迟提升帧率".to_string(),
        ),
        "Intel大核心电源计划" => (
            "Intel大核心电源计划".to_string(),
            "Intel大小核调度优化，优先使用大核心运行游戏".to_string(),
        ),
        "PowerX-v2" => (
            "PowerX v2".to_string(),
            "极致性能电源方案，最大化系统响应与游戏帧率".to_string(),
        ),
        "卓越性能" => (
            "卓越性能".to_string(),
            "Windows 卓越性能电源计划，解锁最高性能模式".to_string(),
        ),
        _ => (id.to_string(), String::new()),
    }
}

// ===== 卸载残留清理 =====
// 本产品用 powercfg /import 导入的内置电源计划不会随程序卸载消失，
// 会一直留在「电源选项」里。这里提供检测 + 安全删除，并把删不掉的
// （例如用户当前正在使用的活动计划）如实返回，避免卸载器谎报"完全清理"。

/// 全部内置电源计划 id（与 get_builtin_plan_metadata / get_builtin_plan_filename 的键一致）
/// 注：本组接口供卸载器按同样内容实现（卸载器是独立 crate 无法直接引用），
/// 主程序内暂时没有调用点，显式放行 dead_code。
#[allow(dead_code)]
pub const BUILTIN_POWER_PLAN_IDS: &[&str] = &[
    "ACMEPCAMD",
    "AMD电源计划",
    "ggOSDesktopGaming",
    "Intel大核心电源计划",
    "PowerX-v2",
    "卓越性能",
];

/// 检测系统里残留的本产品内置电源计划，返回 (GUID, 名称, 是否活动计划)。
/// 只读，不做任何修改，供「检测到残留并提示」使用。
#[allow(dead_code)]
pub fn detect_builtin_power_plans() -> Vec<(String, String, bool)> {
    let wanted: Vec<String> = BUILTIN_POWER_PLAN_IDS
        .iter()
        .map(|id| get_builtin_plan_metadata(id).0)
        .collect();
    get_system_plans_internal()
        .into_iter()
        .filter(|(_, name, _)| wanted.iter().any(|w| w == name))
        .collect()
}

/// 卸载清理：删除残留的内置电源计划，返回 (成功删除数, 仍残留的名称)。
/// 活动计划删不掉（powercfg 会拒绝），此时不擅自改动用户的电源设置，
/// 只在返回值里如实报告，由卸载器把"仍有残留"提示给用户。
#[allow(dead_code)]
pub fn cleanup_builtin_power_plans() -> (usize, Vec<String>) {
    let mut removed = 0usize;
    let mut left: Vec<String> = Vec::new();
    for (guid, name, is_active) in detect_builtin_power_plans() {
        if is_active {
            left.push(format!("{}（正在使用，需手动切换电源计划后再删）", name));
            continue;
        }
        match run_powercfg(&["/delete", &guid]) {
            Ok(out) if out.status.success() => removed += 1,
            _ => left.push(name),
        }
    }
    (removed, left)
}

fn extract_guid_from_line(line: &str) -> Option<String> {
    let parts: Vec<&str> = line.split_whitespace().collect();
    for part in parts {
        let segs: Vec<&str> = part.split('-').collect();
        if segs.len() == 5
            && segs[0].len() == 8
            && segs[1].len() == 4
            && segs[2].len() == 4
            && segs[3].len() == 4
            && segs[4].len() == 12
            && segs
                .iter()
                .all(|s| s.chars().all(|c| c.is_ascii_hexdigit()))
        {
            return Some(part.to_string());
        }
    }
    None
}

fn parse_powercfg_list(output: &str) -> Vec<(String, String, bool)> {
    let mut plans = Vec::new();
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(guid) = extract_guid_from_line(trimmed) {
            let is_active = trimmed.contains('*');
            let after_guid = trimmed
                .find(&guid)
                .map(|pos| &trimmed[pos + guid.len()..])
                .unwrap_or("");
            let name = after_guid
                .trim()
                .trim_start_matches('(')
                // 先剥激活标记 * 再剥右括号：顺序反了会把「平衡) *」解析成「平衡)」
                .trim()
                .trim_end_matches('*')
                .trim()
                .trim_end_matches(')')
                .trim()
                .to_string();
            plans.push((guid, name, is_active));
        }
    }
    plans
}

/// 直接调用 powercfg.exe（通过 cmd 设置 UTF-8 代码页），避免 PowerShell 启动开销。
/// `chcp 65001` 确保中文输出不乱码。
pub(crate) fn run_powercfg(args: &[&str]) -> std::io::Result<std::process::Output> {
    let powercfg_args = args.join(" ");
    let full_cmd = format!("chcp 65001 >nul && powercfg {}", powercfg_args);
    Command::new("cmd")
        .args(["/C", &full_cmd])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
}

pub(crate) fn get_system_plans_internal() -> Vec<(String, String, bool)> {
    let result = run_powercfg(&["/list"]);

    match result {
        Ok(output) => {
            let stdout = String::from_utf8_lossy(&output.stdout).to_string();
            parse_powercfg_list(&stdout)
        }
        Err(_) => Vec::new(),
    }
}

pub(crate) fn get_active_plan_internal() -> Option<(String, String)> {
    let result = run_powercfg(&["/getactivescheme"]);

    match result {
        Ok(output) => {
            let stdout = String::from_utf8_lossy(&output.stdout).to_string();
            let trimmed = stdout.trim();
            if let Some(guid) = extract_guid_from_line(trimmed) {
                let after_guid = trimmed
                    .find(&guid)
                    .map(|pos| &trimmed[pos + guid.len()..])
                    .unwrap_or("");
                let name = after_guid
                    .trim()
                    .trim_start_matches('(')
                    .trim_end_matches(')')
                    .trim()
                    .to_string();
                Some((guid, name))
            } else {
                None
            }
        }
        Err(_) => None,
    }
}

fn find_plan_guid_by_name(
    system_plans: &[(String, String, bool)],
    plan_name: &str,
) -> Option<String> {
    for (guid, name, _) in system_plans {
        if name.contains(plan_name) {
            return Some(guid.clone());
        }
        // 去掉末尾括号内的作者/后缀信息再匹配
        // 例如 "英特尔-KF系列提升平均帧计划(毒药制作" -> "英特尔-KF系列提升平均帧计划"
        if let Some(pos) = name.rfind('(') {
            let base_name = name[..pos].trim();
            if base_name.contains(plan_name) || plan_name.contains(base_name) {
                return Some(guid.clone());
            }
        }
    }
    None
}

fn resolve_power_plans_dir(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    if let Ok(resource_dir) = app.path().resource_dir() {
        let candidates = [
            resource_dir.join("power-plans"),
            resource_dir.join("_up_").join("power-plans"),
        ];
        for path in &candidates {
            if path.exists() {
                return Some(path.clone());
            }
        }
    }

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(parent) = exe_path.parent() {
            let candidates = [
                parent.join("power-plans"),
                parent.join("_up_").join("power-plans"),
            ];
            for path in &candidates {
                if path.exists() {
                    return Some(path.clone());
                }
            }
        }
    }

    None
}

#[tauri::command]
pub async fn get_builtin_power_plans(
    app: tauri::AppHandle,
) -> Result<Vec<BuiltinPowerPlan>, String> {
    let power_plans_dir = resolve_power_plans_dir(&app)
        .ok_or("未找到电源计划文件目录，请确保 power-plans 文件夹存在")?;

    let system_plans = get_system_plans_internal();
    let active_plan = get_active_plan_internal();
    let active_guid = active_plan.as_ref().map(|(g, _)| g.as_str()).unwrap_or("");

    let builtin_ids = [
        "ACMEPCAMD",
        "AMD电源计划",
        "ggOSDesktopGaming",
        "Intel大核心电源计划",
        "PowerX-v2",
        "卓越性能",
    ];

    let mut plans = Vec::new();

    for id in builtin_ids {
        let (display_name, description) = get_builtin_plan_metadata(id);
        let filename = get_builtin_plan_filename(id);
        let file_path = power_plans_dir.join(&filename);
        let file_exists = file_path.exists();

        let (is_imported, guid, is_active) = if file_exists {
            let matched_guid = find_plan_guid_by_name(&system_plans, &display_name);
            let active = matched_guid
                .as_ref()
                .map(|g| g == active_guid)
                .unwrap_or(false);
            (matched_guid.is_some(), matched_guid, active)
        } else {
            (false, None, false)
        };

        plans.push(BuiltinPowerPlan {
            id: id.to_string(),
            filename,
            name: display_name.to_string(),
            description: description.to_string(),
            is_imported,
            guid,
            is_active,
        });
    }

    Ok(plans)
}

#[tauri::command]
pub async fn get_system_power_plans() -> Result<Vec<SystemPowerPlan>, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    let plans = get_system_plans_internal();
    Ok(plans
        .into_iter()
        .map(|(guid, name, is_active)| SystemPowerPlan {
            guid,
            name,
            is_active,
        })
        .collect())
}

#[tauri::command]
pub async fn get_active_power_plan() -> Result<ActivePowerPlan, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    match get_active_plan_internal() {
        Some((guid, name)) => Ok(ActivePowerPlan { guid, name }),
        None => Err("获取当前电源计划失败".to_string()),
    }
}

#[tauri::command]
pub async fn import_power_plan(
    app: tauri::AppHandle,
    plan_id: String,
) -> Result<PowerPlanOperationResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    let (display_name, _) = get_builtin_plan_metadata(&plan_id);

    let system_plans_before = get_system_plans_internal();
    let guids_before: Vec<String> = system_plans_before
        .iter()
        .map(|(g, _, _)| g.clone())
        .collect();

    if let Some(existing_guid) = find_plan_guid_by_name(&system_plans_before, &display_name) {
        return Ok(PowerPlanOperationResult {
            success: true,
            message: format!("电源计划 '{}' 已存在于系统中", display_name),
            guid: Some(existing_guid),
        });
    }

    let power_plans_dir = resolve_power_plans_dir(&app).ok_or("未找到电源计划文件目录")?;
    let file_path = power_plans_dir.join(get_builtin_plan_filename(&plan_id));

    if !file_path.exists() {
        return Err(format!("电源计划文件不存在: {}", plan_id));
    }

    let file_path_str = file_path.to_string_lossy().to_string();
    let result = Command::new("powercfg")
        .args(["/import", &file_path_str])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    match result {
        Ok(output) => {
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr).to_string();
                let stdout = String::from_utf8_lossy(&output.stdout).to_string();
                let err_msg = if !stderr.trim().is_empty() {
                    stderr.trim().to_string()
                } else if !stdout.trim().is_empty() {
                    stdout.trim().to_string()
                } else {
                    "未知错误".to_string()
                };
                return Err(format!("导入电源计划失败: {}\n如果您是笔记本，请先点击「笔记本电源计划解锁」，然后重启电脑重试", err_msg));
            }

            std::thread::sleep(std::time::Duration::from_millis(800));

            let system_plans_after = get_system_plans_internal();

            let mut new_guid: Option<String> = None;
            for (guid, _, _) in &system_plans_after {
                if !guids_before.contains(guid) {
                    new_guid = Some(guid.clone());
                    break;
                }
            }

            if let Some(guid) = new_guid {
                Ok(PowerPlanOperationResult {
                    success: true,
                    message: format!("电源计划 '{}' 导入成功", display_name),
                    guid: Some(guid),
                })
            } else if let Some(guid) = find_plan_guid_by_name(&system_plans_after, &display_name) {
                Ok(PowerPlanOperationResult {
                    success: true,
                    message: format!("电源计划 '{}' 导入成功", display_name),
                    guid: Some(guid),
                })
            } else {
                Err(format!("电源计划 '{}' 导入后未在系统中找到，可能导入失败。\n如果您是笔记本，请先点击「笔记本电源计划解锁」，然后重启电脑重试", display_name))
            }
        }
        Err(e) => Err(format!("执行导入命令失败: {}", e)),
    }
}

#[tauri::command]
pub async fn activate_power_plan(guid: String) -> Result<PowerPlanOperationResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    let result = Command::new("powercfg")
        .args(["/setactive", &guid])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    match result {
        Ok(output) => {
            if output.status.success() {
                std::thread::sleep(std::time::Duration::from_millis(500));
                let verify = get_active_plan_internal();
                match verify {
                    Some((active_guid, active_name)) => {
                        if active_guid == guid {
                            Ok(PowerPlanOperationResult {
                                success: true,
                                message: format!("电源计划 '{}' 已激活", active_name),
                                guid: Some(guid),
                            })
                        } else {
                            Ok(PowerPlanOperationResult {
                                success: true,
                                message: "激活命令已执行，请确认是否生效".to_string(),
                                guid: Some(guid),
                            })
                        }
                    }
                    None => Ok(PowerPlanOperationResult {
                        success: true,
                        message: "激活命令已执行".to_string(),
                        guid: Some(guid),
                    }),
                }
            } else {
                let stderr = String::from_utf8_lossy(&output.stderr).to_string();
                let stdout = String::from_utf8_lossy(&output.stdout).to_string();
                let err_msg = if !stderr.trim().is_empty() {
                    stderr.trim().to_string()
                } else if !stdout.trim().is_empty() {
                    stdout.trim().to_string()
                } else {
                    "未知错误".to_string()
                };
                Err(format!("电源计划激活失败: {}\n如果您是笔记本，请先点击「笔记本电源计划解锁」，然后重启电脑重试", err_msg))
            }
        }
        Err(e) => Err(format!("执行激活命令失败: {}", e)),
    }
}

#[tauri::command]
pub async fn import_and_activate_power_plan(
    app: tauri::AppHandle,
    plan_id: String,
) -> Result<PowerPlanOperationResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    let (display_name, _) = get_builtin_plan_metadata(&plan_id);

    let system_plans_before = get_system_plans_internal();
    let guids_before: Vec<String> = system_plans_before
        .iter()
        .map(|(g, _, _)| g.clone())
        .collect();
    let existing_guid = find_plan_guid_by_name(&system_plans_before, &display_name);

    let (guid, was_existing) = match existing_guid {
        Some(g) => (g, true),
        None => {
            let power_plans_dir = resolve_power_plans_dir(&app).ok_or("未找到电源计划文件目录")?;
            let file_path = power_plans_dir.join(get_builtin_plan_filename(&plan_id));

            if !file_path.exists() {
                return Err(format!("电源计划文件不存在: {}", plan_id));
            }

            let file_path_str = file_path.to_string_lossy().to_string();
            let import_result = Command::new("powercfg")
                .args(["/import", &file_path_str])
                .creation_flags(CREATE_NO_WINDOW)
                .output();

            let g = match import_result {
                Ok(output) => {
                    if !output.status.success() {
                        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
                        let stdout = String::from_utf8_lossy(&output.stdout).to_string();
                        let err_msg = if !stderr.trim().is_empty() {
                            stderr.trim().to_string()
                        } else if !stdout.trim().is_empty() {
                            stdout.trim().to_string()
                        } else {
                            "未知错误".to_string()
                        };
                        return Err(format!("导入失败: {}\n如果您是笔记本，请先点击「笔记本电源计划解锁」，然后重启电脑重试", err_msg));
                    }
                    std::thread::sleep(std::time::Duration::from_millis(800));
                    let system_plans_after = get_system_plans_internal();

                    let mut new_guid: Option<String> = None;
                    for (guid, _, _) in &system_plans_after {
                        if !guids_before.contains(guid) {
                            new_guid = Some(guid.clone());
                            break;
                        }
                    }

                    if let Some(g) = new_guid {
                        g
                    } else if let Some(g) =
                        find_plan_guid_by_name(&system_plans_after, &display_name)
                    {
                        g
                    } else {
                        return Err(format!("电源计划 '{}' 导入后未在系统中找到，可能导入失败。\n如果您是笔记本，请先点击「笔记本电源计划解锁」，然后重启电脑重试", display_name));
                    }
                }
                Err(e) => return Err(format!("导入失败: {}", e)),
            };
            (g, false)
        }
    };

    let activate_result = activate_power_plan(guid.clone()).await?;
    Ok(PowerPlanOperationResult {
        success: true,
        message: if was_existing {
            format!(
                "电源计划 '{}' 已存在，{}",
                display_name, activate_result.message
            )
        } else {
            format!("电源计划 '{}' 导入并激活成功", display_name)
        },
        guid: Some(guid),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_guid_parses_valid_lines() {
        let line = "  8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c  (高性能)";
        assert_eq!(
            extract_guid_from_line(line).as_deref(),
            Some("8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c")
        );
        // GUID 混在其它文本里也能提取
        let line = "电源计划 GUID: 12345678-abcd-ef01-2345-6789abcdef01 已复制";
        assert_eq!(
            extract_guid_from_line(line).as_deref(),
            Some("12345678-abcd-ef01-2345-6789abcdef01")
        );
    }

    #[test]
    fn extract_guid_rejects_bad_segments() {
        // 末段只有 11 位
        assert_eq!(
            extract_guid_from_line("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeee"),
            None
        );
        // 含非十六进制字符
        assert_eq!(
            extract_guid_from_line("gggggggg-bbbb-cccc-dddd-eeeeeeeeeeee"),
            None
        );
        // 段数不对
        assert_eq!(extract_guid_from_line("aaaaaaaa-bbbb-cccc-dddd"), None);
        // 纯文本 / 空行
        assert_eq!(extract_guid_from_line("普通文本行"), None);
        assert_eq!(extract_guid_from_line(""), None);
    }

    #[test]
    fn parse_powercfg_list_standard_output() {
        let output = "现有电源计划设置。\n\
                      * 11111111-1111-1111-1111-111111111111  (平衡) *\n\
                      \x20 22222222-2222-2222-2222-222222222222  (高性能)\n";
        let plans = parse_powercfg_list(output);
        assert_eq!(plans.len(), 2, "实际: {plans:?}");
        assert_eq!(plans[0].0, "11111111-1111-1111-1111-111111111111");
        assert!(plans[0].2, "带 * 的行应识别为激活计划");
        // 回归：此前先剥 ')' 后剥 '*'，激活行名称会残留成「平衡)」
        assert_eq!(
            plans[0].1, "平衡",
            "激活行名称应精确为计划名，实际 {:?}",
            plans[0].1
        );
        assert_eq!(plans[1].0, "22222222-2222-2222-2222-222222222222");
        assert!(!plans[1].2, "无 * 的行不应识别为激活");
        assert_eq!(plans[1].1, "高性能");
    }

    #[test]
    fn parse_powercfg_list_empty_and_garbage() {
        assert!(parse_powercfg_list("").is_empty());
        assert!(parse_powercfg_list("没有可用方案\n普通文本\n123\na-b-c\n").is_empty());
    }

    #[test]
    fn find_plan_guid_by_name_direct_paren_and_reverse() {
        let plans = vec![
            ("g1".to_string(), "平衡".to_string(), false),
            (
                "g2".to_string(),
                "英特尔-KF系列提升平均帧计划(毒药制作".to_string(),
                false,
            ),
            ("g3".to_string(), "超级性能(测试)".to_string(), false),
        ];
        // 直接包含
        assert_eq!(
            find_plan_guid_by_name(&plans, "平衡").as_deref(),
            Some("g1")
        );
        // 基础名（去括号前缀）匹配
        assert_eq!(
            find_plan_guid_by_name(&plans, "英特尔-KF系列提升平均帧计划").as_deref(),
            Some("g2")
        );
        // 反向包含：查询名包含去掉括号后的基础名
        assert_eq!(
            find_plan_guid_by_name(&plans, "超级性能完整版").as_deref(),
            Some("g3")
        );
        assert_eq!(find_plan_guid_by_name(&plans, "不存在的方案"), None);
        assert_eq!(find_plan_guid_by_name(&[], "平衡"), None);
    }

    #[test]
    fn get_builtin_plan_filename_mappings() {
        assert_eq!(
            get_builtin_plan_filename("ggOSDesktopGaming"),
            "ggOS Desktop Gaming.pow"
        );
        assert_eq!(
            get_builtin_plan_filename("AMD电源计划"),
            "AMD_PowerPlan.pow"
        );
        assert_eq!(
            get_builtin_plan_filename("Intel大核心电源计划"),
            "Intel_BigCore_PowerPlan.pow"
        );
        assert_eq!(
            get_builtin_plan_filename("卓越性能"),
            "Ultimate_Performance.pow"
        );
        // 未显式映射的 id 回退为 "<id>.pow"
        assert_eq!(get_builtin_plan_filename("ACMEPCAMD"), "ACMEPCAMD.pow");
        assert_eq!(get_builtin_plan_filename("custom"), "custom.pow");
    }

    #[test]
    fn get_builtin_plan_metadata_mappings() {
        assert_eq!(get_builtin_plan_metadata("PowerX-v2").0, "PowerX v2");
        assert!(
            !get_builtin_plan_metadata("PowerX-v2").1.is_empty(),
            "内置方案应有描述"
        );
        assert_eq!(get_builtin_plan_metadata("卓越性能").0, "卓越性能");
        assert!(get_builtin_plan_metadata("卓越性能").1.contains("卓越"));
        // 未知 id：名称回退为 id 本身，描述为空
        assert_eq!(
            get_builtin_plan_metadata("unknown_id"),
            ("unknown_id".to_string(), String::new())
        );
    }
}
