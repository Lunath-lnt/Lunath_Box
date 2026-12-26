//! 右键菜单 & 此电脑管理器。
//!
//! 提供「右键菜单项」与「此电脑 NameSpace 项」的扫描、隐藏、恢复功能。
//! 隐藏采用可逆方案：把条目子树复制到旁路备份键（`shell_hidden` / `NameSpaceHidden`），
//! 再删除原键；恢复时反向复制回来。全程不删除数据，可无损恢复。
//!
//! 说明：库版 `RegCopyTreeW`（winreg `copy_tree`）对目标键的 ACL 要求较严，
//! 在非管理员或系统键上容易抛 `os error 5`，故这里改用自研的递归复制
//! `copy_key_recursive`，仅需对源键可读、目标键可写。
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use regex::Regex;
use windows_sys::Win32::System::Registry::REG_SAM_FLAGS as RegAccess;
use winreg::enums::*;
use winreg::reg_value::RegValue;
use winreg::RegKey;

#[cfg(target_os = "windows")]
use windows_sys::Win32::UI::Shell::SHDefExtractIconW;
#[cfg(target_os = "windows")]
use windows_sys::Win32::UI::WindowsAndMessaging::DestroyIcon;

use base64::Engine;

fn default_context_menu_kind() -> String {
    "verb".to_string()
}

/// 右键菜单项
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ContextMenuItem {
    /// 显示名：(Default) 优先，空则取 MUIVerb，再空则退回子键名
    pub name: String,
    /// 子键名（如 "CCleaner"）
    pub verb: String,
    /// command 子键的 (Default) 值，可空
    pub command: String,
    /// 根 hive 标识："HKCR"
    pub hive: String,
    /// 来源分类：file / folder / desktop / drive / allFiles
    pub category: String,
    /// 指向 shell 键的完整相对路径，如 r"*\shell"
    pub reg_path: String,
    /// 图标 data URI（PNG），空字符串表示无图标
    pub icon: String,
    pub is_hidden: bool,
    /// 注册类型：verb / shellex / packaged / program
    #[serde(default = "default_context_menu_kind")]
    pub kind: String,
    /// 是否只读（PackagedCom 或程序级共享覆盖，不能安全移动/删除）
    #[serde(default)]
    pub read_only: bool,
    /// 只读原因代码：packaged_com / program_builtin；可隐藏项为空
    #[serde(default)]
    pub read_only_reason: String,
}

/// 此电脑 NameSpace 项
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThisPcItem {
    /// NameSpace 键 (Default)；空则查 CLSID (Default)；再空退回 clsid
    pub name: String,
    /// {GUID}
    pub clsid: String,
    /// "HKCU" / "HKLM"
    pub hive: String,
    /// 指向 NameSpace 键的完整路径，如 r"Software\...\Explorer\MyComputer\NameSpace"
    pub reg_path: String,
    pub is_hidden: bool,
}

// ---------- 字符串工具 ----------

fn translate_to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn translate_from_wide(v: &[u16]) -> String {
    String::from_utf16_lossy(v)
}

/// 解析 `%VAR%` 环境变量
fn expand_env_vars(s: &str) -> String {
    let mut out = String::new();
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '%' {
            let mut name = String::new();
            loop {
                match chars.next() {
                    Some('%') => break,
                    Some(ch) => name.push(ch),
                    None => {
                        out.push('%');
                        out.push_str(&name);
                        return out;
                    }
                }
            }
            if name.is_empty() {
                out.push('%');
            } else if let Ok(v) = std::env::var(&name) {
                out.push_str(&v);
            } else {
                out.push('%');
                out.push_str(&name);
                out.push('%');
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// 用 `SHLoadIndirectString` 解析 `@dll,-id` / `@%SystemRoot%\...dll,-id` 这类间接字符串。
#[cfg(target_os = "windows")]
fn sh_load_indirect(src: &str) -> Option<String> {
    unsafe {
        let mut buf = vec![0u16; 4096];
        let hr = windows_sys::Win32::UI::Shell::SHLoadIndirectString(
            translate_to_wide(src).as_ptr(),
            buf.as_mut_ptr(),
            buf.len() as u32,
            std::ptr::null_mut(),
        );
        if (hr as i32) >= 0 {
            let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            let s = translate_from_wide(&buf[..end]);
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
        None
    }
}
#[cfg(not(target_os = "windows"))]
fn sh_load_indirect(_src: &str) -> Option<String> {
    None
}

/// 把注册表字符串规整为面向用户的可读名：
/// 先展开环境变量，若为 `@` 间接字符串则尝试加载资源，失败则保留原文。
fn friendly_name(raw: &str) -> String {
    let expanded = expand_env_vars(raw).trim().to_string();
    if !expanded.starts_with('@') {
        return expanded;
    }
    sh_load_indirect(&expanded).unwrap_or(expanded)
}

fn read_string(key: &RegKey, name: &str) -> String {
    key.get_value(name).unwrap_or_default()
}

/// 兼容 REG_SZ 与 REG_DWORD（PackagedCom 的 ServerId 实测为 REG_DWORD 数值），
/// 避免类型不匹配导致 ServerId 读成空串而跳过 Server\<id> 显示名。
fn read_string_or_dword(key: &RegKey, name: &str) -> String {
    if let Ok(s) = key.get_value::<String, _>(name) {
        let trimmed = s.trim().to_string();
        if !trimmed.is_empty() {
            return trimmed;
        }
    }
    if let Ok(n) = key.get_value::<u32, _>(name) {
        return n.to_string();
    }
    String::new()
}

// ---------- 递归复制（替代 RegCopyTreeW） ----------

/// 打开键，不存在则创建（`RegCreateKeyEx` 会自动创建缺失的父级）
fn ensure_subkey(root: &RegKey, path: &str, access: RegAccess) -> Result<RegKey, String> {
    root.open_subkey_with_flags(path, access)
        .or_else(|_| root.create_subkey(path).map(|(k, _)| k))
        .map_err(|e| format!("Failed to open/create '{}': {e}", path))
}

/// 打开源键：先尝试完整权限，失败回退只读；两者都失败才报错。
/// （部分系统 NameSpace 的 CLSID 是特殊/链接键，仅 KEY_READ 可能被拒）
fn open_source_key(root: &RegKey, path: &str) -> Result<RegKey, String> {
    root.open_subkey_with_flags(path, KEY_ALL_ACCESS)
        .or_else(|_| root.open_subkey_with_flags(path, KEY_READ))
        .map_err(|e| format!("Failed to open source '{path}': {e}"))
}

/// 把 `src_root\src_path` 子树复制到 `dst_root\dst_path`（含所有值与嵌套子键）。
/// 源只需可读，目标只需可写，避免 RegCopyTreeW 的 ACL 限制。
fn copy_key_recursive(
    src_root: &RegKey,
    src_path: &str,
    dst_root: &RegKey,
    dst_path: &str,
) -> Result<(), String> {
    let src = open_source_key(src_root, src_path)?;
    let dst = ensure_subkey(
        dst_root,
        dst_path,
        KEY_SET_VALUE | KEY_CREATE_SUB_KEY | KEY_READ,
    )?;

    // 复制所有值（含 (Default)，类型保持一致）
    for val in src.enum_values() {
        let (name, data): (String, RegValue) =
            val.map_err(|e| format!("Failed to enumerate values of '{src_path}': {e}"))?;
        dst.set_raw_value(&name, &data)
            .map_err(|e| format!("Failed to write value '{:?}' of '{dst_path}': {e}", name))?;
    }

    // 递归复制子键
    for sub in src.enum_keys() {
        let sub_name =
            sub.map_err(|e| format!("Failed to enumerate subkeys of '{src_path}': {e}"))?;
        copy_key_recursive(
            src_root,
            &format!("{src_path}\\{sub_name}"),
            dst_root,
            &format!("{dst_path}\\{sub_name}"),
        )?;
    }
    Ok(())
}

fn delete_key(root: &RegKey, parent_path: &str, name: &str) -> Result<(), String> {
    root.open_subkey_with_flags(parent_path, KEY_ALL_ACCESS)
        .map_err(|e| format!("Failed to open '{parent_path}': {e}"))?
        .delete_subkey_all(name)
        .map_err(|e| format!("Failed to delete '{parent_path}\\{name}': {e}"))
}

/// 两阶段键移动：先只读校验源键存在可读，再把源整树复制到目标父键下的暂存键；
/// 目标已有同名键时先把旧目标整树暂存以便回滚，然后才替换目标。
/// 任一复制失败都尽量恢复旧目标并清理暂存，避免「先删目标、复制失败导致目标被误删」。
fn move_key_two_phase(
    root: &RegKey,
    source_parent: &str,
    target_parent: &str,
    name: &str,
) -> Result<(), String> {
    let source_path = format!("{source_parent}\\{name}");
    let target_path = format!("{target_parent}\\{name}");
    let staging_parent = format!("{target_parent}\\__move_staging__");
    let staging_path = format!("{staging_parent}\\{name}");
    let legacy_parent = format!("{target_parent}\\__move_legacy__");
    let legacy_path = format!("{legacy_parent}\\{name}");

    // 1. 只读确认源键存在、可读；源缺失/损坏/权限不足时直接报错，不动目标
    open_source_key(root, &source_path)?;

    // 2. 源键整树复制到暂存键；整树复制成功后才允许删源或覆盖目标
    if let Err(e) = copy_key_recursive(root, &source_path, root, &staging_path) {
        let _ = delete_key(root, target_parent, "__move_staging__");
        return Err(format!("Failed to stage '{name}': {e}"));
    }

    // 3. 目标已有同名键：先把旧目标整树暂存，再删除旧目标
    let had_target = root
        .open_subkey_with_flags(&target_path, KEY_READ)
        .is_ok();
    if had_target {
        if let Err(e) = copy_key_recursive(root, &target_path, root, &legacy_path) {
            let _ = delete_key(root, target_parent, "__move_staging__");
            return Err(format!("Failed to preserve existing target '{name}': {e}"));
        }
        delete_key(root, target_parent, name)?;
    }

    // 4. 暂存键复制到目标；失败则回滚旧目标并清理暂存
    if let Err(e) = copy_key_recursive(root, &staging_path, root, &target_path) {
        if had_target {
            let _ = copy_key_recursive(root, &legacy_path, root, &target_path);
        }
        let _ = delete_key(root, target_parent, "__move_staging__");
        let _ = delete_key(root, target_parent, "__move_legacy__");
        return Err(format!("Failed to move '{name}': {e}"));
    }

    // 5. 成功：删除源键，清理暂存与旧目标暂存
    delete_key(root, source_parent, name)?;
    let _ = delete_key(root, target_parent, "__move_staging__");
    let _ = delete_key(root, target_parent, "__move_legacy__");
    Ok(())
}

// ---------- 图标提取 ----------

/// 从 HICON 绘制 PNG 字节（复用 startup_manager 的实现逻辑）
#[cfg(target_os = "windows")]
fn draw_hicon_to_png(hicon: *mut std::ffi::c_void, size: i32) -> Option<Vec<u8>> {
    use windows_sys::Win32::Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC,
        SelectObject, BITMAPINFO,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::DrawIconEx;

    unsafe {
        let hdc_screen = GetDC(std::ptr::null_mut());
        if hdc_screen.is_null() {
            return None;
        }
        let hdc = CreateCompatibleDC(hdc_screen);
        if hdc.is_null() {
            ReleaseDC(std::ptr::null_mut(), hdc_screen);
            return None;
        }

        let mut bmi: BITMAPINFO = std::mem::zeroed();
        bmi.bmiHeader.biSize =
            std::mem::size_of::<windows_sys::Win32::Graphics::Gdi::BITMAPINFOHEADER>() as u32;
        bmi.bmiHeader.biWidth = size;
        bmi.bmiHeader.biHeight = -size;
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = 0;

        let mut bits: *mut std::ffi::c_void = std::ptr::null_mut();
        let hbmp = CreateDIBSection(hdc, &bmi, 0, &mut bits, std::ptr::null_mut(), 0);
        if hbmp.is_null() || bits.is_null() {
            DeleteDC(hdc);
            ReleaseDC(std::ptr::null_mut(), hdc_screen);
            return None;
        }

        let old = SelectObject(hdc, hbmp);
        DrawIconEx(
            hdc,
            0,
            0,
            hicon,
            size,
            size,
            0,
            std::ptr::null_mut(),
            0x0003,
        );

        let total = (size * size * 4) as usize;
        let src = std::slice::from_raw_parts(bits as *const u8, total);
        let mut rgba = Vec::with_capacity(total);
        for i in 0..(size * size) as usize {
            rgba.push(src[i * 4 + 2]);
            rgba.push(src[i * 4 + 1]);
            rgba.push(src[i * 4]);
            rgba.push(src[i * 4 + 3]);
        }

        SelectObject(hdc, old);
        DeleteObject(hbmp);
        DeleteDC(hdc);
        ReleaseDC(std::ptr::null_mut(), hdc_screen);

        let img = image::RgbaImage::from_raw(size as u32, size as u32, rgba)?;
        let mut out = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut out, image::ImageFormat::Png)
            .ok()?;
        Some(out.into_inner())
    }
}

/// 从 exe/dll 指定索引提取图标并返回 data URI
fn extract_icon_by_index(file_path: &str, icon_index: i32) -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        let wide: Vec<u16> = file_path.encode_utf16().chain(std::iter::once(0)).collect();

        let size = 64i32;
        let mut hicon: *mut std::ffi::c_void = std::ptr::null_mut();
        let bytes = unsafe {
            let hr = SHDefExtractIconW(
                wide.as_ptr(),
                icon_index,
                0,
                &mut hicon,
                std::ptr::null_mut(),
                size as u32,
            );
            if hr == 0 && !hicon.is_null() {
                let result = draw_hicon_to_png(hicon, size);
                DestroyIcon(hicon);
                result
            } else {
                None
            }
        };

        if let Some(png_bytes) = bytes {
            let b64 = base64::engine::general_purpose::STANDARD.encode(&png_bytes);
            return Some(format!("data:image/png;base64,{b64}"));
        }
        None
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (file_path, icon_index);
        None
    }
}

// ---------- 右键菜单 ----------

/// 从注册表 Icon 值解析出文件路径和图标索引
/// 格式: "C:\path\to\file.exe,0" 或 "C:\path\to\file.dll,-100" 或 "@dll,-id"
fn parse_icon_value(raw: &str) -> Option<(String, i32)> {
    let expanded = expand_env_vars(raw).trim().to_string();
    if expanded.is_empty() {
        return None;
    }
    // 处理 @dll,-id 间接字符串格式
    if expanded.starts_with('@') {
        if let Some(resolved) = sh_load_indirect(&expanded) {
            return parse_icon_value(&resolved);
        }
        return None;
    }
    // 分离路径和索引（最后一个逗号分隔）
    if let Some(pos) = expanded.rfind(',') {
        let path = expanded[..pos].trim().to_string();
        let index_str = expanded[pos + 1..].trim().to_string();
        if let Ok(index) = index_str.parse::<i32>() {
            return Some((path, index));
        }
        // 索引解析失败，尝试只用路径
        return Some((expanded, 0));
    }
    // 无逗号，整个字符串就是路径
    Some((expanded, 0))
}

pub const READ_ONLY_REASON_PACKAGED_COM: &str = "packaged_com";
pub const READ_ONLY_REASON_PROGRAM_BUILTIN: &str = "program_builtin";

#[derive(Clone, Copy)]
struct AssociationSpec {
    path: &'static str,
    category: &'static str,
}

const MENU_ASSOCIATIONS: &[AssociationSpec] = &[
    AssociationSpec {
        path: "*",
        category: "file",
    },
    AssociationSpec {
        path: "Directory",
        category: "folder",
    },
    AssociationSpec {
        path: r"Directory\Background",
        category: "desktop",
    },
    AssociationSpec {
        path: "Drive",
        category: "drive",
    },
    AssociationSpec {
        path: "AllFilesystemObjects",
        category: "allFiles",
    },
    AssociationSpec {
        path: "Folder",
        category: "folder",
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RegistrationPathKind {
    VerbParent,
    ShellexParent,
    PackagedCom,
    CommandStore,
    Approved,
    Unsupported,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MoveDirection {
    Hide,
    Restore,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ContextMenuMovePlan {
    hive: String,
    source_parent: String,
    target_parent: String,
    key_name: String,
}

#[derive(Debug, Default, PartialEq, Eq)]
struct ComHandlerInfo {
    name: String,
    target: String,
}

#[derive(Debug, Default)]
struct ResolvedVerbInfo {
    name: String,
    command: String,
    icon: String,
    kind: String,
}

#[derive(Debug, Default)]
struct ShellexInfo {
    name: String,
    command: String,
    icon: String,
    clsid: String,
}

fn strip_prefix_ascii_ci<'a>(value: &'a str, prefix: &str) -> Option<&'a str> {
    let head = value.get(..prefix.len())?;
    if head.eq_ignore_ascii_case(prefix) {
        value.get(prefix.len()..)
    } else {
        None
    }
}

fn strip_classes_prefix(path: &str) -> &str {
    let trimmed = path.trim().trim_matches('\\');
    strip_prefix_ascii_ci(trimmed, r"Software\Classes\").unwrap_or(trimmed)
}

fn has_classes_prefix(path: &str) -> bool {
    let trimmed = path.trim().trim_matches('\\');
    strip_prefix_ascii_ci(trimmed, r"Software\Classes\").is_some()
}

fn join_classes_path(prefix: &str, relative: &str) -> String {
    let prefix = prefix.trim_matches('\\');
    let relative = relative.trim_matches('\\');
    match (prefix.is_empty(), relative.is_empty()) {
        (true, _) => relative.to_string(),
        (false, true) => prefix.to_string(),
        (false, false) => format!("{prefix}\\{relative}"),
    }
}

fn open_hive_root(hive: &str) -> Result<RegKey, String> {
    match hive {
        "HKCR" => Ok(RegKey::predef(HKEY_CLASSES_ROOT)),
        "HKCU" => Ok(RegKey::predef(HKEY_CURRENT_USER)),
        "HKLM" => Ok(RegKey::predef(HKEY_LOCAL_MACHINE)),
        other => Err(format!("Unsupported registry hive: {other}")),
    }
}

fn open_classes_root(hive: &str) -> Result<(RegKey, &'static str), String> {
    match hive {
        "HKCR" => Ok((RegKey::predef(HKEY_CLASSES_ROOT), "")),
        "HKCU" => Ok((RegKey::predef(HKEY_CURRENT_USER), r"Software\Classes")),
        "HKLM" => Ok((RegKey::predef(HKEY_LOCAL_MACHINE), r"Software\Classes")),
        other => Err(format!("Unsupported registry hive: {other}")),
    }
}

fn classify_registration_path(path: &str) -> RegistrationPathKind {
    let rel = strip_classes_prefix(path);
    let rel = strip_prefix_ascii_ci(rel, r"Software\").unwrap_or(rel);
    let rel = rel.to_ascii_lowercase();
    if rel == "packagedcom" || rel.starts_with(r"packagedcom\") {
        return RegistrationPathKind::PackagedCom;
    }
    if rel == r"microsoft\windows\currentversion\explorer\commandstore\shell"
        || rel.starts_with(r"microsoft\windows\currentversion\explorer\commandstore\shell\")
    {
        return RegistrationPathKind::CommandStore;
    }
    if rel == r"microsoft\windows\currentversion\shell extensions\approved"
        || rel.starts_with(r"microsoft\windows\currentversion\shell extensions\approved\")
    {
        return RegistrationPathKind::Approved;
    }
    for assoc in MENU_ASSOCIATIONS {
        let base = assoc.path.to_ascii_lowercase();
        if rel == format!(r"{base}\shell") {
            return RegistrationPathKind::VerbParent;
        }
        if rel == format!(r"{base}\shellex\contextmenuhandlers") {
            return RegistrationPathKind::ShellexParent;
        }
    }
    RegistrationPathKind::Unsupported
}

fn normalize_clsid(raw: &str) -> String {
    let mut normalized = raw.trim().trim_matches('"').trim().to_ascii_lowercase();
    while normalized.ends_with('-') {
        normalized.pop();
    }
    if normalized.ends_with('}') {
        let mut without_close = normalized[..normalized.len() - 1].to_string();
        while without_close.ends_with('-') {
            without_close.pop();
        }
        without_close.push('}');
        normalized = without_close;
    }
    normalized
}

/// 去花括号、去尾横杠并小写的比对键，用于注册表 CLSID 与 Manifest Verb Clsid 跨格式对照。
fn clsid_key(raw: &str) -> String {
    let body = normalize_clsid(raw);
    let body = body.strip_prefix('{').unwrap_or(&body);
    let body = body.strip_suffix('}').unwrap_or(body);
    body.to_string()
}

fn is_clsid_like(raw: &str) -> bool {
    let normalized = normalize_clsid(raw);
    let body = normalized.strip_prefix('{').unwrap_or(&normalized);
    let body = body.strip_suffix('}').unwrap_or(body);
    let parts: Vec<&str> = body.split('-').collect();
    let expected = [8usize, 4, 4, 4, 12];
    parts.len() == expected.len()
        && parts.iter().zip(expected).all(|(part, len)| {
            part.len() == len && part.bytes().all(|b| b.is_ascii_hexdigit())
        })
}

fn friendly_or_empty(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let resolved = friendly_name(trimmed);
    if resolved.trim_start().starts_with('@') {
        String::new()
    } else {
        resolved
    }
}

fn first_nonempty(values: &[String]) -> String {
    values
        .iter()
        .find(|value| !value.trim().is_empty())
        .cloned()
        .unwrap_or_default()
}

fn package_label(package_name: &str) -> String {
    let base = package_name.split('_').next().unwrap_or(package_name).trim();
    if base.is_empty() {
        package_name.trim().to_string()
    } else {
        base.to_string()
    }
}

fn verb_kind_for(explorer_command_handler: &str) -> &'static str {
    if explorer_command_handler.trim().is_empty() {
        "verb"
    } else {
        "program"
    }
}

fn load_approved_handlers() -> HashMap<String, String> {
    let mut approved = HashMap::new();
    // HKLM 先读、HKCU 后读，让当前用户自己的 Approved 描述覆盖机器级。
    for hive in ["HKLM", "HKCU"] {
        let Ok(root) = open_hive_root(hive) else {
            continue;
        };
        let path = r"Software\Microsoft\Windows\CurrentVersion\Shell Extensions\Approved";
        let Ok(key) = root.open_subkey_with_flags(path, KEY_READ) else {
            continue;
        };
        for (clsid, _) in key.enum_values().flatten() {
            if let Ok(label) = key.get_value::<String, _>(&clsid) {
                let normalized = normalize_clsid(&clsid);
                let label = friendly_or_empty(&label);
                if !normalized.is_empty() && !label.is_empty() {
                    approved.insert(normalized, label);
                }
            }
        }
    }
    approved
}

/// 系统 Shell 扩展屏蔽键（当前用户级，免管理员）。
/// MSIX/打包应用的右键菜单扩展在此键登记 `{CLSID}` 字符串值即可被资源管理器屏蔽。
const BLOCKED_EXTENSIONS_PATH: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Shell Extensions\Blocked";

/// 读取 HKCU + HKLM 两处 Blocked 键里已被屏蔽的 CLSID（归一化小写集合）。
fn load_blocked_clsids() -> HashSet<String> {
    let mut blocked = HashSet::new();
    for hive in ["HKCU", "HKLM"] {
        let Ok(root) = open_hive_root(hive) else {
            continue;
        };
        let Ok(key) = root.open_subkey_with_flags(BLOCKED_EXTENSIONS_PATH, KEY_READ) else {
            continue;
        };
        for (clsid, _) in key.enum_values().flatten() {
            let normalized = normalize_clsid(&clsid);
            if !normalized.is_empty() {
                blocked.insert(normalized);
            }
        }
    }
    blocked
}

fn is_clsid_blocked(clsid: &str, blocked: &HashSet<String>) -> bool {
    blocked.contains(&normalize_clsid(clsid))
}

/// 把 CLSID 规整为 Blocked 键里带花括号的标准值名（hex 大写）。
fn blocked_value_name(clsid: &str) -> Result<String, String> {
    if !is_clsid_like(clsid) {
        return Err(format!("Invalid CLSID: {clsid}"));
    }
    let body = clsid
        .trim()
        .trim_matches('"')
        .trim_matches('{')
        .trim_matches('}');
    let upper: Vec<String> = body.split('-').map(|part| part.to_uppercase()).collect();
    Ok(format!("{{{}}}", upper.join("-")))
}

/// 写入/移除当前用户级 Shell 扩展屏蔽项。
/// 禁用：在 HKCU Blocked 键创建 `{CLSID}` 字符串值；恢复：删除该值（机器级 HKLM 屏蔽不改动）。
fn set_packaged_blocked(clsid: &str, blocked: bool) -> Result<(), String> {
    let value_name = blocked_value_name(clsid)?;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let key = ensure_subkey(
        &hkcu,
        BLOCKED_EXTENSIONS_PATH,
        KEY_SET_VALUE | KEY_CREATE_SUB_KEY | KEY_READ,
    )?;
    if blocked {
        key.set_value::<String, _>(&value_name, &String::new())
            .map_err(|e| format!("Failed to block {value_name}: {e}"))?;
    } else {
        // 值不存在即视为已恢复，删除失败不阻塞。
        let _ = key.delete_value(&value_name);
    }
    Ok(())
}

/// MSIX/打包应用安装目录根（包全名即注册表 Package 键名）。
const PACKAGED_APPX_ROOT: &str = r"C:\Program Files\WindowsApps";

/// 从 Manifest XML 文本提取 `windows.fileExplorerContextMenus` 段声明的菜单 Verb CLSID（去花括号小写键）。
/// 仅取该 Extension 段内的 Clsid，避免混入 `windows.comServer` 等后台 COM 服务类。
fn extract_manifest_menu_clsids(xml: &str) -> HashSet<String> {
    static CLSID_RE: OnceLock<Regex> = OnceLock::new();
    let clsid_re = CLSID_RE.get_or_init(|| {
        Regex::new(r#"Clsid="([0-9A-Fa-f-]{36})""#).expect("valid CLSID regex")
    });
    // 定位右键菜单扩展段；找不到该节点时回退全文件（容错旧清单）。
    let window = match xml.find("windows.fileExplorerContextMenus") {
        Some(idx) => {
            let rest = &xml[idx..];
            let end = rest
                .find("</desktop4:Extension>")
                .or_else(|| rest.find("</desktop5:Extension>"))
                .map(|e| e + "</desktop4:Extension>".len())
                .unwrap_or_else(|| rest.len());
            &rest[..end]
        }
        None => xml,
    };
    let mut out = HashSet::new();
    for cap in clsid_re.captures_iter(window) {
        if let Some(m) = cap.get(1) {
            out.insert(clsid_key(m.as_str()));
        }
    }
    out
}

/// 读取包 `InstallLocation\AppxManifest.xml` 并解析菜单 Verb CLSID；Manifest 不可读时返回空集合。
fn read_manifest_menu_clsids(package_full_name: &str) -> HashSet<String> {
    extract_manifest_menu_clsids(&read_package_manifest_xml(package_full_name))
}

/// 读取包 `InstallLocation\AppxManifest.xml` 原文；不可读时返回空字符串。
fn read_package_manifest_xml(package_full_name: &str) -> String {
    let path = format!(r"{}\{}\AppxManifest.xml", PACKAGED_APPX_ROOT, package_full_name);
    std::fs::read_to_string(&path).unwrap_or_default()
}

/// 从 Manifest `<Properties><DisplayName>` 提取包级友好显示名（如 ChatGPT），
/// 跳过 `ms-resource:` / 未解析 `@` 资源引用，避免把资源键名展示给用户。
fn extract_manifest_display_name(xml: &str) -> String {
    if xml.is_empty() {
        return String::new();
    }
    static DISPLAY_NAME_RE: OnceLock<Regex> = OnceLock::new();
    let re = DISPLAY_NAME_RE.get_or_init(|| {
        Regex::new(r"(?s)<Properties[^>]*>.*?<DisplayName>([^<]*)</DisplayName>")
            .expect("valid DisplayName regex")
    });
    let Some(cap) = re.captures(xml) else {
        return String::new();
    };
    let raw = cap
        .get(1)
        .map(|m| m.as_str())
        .unwrap_or("")
        .trim()
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'");
    let lower = raw.trim().to_ascii_lowercase();
    if raw.is_empty() || lower.starts_with("ms-resource:") {
        return String::new();
    }
    friendly_or_empty(&raw)
}

fn resolve_com_handler(clsid: &str, approved: &HashMap<String, String>) -> ComHandlerInfo {
    let raw = clsid.trim().trim_matches('"').trim();
    let normalized = normalize_clsid(raw);
    let mut info = ComHandlerInfo {
        name: approved.get(&normalized).cloned().unwrap_or_default(),
        target: String::new(),
    };
    if raw.is_empty() {
        return info;
    }

    let mut candidates = vec![raw.to_string()];
    if !normalized.is_empty() && !normalized.eq_ignore_ascii_case(raw) {
        candidates.push(normalized);
    }

    let hkcr = RegKey::predef(HKEY_CLASSES_ROOT);
    for candidate in candidates {
        let Ok(class_key) =
            hkcr.open_subkey_with_flags(format!(r"CLSID\{candidate}"), KEY_READ)
        else {
            continue;
        };
        if info.name.is_empty() {
            let default_name = read_string(&class_key, "").trim().to_string();
            if !default_name.is_empty() && !is_internal_name(&default_name) {
                info.name = friendly_or_empty(&default_name);
            }
        }
        if let Ok(inproc) = class_key.open_subkey_with_flags("InprocServer32", KEY_READ) {
            let dll = read_string(&inproc, "").trim().to_string();
            if !dll.is_empty() {
                info.target = expand_env_vars(&dll);
                break;
            }
        }
        if let Ok(local) = class_key.open_subkey_with_flags("LocalServer32", KEY_READ) {
            let executable = read_string(&local, "").trim().to_string();
            if !executable.is_empty() {
                info.target = expand_env_vars(&executable);
            }
        }
        break;
    }
    info
}

fn resolve_verb_info(
    root: &RegKey,
    verb: &str,
    approved: &HashMap<String, String>,
) -> ResolvedVerbInfo {
    let mut name = String::new();
    let mut command = String::new();
    let mut icon = String::new();
    let mut kind = "verb".to_string();
    if let Ok(key) = root.open_subkey_with_flags(verb, KEY_READ) {
        let def = read_string(&key, "").trim().to_string();
        if !def.is_empty() && !def.eq_ignore_ascii_case("(default)") {
            name = friendly_name(&def);
        } else {
            let mui = read_string(&key, "MUIVerb").trim().to_string();
            if !mui.is_empty() {
                name = friendly_name(&mui);
            }
        }
        if let Ok(cmd) = key.open_subkey_with_flags("command", KEY_READ) {
            command = read_string(&cmd, "").trim().to_string();
        }
        let explorer_handler = read_string(&key, "ExplorerCommandHandler").trim().to_string();
        kind = verb_kind_for(&explorer_handler).to_string();
        if !explorer_handler.is_empty() {
            let com = resolve_com_handler(&explorer_handler, approved);
            if name.trim().is_empty() {
                name = com.name;
            }
            if !com.target.is_empty() {
                command = com.target;
            } else if command.is_empty() {
                command = explorer_handler;
            }
        }
        // 读取 Icon 值
        let icon_raw = read_string(&key, "Icon").trim().to_string();
        if !icon_raw.is_empty() {
            if let Some((path, index)) = parse_icon_value(&icon_raw) {
                if let Some(data_uri) = extract_icon_by_index(&path, index) {
                    icon = data_uri;
                }
            }
        }
    }
    ResolvedVerbInfo {
        name,
        command,
        icon,
        kind,
    }
}

fn resolve_shellex_info(
    handlers: &RegKey,
    handler_name: &str,
    approved: &HashMap<String, String>,
) -> ShellexInfo {
    let mut raw_clsid = String::new();
    let mut icon = String::new();
    if let Ok(key) = handlers.open_subkey_with_flags(handler_name, KEY_READ) {
        raw_clsid = read_string(&key, "")
            .trim()
            .trim_matches('"')
            .trim()
            .to_string();
        if raw_clsid.is_empty() && is_clsid_like(handler_name) {
            raw_clsid = handler_name.to_string();
        }
        let icon_raw = read_string(&key, "Icon").trim().to_string();
        if !icon_raw.is_empty() {
            if let Some((path, index)) = parse_icon_value(&icon_raw) {
                if let Some(data_uri) = extract_icon_by_index(&path, index) {
                    icon = data_uri;
                }
            }
        }
    }

    let com = resolve_com_handler(&raw_clsid, approved);
    let name = first_nonempty(&[
        com.name,
        raw_clsid.clone(),
        handler_name.to_string(),
    ]);
    let command = first_nonempty(&[com.target, raw_clsid.clone()]);
    ShellexInfo {
        name,
        command,
        icon,
        clsid: raw_clsid,
    }
}

fn read_only_decision(kind: &str, reg_path: &str) -> (bool, &'static str) {
    let path_kind = classify_registration_path(reg_path);
    if kind.eq_ignore_ascii_case("packaged") || path_kind == RegistrationPathKind::PackagedCom {
        (true, READ_ONLY_REASON_PACKAGED_COM)
    } else if path_kind == RegistrationPathKind::CommandStore
        || path_kind == RegistrationPathKind::Approved
    {
        (true, READ_ONLY_REASON_PROGRAM_BUILTIN)
    } else {
        (false, "")
    }
}

fn item_dedupe_identity(item: &ContextMenuItem) -> String {
    format!(
        "{}\x1f{}\x1f{}\x1f{}\x1f{}",
        strip_classes_prefix(&item.reg_path).to_ascii_lowercase(),
        item.kind.to_ascii_lowercase(),
        item.verb.to_ascii_lowercase(),
        item.command.to_ascii_lowercase(),
        item.is_hidden
    )
}

fn is_internal_move_key(name: &str) -> bool {
    name.eq_ignore_ascii_case("__move_staging__") || name.eq_ignore_ascii_case("__move_legacy__")
}

/// 扫描一个关联类下的 shell verb（可见 + 隐藏）
fn scan_verbs_in_path(
    root: &RegKey,
    visible_path: &str,
    hidden_path: &str,
    hive: &str,
    category: &str,
    approved: &HashMap<String, String>,
    items: &mut Vec<ContextMenuItem>,
) {
    let mut seen = HashSet::new();
    for (scan_path, is_hidden) in [(visible_path, false), (hidden_path, true)] {
        let Ok(shell) = root.open_subkey_with_flags(scan_path, KEY_READ) else {
            continue;
        };
        for verb in shell.enum_keys().flatten() {
            if is_internal_move_key(&verb) {
                continue;
            }
            if !seen.insert(verb.to_ascii_lowercase()) {
                continue;
            }
            let info = resolve_verb_info(&shell, &verb, approved);
            let (read_only, read_only_reason) = read_only_decision(&info.kind, visible_path);
            items.push(ContextMenuItem {
                name: if info.name.is_empty() {
                    verb.clone()
                } else {
                    info.name
                },
                verb,
                command: info.command,
                hive: hive.to_string(),
                category: category.to_string(),
                reg_path: visible_path.to_string(),
                icon: info.icon,
                is_hidden,
                kind: info.kind,
                read_only,
                read_only_reason: read_only_reason.to_string(),
            });
        }
    }
}

/// 扫描一个关联类下的 shellex ContextMenuHandlers（可见 + 隐藏）
fn scan_shellex_in_path(
    root: &RegKey,
    visible_path: &str,
    hidden_path: &str,
    hive: &str,
    category: &str,
    approved: &HashMap<String, String>,
    clsid_categories: &mut HashMap<String, String>,
    items: &mut Vec<ContextMenuItem>,
) {
    let mut seen = HashSet::new();
    for (scan_path, is_hidden) in [(visible_path, false), (hidden_path, true)] {
        let Ok(handlers) = root.open_subkey_with_flags(scan_path, KEY_READ) else {
            continue;
        };
        for handler_name in handlers.enum_keys().flatten() {
            if is_internal_move_key(&handler_name) {
                continue;
            }
            if !seen.insert(handler_name.to_ascii_lowercase()) {
                continue;
            }
            let info = resolve_shellex_info(&handlers, &handler_name, approved);
            let normalized_clsid = normalize_clsid(&info.clsid);
            if !normalized_clsid.is_empty() {
                clsid_categories
                    .entry(normalized_clsid)
                    .or_insert_with(|| category.to_string());
            }
            let (read_only, read_only_reason) =
                read_only_decision("shellex", visible_path);
            items.push(ContextMenuItem {
                name: if info.name.is_empty() {
                    handler_name.clone()
                } else {
                    info.name
                },
                verb: handler_name,
                command: info.command,
                hive: hive.to_string(),
                category: category.to_string(),
                reg_path: visible_path.to_string(),
                icon: info.icon,
                is_hidden,
                kind: "shellex".to_string(),
                read_only,
                read_only_reason: read_only_reason.to_string(),
            });
        }
    }
}

fn scan_classes_root(
    hive: &str,
    approved: &HashMap<String, String>,
    clsid_categories: &mut HashMap<String, String>,
    items: &mut Vec<ContextMenuItem>,
) -> Result<(), String> {
    let (root, prefix) = open_classes_root(hive)?;
    for assoc in MENU_ASSOCIATIONS {
        let visible_shell = join_classes_path(prefix, &format!(r"{}\shell", assoc.path));
        let hidden_shell = join_classes_path(prefix, &format!(r"{}\shell_hidden", assoc.path));
        scan_verbs_in_path(
            &root,
            &visible_shell,
            &hidden_shell,
            hive,
            assoc.category,
            approved,
            items,
        );

        let visible_shellex = join_classes_path(
            prefix,
            &format!(r"{}\shellex\ContextMenuHandlers", assoc.path),
        );
        let hidden_shellex = join_classes_path(
            prefix,
            &format!(r"{}\shellex\ContextMenuHandlers_hidden", assoc.path),
        );
        scan_shellex_in_path(
            &root,
            &visible_shellex,
            &hidden_shellex,
            hive,
            assoc.category,
            approved,
            clsid_categories,
            items,
        );
    }
    Ok(())
}

fn scan_packaged_com(
    approved: &HashMap<String, String>,
    items: &mut Vec<ContextMenuItem>,
) {
    let blocked = load_blocked_clsids();
    let package_root_path = r"Software\Classes\PackagedCom\Package";
    for hive in ["HKCU", "HKLM"] {
        let Ok(root) = open_hive_root(hive) else {
            continue;
        };
        let Ok(package_root) = root.open_subkey_with_flags(package_root_path, KEY_READ) else {
            continue;
        };
        for package_name in package_root.enum_keys().flatten() {
            let Ok(package_key) = package_root.open_subkey_with_flags(&package_name, KEY_READ)
            else {
                continue;
            };
            let Ok(class_root) = package_key.open_subkey_with_flags("Class", KEY_READ) else {
                continue;
            };
            // 以包 Manifest 的 fileExplorerContextMenus 段为准：仅保留菜单 Verb 声明的 CLSID，
            // 过滤 windows.comServer 等后台 COM 服务类噪音；Manifest 不可读时不列该包。
            let manifest_xml = read_package_manifest_xml(&package_name);
            let menu_clsids = extract_manifest_menu_clsids(&manifest_xml);
            let manifest_display = extract_manifest_display_name(&manifest_xml);
            let package_display = package_label(&package_name);
            let install_root = format!(r"{}\{}", PACKAGED_APPX_ROOT, package_name);
            let install_root_exists = std::path::Path::new(&install_root).is_dir();
            let resolve_packaged_path = |raw: &str| -> String {
                if raw.is_empty()
                    || raw.contains(":\\")
                    || raw.starts_with(r"\\")
                    || raw.starts_with('/')
                    || !install_root_exists
                {
                    return raw.to_string();
                }
                format!(r"{}\{}", install_root, raw.trim_start_matches(['\\', '/']))
            };
            for clsid in class_root.enum_keys().flatten() {
                let Ok(class_key) = class_root.open_subkey_with_flags(&clsid, KEY_READ) else {
                    continue;
                };
                if !menu_clsids.contains(&clsid_key(&clsid)) {
                    continue;
                }
                let dll_path = expand_env_vars(read_string(&class_key, "DllPath").trim());
                // ServerId 在 Windows 10/11 PackagedCom 下通常为 REG_DWORD（如 0），必须兼容数值读取。
                let server_id = read_string_or_dword(&class_key, "ServerId");
                let (server_display, server_executable) = if server_id.is_empty() {
                    (String::new(), String::new())
                } else {
                    package_key
                        .open_subkey_with_flags(format!(r"Server\{server_id}"), KEY_READ)
                        .map(|server| {
                            let display = first_nonempty(&[
                                friendly_or_empty(&read_string(&server, "DisplayName")),
                                friendly_or_empty(&read_string(
                                    &server,
                                    "ApplicationDisplayName",
                                )),
                            ]);
                            let executable =
                                expand_env_vars(read_string(&server, "Executable").trim());
                            (display, executable)
                        })
                        .unwrap_or_default()
                };

                let normalized_clsid = normalize_clsid(&clsid);
                let approved_name = approved
                    .get(&normalized_clsid)
                    .cloned()
                    .unwrap_or_default();
                // 优先使用对应 COM Server 的 DisplayName（如 ChatGPT），其次包级友好名与 Approved 名。
                let name = first_nonempty(&[
                    server_display,
                    manifest_display.clone(),
                    approved_name,
                    package_display.clone(),
                    clsid.clone(),
                ]);
                let resolved_dll = resolve_packaged_path(&dll_path);
                let resolved_server_exe = resolve_packaged_path(&server_executable);
                let command = first_nonempty(&[
                    resolved_dll,
                    resolved_server_exe,
                    clsid.clone(),
                ]);
                let category = "uwp".to_string();
                let is_hidden = is_clsid_blocked(&clsid, &blocked);
                items.push(ContextMenuItem {
                    name,
                    verb: clsid,
                    command,
                    hive: hive.to_string(),
                    category,
                    reg_path: format!(r"{}\{}\Class", package_root_path, package_name),
                    icon: String::new(),
                    is_hidden,
                    kind: "packaged".to_string(),
                    // 打包应用的菜单扩展走当前用户级 Blocked 键屏蔽，可在本工具内禁用/恢复。
                    read_only: false,
                    read_only_reason: String::new(),
                });
            }
        }
    }
}

/// 扫描系统右键菜单：静态 verb、ExplorerCommandHandler、shellex COM 扩展、
/// PackagedCom（Windows 11 包/稀疏包）以及 Approved 元数据关联。
#[tauri::command]
pub async fn scan_context_menu_items() -> Result<Vec<ContextMenuItem>, String> {
    let approved = load_approved_handlers();
    let mut clsid_categories = HashMap::new();
    let mut items: Vec<ContextMenuItem> = Vec::new();
    let mut raw_identities: HashSet<String> = HashSet::new();

    // HKCU/HKLM 分开保留，便于用户区分当前用户项与机器级项。
    for hive in ["HKCU", "HKLM"] {
        let before = items.len();
        let _ = scan_classes_root(
            hive,
            &approved,
            &mut clsid_categories,
            &mut items,
        );
        for item in &items[before..] {
            raw_identities.insert(item_dedupe_identity(item));
        }
    }

    // HKCR 是 HKCU/HKLM 的合并视图；只补充原始 hive 中没出现的条目，避免重复三份。
    let mut hkcr_items = Vec::new();
    let _ = scan_classes_root(
        "HKCR",
        &approved,
        &mut clsid_categories,
        &mut hkcr_items,
    );
    for item in hkcr_items {
        if !raw_identities.contains(&item_dedupe_identity(&item)) {
            items.push(item);
        }
    }

    scan_packaged_com(&approved, &mut items);

    let mut seen = HashSet::new();
    items.retain(|item| {
        seen.insert(format!(
            "{}\x1f{}",
            item.hive,
            item_dedupe_identity(item)
        ))
    });
    Ok(items)
}

fn validate_context_menu_key_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('\\')
        || trimmed.contains('/')
        || trimmed.contains('\0')
    {
        return Err("Invalid context menu key name".to_string());
    }
    Ok(trimmed.to_string())
}

fn hidden_parent_for(
    visible_parent: &str,
    path_kind: RegistrationPathKind,
) -> Result<String, String> {
    let trimmed = visible_parent.trim().trim_matches('\\');
    let (parent, leaf) = trimmed
        .rsplit_once('\\')
        .ok_or_else(|| format!("Invalid context menu path '{visible_parent}'"))?;
    match path_kind {
        RegistrationPathKind::VerbParent if leaf.eq_ignore_ascii_case("shell") => {
            Ok(format!(r"{}\shell_hidden", parent))
        }
        RegistrationPathKind::ShellexParent
            if leaf.eq_ignore_ascii_case("ContextMenuHandlers") =>
        {
            Ok(format!(r"{}\ContextMenuHandlers_hidden", parent))
        }
        _ => Err(format!("Unsupported context menu path '{visible_parent}'")),
    }
}

/// 纯逻辑校验隐藏/恢复目标：只读项、PackagedCom、共享程序级命令以及
/// 不匹配 hive 前缀的路径都会在触碰注册表前被拒绝。
fn plan_context_menu_move(
    item: &ContextMenuItem,
    direction: MoveDirection,
) -> Result<ContextMenuMovePlan, String> {
    if item.read_only {
        let reason = if item.read_only_reason.trim().is_empty() {
            "read_only"
        } else {
            item.read_only_reason.trim()
        };
        return Err(format!(
            "只读右键菜单项不能通过注册表修改（{reason}），请在对应应用内关闭"
        ));
    }

    let hive = item.hive.trim().to_ascii_uppercase();
    let kind = if item.kind.trim().is_empty() {
        "verb".to_string()
    } else {
        item.kind.trim().to_ascii_lowercase()
    };

    let visible_parent = item.reg_path.trim().trim_matches('\\');
    let with_classes_prefix = has_classes_prefix(visible_parent);
    match hive.as_str() {
        "HKCR" => {
            if with_classes_prefix {
                return Err("HKCR context menu path must not include Software\\Classes".to_string());
            }
        }
        "HKCU" | "HKLM" => {
            if !with_classes_prefix {
                return Err(format!(
                    "{hive} context menu path must start with Software\\Classes"
                ));
            }
        }
        _ => return Err(format!("Unsupported registry hive: {hive}")),
    }

    let path_kind = classify_registration_path(visible_parent);
    match path_kind {
        RegistrationPathKind::VerbParent if kind == "verb" || kind == "program" => {}
        RegistrationPathKind::ShellexParent if kind == "shellex" => {}
        RegistrationPathKind::PackagedCom => {
            return Err(format!(
                "只读右键菜单项不能通过注册表修改（{READ_ONLY_REASON_PACKAGED_COM}），请在对应应用内关闭"
            ));
        }
        RegistrationPathKind::CommandStore | RegistrationPathKind::Approved => {
            return Err(format!(
                "只读右键菜单项不能通过注册表修改（{READ_ONLY_REASON_PROGRAM_BUILTIN}），请在对应应用内关闭"
            ));
        }
        _ => {
            return Err(format!(
                "Unsupported context menu path '{visible_parent}'"
            ));
        }
    }

    let key_name = validate_context_menu_key_name(&item.verb)?;
    let hidden_parent = hidden_parent_for(visible_parent, path_kind)?;
    let (source_parent, target_parent) = match direction {
        MoveDirection::Hide => (visible_parent.to_string(), hidden_parent),
        MoveDirection::Restore => (hidden_parent, visible_parent.to_string()),
    };
    Ok(ContextMenuMovePlan {
        hive,
        source_parent,
        target_parent,
        key_name,
    })
}

fn execute_context_menu_move(
    item: &ContextMenuItem,
    direction: MoveDirection,
) -> Result<bool, String> {
    // 打包应用（MSIX/稀疏包）的菜单扩展：无独立可移动的注册表子树，
    // 走当前用户级 Blocked 键屏蔽/恢复，不进入注册表子树移动计划。
    if item.kind.trim().eq_ignore_ascii_case("packaged") {
        let blocked = matches!(direction, MoveDirection::Hide);
        set_packaged_blocked(&item.verb, blocked)?;
        return Ok(true);
    }
    let plan = plan_context_menu_move(item, direction)?;
    let root = open_hive_root(&plan.hive)?;
    // 两阶段移动：先校验源可读并复制到暂存、暂存旧目标，再替换目标；
    // 复制失败时回滚旧目标，避免备份未恢复、目标已被先删导致条目丢失。
    move_key_two_phase(
        &root,
        &plan.source_parent,
        &plan.target_parent,
        &plan.key_name,
    )?;
    Ok(true)
}

/// 隐藏：把 verb 移到 shell_hidden，或把 shellex handler 移到
/// ContextMenuHandlers_hidden。PackagedCom/只读项会在写注册表前被拒绝。
#[tauri::command]
pub async fn hide_context_menu_item(item: ContextMenuItem) -> Result<bool, String> {
    execute_context_menu_move(&item, MoveDirection::Hide)
}

/// 恢复：从对应的 hidden 备份键两阶段移回原位置。
#[tauri::command]
pub async fn restore_context_menu_item(item: ContextMenuItem) -> Result<bool, String> {
    execute_context_menu_move(&item, MoveDirection::Restore)
}

// ---------- 卸载清理（可复用常量 + 一次性清理函数） ----------
// 卸载器是独立 crate（uninstaller/），无法直接引用本模块，因此这里同时提供
// 「常量」与「清理函数」：常量作为唯一事实来源（卸载器按同样内容复制一份），
// 函数供主程序（如运行库修复/托盘退出）复用。

/// 本产品在 HKLM\SOFTWARE\Classes 下登记的右键菜单项：(相对路径, 默认值 CLSID)。
/// 来源 aq_registry/addCopyMoveContextMenu.reg（Windows 内置 Copy To / Move To Shell 扩展）。
/// 卸载时不清会留下两项点了没反应的「复制到文件夹/移动到文件夹」，或指向已删除的程序。
#[allow(dead_code)]
pub const APP_CONTEXT_MENU_ENTRIES: &[(&str, &str)] = &[
    (
        r"AllFilesystemObjects\shellex\ContextMenuHandlers\Copy To",
        "{C2FBB630-2971-11D1-A18C-00C04FD75D13}",
    ),
    (
        r"AllFilesystemObjects\shellex\ContextMenuHandlers\Move To",
        "{C2FBB631-2971-11D1-A18C-00C04FD75D13}",
    ),
];

/// 「隐藏右键菜单项」功能会把这些关联键下的 verb 搬到 shell_hidden，
/// shellex handler 搬到 ContextMenuHandlers_hidden。
/// 卸载时必须还原并清掉备份键，否则用户被隐藏的右键项永久回不来。
#[allow(dead_code)]
pub const APP_CONTEXT_MENU_SHELL_HIDDEN_ROOTS: &[&str] = &[
    "*",
    "Directory",
    r"Directory\Background",
    "Drive",
    "AllFilesystemObjects",
    "Folder",
];

fn delete_full_path(root: &RegKey, path: &str) -> Result<(), String> {
    let trimmed = path.trim().trim_matches('\\');
    let (parent, leaf) = trimmed
        .rsplit_once('\\')
        .ok_or_else(|| format!("Invalid registry path '{path}'"))?;
    delete_key(root, parent, leaf)
}

fn restore_hidden_items(
    root: &RegKey,
    hidden_path: &str,
    visible_path: &str,
) -> (usize, usize) {
    let Ok(hidden) = root.open_subkey_with_flags(hidden_path, KEY_READ) else {
        return (0, 0);
    };
    let names: Vec<String> = hidden
        .enum_keys()
        .flatten()
        .filter(|name| !is_internal_move_key(name))
        .collect();
    drop(hidden);
    if names.is_empty() {
        let _ = delete_full_path(root, hidden_path);
        return (0, 0);
    }
    if ensure_subkey(
        root,
        visible_path,
        KEY_SET_VALUE | KEY_CREATE_SUB_KEY | KEY_READ,
    )
    .is_err()
    {
        return (0, names.len());
    }

    let mut ok_count = 0usize;
    let mut fail_count = 0usize;
    for name in names {
        let visible_child = format!(r"{}\{}", visible_path, name);
        let hidden_child = format!(r"{}\{}", hidden_path, name);
        if root.open_subkey_with_flags(&visible_child, KEY_READ).is_ok()
            && delete_key(root, visible_path, &name).is_err()
        {
            fail_count += 1;
            continue;
        }
        let copied = copy_key_recursive(root, &hidden_child, root, &visible_child).is_ok();
        if copied && delete_key(root, hidden_path, &name).is_ok() {
            ok_count += 1;
        } else {
            fail_count += 1;
        }
    }

    let has_remaining = root
        .open_subkey_with_flags(hidden_path, KEY_READ)
        .ok()
        .map(|key| key.enum_keys().flatten().next().is_some())
        .unwrap_or(false);
    if !has_remaining {
        let _ = delete_full_path(root, hidden_path);
    }
    (ok_count, fail_count)
}

/// 卸载清理：删除本产品登记的右键菜单项，并把 HKCR/HKCU/HKLM 的
/// shell_hidden / ContextMenuHandlers_hidden 备份还原回原位置。
/// 返回 (处理成功数, 失败数)。删除严格校验默认值等于本产品写入的 CLSID，
/// 避免误删第三方同名项。
#[allow(dead_code)]
pub fn cleanup_context_menu_on_uninstall() -> (usize, usize) {
    let mut ok_count = 0usize;
    let mut fail_count = 0usize;

    // ① 删除本产品添加的右键菜单项
    match RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(r"SOFTWARE\Classes", KEY_ALL_ACCESS)
    {
        Ok(classes) => {
            for (sub, clsid) in APP_CONTEXT_MENU_ENTRIES {
                let (parent, leaf) = match sub.rfind('\\') {
                    Some(p) => (&sub[..p], &sub[p + 1..]),
                    None => ("", *sub),
                };
                let parent_key = match parent.is_empty() {
                    true => RegKey::predef(HKEY_LOCAL_MACHINE)
                        .open_subkey_with_flags(r"SOFTWARE\Classes", KEY_ALL_ACCESS),
                    false => classes.open_subkey_with_flags(parent, KEY_ALL_ACCESS),
                };
                let Ok(parent_key) = parent_key else {
                    continue; // 父键不存在 → 本来就没有登记，无需清理
                };
                // 精确判定：默认值仍是本产品的 CLSID 才删
                let is_ours = parent_key
                    .open_subkey_with_flags(leaf, KEY_READ)
                    .ok()
                    .and_then(|k| k.get_value::<String, _>("").ok())
                    .map(|v| v.eq_ignore_ascii_case(clsid))
                    .unwrap_or(false);
                if !is_ours {
                    continue;
                }
                match parent_key.delete_subkey_all(leaf) {
                    Ok(()) => ok_count += 1,
                    Err(_) => fail_count += 1,
                }
            }
        }
        Err(_) => fail_count += APP_CONTEXT_MENU_ENTRIES.len(),
    }

    // ② 还原 shell_hidden / ContextMenuHandlers_hidden 备份（HKCR + HKCU + HKLM）
    for hive in ["HKCR", "HKCU", "HKLM"] {
        let Ok(root) = open_hive_root(hive) else {
            fail_count += 1;
            continue;
        };
        let prefix = if hive == "HKCR" { "" } else { r"Software\Classes" };
        for assoc in APP_CONTEXT_MENU_SHELL_HIDDEN_ROOTS {
            let visible_shell = join_classes_path(prefix, &format!(r"{}\shell", assoc));
            let hidden_shell = join_classes_path(prefix, &format!(r"{}\shell_hidden", assoc));
            let (ok, fail) = restore_hidden_items(&root, &hidden_shell, &visible_shell);
            ok_count += ok;
            fail_count += fail;

            let visible_shellex = join_classes_path(
                prefix,
                &format!(r"{}\shellex\ContextMenuHandlers", assoc),
            );
            let hidden_shellex = join_classes_path(
                prefix,
                &format!(r"{}\shellex\ContextMenuHandlers_hidden", assoc),
            );
            let (ok, fail) = restore_hidden_items(&root, &hidden_shellex, &visible_shellex);
            ok_count += ok;
            fail_count += fail;
        }
    }

    (ok_count, fail_count)
}

// ---------- 此电脑 NameSpace ----------

fn resolve_pc_root(hive: &str) -> RegKey {
    // "HKLM" / "HKLM-WOW" 都走 HKEY_LOCAL_MACHINE，其余（HKCU）走 HKEY_CURRENT_USER
    if hive.starts_with("HKLM") {
        RegKey::predef(HKEY_LOCAL_MACHINE)
    } else {
        RegKey::predef(HKEY_CURRENT_USER)
    }
}

/// 是否为内部委托名（如 `CLSID_ThisPCLocalDownloadsRegFolder`），跳过不当作显示名。
fn is_internal_name(s: &str) -> bool {
    if s.trim_start().starts_with("CLSID_") {
        return true;
    }
    // 含路径/波浪号也视为非可读名
    s.contains('\\') || s.contains('~')
}

/// 已知的系统「此电脑」文件夹 CLSID → 中文名（不依赖系统 UI 语言）。
/// 键为不含大小写的大括号 GUID（比较时统一转小写）。
/// 同时覆盖 My*（个人）与 Local*（本地）两套 Known Folder，统一映射为同一中文名，
/// 避免出现 "Downloads" 与 "Local Downloads" 等重复英文名。
const KNOWN_PC_FOLDERS: &[(&str, &str)] = &[
    // 3D 对象
    ("{0db7e03f-fc29-4dc6-9020-ff41b59e513a}", "3D 对象"), // 3D Objects
    // 下载（Downloads / Local Downloads）
    ("{374de290-123f-4565-9164-39c4925e467b}", "下载"),
    ("{088e3905-0323-4b02-9826-5d99428e115f}", "下载"), // Local Downloads
    // 图片（My Pictures / Local Pictures）
    ("{3add1653-eb32-4cb0-bbd7-dfa0abb5acca}", "图片"),
    ("{24ad3ad4-a569-4530-98e1-ab02f9417aa8}", "图片"), // Local Pictures
    // 音乐（My Music / Local Music）
    ("{1cf1260c-4dd0-4ebb-811f-33c572699fde}", "音乐"),
    ("{3dfdf296-dbec-4fb4-81d1-6a3438bcf4de}", "音乐"), // Local Music
    // 视频（My Video / Local Videos）
    ("{a0953c92-50dc-43bf-be83-3742fed03c9c}", "视频"),
    ("{f86fa3ab-70d2-4fc7-9c99-fcbf05467f3a}", "视频"), // Local Videos
    // 文档（Personal / Local Documents）
    ("{a8cdff1c-4878-43be-b5fd-f8091c1c60d0}", "文档"),
    ("{d3162b92-9365-467a-956b-92703aca08af}", "文档"), // Local Documents
    // 桌面
    ("{b4bfcc3a-db2c-424c-b029-7fe99a87c641}", "桌面"), // Desktop
];

/// 把解析出的英文名（如 "Downloads"、"Pictures"）汉化为中文，命中失败则原样返回。
fn zh_display_name(name: &str) -> String {
    let lower = name.trim().to_lowercase();
    let map: &[(&str, &str)] = &[
        ("3d objects", "3D 对象"),
        ("3d object", "3D 对象"),
        ("desktop", "桌面"),
        ("desktop folder", "桌面"),
        ("documents", "文档"),
        ("document", "文档"),
        ("downloads", "下载"),
        ("download", "下载"),
        ("music", "音乐"),
        ("pictures", "图片"),
        ("picture", "图片"),
        ("videos", "视频"),
        ("video", "视频"),
        ("recent", "最近使用"),
        ("favorites", "收藏夹"),
        ("network", "网络"),
        ("delegatefolders", "委派文件夹"),
        ("delegate folder", "委派文件夹"),
        ("delegate folders", "委派文件夹"),
    ];
    for (k, v) in map {
        if lower == *k {
            return v.to_string();
        }
    }
    name.to_string()
}

/// 读取 NameSpace 或 NameSpaceHidden 下的一个 CLSID 子键的显示名并汉化。
/// 命名优先级：已知CLSID表 > CLSID.LocalizedString > CLSID.(Default) > NameSpace.(Default)。
fn resolve_clsid_name(root: &RegKey, ns_path: &str, clsid: &str) -> String {
    // 1) 已知 CLSID 直接给中文名
    let lc = clsid.to_lowercase();
    if let Some((_, cn)) = KNOWN_PC_FOLDERS.iter().find(|(c, _)| *c == lc) {
        return cn.to_string();
    }

    let hkcr = RegKey::predef(HKEY_CLASSES_ROOT);
    let clsid_path = format!(r"CLSID\{clsid}");
    if let Ok(k) = hkcr.open_subkey_with_flags(&clsid_path, KEY_READ) {
        // 2) LocalizedString 是真正本地化显示名（多为 @shell32.dll,-xxxx）
        let loc = read_string(&k, "LocalizedString").trim().to_string();
        if !loc.is_empty() {
            let resolved = friendly_name(&loc);
            let resolved = resolved.trim();
            if !resolved.is_empty() && !resolved.starts_with('@') {
                return zh_display_name(resolved);
            }
        }
        // 3) CLSID 的 (Default)
        let def = read_string(&k, "").trim().to_string();
        if !def.is_empty() && !is_internal_name(&def) {
            return zh_display_name(&friendly_name(&def));
        }
    }
    // 4) NameSpace 子键 (Default)
    if let Ok(k) = root.open_subkey_with_flags(format!("{ns_path}\\{clsid}"), KEY_READ) {
        let def = read_string(&k, "").trim().to_string();
        if !def.is_empty() && !is_internal_name(&def) {
            return zh_display_name(&friendly_name(&def));
        }
    }
    clsid.to_string()
}

/// 是否为系统内置的「此电脑」文件夹（显示在"文件夹"区，而非"设备和驱动器"区）。
/// 用户关心的是"设备和驱动器"区里的第三方项（网盘/虚拟设备等），因此这些系统文件夹应被过滤。
fn is_system_pc_folder(clsid: &str) -> bool {
    let lc = clsid.to_lowercase();
    KNOWN_PC_FOLDERS.iter().any(|(c, _)| *c == lc)
}

/// 是否为内部占位名（解析不出真实名字的壳子项，如 `DelegateFolders`、`CLSID_xx` …）。
/// 这类项不是真实设备或网盘，直接从列表中过滤。
fn is_placeholder_name(name: &str) -> bool {
    let lower = name.trim().to_lowercase();
    matches!(
        lower.as_str(),
        "delegatefolders" | "delegate folder" | "delegate folders" | "clsid"
    ) || lower.starts_with("clsid_")
}

fn scan_ns(
    root: &RegKey,
    ns_path: &str,
    hidden_path: &str,
    hive: &str,
    items: &mut Vec<ThisPcItem>,
) {
    if let Ok(ns) = root.open_subkey_with_flags(ns_path, KEY_READ) {
        for clsid in ns.enum_keys().flatten() {
            if is_system_pc_folder(&clsid) {
                continue; // 跳过系统内置文件夹，只保留"设备和驱动器"区的项
            }
            let name = resolve_clsid_name(root, ns_path, &clsid);
            if is_placeholder_name(&name) {
                continue; // 跳过内部占位名（DelegateFolders 等）
            }
            items.push(ThisPcItem {
                name: if name.is_empty() { clsid.clone() } else { name },
                clsid: clsid.clone(),
                hive: hive.to_string(),
                reg_path: ns_path.to_string(),
                is_hidden: false,
            });
        }
    }
    if let Ok(hidden) = root.open_subkey_with_flags(hidden_path, KEY_READ) {
        for clsid in hidden.enum_keys().flatten() {
            if is_system_pc_folder(&clsid) {
                continue;
            }
            let name = resolve_clsid_name(root, hidden_path, &clsid);
            if is_placeholder_name(&name) {
                continue;
            }
            items.push(ThisPcItem {
                name: if name.is_empty() { clsid.clone() } else { name },
                clsid: clsid.clone(),
                hive: hive.to_string(),
                reg_path: ns_path.to_string(),
                is_hidden: true,
            });
        }
    }
}

const NS_PATH: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\MyComputer\NameSpace";
const NS_HIDDEN: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\MyComputer\NameSpaceHidden";

/// 扫描「此电脑」的 NameSpace 项（HKCU + HKLM，含 Wow6432Node）
#[tauri::command]
pub async fn scan_this_pc_items() -> Result<Vec<ThisPcItem>, String> {
    let mut items: Vec<ThisPcItem> = Vec::new();

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    scan_ns(&hkcu, NS_PATH, NS_HIDDEN, "HKCU", &mut items);

    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    scan_ns(&hklm, NS_PATH, NS_HIDDEN, "HKLM", &mut items);

    let wow_path32 =
        r"Software\Wow6432Node\Microsoft\Windows\CurrentVersion\Explorer\MyComputer\NameSpace";
    let wow_hidden32 = r"Software\Wow6432Node\Microsoft\Windows\CurrentVersion\Explorer\MyComputer\NameSpaceHidden";
    scan_ns(&hklm, wow_path32, wow_hidden32, "HKLM-WOW", &mut items);

    Ok(items)
}

fn move_clsid(hive: &str, current_ns: &str, target_ns: &str, clsid: &str) -> Result<bool, String> {
    let root = resolve_pc_root(hive);
    // 确保目标父键存在
    ensure_subkey(
        &root,
        target_ns,
        KEY_SET_VALUE | KEY_CREATE_SUB_KEY | KEY_READ,
    )?;

    // 两阶段移动：先校验源可读并复制到暂存、暂存旧目标，再替换目标；
    // 复制失败时回滚旧目标，避免源未搬完、目标已被先删导致条目丢失。
    move_key_two_phase(&root, current_ns, target_ns, clsid)?;
    Ok(true)
}

/// 隐藏「此电脑」项
#[tauri::command]
pub async fn hide_this_pc_item(item: ThisPcItem) -> Result<bool, String> {
    let hidden_ns = item.reg_path.replace("NameSpace", "NameSpaceHidden");
    move_clsid(&item.hive, &item.reg_path, &hidden_ns, &item.clsid)
}

/// 恢复「此电脑」项
#[tauri::command]
pub async fn restore_this_pc_item(item: ThisPcItem) -> Result<bool, String> {
    let hidden_ns = item.reg_path.replace("NameSpace", "NameSpaceHidden");
    move_clsid(&item.hive, &hidden_ns, &item.reg_path, &item.clsid)
}

// ---------- 盘符（设备和驱动器里的磁盘） ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriveItem {
    /// 盘符，如 "C:"、"D:"
    pub letter: String,
    /// 卷标（可空）
    pub label: String,
    /// 类型：fixed / removable / cdrom / remote / ram / unknown
    pub drive_type: String,
    /// 是否已通过 NoDrives 策略隐藏
    pub is_hidden: bool,
}

const EXPLORER_POLICY: &str = r"Software\Microsoft\Windows\CurrentVersion\Policies\Explorer";
const NO_DRIVES: &str = "NoDrives";

/// 读取 NoDrives 掩码（bit0=A … bit25=Z，值为 1 表示该盘隐藏）
fn read_no_drives_mask() -> u32 {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    match hkcu.open_subkey_with_flags(EXPLORER_POLICY, KEY_READ) {
        Ok(k) => k.get_value(NO_DRIVES).unwrap_or(0),
        Err(_) => 0,
    }
}

fn write_no_drives_mask(mask: u32) -> Result<(), String> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let key = ensure_subkey(&hkcu, EXPLORER_POLICY, KEY_SET_VALUE)?;
    if mask == 0 {
        // 全无隐藏则删除该值
        let _ = key.delete_value(NO_DRIVES);
    } else {
        key.set_value(NO_DRIVES, &mask)
            .map_err(|e| format!("Failed to set NoDrives mask: {e}"))?;
    }
    Ok(())
}

fn drive_type_name(t: u32) -> String {
    match t {
        2 => "removable".to_string(), // DRIVE_REMOVABLE
        3 => "fixed".to_string(),     // DRIVE_FIXED
        4 => "remote".to_string(),    // DRIVE_REMOTE
        5 => "cdrom".to_string(),     // DRIVE_CDROM
        6 => "ram".to_string(),       // DRIVE_RAMDISK
        _ => "unknown".to_string(),
    }
}

fn letter_bit(letter: &str) -> Option<u32> {
    let c = letter
        .trim()
        .trim_end_matches(':')
        .chars()
        .next()?
        .to_ascii_uppercase();
    if c.is_ascii_alphabetic() {
        Some((c as u32) - (b'A' as u32))
    } else {
        None
    }
}

/// 扫描所有存在的盘符（A:-Z:），并报告是否已隐藏
#[tauri::command]
pub async fn scan_drives() -> Vec<DriveItem> {
    use windows_sys::Win32::Storage::FileSystem::GetLogicalDrives;
    let mask = read_no_drives_mask();
    let bits = unsafe { GetLogicalDrives() };
    let mut out: Vec<DriveItem> = Vec::new();
    for i in 0..26u32 {
        if bits & (1 << i) == 0 {
            continue;
        }
        let letter = (b'A' + i as u8) as char;
        let root = format!("{letter}:\\");
        let drive_type = get_drive_type(&root);
        let label = get_volume_label(&root);
        out.push(DriveItem {
            letter: format!("{letter}:"),
            label,
            drive_type: drive_type_name(drive_type),
            is_hidden: (mask >> i) & 1 == 1,
        });
    }
    out
}

#[cfg(target_os = "windows")]
fn get_drive_type(root: &str) -> u32 {
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    unsafe { GetDriveTypeW(translate_to_wide(root).as_ptr()) }
}
#[cfg(not(target_os = "windows"))]
fn get_drive_type(_root: &str) -> u32 {
    0
}

#[cfg(target_os = "windows")]
fn get_volume_label(root: &str) -> String {
    use windows_sys::Win32::Storage::FileSystem::GetVolumeInformationW;
    unsafe {
        let mut name = [0u16; 256];
        let mut fs = [0u16; 64];
        let mut serial = 0u32;
        let mut maxlen = 0u32;
        let mut flags = 0u32;
        let ok = GetVolumeInformationW(
            translate_to_wide(root).as_ptr(),
            name.as_mut_ptr(),
            name.len() as u32,
            &mut serial,
            &mut maxlen,
            &mut flags,
            fs.as_mut_ptr(),
            fs.len() as u32,
        );
        if ok != 0 {
            let end = name.iter().position(|&c| c == 0).unwrap_or(name.len());
            translate_from_wide(&name[..end]).trim().to_string()
        } else {
            String::new()
        }
    }
}
#[cfg(not(target_os = "windows"))]
fn get_volume_label(_root: &str) -> String {
    String::new()
}

/// 隐藏指定盘符（写入 NoDrives 位掩码）
#[tauri::command]
pub async fn hide_drive(letter: String) -> Result<bool, String> {
    let bit = letter_bit(&letter).ok_or("Invalid drive letter".to_string())?;
    let mut mask = read_no_drives_mask();
    mask |= 1 << bit;
    write_no_drives_mask(mask)?;
    Ok(true)
}

/// 恢复指定盘符（清除 NoDrives 对应位）
#[tauri::command]
pub async fn restore_drive(letter: String) -> Result<bool, String> {
    let bit = letter_bit(&letter).ok_or("Invalid drive letter".to_string())?;
    let mut mask = read_no_drives_mask();
    mask &= !(1 << bit);
    write_no_drives_mask(mask)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_item(
        hive: &str,
        kind: &str,
        reg_path: &str,
        verb: &str,
        read_only: bool,
        read_only_reason: &str,
    ) -> ContextMenuItem {
        ContextMenuItem {
            name: "测试项".to_string(),
            verb: verb.to_string(),
            command: String::new(),
            hive: hive.to_string(),
            category: "file".to_string(),
            reg_path: reg_path.to_string(),
            icon: String::new(),
            is_hidden: false,
            kind: kind.to_string(),
            read_only,
            read_only_reason: read_only_reason.to_string(),
        }
    }

    #[test]
    fn classify_paths_covers_required_registration_sources() {
        assert_eq!(
            classify_registration_path(r"*\shell"),
            RegistrationPathKind::VerbParent
        );
        assert_eq!(
            classify_registration_path(
                r"Software\Classes\AllFilesystemObjects\shellex\ContextMenuHandlers"
            ),
            RegistrationPathKind::ShellexParent
        );
        assert_eq!(
            classify_registration_path(r"Directory\shellex\ContextMenuHandlers"),
            RegistrationPathKind::ShellexParent
        );
        assert_eq!(
            classify_registration_path(
                r"Software\Classes\Directory\Background\shellex\ContextMenuHandlers"
            ),
            RegistrationPathKind::ShellexParent
        );
        assert_eq!(
            classify_registration_path(r"Drive\shellex\ContextMenuHandlers"),
            RegistrationPathKind::ShellexParent
        );
        assert_eq!(
            classify_registration_path(r"Folder\shellex\ContextMenuHandlers"),
            RegistrationPathKind::ShellexParent
        );
        assert_eq!(
            classify_registration_path(
                r"Software\Classes\PackagedCom\Package\Qoder_1.0_x64__abc\Class"
            ),
            RegistrationPathKind::PackagedCom
        );
        assert_eq!(
            classify_registration_path(
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\CommandStore\shell"
            ),
            RegistrationPathKind::CommandStore
        );
        assert_eq!(
            classify_registration_path(
                r"Software\Microsoft\Windows\CurrentVersion\Shell Extensions\Approved"
            ),
            RegistrationPathKind::Approved
        );
    }

    #[test]
    fn verb_kind_distinguishes_explorer_command_handler() {
        assert_eq!(verb_kind_for(""), "verb");
        assert_eq!(verb_kind_for("   "), "verb");
        assert_eq!(
            verb_kind_for("{11111111-2222-3333-4444-555555555555}"),
            "program"
        );
        assert_eq!(
            read_only_decision("program", r"Software\Classes\*\shell"),
            (false, "")
        );
    }

    #[test]
    fn packaged_com_path_still_rejected_for_subtree_move() {
        let path =
            r"Software\Classes\PackagedCom\Package\Qoder_1.0_x64__abc\Class";
        assert_eq!(
            classify_registration_path(path),
            RegistrationPathKind::PackagedCom
        );
        assert_eq!(
            read_only_decision("packaged", path),
            (true, READ_ONLY_REASON_PACKAGED_COM)
        );

        // 伪造成 verb 但路径仍是 PackagedCom：子树移动计划仍必须拒绝（防绕过）。
        let forged = test_item(
            "HKLM",
            "verb",
            path,
            "{11111111-2222-3333-4444-555555555555}",
            false,
            "",
        );
        let err = plan_context_menu_move(&forged, MoveDirection::Hide).unwrap_err();
        assert!(err.contains(READ_ONLY_REASON_PACKAGED_COM));
    }

    #[test]
    fn blocked_value_name_normalizes_and_rejects_bad_clsid() {
        assert_eq!(
            blocked_value_name("{d28d30e7-17f3-41d9-93f0-9bae6dc4884b}").unwrap(),
            "{D28D30E7-17F3-41D9-93F0-9BAE6DC4884B}"
        );
        assert_eq!(
            blocked_value_name("d28d30e7-17f3-41d9-93f0-9bae6dc4884b").unwrap(),
            "{D28D30E7-17F3-41D9-93F0-9BAE6DC4884B}"
        );
        assert!(blocked_value_name("Qoder").is_err());
    }

    #[test]
    fn shared_program_registration_is_read_only() {
        let path = r"Software\Microsoft\Windows\CurrentVersion\Explorer\CommandStore\shell";
        assert_eq!(
            classify_registration_path(path),
            RegistrationPathKind::CommandStore
        );
        assert_eq!(
            read_only_decision("program", path),
            (true, READ_ONLY_REASON_PROGRAM_BUILTIN)
        );
        let item = test_item(
            "HKLM",
            "program",
            path,
            "Windows.SharedCommand",
            true,
            READ_ONLY_REASON_PROGRAM_BUILTIN,
        );
        let err = plan_context_menu_move(&item, MoveDirection::Hide).unwrap_err();
        assert!(err.contains(READ_ONLY_REASON_PROGRAM_BUILTIN));
    }

    #[test]
    fn hkcu_verb_hide_and_restore_use_shell_hidden_backup() {
        let item = test_item("HKCU", "verb", r"Software\Classes\*\shell", "Qoder", false, "");
        let hide = plan_context_menu_move(&item, MoveDirection::Hide).unwrap();
        assert_eq!(hide.hive, "HKCU");
        assert_eq!(hide.source_parent, r"Software\Classes\*\shell");
        assert_eq!(hide.target_parent, r"Software\Classes\*\shell_hidden");
        assert_eq!(hide.key_name, "Qoder");

        let restore = plan_context_menu_move(&item, MoveDirection::Restore).unwrap();
        assert_eq!(restore.source_parent, r"Software\Classes\*\shell_hidden");
        assert_eq!(restore.target_parent, r"Software\Classes\*\shell");
        assert_eq!(restore.key_name, "Qoder");
    }

    #[test]
    fn hkcr_shellex_hide_and_restore_use_context_menu_handlers_hidden() {
        let item = test_item(
            "HKCR",
            "shellex",
            r"Directory\Background\shellex\ContextMenuHandlers",
            "Qoder.ContextMenu",
            false,
            "",
        );
        let hide = plan_context_menu_move(&item, MoveDirection::Hide).unwrap();
        assert_eq!(hide.source_parent, item.reg_path);
        assert_eq!(
            hide.target_parent,
            r"Directory\Background\shellex\ContextMenuHandlers_hidden"
        );
        assert_eq!(hide.key_name, "Qoder.ContextMenu");

        let restore = plan_context_menu_move(&item, MoveDirection::Restore).unwrap();
        assert_eq!(
            restore.source_parent,
            r"Directory\Background\shellex\ContextMenuHandlers_hidden"
        );
        assert_eq!(restore.target_parent, item.reg_path);
    }

    #[test]
    fn forged_kind_and_read_only_flag_cannot_bypass_packaged_protection() {
        let item = test_item(
            "HKLM",
            "verb",
            r"Software\Classes\PackagedCom\Package\Qoder_1.0_x64__abc\Class",
            "{11111111-2222-3333-4444-555555555555}",
            false,
            "",
        );
        let err = plan_context_menu_move(&item, MoveDirection::Hide).unwrap_err();
        assert!(err.contains(READ_ONLY_REASON_PACKAGED_COM));
    }

    #[test]
    fn move_plan_rejects_bad_hive_prefix_and_key_names() {
        let bad_hkcr = test_item("HKCR", "verb", r"Software\Classes\*\shell", "Qoder", false, "");
        assert!(plan_context_menu_move(&bad_hkcr, MoveDirection::Hide).is_err());

        let bad_hkcu = test_item("HKCU", "verb", r"*\shell", "Qoder", false, "");
        assert!(plan_context_menu_move(&bad_hkcu, MoveDirection::Hide).is_err());

        let bad_name = test_item("HKCU", "verb", r"Software\Classes\*\shell", r"..\evil", false, "");
        assert!(plan_context_menu_move(&bad_name, MoveDirection::Hide).is_err());
    }

    #[test]
    fn clsid_normalization_handles_quotes_case_and_trailing_dash() {
        assert_eq!(
            normalize_clsid(r#" "{D7D43EA6-BCE2-489C-9A70-9027A42E1EFD-}" "#),
            "{d7d43ea6-bce2-489c-9a70-9027a42e1efd}"
        );
        assert!(is_clsid_like("{D7D43EA6-BCE2-489C-9A70-9027A42E1EFD-}"));
        assert!(!is_clsid_like("Qoder"));
    }

    #[test]
    fn manifest_display_name_extracts_friendly_text_and_skips_resource_refs() {
        let xml = r#"
<Package>
  <Properties>
    <DisplayName>ChatGPT</DisplayName>
    <PublisherDisplayName>OpenAI</PublisherDisplayName>
  </Properties>
</Package>"#;
        assert_eq!(extract_manifest_display_name(xml), "ChatGPT");

        let ms_res = r#"<Properties><DisplayName>ms-resource:AppStoreName</DisplayName></Properties>"#;
        assert_eq!(extract_manifest_display_name(ms_res), "");

        let escaped = r#"<Properties><DisplayName>A &amp; B</DisplayName></Properties>"#;
        assert_eq!(extract_manifest_display_name(escaped), "A & B");
    }

    #[test]
    fn read_string_or_dword_reads_reg_dword_server_id() {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let path = r"Software\LunathBox_ContextMenu_Test_ServerId";
        let (key, _) = hkcu.create_subkey(path).expect("create temp key");
        key.set_value("ServerId", &0u32).expect("write dword ServerId");
        assert_eq!(read_string_or_dword(&key, "ServerId"), "0");
        key.set_value("StringId", &String::from("2"))
            .expect("write string id");
        assert_eq!(read_string_or_dword(&key, "StringId"), "2");
        drop(key);
        let _ = hkcu.delete_subkey(path);
    }

    #[test]
    fn clsid_key_strips_braces_and_lowercases() {
        assert_eq!(
            clsid_key("{D28D30E7-17F3-41D9-93F0-9BAE6DC4884B}"),
            "d28d30e7-17f3-41d9-93f0-9bae6dc4884b"
        );
        assert_eq!(
            clsid_key("d28d30e7-17f3-41d9-93f0-9bae6dc4884b"),
            "d28d30e7-17f3-41d9-93f0-9bae6dc4884b"
        );
    }

    #[test]
    fn manifest_extract_keeps_menu_clsid_and_drops_com_server_clsid() {
        let xml = r#"
<com:Extension Category="windows.comServer">
  <com:ComServer>
    <com:SurrogateServer DisplayName="ChatGPT">
      <com:Class Id="d28d30e7-17f3-41d9-93f0-9bae6dc4884b" Path="app/resources/native/windows-account.node" ThreadingModel="STA" />
    </com:SurrogateServer>
  </com:ComServer>
</com:Extension>
<desktop4:Extension Category="windows.fileExplorerContextMenus">
  <desktop4:FileExplorerContextMenus>
    <desktop5:ItemType Type="Directory">
      <desktop5:Verb Id="OpenProjectInCodex" Clsid="D28D30E7-17F3-41D9-93F0-9BAE6DC4884B" />
    </desktop5:ItemType>
  </desktop4:FileExplorerContextMenus>
</desktop4:Extension>
<com:Extension Category="windows.comServer">
  <com:ComServer>
    <com:SurrogateServer>
      <com:Class Id="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" />
    </com:SurrogateServer>
  </com:ComServer>
</com:Extension>"#;
        let ids = extract_manifest_menu_clsids(xml);
        assert!(ids.contains("d28d30e7-17f3-41d9-93f0-9bae6dc4884b"));
        assert!(!ids.contains("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"));
    }

    #[test]
    fn manifest_extract_empty_when_no_menu_extension() {
        let xml = r#"<com:Extension Category="windows.comServer"><com:ComServer><com:SurrogateServer><com:Class Id="11111111-2222-3333-4444-555555555555" /></com:SurrogateServer></com:ComServer></com:Extension>"#;
        assert!(extract_manifest_menu_clsids(xml).is_empty());
        assert!(read_manifest_menu_clsids("__nonexistent_package_no_such_pkg__").is_empty());
    }
}
