// VT-X 虚拟化修复工具（零 PowerShell）
// 参考 doras-little-toolbox-main 的后端逻辑实现：
//  - 修复：关闭内存完整性(HVCI)、VBS 总开关、Hyper-V 自动启动
//  - 恢复：回开以上三项
//  - 检测：读取注册表实际值与 bcdedit hypervisorlaunchtype
// 实现完全原生：winreg 写注册表 / bcdedit.exe 直接调用 / ShellExecuteExW 提权

use std::env;
use std::os::windows::process::CommandExt;
use std::process::Command;
use tauri_plugin_store::StoreExt;
use winreg::enums::*;
use winreg::RegKey;

const CREATE_NO_WINDOW: u32 = 0x08000000;

/// 内存完整性 (HVCI) 开关路径
const HVCI_KEY: &str =
    r"SYSTEM\CurrentControlSet\Control\DeviceGuard\Scenarios\HypervisorEnforcedCodeIntegrity";
/// VBS 虚拟化安全总开关路径
const VBS_KEY: &str = r"SYSTEM\CurrentControlSet\Control\DeviceGuard";

/// 修复前原始值备份的存储文件与键名
const BACKUP_STORE_FILE: &str = "vtx_virtualization_backup.json";
const BACKUP_KEY: &str = "backup";

/// 修复前快照的原始配置（含注册表键/值不存在的状态），供「恢复」逐项还原
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
struct VtxOriginalBackup {
    hvci_key_exists: bool,
    hvci_value: Option<u32>,
    vbs_key_exists: bool,
    vbs_value: Option<u32>,
    hypervisor_launch: Option<String>,
}

/// 当前虚拟化相关状态
#[derive(serde::Serialize)]
pub struct VtxVirtualizationStatus {
    /// 内存完整性(HVCI)是否开启
    pub hvci_enabled: bool,
    /// 虚拟化安全(VBS)总开关是否开启
    pub vbs_enabled: bool,
    /// hypervisorlaunchtype 当前值（Auto/Off，读取失败为 None）
    pub hypervisor_launch: Option<String>,
    /// 当前进程是否以管理员运行
    pub is_admin: bool,
    /// 注册表键是否存在（区分"未配置"与"已关闭"）
    pub hvci_key_exists: bool,
    pub vbs_key_exists: bool,
}

/// 读取注册表 DWORD 值（不存在返回 None）
fn read_dword(path: &str, name: &str) -> Option<u32> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let key = hklm.open_subkey(path).ok()?;
    key.get_value::<u32, _>(name).ok()
}

/// 判断注册表键是否存在
fn key_exists(path: &str) -> bool {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    hklm.open_subkey(path).is_ok()
}

/// 原生 winreg 写 DWORD（需管理员）
fn write_dword_direct(path: &str, name: &str, value: u32) -> Result<(), String> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let (key, _) = hklm
        .create_subkey(path)
        .map_err(|e| format!("打开注册表键失败: {}", e))?;
    key.set_value(name, &value)
        .map_err(|e| format!("写入注册表值 {} 失败: {}", name, e))?;
    Ok(())
}

/// 通过 ShellExecuteEx 提权运行原生命令（非管理员时弹 UAC，等待提权进程结束）
fn run_elevated(file: &str, args: &str) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
    use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    let to_w = |s: &str| -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() };
    let verb_w = to_w("runas");
    let file_w = to_w(file);
    let args_w = to_w(args);

    let mut sei: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    sei.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    sei.fMask = SEE_MASK_NOCLOSEPROCESS;
    sei.lpVerb = PCWSTR(verb_w.as_ptr());
    sei.lpFile = PCWSTR(file_w.as_ptr());
    sei.lpParameters = PCWSTR(args_w.as_ptr());
    sei.nShow = SW_HIDE.0;

    if unsafe { ShellExecuteExW(&mut sei) }.is_err() {
        return Err("需要管理员权限：提权失败，可能是用户取消了授权".to_string());
    }

    // 等待提权进程执行完毕
    unsafe { WaitForSingleObject(sei.hProcess, u32::MAX) };

    let mut exit_code: u32 = 0;
    let got_code = unsafe { GetExitCodeProcess(sei.hProcess, &mut exit_code) }.is_ok();
    let _ = unsafe { CloseHandle(sei.hProcess) };

    if !got_code || exit_code != 0 {
        return Err(format!("提权命令执行失败（退出码 {}）", exit_code));
    }
    Ok(())
}

/// 非管理员时通过 reg.exe 提权写注册表
fn write_dword_elevated(path: &str, name: &str, value: u32) -> Result<(), String> {
    let system_root = env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    let reg_path = format!(r"{}\System32\reg.exe", system_root);
    let args = format!(
        "add HKLM\\{} /v {} /t REG_DWORD /d {} /f",
        path, name, value
    );
    run_elevated(&reg_path, &args)
}

/// 写注册表 DWORD（自动选择直写或提权）
fn write_dword(path: &str, name: &str, value: u32) -> Result<(), String> {
    if crate::optimization::is_admin() {
        write_dword_direct(path, name, value)
    } else {
        write_dword_elevated(path, name, value)
    }
}

/// 原生 winreg 删除注册表值（键/值不存在视为已还原）
fn delete_dword_direct(path: &str, name: &str) -> Result<(), String> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let key = hklm
        .open_subkey_with_flags(path, KEY_SET_VALUE)
        .map_err(|e| format!("打开注册表键失败: {}", e))?;
    match key.delete_value(name) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("删除注册表值 {} 失败: {}", name, e)),
    }
}

/// 非管理员时通过 reg.exe 提权删除注册表值
fn delete_dword_elevated(path: &str, name: &str) -> Result<(), String> {
    let system_root = env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    let reg_path = format!(r"{}\System32\reg.exe", system_root);
    let args = format!(r"delete HKLM\{} /v {} /f", path, name);
    run_elevated(&reg_path, &args)
}

/// 删除注册表值（自动选择直写或提权）
fn delete_dword(path: &str, name: &str) -> Result<(), String> {
    if crate::optimization::is_admin() {
        delete_dword_direct(path, name)
    } else {
        delete_dword_elevated(path, name)
    }
}

/// 直接调用 bcdedit.exe（需管理员）
fn run_bcdedit_direct(args: &str) -> Result<(), String> {
    let system_root = env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    let bcdedit_path = format!(r"{}\System32\bcdedit.exe", system_root);
    let output = Command::new(&bcdedit_path)
        .args(args.split_whitespace())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("执行 bcdedit 失败: {}", e))?;
    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if stderr.is_empty() {
            Err(format!(
                "bcdedit 执行失败（退出码 {:?}）",
                output.status.code()
            ))
        } else {
            Err(stderr)
        }
    }
}

/// 非管理员时提权运行 bcdedit.exe
fn run_bcdedit_elevated(args: &str) -> Result<(), String> {
    let system_root = env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    let bcdedit_path = format!(r"{}\System32\bcdedit.exe", system_root);
    run_elevated(&bcdedit_path, args)
}

/// 设置 hypervisorlaunchtype（自动选择直写或提权）
fn set_hypervisor_launch(launch_type: &str) -> Result<(), String> {
    let args = format!("/set hypervisorlaunchtype {}", launch_type);
    if crate::optimization::is_admin() {
        run_bcdedit_direct(&args)
    } else {
        run_bcdedit_elevated(&args)
    }
}

/// 查询 hypervisorlaunchtype 当前值（bcdedit 输出为 UTF-16LE，需特殊解析）
fn query_hypervisor_launch() -> Option<String> {
    let system_root = env::var("SystemRoot").ok()?;
    let bcdedit_path = format!(r"{}\System32\bcdedit.exe", system_root);
    let output = Command::new(&bcdedit_path)
        .args(["/enum", "{current}"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = &output.stdout;
    let text = if stdout.starts_with(&[0xFF, 0xFE]) {
        // UTF-16LE with BOM
        let bytes = &stdout[2..];
        let units: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(stdout).to_string()
    };

    for line in text.lines() {
        let t = line.trim();
        if t.to_ascii_lowercase().starts_with("hypervisorlaunchtype") {
            return t.split_whitespace().nth(1).map(|s| s.to_string());
        }
    }
    None
}

/// 读取当前三项配置作为修复前快照
fn snapshot_current() -> VtxOriginalBackup {
    VtxOriginalBackup {
        hvci_key_exists: key_exists(HVCI_KEY),
        hvci_value: read_dword(HVCI_KEY, "Enabled"),
        vbs_key_exists: key_exists(VBS_KEY),
        vbs_value: read_dword(VBS_KEY, "EnableVirtualizationBasedSecurity"),
        hypervisor_launch: query_hypervisor_launch(),
    }
}

/// 保存修复前快照到应用配置存储
fn save_backup(app: &tauri::AppHandle, backup: &VtxOriginalBackup) -> Result<(), String> {
    let store = app
        .store(BACKUP_STORE_FILE)
        .map_err(|e| format!("打开备份存储失败: {}", e))?;
    store.set(
        BACKUP_KEY,
        serde_json::to_value(backup).map_err(|e| format!("备份序列化失败: {}", e))?,
    );
    store.save().map_err(|e| format!("保存备份失败: {}", e))?;
    Ok(())
}

/// 读取修复前快照；无备份或数据异常返回 None
fn load_backup(app: &tauri::AppHandle) -> Option<VtxOriginalBackup> {
    let store = app.store(BACKUP_STORE_FILE).ok()?;
    let value = store.get(BACKUP_KEY)?;
    serde_json::from_value::<VtxOriginalBackup>(value).ok()
}

/// 恢复成功后清除已消费的快照
fn clear_backup(app: &tauri::AppHandle) {
    if let Ok(store) = app.store(BACKUP_STORE_FILE) {
        store.delete(BACKUP_KEY);
        let _ = store.save();
    }
}

/// 按快照还原单个注册表值：原键存在则写回原值，原未配置则删除本次写入的值
fn restore_registry_value(
    path: &str,
    name: &str,
    existed: bool,
    original: Option<u32>,
) -> Result<(), String> {
    if existed {
        write_dword(path, name, original.unwrap_or(1))
    } else {
        delete_dword(path, name)
    }
}

/// 删除 hypervisorlaunchtype 启动项（恢复系统默认）
fn delete_hypervisor_launch() -> Result<(), String> {
    let args = "/deletevalue hypervisorlaunchtype";
    if crate::optimization::is_admin() {
        run_bcdedit_direct(args)
    } else {
        run_bcdedit_elevated(args)
    }
}

/// 按快照还原 hypervisorlaunchtype；原值缺失则删除该项恢复系统默认
fn restore_hypervisor_launch(original: Option<&str>) -> Result<(), String> {
    match original {
        Some(value) => set_hypervisor_launch(value),
        None => delete_hypervisor_launch(),
    }
}

/// 检测当前 VT-X / 虚拟化相关状态
#[tauri::command]
pub async fn check_vtx_virtualization_status() -> Result<VtxVirtualizationStatus, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }
    let hvci_key_exists = key_exists(HVCI_KEY);
    let vbs_key_exists = key_exists(VBS_KEY);
    let hvci_enabled = read_dword(HVCI_KEY, "Enabled").unwrap_or(0) == 1;
    let vbs_enabled = read_dword(VBS_KEY, "EnableVirtualizationBasedSecurity").unwrap_or(0) == 1;
    Ok(VtxVirtualizationStatus {
        hvci_enabled,
        vbs_enabled,
        hypervisor_launch: query_hypervisor_launch(),
        is_admin: crate::optimization::is_admin(),
        hvci_key_exists,
        vbs_key_exists,
    })
}

/// 一键修复 VT-X 虚拟化弹窗：关闭内存完整性(HVCI)、VBS 总开关与 Hyper-V 自动启动
#[tauri::command]
pub async fn fix_vtx_virtualization_popup(app: tauri::AppHandle) -> Result<String, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    // 修复前先快照原始配置（含键/值不存在状态），供「恢复」逐项还原；
    // 备份失败不阻断修复，此时恢复将回退默认开启并在结果文案注明。
    let backup = snapshot_current();
    if let Err(e) = save_backup(&app, &backup) {
        log::warn!("VT 修复前备份失败: {}", e);
    }

    let mut errors: Vec<String> = Vec::new();

    // 1. 关闭内存完整性 (HVCI)
    if let Err(e) = write_dword(HVCI_KEY, "Enabled", 0) {
        errors.push(format!("关闭内存完整性失败: {}", e));
    }

    // 2. 关闭 VBS 虚拟化安全总开关
    if let Err(e) = write_dword(VBS_KEY, "EnableVirtualizationBasedSecurity", 0) {
        errors.push(format!("关闭虚拟化安全(VBS)失败: {}", e));
    }

    // 3. 关闭 Hyper-V 自动启动
    if let Err(e) = set_hypervisor_launch("off") {
        errors.push(format!("关闭 Hyper-V 自动启动失败: {}", e));
    }

    if !errors.is_empty() {
        return Err(errors.join("\n"));
    }

    // 回读校验
    let hvci_ok = read_dword(HVCI_KEY, "Enabled").is_none_or(|v| v == 0);
    let vbs_ok = read_dword(VBS_KEY, "EnableVirtualizationBasedSecurity").is_none_or(|v| v == 0);

    if hvci_ok && vbs_ok {
        Ok(
            "修复已执行成功：已关闭内存完整性、VBS 虚拟化安全与 Hyper-V 自动启动，重启电脑后生效。"
                .to_string(),
        )
    } else {
        Ok("修复命令已执行，但部分注册表项回读未生效，请重启电脑后复查。".to_string())
    }
}

/// 一键恢复 VT-X 虚拟化设置：按修复前快照逐项还原；无快照时回退默认开启
#[tauri::command]
pub async fn restore_vtx_virtualization(app: tauri::AppHandle) -> Result<String, String> {
    if !cfg!(target_os = "windows") {
        return Err("此功能仅支持 Windows 系统".to_string());
    }

    let backup = load_backup(&app);
    let mut errors: Vec<String> = Vec::new();

    match &backup {
        Some(b) => {
            // 1. 按快照恢复内存完整性 (HVCI)：原未配置则删除写入的值，否则写回原值
            if let Err(e) = restore_registry_value(HVCI_KEY, "Enabled", b.hvci_key_exists, b.hvci_value) {
                errors.push(format!("恢复内存完整性失败: {}", e));
            }

            // 2. 按快照恢复 VBS 虚拟化安全总开关
            if let Err(e) = restore_registry_value(
                VBS_KEY,
                "EnableVirtualizationBasedSecurity",
                b.vbs_key_exists,
                b.vbs_value,
            ) {
                errors.push(format!("恢复虚拟化安全(VBS)失败: {}", e));
            }

            // 3. 按快照恢复 Hyper-V 启动类型；原值未配置则删除该项恢复默认
            if let Err(e) = restore_hypervisor_launch(b.hypervisor_launch.as_deref()) {
                errors.push(format!("恢复 Hyper-V 自动启动失败: {}", e));
            }
        }
        None => {
            // 无修复前备份：回退默认开启（与历史行为一致），结果文案注明并非原值还原
            if let Err(e) = write_dword(HVCI_KEY, "Enabled", 1) {
                errors.push(format!("恢复内存完整性失败: {}", e));
            }

            if let Err(e) = write_dword(VBS_KEY, "EnableVirtualizationBasedSecurity", 1) {
                errors.push(format!("恢复虚拟化安全(VBS)失败: {}", e));
            }

            if let Err(e) = set_hypervisor_launch("auto") {
                errors.push(format!("恢复 Hyper-V 自动启动失败: {}", e));
            }
        }
    }

    if !errors.is_empty() {
        return Err(errors.join("\n"));
    }

    // 回读校验：有备份时核对是否与快照原值一致，无备份时核对默认开启
    let hvci_ok = match &backup {
        Some(b) => match b.hvci_value {
            Some(v) => read_dword(HVCI_KEY, "Enabled") == Some(v),
            None => read_dword(HVCI_KEY, "Enabled").is_none(),
        },
        None => read_dword(HVCI_KEY, "Enabled") == Some(1),
    };
    let vbs_ok = match &backup {
        Some(b) => match b.vbs_value {
            Some(v) => read_dword(VBS_KEY, "EnableVirtualizationBasedSecurity") == Some(v),
            None => read_dword(VBS_KEY, "EnableVirtualizationBasedSecurity").is_none(),
        },
        None => read_dword(VBS_KEY, "EnableVirtualizationBasedSecurity") == Some(1),
    };

    if backup.is_some() {
        clear_backup(&app);
    }

    if hvci_ok && vbs_ok {
        Ok(match &backup {
            Some(_) => "恢复已执行成功：已按修复前的原始配置还原内存完整性、VBS 虚拟化安全与 Hyper-V 启动类型，重启电脑后生效。".to_string(),
            None => "恢复已执行成功：未检测到修复前备份，已恢复为默认开启状态（内存完整性、VBS 与 Hyper-V 自动启动），而非修复前原值；重启电脑后生效。".to_string(),
        })
    } else {
        Ok("恢复命令已执行，但部分注册表项回读未生效，请重启电脑后复查。".to_string())
    }
}
