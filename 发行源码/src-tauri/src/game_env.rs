//! 游戏环境精修：一组全部落在 HKCU 的注册表开关，逐项可还原。
//!
//! 设计约束：
//! - 只写当前用户配置（HKCU），不碰 HKLM，因此不需要管理员权限，也不会影响其他账户。
//! - 应用前把原值写进 `app_data_dir/game-env-backup.json`，「还原」按备份精确回滚；
//!   原本不存在的值在还原时删除，而不是猜一个默认值。
//! - 每一项都要能独立判定当前状态，界面才能显示真实的「已优化 / 未优化」。

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::Manager;
use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE};
use winreg::RegKey;

/// 注册表里的实际取值。`Control Panel\Desktop` 下多数值是 REG_SZ，其余是 REG_DWORD。
#[derive(Clone, Debug, Serialize, Deserialize)]
enum OwnedVal {
    Dword(u32),
    Sz(String),
}

/// 目标值用借用形式表达，方便写进 `const` 规格表。
#[derive(Clone, Copy, Debug)]
enum Target {
    Dword(u32),
    Sz(&'static str),
}

impl Target {
    fn matches(self, current: &Option<OwnedVal>) -> bool {
        match (self, current) {
            (Target::Dword(a), Some(OwnedVal::Dword(b))) => a == *b,
            (Target::Sz(a), Some(OwnedVal::Sz(b))) => a.eq_ignore_ascii_case(b),
            _ => false,
        }
    }

    fn write(self, key: &RegKey, name: &str) -> Result<(), String> {
        match self {
            Target::Dword(v) => key.set_value(name, &v),
            Target::Sz(v) => key.set_value(name, &v),
        }
        .map_err(|e| format!("写入 {name} 失败: {e}"))
    }
}

#[derive(Clone, Copy, Debug)]
struct Entry {
    path: &'static str,
    name: &'static str,
    target: Target,
}

#[derive(Clone, Copy, Debug)]
struct TweakSpec {
    id: &'static str,
    title: &'static str,
    desc: &'static str,
    category: &'static str,
    /// 生效需要重新登录 / 重启资源管理器
    needs_relogin: bool,
    entries: &'static [Entry],
}

const SPECS: &[TweakSpec] = &[
    TweakSpec {
        id: "visual_effects",
        title: "关闭桌面动画与视觉特效",
        desc: "把视觉效果方案切到「最佳性能」，去掉窗口动画、淡入淡出与阴影，窗口切换更跟手。",
        category: "视觉响应",
        needs_relogin: true,
        entries: &[Entry {
            path: "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VisualEffects",
            name: "VisualFXSetting",
            target: Target::Dword(2),
        }],
    },
    TweakSpec {
        id: "menu_show_delay",
        title: "菜单弹出零延迟",
        desc: "系统默认给菜单约 400ms 显示延迟，归零后右键菜单与子菜单立即弹出。",
        category: "视觉响应",
        needs_relogin: true,
        entries: &[Entry {
            path: "Control Panel\\Desktop",
            name: "MenuShowDelay",
            target: Target::Sz("0"),
        }],
    },
    TweakSpec {
        id: "drag_full_windows",
        title: "拖动窗口显示完整内容",
        desc: "开启后拖动窗口不再只画一个虚线框，多屏挪窗时不再出现空白残影。",
        category: "视觉响应",
        needs_relogin: true,
        entries: &[Entry {
            path: "Control Panel\\Desktop",
            name: "DragFullWindows",
            target: Target::Sz("1"),
        }],
    },
    TweakSpec {
        id: "transparency",
        title: "关闭透明效果",
        desc: "关掉亚克力透明，减少 DWM 合成分支，低端显卡与高刷屏下更稳。",
        category: "视觉响应",
        needs_relogin: false,
        entries: &[Entry {
            path: "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
            name: "EnableTransparency",
            target: Target::Dword(0),
        }],
    },
    TweakSpec {
        id: "gamebar_capture",
        title: "关闭游戏栏后台录制",
        desc: "关掉 GameDVR 后台录制与游戏栏捕获，避免它常驻占用 GPU 编码器与磁盘写入。",
        category: "后台干扰",
        needs_relogin: false,
        entries: &[
            Entry {
                path: "System\\GameConfigStore",
                name: "GameDVR_Enabled",
                target: Target::Dword(0),
            },
            Entry {
                path: "Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR",
                name: "AppCaptureEnabled",
                target: Target::Dword(0),
            },
        ],
    },
    TweakSpec {
        id: "toast_notifications",
        title: "关闭通知弹窗",
        desc: "停掉 Toast 通知，对局中不再被消息弹窗抢焦点。还原即恢复通知。",
        category: "后台干扰",
        needs_relogin: true,
        entries: &[Entry {
            path: "Software\\Microsoft\\Windows\\CurrentVersion\\PushNotifications",
            name: "ToastEnabled",
            target: Target::Dword(0),
        }],
    },
    TweakSpec {
        id: "taskbar_widgets",
        title: "隐藏任务栏小组件",
        desc: "小组件进程会在后台持续拉取资讯，关掉可去掉这个常驻开销。",
        category: "后台干扰",
        needs_relogin: false,
        entries: &[Entry {
            path: "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced",
            name: "TaskbarDa",
            target: Target::Dword(0),
        }],
    },
    TweakSpec {
        id: "recent_docs_tracking",
        title: "不追踪最近打开的文件",
        desc: "关闭 Start_TrackDocs，不再为跳转列表维护最近文件记录，同时少一处隐私外泄。",
        category: "隐私与开销",
        needs_relogin: true,
        entries: &[Entry {
            path: "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced",
            name: "Start_TrackDocs",
            target: Target::Dword(0),
        }],
    },
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameEnvTweak {
    id: &'static str,
    title: &'static str,
    desc: &'static str,
    category: &'static str,
    needs_relogin: bool,
    applied: bool,
    revertible: bool,
}

/// 备份条目：记录原值与「原本是否存在」，还原时才能区分写回原值和删除键值。
#[derive(Clone, Debug, Serialize, Deserialize)]
struct BackupEntry {
    existed: bool,
    value: Option<OwnedVal>,
}

type Backup = HashMap<String, HashMap<String, BackupEntry>>;

fn spec_of(id: &str) -> Option<&'static TweakSpec> {
    SPECS.iter().find(|s| s.id == id)
}

fn backup_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建数据目录失败: {e}"))?;
    Ok(dir.join("game-env-backup.json"))
}

fn load_backup(app: &tauri::AppHandle) -> Backup {
    match backup_file(app) {
        Ok(path) => fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default(),
        Err(_) => Backup::new(),
    }
}

fn save_backup(app: &tauri::AppHandle, backup: &Backup) -> Result<(), String> {
    let file = backup_file(app)?;
    let json = serde_json::to_string_pretty(backup).map_err(|e| e.to_string())?;
    fs::write(&file, json).map_err(|e| format!("写入备份失败: {e}"))
}

fn open_read(path: &str) -> Option<RegKey> {
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(path, KEY_READ)
        .ok()
}

fn read_value(path: &str, name: &str) -> Option<OwnedVal> {
    let key = open_read(path)?;
    if let Ok(v) = key.get_value::<u32, _>(name) {
        return Some(OwnedVal::Dword(v));
    }
    key.get_value::<String, _>(name).ok().map(OwnedVal::Sz)
}

fn write_target(e: &Entry) -> Result<(), String> {
    let root = RegKey::predef(HKEY_CURRENT_USER);
    let (key, _) = root
        .create_subkey(e.path)
        .map_err(|err| format!("打开 {} 失败: {err}", e.path))?;
    e.target.write(&key, e.name)
}

fn delete_value(e: &Entry) {
    if let Ok(key) = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(e.path, KEY_SET_VALUE)
    {
        let _ = key.delete_value(e.name);
    }
}

fn is_applied(s: &TweakSpec) -> bool {
    s.entries
        .iter()
        .all(|e| e.target.matches(&read_value(e.path, e.name)))
}

/// 给「游戏环境预设档」用的对外视图：id + 标题 + 当前是否已生效
pub async fn tweak_summary(app: tauri::AppHandle) -> Result<Vec<(String, String, bool)>, String> {
    let rows = get_game_env_tweaks(app).await?;
    Ok(rows
        .into_iter()
        .map(|tw| (tw.id.to_string(), tw.title.to_string(), tw.applied))
        .collect())
}

#[tauri::command]
pub async fn get_game_env_tweaks(app: tauri::AppHandle) -> Result<Vec<GameEnvTweak>, String> {
    let backup = load_backup(&app);
    Ok(SPECS
        .iter()
        .map(|s| GameEnvTweak {
            id: s.id,
            title: s.title,
            desc: s.desc,
            category: s.category,
            needs_relogin: s.needs_relogin,
            applied: is_applied(s),
            revertible: backup.contains_key(s.id),
        })
        .collect())
}

#[tauri::command]
pub async fn apply_game_env_tweaks(app: tauri::AppHandle, ids: Vec<String>) -> Result<(), String> {
    let mut backup = load_backup(&app);
    // 先算出本批要动的全部 HKCU 键，与 aq_registry 批量下发共用同一把 (hive\key) 级互斥锁。
    // MenuShowDelay / GameDVR_Enabled / AppCaptureEnabled 在 aq_registry 与这里重复定义，
    // 不加锁时「系统优化」与「游戏环境精修」并发点击会互相覆盖，结果随机。
    let lock_keys: Vec<String> = ids
        .iter()
        .filter_map(|id| spec_of(id))
        .flat_map(|s| s.entries.iter())
        .map(|e| crate::optimization::hkcu_key_signature(e.path))
        .collect();

    crate::optimization::with_reg_key_locks(&lock_keys, || -> Result<(), String> {
        for id in &ids {
            let s = spec_of(id).ok_or_else(|| format!("未知的优化项: {id}"))?;
            let slot = backup.entry(s.id.to_string()).or_default();
            for e in s.entries {
                let key = format!("{}\\{}", e.path, e.name);
                // 只在第一次应用时记录原值，重复点击不会把「已优化值」当成原值存下来
                slot.entry(key).or_insert_with(|| {
                    let current = read_value(e.path, e.name);
                    BackupEntry {
                        existed: current.is_some(),
                        value: current,
                    }
                });
                write_target(e)?;
            }
        }
        Ok(())
    })?;
    save_backup(&app, &backup)?;
    log::info!("游戏环境精修：已应用 {} 项", ids.len());
    Ok(())
}

#[tauri::command]
pub async fn revert_game_env_tweaks(app: tauri::AppHandle, ids: Vec<String>) -> Result<(), String> {
    let mut backup = load_backup(&app);
    // 还原同样加锁：aq_registry 的批量恢复可能写同一个键
    let lock_keys: Vec<String> = ids
        .iter()
        .filter_map(|id| spec_of(id))
        .flat_map(|s| s.entries.iter())
        .map(|e| crate::optimization::hkcu_key_signature(e.path))
        .collect();

    crate::optimization::with_reg_key_locks(&lock_keys, || -> Result<(), String> {
        for id in &ids {
            let s = spec_of(id).ok_or_else(|| format!("未知的优化项: {id}"))?;
            let Some(slot) = backup.remove(s.id) else {
                return Err(format!("「{}」没有可还原的备份", s.title));
            };
            for e in s.entries {
                let key = format!("{}\\{}", e.path, e.name);
                match slot.get(&key) {
                    Some(b) if b.existed => {
                        if let Some(v) = &b.value {
                            let root = RegKey::predef(HKEY_CURRENT_USER);
                            let (hk, _) = root
                                .create_subkey(e.path)
                                .map_err(|err| format!("打开 {} 失败: {err}", e.path))?;
                            match v {
                                OwnedVal::Dword(n) => hk
                                    .set_value(e.name, n)
                                    .map_err(|err| format!("还原 {} 失败: {err}", e.name))?,
                                OwnedVal::Sz(text) => hk
                                    .set_value(e.name, text)
                                    .map_err(|err| format!("还原 {} 失败: {err}", e.name))?,
                            }
                        }
                    }
                    // 原本不存在 → 删掉，交回系统默认值
                    Some(_) => delete_value(e),
                    None => {}
                }
            }
        }
        Ok(())
    })?;
    save_backup(&app, &backup)?;
    log::info!("游戏环境精修：已还原 {} 项", ids.len());
    Ok(())
}
