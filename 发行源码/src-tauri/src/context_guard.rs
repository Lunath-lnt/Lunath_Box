//! 右键菜单防护。
//!
//! 两件事：
//! 1. 注册表层面的新增拦截 —— 给各个右键菜单根键加一条 Deny(CreateSubKey|SetValue) 的 ACE，
//!    任何安装程序（包括以管理员身份运行的）都无法再往这些根键里写新的右键菜单项，
//!    但不删除已有条目、也不禁止删子项，所以本程序自己的移除与解锁照常工作。
//! 2. 陌生条目守卫 —— 后台按固定间隔重新扫描这些根键，凡是基线里没有的新条目就记一次"出现"；
//!    同一个条目在设定时间窗内重复出现到阈值，直接强制阻止：删掉它，再原地建一个带拒绝 ACL 的
//!    占位键，让对端既写不回来也删不掉，直到用户在界面里手动解除。
//!
//! 所有状态（基线、阻止清单、出现时间、事件流水、设置）落盘在
//! `config_dir/LunathBox/context_guard.json`，重启程序后继续生效。
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::Emitter;
use windows_sys::Win32::Foundation::{LocalFree, HLOCAL};
use windows_sys::Win32::Security::Authorization::{
    ConvertSecurityDescriptorToStringSecurityDescriptorW,
    ConvertStringSecurityDescriptorToSecurityDescriptorW, GetNamedSecurityInfoW,
    SetNamedSecurityInfoW, SE_REGISTRY_KEY,
};
use windows_sys::Win32::Security::{
    GetSecurityDescriptorDacl, DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR,
};
use winreg::enums::*;
use winreg::RegKey;

/// 根键上的拒绝项：禁止在该键下写值与建子键（= 禁止新增右键菜单项）
const DENY_ADD_ACE: &str = "(D;;0x00000006;;;WD)";
/// 占位键上的拒绝项：在上述基础上再禁止删除该键
const DENY_STUB_ACE: &str = "(D;;0x00010006;;;WD)";
/// 占位键的默认值，用来识别"这是我们建的锁"
const STUB_MARK: &str = "LunathBox-Guard-Block";
/// 事件流水上限
const EVENT_CAP: usize = 400;

/// 受管的根键：hive + 相对路径
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct MenuRoot {
    /// "HKLM" / "HKCU"
    pub hive: String,
    /// 例如 `Software\Classes\Directory\Background\shell`
    pub path: String,
    /// 界面用的中文位置说明
    pub label: String,
    /// 分类：file / folder / desktop / drive / allFiles / folderAll
    pub category: String,
    /// verb=普通菜单项，shellex=COM 处理程序
    pub kind: String,
}

/// 一条右键菜单登记项
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MenuEntry {
    /// 稳定标识：`hive|path|子键名`
    pub id: String,
    pub root_label: String,
    pub root_category: String,
    pub verb: String,
    pub display: String,
    /// 普通菜单项的 command，或 COM 处理程序指向的 CLSID
    pub target: String,
    /// CLSID 对应的 InprocServer32 模块路径
    pub dll: String,
    /// "trusted"（在基线里）/ "blocked"（已强制阻止）/ "unknown"（陌生）
    pub state: String,
    /// 该根键当前是否处于锁定状态
    pub root_locked: bool,
}

/// 守卫事件
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GuardEvent {
    /// unix 毫秒
    pub at: i64,
    pub entry_id: String,
    pub display: String,
    pub root_label: String,
    /// noticed / auto_removed / force_blocked / re_blocked / unblocked / locked / unlocked / trusted
    pub action: String,
    pub detail: String,
    /// 时间窗内第几次出现
    pub repeat: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GuardSettings {
    /// 守卫总开关
    pub enabled: bool,
    /// 扫描间隔（秒）
    pub interval_secs: u32,
    /// 重复判定时间窗（秒）
    pub window_secs: u32,
    /// 窗内出现几次就强制阻止
    pub repeat_limit: u32,
    /// 陌生条目第一次出现就删（默认关，只记录）
    pub remove_on_first_sight: bool,
    /// 是否同时把根键锁定（禁止任何新增）
    pub lock_roots: bool,
}

impl Default for GuardSettings {
    fn default() -> Self {
        GuardSettings {
            enabled: false,
            interval_secs: 45,
            window_secs: 600,
            repeat_limit: 2,
            remove_on_first_sight: false,
            lock_roots: false,
        }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct GuardState {
    pub settings: GuardSettings,
    /// 基线白名单：条目 id -> 显示名
    pub baseline: BTreeMap<String, String>,
    /// 强制阻止清单：条目 id -> (显示名, 占位键位置)
    pub blocked: BTreeMap<String, BlockedEntry>,
    /// 条目 id -> 出现时间戳（毫秒，只保留窗内的）
    pub appearances: BTreeMap<String, Vec<i64>>,
    /// 已加锁的根键 id
    pub locked_roots: Vec<String>,
    /// 加锁那一刻的完整 DACL 文本，剥不掉拒绝项时按原样回写
    pub saved_acl: BTreeMap<String, String>,
    pub events: Vec<GuardEvent>,
    pub last_scan_at: i64,
    pub removed_total: u64,
    pub blocked_total: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlockedEntry {
    pub display: String,
    pub root_label: String,
    pub at: i64,
    /// 建占位键时是否成功写了拒绝 ACL
    pub stub_locked: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct GuardView {
    pub settings: GuardSettings,
    pub running: bool,
    pub baseline_count: usize,
    pub blocked: Vec<BlockedRow>,
    pub locked_roots: Vec<String>,
    pub roots: Vec<RootRow>,
    pub events: Vec<GuardEvent>,
    pub last_scan_at: i64,
    pub removed_total: u64,
    pub blocked_total: u64,
    pub elevated: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct BlockedRow {
    pub id: String,
    pub display: String,
    pub root_label: String,
    pub at: i64,
    pub stub_locked: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RootRow {
    pub id: String,
    pub label: String,
    pub category: String,
    pub exists: bool,
    pub locked: bool,
    pub entries: usize,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn state_path() -> Option<PathBuf> {
    dirs::config_dir().map(|p| p.join("LunathBox").join("context_guard.json"))
}

static STATE: OnceLock<Mutex<GuardState>> = OnceLock::new();
static THREAD_ALIVE: AtomicBool = AtomicBool::new(false);
static THREAD_STOP: AtomicBool = AtomicBool::new(false);

fn state() -> &'static Mutex<GuardState> {
    STATE.get_or_init(|| Mutex::new(load_state()))
}

fn load_state() -> GuardState {
    let mut fresh = GuardState {
        settings: GuardSettings::default(),
        ..Default::default()
    };
    let Some(path) = state_path() else {
        return fresh;
    };
    let Ok(text) = std::fs::read_to_string(path) else {
        return fresh;
    };
    match serde_json::from_str::<GuardState>(&text) {
        Ok(s) => {
            // 线程状态不持久化：程序刚启动时守卫一定是停的
            fresh.settings = s.settings;
            fresh.settings.enabled = false;
            fresh.baseline = s.baseline;
            fresh.blocked = s.blocked;
            fresh.appearances = s.appearances;
            fresh.locked_roots = s.locked_roots;
            fresh.events = s.events;
            fresh.last_scan_at = s.last_scan_at;
            fresh.removed_total = s.removed_total;
            fresh.blocked_total = s.blocked_total;
            fresh
        }
        Err(_) => fresh,
    }
}

fn save_state_locked(s: &GuardState) {
    let Some(path) = state_path() else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(text) = serde_json::to_string_pretty(s) {
        let _ = std::fs::write(path, text);
    }
}

// ---------- 根键表 ----------

const BASES: &[(&str, &str, &str)] = &[
    ("*", "file", "所有文件"),
    ("Directory", "folder", "文件夹"),
    (r"Directory\Background", "desktop", "桌面与文件夹空白处"),
    (r"Directory\Interpreted", "folderAlias", "文件夹快捷方式"),
    ("Drive", "drive", "磁盘"),
    ("Folder", "folderAll", "所有文件夹"),
    ("AllFilesystemObjects", "allFiles", "文件与文件夹"),
];

const KINDS: &[(&str, &str)] = &[
    ("shell", "verb"),
    (r"shellex\ContextMenuHandlers", "shellex"),
];

/// 全部受管根键（HKLM 机器级 + HKCU 当前用户级）
pub fn roots() -> Vec<MenuRoot> {
    let mut out = Vec::new();
    for (hive, hive_label) in [("HKLM", "机器"), ("HKCU", "当前用户")] {
        for (base, category, label) in BASES {
            for (tail, kind) in KINDS {
                out.push(MenuRoot {
                    hive: hive.to_string(),
                    path: format!("Software\\Classes\\{}\\{}", base, tail),
                    label: format!("{}·{}", hive_label, label),
                    category: category.to_string(),
                    kind: kind.to_string(),
                });
            }
        }
    }
    out
}

fn root_id(r: &MenuRoot) -> String {
    format!("{}|{}", r.hive, r.path)
}

fn hive_key(hive: &str) -> Option<RegKey> {
    match hive {
        "HKLM" => Some(RegKey::predef(HKEY_LOCAL_MACHINE)),
        "HKCU" => Some(RegKey::predef(HKEY_CURRENT_USER)),
        _ => None,
    }
}

/// 注册表安全描述符用的对象路径：MACHINE\... 或 USER\...
fn sd_path(hive: &str, path: &str) -> String {
    match hive {
        "HKLM" => format!("MACHINE\\{}", path),
        "HKCU" => format!("USER\\{}", path),
        other => format!("{}\\{}", other, path),
    }
}

fn open_read(root: &MenuRoot) -> Result<RegKey, String> {
    let hive = hive_key(&root.hive).ok_or("未知的注册表位置")?;
    hive.open_subkey_with_flags(&root.path, KEY_READ)
        .map_err(|e| format!("{}: {}", root.path, e))
}

fn child_names(root: &MenuRoot) -> Vec<String> {
    let Ok(key) = open_read(root) else {
        return Vec::new();
    };
    key.enum_keys().flatten().collect()
}

/// 解析条目详情：显示名、command/CLSID、DLL
fn describe(root: &MenuRoot, verb: &str) -> (String, String, String) {
    let Ok(key) = open_read(root) else {
        return (verb.to_string(), String::new(), String::new());
    };
    let Ok(child) = key.open_subkey_with_flags(verb, KEY_READ) else {
        return (verb.to_string(), String::new(), String::new());
    };
    let default: String = child.get_value("").unwrap_or_default();
    let mut display = default.clone();
    if display.is_empty() {
        // MUIVerb 可能是 @dll,-123 形式的资源引用，取不到就退回子键名
        if let Ok(v) = child.get_value::<String, _>("MUIVerb") {
            display = if v.starts_with('@') {
                verb.to_string()
            } else {
                v
            };
        }
    }
    if display.is_empty() {
        display = verb.to_string();
    }

    if root.kind == "shellex" {
        let clsid = default.trim_matches('"').to_string();
        let dll = resolve_clsid_dll(&clsid);
        return (display, clsid, dll);
    }
    let mut command = String::new();
    if let Ok(cmd) = child.open_subkey_with_flags("command", KEY_READ) {
        command = cmd.get_value("").unwrap_or_default();
    }
    (display, command, String::new())
}

fn resolve_clsid_dll(clsid: &str) -> String {
    if clsid.is_empty() || !clsid.starts_with('{') {
        return String::new();
    }
    let rel = format!("CLSID\\{}\\InprocServer32", clsid);
    for hive in [
        RegKey::predef(HKEY_CURRENT_USER),
        RegKey::predef(HKEY_LOCAL_MACHINE),
    ] {
        if let Ok(k) = hive.open_subkey_with_flags(&rel, KEY_READ) {
            if let Ok(v) = k.get_value::<String, _>("") {
                return v;
            }
        }
    }
    String::new()
}

// ---------- 安全描述符读写 ----------

unsafe fn read_dacl_sddl(object: &str) -> Result<(String, String), String> {
    let name = wide(object);
    let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
    let err = GetNamedSecurityInfoW(
        name.as_ptr(),
        SE_REGISTRY_KEY,
        DACL_SECURITY_INFORMATION,
        std::ptr::null_mut(),
        std::ptr::null_mut(),
        std::ptr::null_mut(),
        std::ptr::null_mut(),
        &mut sd,
    );
    if err != 0 {
        return Err(format!("读取权限失败 WIN32_ERROR={}", err));
    }
    let mut out: *mut u16 = std::ptr::null_mut();
    let mut len: u32 = 0;
    let ok = ConvertSecurityDescriptorToStringSecurityDescriptorW(
        sd,
        1,
        DACL_SECURITY_INFORMATION,
        &mut out,
        &mut len,
    );
    LocalFree(sd as HLOCAL);
    if ok == 0 {
        return Err("转换安全描述符失败".to_string());
    }
    let slice = std::slice::from_raw_parts(out as *const u16, len as usize);
    let text = String::from_utf16_lossy(slice);
    LocalFree(out as HLOCAL);
    Ok(split_dacl(&text))
}

/// 把 SDDL 拆成 (前缀标志, 现有 ACE 串)
fn split_dacl(sddl: &str) -> (String, String) {
    match sddl.find("D:") {
        Some(at) => (sddl[..at].to_string(), sddl[at + 2..].to_string()),
        // 没有 DACL 段时整串当前缀，ACE 串为空
        None => (sddl.to_string(), String::new()),
    }
}

unsafe fn write_dacl(object: &str, sddl: &str) -> Result<(), String> {
    let sddl_w = wide(sddl);
    let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
    let ok = ConvertStringSecurityDescriptorToSecurityDescriptorW(
        sddl_w.as_ptr(),
        1,
        &mut sd,
        std::ptr::null_mut(),
    );
    if ok == 0 {
        return Err(format!("构造安全描述符失败：{}", sddl));
    }
    let mut present: i32 = 0;
    let mut dacl = std::ptr::null_mut();
    let mut defaulted: i32 = 0;
    let got = GetSecurityDescriptorDacl(sd, &mut present, &mut dacl, &mut defaulted);
    if got == 0 || present == 0 {
        LocalFree(sd as HLOCAL);
        return Err("安全描述符里没有 DACL".to_string());
    }
    let name = wide(object);
    let err = SetNamedSecurityInfoW(
        name.as_ptr() as *mut _,
        SE_REGISTRY_KEY,
        DACL_SECURITY_INFORMATION,
        std::ptr::null_mut(),
        std::ptr::null_mut(),
        dacl,
        std::ptr::null_mut(),
    );
    LocalFree(sd as HLOCAL);
    if err != 0 {
        return Err(format!("写入权限失败 WIN32_ERROR={}", err));
    }
    Ok(())
}

/// 给某个根键加"禁止新增"的拒绝项
fn lock_root(root: &MenuRoot) -> Result<(), String> {
    let object = sd_path(&root.hive, &root.path);
    // 根键不存在时先建出来，否则拒绝项无处可放
    if open_read(root).is_err() {
        let hive = hive_key(&root.hive).ok_or("未知的注册表位置")?;
        hive.create_subkey(&root.path)
            .map_err(|e| format!("创建 {} 失败: {}", root.path, e))?;
    }
    let (prefix, aces) = unsafe { read_dacl_sddl(&object)? };
    if aces.contains(DENY_ADD_ACE) {
        return Ok(());
    }
    // 拒绝项必须排在同类允许项前面才会生效
    let sddl = format!("{}D:{}{}", prefix, DENY_ADD_ACE, aces);
    unsafe { write_dacl(&object, &sddl) }
}

/// 解除某个根键的"禁止新增"
fn unlock_root(root: &MenuRoot, fallback_sddl: Option<&str>) -> Result<(), String> {
    let object = sd_path(&root.hive, &root.path);
    let (prefix, aces) = unsafe { read_dacl_sddl(&object)? };
    if !aces.contains(DENY_ADD_ACE) {
        return Ok(());
    }
    let sddl = format!("{}D:{}", prefix, aces.replace(DENY_ADD_ACE, ""));
    if unsafe { write_dacl(&object, &sddl) }.is_ok() {
        return Ok(());
    }
    // 剥不动就把加锁前存下的那份原样写回去
    match fallback_sddl {
        Some(old) => unsafe { write_dacl(&object, old) },
        None => Err("解除锁定失败，且没有可回滚的原始权限记录".to_string()),
    }
}

fn root_is_locked(root: &MenuRoot) -> bool {
    let object = sd_path(&root.hive, &root.path);
    match unsafe { read_dacl_sddl(&object) } {
        Ok((_, aces)) => aces.contains(DENY_ADD_ACE),
        Err(_) => false,
    }
}

// ---------- 条目操作 ----------

fn find_root(id: &str) -> Option<MenuRoot> {
    roots().into_iter().find(|r| root_id(r) == id)
}

fn split_entry_id(entry_id: &str) -> (String, String) {
    // entry id = "HKLM|Software\Classes\*\shell|子键名"
    let mut parts = entry_id.rsplitn(2, '|');
    let verb = parts.next().unwrap_or("").to_string();
    let root = parts.next().unwrap_or("").to_string();
    (root, verb)
}

fn delete_entry(root: &MenuRoot, verb: &str) -> Result<(), String> {
    let hive = hive_key(&root.hive).ok_or("未知的注册表位置")?;
    let key = hive
        .open_subkey_with_flags(&root.path, KEY_READ | KEY_WRITE)
        .map_err(|e| format!("打不开 {}: {}", root.path, e))?;
    // 被拒绝项挡住删除时，先临时解除本根键的新增拦截，删完再恢复
    let was_locked = root_is_locked(root);
    if was_locked {
        let _ = unlock_root(root, None);
    }
    let result = key
        .delete_subkey_all(verb)
        .map_err(|e| format!("删除 {}\\{} 失败: {}", root.path, verb, e));
    if was_locked {
        let _ = lock_root(root);
    }
    result
}

/// 建占位键：原地立一个带拒绝 ACL 的空壳，对端既写不回来也删不掉
fn plant_stub(root: &MenuRoot, verb: &str) -> Result<bool, String> {
    let hive = hive_key(&root.hive).ok_or("未知的注册表位置")?;
    let was_locked = root_is_locked(root);
    if was_locked {
        let _ = unlock_root(root, None);
    }
    let rel = format!("{}\\{}", root.path, verb);
    let created = hive
        .create_subkey(&rel)
        .map(|(key, _)| key)
        .map_err(|e| format!("建占位键失败: {}", e));
    let mut locked_flag = false;
    if let Ok(key) = created.as_ref() {
        let _ = key.set_value::<String, _>("", &STUB_MARK.to_string());
        let object = sd_path(&root.hive, &rel);
        if let Ok((prefix, aces)) = unsafe { read_dacl_sddl(&object) } {
            if aces.contains(DENY_STUB_ACE) {
                locked_flag = true;
            } else {
                let sddl = format!("{}D:{}{}", prefix, DENY_STUB_ACE, aces);
                locked_flag = unsafe { write_dacl(&object, &sddl) }.is_ok();
            }
        }
    }
    if was_locked {
        let _ = lock_root(root);
    }
    created.map(|_| locked_flag)
}

fn remove_stub(root: &MenuRoot, verb: &str) -> Result<(), String> {
    let rel = format!("{}\\{}", root.path, verb);
    let object = sd_path(&root.hive, &rel);
    // 先把自己的删除权限放回去，再删
    if let Ok((prefix, aces)) = unsafe { read_dacl_sddl(&object) } {
        let sddl = format!("{}D:{}", prefix, aces.replace(DENY_STUB_ACE, ""));
        let _ = unsafe { write_dacl(&object, &sddl) };
    }
    delete_entry(root, verb)
}

fn is_our_stub(root: &MenuRoot, verb: &str) -> bool {
    let Ok(key) = open_read(root) else {
        return false;
    };
    let Ok(child) = key.open_subkey_with_flags(verb, KEY_READ) else {
        return false;
    };
    let value: String = child.get_value("").unwrap_or_default();
    value == STUB_MARK
}

/// 让资源管理器重新读取外壳关联，菜单变化立刻可见
fn notify_shell() {
    const SHCNE_ASSOCCHANGED: u32 = 0x0800_0000;
    const SHCNF_IDLIST: u32 = 0x0000;
    unsafe {
        windows_sys::Win32::UI::Shell::SHChangeNotify(
            SHCNE_ASSOCCHANGED as i32,
            SHCNF_IDLIST,
            std::ptr::null(),
            std::ptr::null(),
        );
    }
}

// ---------- 守卫扫描 ----------

fn record_event(s: &mut GuardState, ev: GuardEvent) {
    s.events.push(ev);
    if s.events.len() > EVENT_CAP {
        let cut = s.events.len() - EVENT_CAP;
        s.events.drain(0..cut);
    }
}

/// 跑一轮扫描，返回这一轮产生的事件
fn scan_once(app: &tauri::AppHandle) -> Vec<GuardEvent> {
    let mut produced = Vec::new();
    let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
    let settings = g.settings.clone();
    let window_ms = (settings.window_secs.max(1) as i64) * 1000;
    let now = now_ms();

    for root in roots() {
        let names = child_names(&root);
        if names.is_empty() {
            continue;
        }
        for verb in names {
            let id = format!("{}|{}", root_id(&root), verb);
            // 已经强制阻止过的：确认占位键还在、还被锁着；被人改写就重新阻止
            if g.blocked.contains_key(&id) {
                if is_our_stub(&root, &verb) {
                    continue;
                }
                let (display, target, dll) = describe(&root, &verb);
                match delete_entry(&root, &verb) {
                    Ok(()) => {
                        let stub = plant_stub(&root, &verb).unwrap_or(false);
                        g.blocked.insert(
                            id.clone(),
                            BlockedEntry {
                                display: display.clone(),
                                root_label: root.label.clone(),
                                at: now,
                                stub_locked: stub,
                            },
                        );
                        let ev = GuardEvent {
                            at: now,
                            entry_id: id.clone(),
                            display: display.clone(),
                            root_label: root.label.clone(),
                            action: "re_blocked".to_string(),
                            detail: if dll.is_empty() {
                                format!("占位键被改写，已重新阻止：{}", target)
                            } else {
                                format!("占位键被改写，已重新阻止：{}", dll)
                            },
                            repeat: 99,
                        };
                        record_event(&mut g, ev.clone());
                        produced.push(ev);
                    }
                    Err(e) => {
                        let ev = GuardEvent {
                            at: now,
                            entry_id: id.clone(),
                            display: display.clone(),
                            root_label: root.label.clone(),
                            action: "blocked_skip".to_string(),
                            detail: e,
                            repeat: 99,
                        };
                        record_event(&mut g, ev.clone());
                        produced.push(ev);
                    }
                }
                continue;
            }
            // 基线里的可信条目：更新出现计数但不处理
            if g.baseline.contains_key(&id) {
                continue;
            }
            let (display, target, dll) = describe(&root, &verb);
            let stamp = g.appearances.entry(id.clone()).or_default();
            stamp.push(now);
            stamp.retain(|t| now - *t <= window_ms);
            let repeat = stamp.len() as u32;

            let hit_limit = repeat >= settings.repeat_limit.max(1);
            let (action, detail) = if hit_limit {
                match delete_entry(&root, &verb) {
                    Ok(()) => {
                        let stub = plant_stub(&root, &verb).unwrap_or(false);
                        g.blocked.insert(
                            id.clone(),
                            BlockedEntry {
                                display: display.clone(),
                                root_label: root.label.clone(),
                                at: now,
                                stub_locked: stub,
                            },
                        );
                        g.blocked_total += 1;
                        g.appearances.remove(&id);
                        (
                            "force_blocked",
                            format!(
                                "{} 秒内第 {} 次出现，已删除并锁定占位键（{}）",
                                settings.window_secs,
                                repeat,
                                if dll.is_empty() {
                                    target.clone()
                                } else {
                                    dll.clone()
                                }
                            ),
                        )
                    }
                    Err(e) => ("block_failed", e),
                }
            } else if settings.remove_on_first_sight {
                match delete_entry(&root, &verb) {
                    Ok(()) => {
                        g.removed_total += 1;
                        (
                            "auto_removed",
                            format!(
                                "陌生条目首次出现即移除：{}",
                                if dll.is_empty() {
                                    target.clone()
                                } else {
                                    dll.clone()
                                }
                            ),
                        )
                    }
                    Err(e) => ("remove_failed", e),
                }
            } else {
                (
                    "noticed",
                    format!(
                        "陌生条目（{}），已在基线外记录：{}",
                        root.label,
                        if dll.is_empty() {
                            target.clone()
                        } else {
                            dll.clone()
                        }
                    ),
                )
            };

            let ev = GuardEvent {
                at: now,
                entry_id: id.clone(),
                display,
                root_label: root.label.clone(),
                action: action.to_string(),
                detail,
                repeat,
            };
            record_event(&mut g, ev.clone());
            produced.push(ev);
        }
    }

    g.last_scan_at = now;
    // 清理窗外的出现记录，避免文件越长越大
    for stamp in g.appearances.values_mut() {
        stamp.retain(|t| now - *t <= window_ms);
    }
    g.appearances.retain(|_, v| !v.is_empty());
    save_state_locked(&g);
    drop(g);

    for ev in &produced {
        let _ = app.emit("context-guard", ev);
    }
    produced
}

fn guard_loop(app: tauri::AppHandle) {
    THREAD_ALIVE.store(true, Ordering::SeqCst);
    while !THREAD_STOP.load(Ordering::SeqCst) {
        let interval = {
            let g = state().lock().unwrap_or_else(|p| p.into_inner());
            g.settings.interval_secs.clamp(5, 3600)
        };
        scan_once(&app);
        // 分段睡眠，关开关时界面不用等满一个周期
        let mut waited = 0u32;
        while waited < interval && !THREAD_STOP.load(Ordering::SeqCst) {
            std::thread::sleep(std::time::Duration::from_millis(500));
            waited += 1;
        }
    }
    THREAD_ALIVE.store(false, Ordering::SeqCst);
    THREAD_STOP.store(false, Ordering::SeqCst);
}

fn start_guard(app: tauri::AppHandle) {
    if THREAD_ALIVE.load(Ordering::SeqCst) {
        return;
    }
    THREAD_STOP.store(false, Ordering::SeqCst);
    std::thread::Builder::new()
        .name("context-guard".to_string())
        .spawn(move || guard_loop(app))
        .ok();
}

fn stop_guard() {
    THREAD_STOP.store(true, Ordering::SeqCst);
}

fn apply_root_locks(enable: bool) -> Vec<String> {
    let mut failures = Vec::new();
    let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
    for root in roots() {
        let id = root_id(&root);
        let result = if enable {
            if !g.saved_acl.contains_key(&id) {
                if let Ok((prefix, aces)) =
                    unsafe { read_dacl_sddl(&sd_path(&root.hive, &root.path)) }
                {
                    g.saved_acl
                        .insert(id.clone(), format!("{}D:{}", prefix, aces));
                }
            }
            lock_root(&root)
        } else {
            let old = g.saved_acl.get(&id).cloned();
            unlock_root(&root, old.as_deref())
        };
        match result {
            Ok(()) => {
                if enable {
                    if !g.locked_roots.contains(&id) {
                        g.locked_roots.push(id);
                    }
                } else {
                    if let Some(at) = g.locked_roots.iter().position(|x| *x == id) {
                        g.locked_roots.remove(at);
                    }
                    g.saved_acl.remove(&id);
                }
            }
            Err(e) => failures.push(format!("{}：{}", root.label, e)),
        }
    }
    g.settings.lock_roots = enable;
    save_state_locked(&g);
    failures
}

// ---------- 对外命令 ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SettingsInput {
    pub interval_secs: u32,
    pub window_secs: u32,
    pub repeat_limit: u32,
    pub remove_on_first_sight: bool,
}

fn root_locked_ids() -> Vec<String> {
    let mut out = Vec::new();
    for root in roots() {
        if root_is_locked(&root) {
            out.push(root_id(&root));
        }
    }
    out
}

/// 当前所有受管条目
#[tauri::command]
pub async fn guard_scan_entries() -> Result<Vec<MenuEntry>, String> {
    let g = state().lock().unwrap_or_else(|p| p.into_inner());
    let locked: Vec<String> = root_locked_ids();
    let mut out = Vec::new();
    for root in roots() {
        let id = root_id(&root);
        let locked_flag = locked.contains(&id);
        for verb in child_names(&root) {
            let entry_id = format!("{}|{}", id, verb);
            let (display, target, dll) = describe(&root, &verb);
            let st = if g.blocked.contains_key(&entry_id) {
                "blocked"
            } else if g.baseline.contains_key(&entry_id) {
                "trusted"
            } else {
                "unknown"
            };
            out.push(MenuEntry {
                id: entry_id,
                root_label: root.label.clone(),
                root_category: root.category.clone(),
                verb,
                display,
                target,
                dll,
                state: st.to_string(),
                root_locked: locked_flag,
            });
        }
    }
    Ok(out)
}

/// 守卫总览
#[tauri::command]
pub async fn guard_get_state() -> Result<GuardView, String> {
    let g = state().lock().unwrap_or_else(|p| p.into_inner());
    let locked = root_locked_ids();
    let roots = roots();
    let mut rows = Vec::with_capacity(roots.len());
    for root in roots {
        let id = root_id(&root);
        rows.push(RootRow {
            exists: open_read(&root).is_ok(),
            locked: locked.contains(&id),
            entries: child_names(&root).len(),
            id,
            label: root.label.clone(),
            category: root.category.clone(),
        });
    }
    Ok(GuardView {
        settings: g.settings.clone(),
        running: THREAD_ALIVE.load(Ordering::SeqCst),
        baseline_count: g.baseline.len(),
        blocked: g
            .blocked
            .iter()
            .map(|(id, b)| BlockedRow {
                id: id.clone(),
                display: b.display.clone(),
                root_label: b.root_label.clone(),
                at: b.at,
                stub_locked: b.stub_locked,
            })
            .collect(),
        locked_roots: locked,
        roots: rows,
        events: g.events.iter().rev().take(120).cloned().collect(),
        last_scan_at: g.last_scan_at,
        removed_total: g.removed_total,
        blocked_total: g.blocked_total,
        elevated: is_elevated(),
    })
}

/// 开/关守卫
#[tauri::command]
pub async fn guard_set_enabled(app: tauri::AppHandle, enabled: bool) -> Result<bool, String> {
    {
        let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
        g.settings.enabled = enabled;
        save_state_locked(&g);
    }
    if enabled {
        let want_lock = {
            let g = state().lock().unwrap_or_else(|p| p.into_inner());
            g.settings.lock_roots
        };
        if want_lock {
            apply_root_locks(true);
        }
        start_guard(app);
    } else {
        stop_guard();
    }
    Ok(THREAD_ALIVE.load(Ordering::SeqCst))
}

/// 守卫参数
#[tauri::command]
pub async fn guard_set_settings(input: SettingsInput) -> Result<GuardSettings, String> {
    let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
    g.settings.interval_secs = input.interval_secs.clamp(5, 3600);
    g.settings.window_secs = input.window_secs.clamp(30, 86_400);
    g.settings.repeat_limit = input.repeat_limit.clamp(1, 20);
    g.settings.remove_on_first_sight = input.remove_on_first_sight;
    let out = g.settings.clone();
    save_state_locked(&g);
    Ok(out)
}

/// 把当前注册表里的一切当成可信基线
#[tauri::command]
pub async fn guard_rebuild_baseline() -> Result<usize, String> {
    let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
    g.baseline.clear();
    let mut count = 0;
    for root in roots() {
        let id = root_id(&root);
        for verb in child_names(&root) {
            let (display, _, _) = describe(&root, &verb);
            g.baseline.insert(format!("{}|{}", id, verb), display);
            count += 1;
        }
    }
    g.appearances.clear();
    save_state_locked(&g);
    Ok(count)
}

/// 单独把某条加进可信名单
#[tauri::command]
pub async fn guard_trust_entry(entry_id: String) -> Result<usize, String> {
    let (root_path, verb) = split_entry_id(&entry_id);
    let root = find_root(&root_path).ok_or("找不到对应的注册表位置")?;
    let (display, _, _) = describe(&root, &verb);
    let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
    g.baseline.insert(entry_id.clone(), display.clone());
    g.appearances.remove(&entry_id);
    let count = g.baseline.len();
    record_event(
        &mut g,
        GuardEvent {
            at: now_ms(),
            entry_id: entry_id.clone(),
            display,
            root_label: root.label.clone(),
            action: "trusted".to_string(),
            detail: "已加入可信名单，守卫不再处理该条目".to_string(),
            repeat: 0,
        },
    );
    save_state_locked(&g);
    Ok(count)
}

/// 强制阻止某条：删除 + 占位键拒绝 ACL
#[tauri::command]
pub async fn guard_block_entry(entry_id: String) -> Result<bool, String> {
    let (root_path, verb) = split_entry_id(&entry_id);
    let root = find_root(&root_path).ok_or("找不到对应的注册表位置")?;
    let (display, _, _) = describe(&root, &verb);
    let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
    if g.baseline.contains_key(&entry_id) {
        g.baseline.remove(&entry_id);
    }
    let outcome = delete_entry(&root, &verb).and_then(|_| plant_stub(&root, &verb));
    match outcome {
        Ok(stub) => {
            g.blocked.insert(
                entry_id.clone(),
                BlockedEntry {
                    display: display.clone(),
                    root_label: root.label.clone(),
                    at: now_ms(),
                    stub_locked: stub,
                },
            );
            g.blocked_total += 1;
            g.appearances.remove(&entry_id);
            record_event(
                &mut g,
                GuardEvent {
                    at: now_ms(),
                    entry_id: entry_id.clone(),
                    display: display.clone(),
                    root_label: root.label.clone(),
                    action: "force_blocked".to_string(),
                    detail: if stub {
                        "手动阻止：已删除并锁住占位键".to_string()
                    } else {
                        "手动阻止：已删除，但占位键权限没能改（可能是非管理员）".to_string()
                    },
                    repeat: 0,
                },
            );
            save_state_locked(&g);
            drop(g);
            notify_shell();
            Ok(stub)
        }
        Err(e) => {
            record_event(
                &mut g,
                GuardEvent {
                    at: now_ms(),
                    entry_id,
                    display,
                    root_label: root.label.clone(),
                    action: "block_failed".to_string(),
                    detail: e.clone(),
                    repeat: 0,
                },
            );
            save_state_locked(&g);
            Err(e)
        }
    }
}

/// 解除某条的强制阻止（删掉占位键并放开权限）
#[tauri::command]
pub async fn guard_unblock_entry(entry_id: String) -> Result<bool, String> {
    let (root_path, verb) = split_entry_id(&entry_id);
    let root = find_root(&root_path).ok_or("找不到对应的注册表位置")?;
    let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
    let display = g
        .blocked
        .get(&entry_id)
        .map(|b| b.display.clone())
        .unwrap_or_else(|| verb.clone());
    let result = remove_stub(&root, &verb);
    g.blocked.remove(&entry_id);
    record_event(
        &mut g,
        GuardEvent {
            at: now_ms(),
            entry_id,
            display,
            root_label: root.label.clone(),
            action: "unblocked".to_string(),
            detail: match &result {
                Ok(()) => "已解除阻止".to_string(),
                Err(e) => format!("解除失败：{}", e),
            },
            repeat: 0,
        },
    );
    save_state_locked(&g);
    drop(g);
    notify_shell();
    result.map(|_| true)
}

/// 开启/关闭注册表层面的新增拦截
#[tauri::command]
pub async fn guard_set_lock(enable: bool) -> Result<Vec<String>, String> {
    let failures = apply_root_locks(enable);
    let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
    record_event(
        &mut g,
        GuardEvent {
            at: now_ms(),
            entry_id: String::new(),
            display: String::new(),
            root_label: String::new(),
            action: if enable {
                "locked".to_string()
            } else {
                "unlocked".to_string()
            },
            detail: if enable {
                if failures.is_empty() {
                    "已给全部受管根键加上禁止新增的拒绝项".to_string()
                } else {
                    format!(
                        "已锁定 {} 处，失败 {} 处",
                        roots().len() - failures.len(),
                        failures.len()
                    )
                }
            } else {
                "已解除全部新增拦截".to_string()
            },
            repeat: 0,
        },
    );
    save_state_locked(&g);
    Ok(failures)
}

/// 立即跑一轮扫描
#[tauri::command]
pub async fn guard_scan_now(app: tauri::AppHandle) -> Result<Vec<GuardEvent>, String> {
    Ok(scan_once(&app))
}

/// 清空事件流水
#[tauri::command]
pub async fn guard_clear_events() -> Result<(), String> {
    let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
    g.events.clear();
    save_state_locked(&g);
    Ok(())
}

/// 是否以管理员令牌运行（锁定机器级根键需要）
fn is_elevated() -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return false;
        }
        let mut elev = TOKEN_ELEVATION { TokenIsElevated: 0 };
        let mut len: u32 = 0;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            &mut elev as *mut TOKEN_ELEVATION as *mut _,
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut len,
        );
        CloseHandle(token);
        ok != 0 && elev.TokenIsElevated != 0
    }
}
