// 自 optimization.rs 拆出：虚拟内存（页面文件）管理

use super::*;

/// 虚拟内存合理性诊断结果
#[derive(serde::Serialize)]
pub struct PagefileRecommendation {
    pub verdict: String, // "low" | "ok" | "high"（偏少/合理/偏多）
    pub suggested_initial_mb: u64,
    pub suggested_max_mb: u64,
    pub message: String, // 中文建议文案
}

/// 页面文件当前状态
#[derive(serde::Serialize)]
pub struct PagefileStatus {
    pub physical_memory_mb: u64,
    pub total_virtual_memory_mb: u64, // GlobalMemoryStatusEx.ullTotalPageFile（提交限制）
    pub pagefile_size_mb: u64,        // total_virtual - physical（当前页面文件容量）
    pub drives: Vec<PagefileDrive>,   // 每个磁盘盘符各自的模式与大小
    pub recommendation: PagefileRecommendation,
}

/// 单个磁盘盘符的页面文件设置（用于状态展示与写入）
#[derive(serde::Serialize, serde::Deserialize)]
pub struct PagefileDrive {
    pub path: String,  // 如 "C:\\pagefile.sys"
    pub drive: String, // 如 "C:"
    pub mode: String,  // "none" | "system" | "custom"
    pub initial_mb: u64,
    pub max_mb: u64,
}

/// 设置页面文件的结果
#[derive(serde::Serialize)]
pub struct PagefileResult {
    pub success: bool,
    pub message: String,
    pub requires_restart: bool,
}

const PAGE_MANAGEMENT_REG_KEY: &str =
    r"System\CurrentControlSet\Control\Session Manager\Memory Management";
const PAGE_MANAGEMENT_VALUE: &str = "PagingFiles";
const DRIVE_FIXED: u32 = 3;

/// 读取注册表中的页面文件条目（REG_MULTI_SZ），返回原始行（如 "C:\\pagefile.sys 0 0"）
fn read_pagefile_lines_from_registry() -> Vec<String> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let Ok(key) = hklm.open_subkey(PAGE_MANAGEMENT_REG_KEY) else {
        return Vec::new();
    };
    key.get_value::<Vec<String>, _>(PAGE_MANAGEMENT_VALUE)
        .unwrap_or_default()
}

/// 从一行注册表条目解析出（路径, 初始, 最大）
fn parse_pagefile_line(line: &str) -> Option<(String, u64, u64)> {
    let parts: Vec<&str> = line.split_whitespace().collect();
    if parts.len() != 3 {
        return None;
    }
    let initial_mb = parts[1].parse::<u64>().ok()?;
    let max_mb = parts[2].parse::<u64>().ok()?;
    Some((parts[0].to_string(), initial_mb, max_mb))
}

/// 枚举所有固定磁盘盘符（如 C:、D:、E:），不含软驱/光驱/网络盘
fn enumerate_fixed_drives() -> Vec<String> {
    use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives};

    let mask = unsafe { GetLogicalDrives() };
    let mut drives = Vec::new();
    for i in 0..26 {
        if mask & (1 << i) != 0 {
            let letter = (b'A' + i as u8) as char;
            let root = format!("{}:\\", letter);
            let root_w: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
            let dtype = unsafe { GetDriveTypeW(root_w.as_ptr()) };
            if dtype == DRIVE_FIXED {
                drives.push(format!("{}:", letter));
            }
        }
    }
    drives
}

/// 读取当前所有磁盘盘符及其页面文件模式（none/system/custom）
fn read_pagefile_drives() -> Vec<PagefileDrive> {
    let lines = read_pagefile_lines_from_registry();
    let drives = enumerate_fixed_drives();

    drives
        .into_iter()
        .map(|drive| {
            // 在注册表条目中按盘符前缀匹配（如 C: -> c:\pagefile.sys）
            let drive_upper = drive.to_uppercase();
            let entry = lines.iter().find_map(|line| {
                parse_pagefile_line(line)
                    .filter(|(path, _, _)| path.to_uppercase().starts_with(&drive_upper))
            });

            match entry {
                Some((path, initial_mb, max_mb)) if initial_mb == 0 && max_mb == 0 => {
                    PagefileDrive {
                        path,
                        drive,
                        mode: "system".to_string(),
                        initial_mb: 0,
                        max_mb: 0,
                    }
                }
                Some((path, initial_mb, max_mb)) => PagefileDrive {
                    path,
                    drive,
                    mode: "custom".to_string(),
                    initial_mb,
                    max_mb,
                },
                None => PagefileDrive {
                    path: format!(r"{}\pagefile.sys", drive),
                    drive,
                    mode: "none".to_string(),
                    initial_mb: 0,
                    max_mb: 0,
                },
            }
        })
        .collect()
}

/// 通过 ShellExecuteExW 提权运行 reg.exe 写入 PagingFiles（REG_MULTI_SZ）。
/// 应用非管理员时弹出 UAC，等待提权进程结束。零 PowerShell。
fn run_reg_set_pagefiles_elevated(entries: &[String]) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
    use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    // reg.exe 的 REG_MULTI_SZ 使用 \0 分隔多个条目；单个条目直接传入即可
    let data = entries.join("\\0");
    let system_root = env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    let reg_path = format!(r"{}\System32\reg.exe", system_root);
    let args = format!(
        "add HKLM\\{} /v {} /t REG_MULTI_SZ /d \"{}\" /f",
        PAGE_MANAGEMENT_REG_KEY, PAGE_MANAGEMENT_VALUE, data
    );

    let to_w = |s: &str| -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() };
    let verb_w = to_w("runas");
    let file_w = to_w(&reg_path);
    let args_w = to_w(&args);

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

/// 写入页面文件条目。先尝试直接 winreg 写（管理员），失败则提权 reg.exe。
fn write_pagefiles(entries: Vec<String>) -> Result<(), String> {
    // 1) 应用以管理员运行时直接写入（纯 winreg，速度快）
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let direct = hklm
        .open_subkey_with_flags(
            PAGE_MANAGEMENT_REG_KEY,
            winreg::enums::KEY_READ | winreg::enums::KEY_WRITE,
        )
        .and_then(|key| key.set_value(PAGE_MANAGEMENT_VALUE, &entries));

    if direct.is_ok() {
        return Ok(());
    }

    // 2) 非管理员：ShellExecuteEx 提权运行 reg.exe（弹 UAC）
    run_reg_set_pagefiles_elevated(&entries)
}

/// 根据物理内存给出页面文件建议大小与合理性判定
fn recommend_pagefile(physical_mb: u64, current_pagefile_mb: u64) -> PagefileRecommendation {
    let (mut init, mut max) = match physical_mb {
        p if p < 8 * 1024 => (p * 3 / 2, p * 3),
        p if p < 16 * 1024 => (p, p * 2),
        p => ((p / 2).max(4096), p),
    };
    // 四舍五入到整 MB（保留原始以 1024 为基准的值即可）
    if init < 1024 {
        init = 1024;
    }
    if max < init {
        max = init;
    }

    let verdict = if current_pagefile_mb < (init / 2) {
        "low"
    } else if current_pagefile_mb > (max * 3 / 2) {
        "high"
    } else {
        "ok"
    };

    let message = match verdict {
        "low" => format!("当前页面文件偏少，建议初始 {} MB、最大 {} MB", init, max),
        "high" => format!("当前页面文件偏多，建议初始 {} MB、最大 {} MB", init, max),
        _ => format!(
            "当前页面文件大小合理（建议区间 初始 {} MB ~ 最大 {} MB）",
            init, max
        ),
    };

    PagefileRecommendation {
        verdict: verdict.to_string(),
        suggested_initial_mb: init,
        suggested_max_mb: max,
        message,
    }
}

/// 获取页面文件（虚拟内存）当前状态
#[tauri::command]
pub async fn get_pagefile_status() -> Result<PagefileStatus, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    let physical_memory_mb = get_physical_memory_mb();

    // 总虚拟内存（提交限制）来自 GlobalMemoryStatusEx.ullTotalPageFile
    let mut total_virtual_memory_mb: u64 = 0;
    unsafe {
        let mut status: MEMORYSTATUSEX = std::mem::zeroed();
        status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if GlobalMemoryStatusEx(&mut status) != 0 {
            total_virtual_memory_mb = status.ullTotalPageFile / 1024 / 1024;
        }
    }

    // 每个磁盘盘符各自的模式与大小
    let drives = read_pagefile_drives();
    let pagefile_size_mb = total_virtual_memory_mb.saturating_sub(physical_memory_mb);

    let recommendation = recommend_pagefile(physical_memory_mb, pagefile_size_mb);

    Ok(PagefileStatus {
        physical_memory_mb,
        total_virtual_memory_mb,
        pagefile_size_mb,
        drives,
        recommendation,
    })
}

/// 设置页面文件：按磁盘独立设置模式（none 无分页 / system 系统管理 / custom 自定义）。
/// 只更新传入的盘符，其余盘的现有设置保持不变（合并写入）。
#[tauri::command]
pub async fn set_pagefile(drives: Vec<PagefileDrive>) -> Result<PagefileResult, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }
    if drives.is_empty() {
        return Err("缺少磁盘条目".to_string());
    }

    let physical_memory_mb = get_physical_memory_mb();

    // 校验传入条目
    for d in &drives {
        if d.mode == "custom" {
            if d.initial_mb == 0 {
                return Err(format!("{} 的初始大小必须大于 0", d.path));
            }
            if d.max_mb < d.initial_mb {
                return Err(format!("{} 的最大大小不能小于初始大小", d.path));
            }
            if d.max_mb > physical_memory_mb.saturating_mul(4) {
                return Err(format!(
                    "{} 的最大大小过大（上限为物理内存的 4 倍 = {} MB）",
                    d.path,
                    physical_memory_mb.saturating_mul(4)
                ));
            }
        } else if d.mode != "none" && d.mode != "system" {
            return Err(format!("未知模式: {}", d.mode));
        }
    }

    // 读取现有所有盘的条目（盘符 -> 原始行），用于保留未修改的盘
    let existing_lines = read_pagefile_lines_from_registry();
    let mut merged: Vec<(String, String)> = Vec::new(); // (drive, raw_line)
    for line in &existing_lines {
        if let Some((path, _, _)) = parse_pagefile_line(line) {
            let drive = path
                .get(..2)
                .map(|s| s.to_uppercase())
                .unwrap_or_else(|| path.to_uppercase());
            merged.push((drive, line.clone()));
        }
    }

    // 应用传入的盘
    for d in &drives {
        let drive_key = d.drive.to_uppercase();
        // 移除该盘原有条目
        merged.retain(|(k, _)| *k != drive_key);
        match d.mode.as_str() {
            // 无分页：不写入该盘条目
            "none" => {}
            // 系统管理：写 "路径 0 0"
            "system" => merged.push((drive_key, format!(r"{} 0 0", d.path))),
            // 自定义：写 "路径 初始 最大"
            "custom" => {
                merged.push((
                    drive_key,
                    format!(r"{} {} {}", d.path, d.initial_mb, d.max_mb),
                ));
            }
            _ => {}
        }
    }

    let raw_entries: Vec<String> = if merged.is_empty() {
        // 所有盘都设为无分页时，写空 REG_MULTI_SZ
        vec![String::new()]
    } else {
        merged.into_iter().map(|(_, line)| line).collect()
    };

    match write_pagefiles(raw_entries) {
        Ok(_) => Ok(PagefileResult {
            success: true,
            message: "虚拟内存设置已应用，需要重启生效".to_string(),
            requires_restart: true,
        }),
        Err(e) => Err(format!("设置虚拟内存失败: {}。请以管理员身份运行应用。", e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_pagefile_line_custom_and_system_managed() {
        let r = parse_pagefile_line(r"C:\pagefile.sys 4096 8192").unwrap();
        assert_eq!(r, (r"C:\pagefile.sys".to_string(), 4096, 8192));
        // "0 0" 为系统管理模式，也应解析成功
        let r = parse_pagefile_line(r"D:\pagefile.sys 0 0").unwrap();
        assert_eq!(r, (r"D:\pagefile.sys".to_string(), 0, 0));
    }

    #[test]
    fn parse_pagefile_line_rejects_malformed_input() {
        assert_eq!(
            parse_pagefile_line("C:\\pagefile.sys 4096"),
            None,
            "缺最大值"
        );
        assert_eq!(
            parse_pagefile_line("C:\\pagefile.sys 4096 8192 extra"),
            None,
            "多余字段"
        );
        assert_eq!(
            parse_pagefile_line("C:\\pagefile.sys abc 8192"),
            None,
            "非数字初始值"
        );
        assert_eq!(
            parse_pagefile_line("C:\\pagefile.sys -4096 8192"),
            None,
            "负数不是合法 u64"
        );
        assert_eq!(parse_pagefile_line(""), None);
    }

    #[test]
    fn recommend_small_ram_low() {
        // <8GB：初始 = p*3/2 = 6144，最大 = p*3 = 12288；当前 1024 < 6144/2 → 偏少
        let r = recommend_pagefile(4096, 1024);
        assert_eq!(r.verdict, "low");
        assert_eq!(r.suggested_initial_mb, 6144);
        assert_eq!(r.suggested_max_mb, 12288);
        assert!(
            r.message.contains("6144") && r.message.contains("12288"),
            "实际: {}",
            r.message
        );
    }

    #[test]
    fn recommend_small_ram_ok_and_high_boundaries() {
        // 当前 >= init/2 且 <= max*3/2 → 合理
        assert_eq!(recommend_pagefile(4096, 6144).verdict, "ok");
        // 边界：恰好等于 max*3/2 仍算合理
        assert_eq!(recommend_pagefile(4096, 18432).verdict, "ok");
        // 超过 max*3/2 → 偏多
        assert_eq!(recommend_pagefile(4096, 18433).verdict, "high");
    }

    #[test]
    fn recommend_mid_ram() {
        // 8GB（不满足 p<8GB，落在 <16GB 档）：初始 = p，最大 = p*2
        let r = recommend_pagefile(8192, 0);
        assert_eq!(r.verdict, "low");
        assert_eq!(r.suggested_initial_mb, 8192);
        assert_eq!(r.suggested_max_mb, 16384);
    }

    #[test]
    fn recommend_large_ram() {
        // >=16GB：初始 = max(p/2, 4096)，最大 = p
        let r = recommend_pagefile(32768, 16384);
        assert_eq!(r.verdict, "ok");
        assert_eq!(r.suggested_initial_mb, 16384);
        assert_eq!(r.suggested_max_mb, 32768);
    }

    #[test]
    fn recommend_initial_floor_is_1024() {
        // 极小物理内存：初始值被抬到 1024 下限，且最大值不小于初始值
        let r = recommend_pagefile(512, 0);
        assert_eq!(r.suggested_initial_mb, 1024);
        assert_eq!(r.suggested_max_mb, 1536);
        assert_eq!(r.verdict, "low");
    }

    // ===== set_pagefile 输入校验拒绝路径（校验失败时绝不触达注册表/提权进程）=====

    #[tokio::test]
    async fn set_pagefile_rejects_empty_input() {
        let err = set_pagefile(vec![]).await.err().expect("应被输入校验拒绝");
        assert_eq!(err, "缺少磁盘条目");
    }

    #[tokio::test]
    async fn set_pagefile_rejects_unknown_mode() {
        let drives = vec![PagefileDrive {
            path: r"C:\pagefile.sys".to_string(),
            drive: "C:".to_string(),
            mode: "turbo".to_string(),
            initial_mb: 0,
            max_mb: 0,
        }];
        let err = set_pagefile(drives).await.err().expect("应被输入校验拒绝");
        assert_eq!(err, "未知模式: turbo");
    }

    #[tokio::test]
    async fn set_pagefile_rejects_invalid_custom_sizes() {
        // 初始为 0
        let err = set_pagefile(vec![PagefileDrive {
            path: r"C:\pagefile.sys".to_string(),
            drive: "C:".to_string(),
            mode: "custom".to_string(),
            initial_mb: 0,
            max_mb: 8192,
        }])
        .await
        .err()
        .expect("应被输入校验拒绝");
        assert!(err.contains("初始大小必须大于 0"), "实际: {err}");

        // 最大小于初始
        let err = set_pagefile(vec![PagefileDrive {
            path: r"C:\pagefile.sys".to_string(),
            drive: "C:".to_string(),
            mode: "custom".to_string(),
            initial_mb: 8192,
            max_mb: 4096,
        }])
        .await
        .err()
        .expect("应被输入校验拒绝");
        assert!(err.contains("不能小于初始大小"), "实际: {err}");
    }

    #[tokio::test]
    async fn set_pagefile_rejects_oversized_max() {
        let err = set_pagefile(vec![PagefileDrive {
            path: r"C:\pagefile.sys".to_string(),
            drive: "C:".to_string(),
            mode: "custom".to_string(),
            initial_mb: 1024,
            max_mb: u64::MAX,
        }])
        .await
        .err()
        .expect("应被输入校验拒绝");
        assert!(err.contains("过大"), "实际: {err}");
    }
}
