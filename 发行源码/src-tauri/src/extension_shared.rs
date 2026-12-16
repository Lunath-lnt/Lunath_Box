//! 共享扩展 Lunath_Download_Expand 的就位与迁移（与 Lunath Download Tool 同一个包）。
//!
//! 2026-11-17 双 AI 协作约定：同一个扩展同时服务 Box 与下载器、下载器侧优先。
//! 安装机制整搬自下载器侧 `extension_pack.rs` / `extension_install.rs`（同一算法）：
//!   1. 机器级 RSA 密钥（唯一存放点与下载器相同：%APPDATA%\LunathDownloadTool\
//!      extension-key.bin）→ 两产品推出的扩展 ID 永远一致，浏览器里只有一个扩展；
//!   2. 内嵌扩展文件 → ZIP → CRX3 签名 → 稳定路径
//!      `%LOCALAPPDATA%\LunathBox\extension\Lunath_Download_Expand.crx`；
//!   3. 外部安装注册表写具名值 path/version（键名＝密钥推导的扩展 ID）；
//!   4. 共享扩展就位后清理旧 ID（edmk…，LunathBox-Extension-1.2.1）注册项，
//!      杜绝双扩展双重接管；上架商店后本模块改为指向商店 ID。
//!
//! 私钥只在本机生成、只在本机使用，不进仓库、不上传。

use std::path::{Path, PathBuf};

/// 旧固定 ID 扩展（LunathBox-Extension-1.2.1，manifest key 推导）。
/// v13.2.1 起扩展改走商店分发，本常量只用于清理历史遗留的注册项，不再用于安装。
pub const LEGACY_EXT_ID: &str = "edmkffcbijnhfjanpnnpifdgfkfgbini";

/// 商店版扩展 ID（Edge Add-ons），与 extension_policy::EXTENSION_ID 保持一致。
pub const STORE_EXT_ID: &str = "cbmdmclfflfoljmgbplpgmlplhhppmon";

/// 共享扩展版本（与 manifest、extension_pack::EXT_VERSION 一致）。
pub fn shared_version() -> &'static str {
    crate::extension_pack::EXT_VERSION
}

/// 机器密钥唯一存放点（与下载器侧 key_path 相同，保证双端同 ID）。
fn shared_key_path_impl() -> PathBuf {
    std::env::var("APPDATA")
        .map(|p| {
            PathBuf::from(p)
                .join("LunathDownloadTool")
                .join("extension-key.bin")
        })
        .unwrap_or_else(|_| {
            dirs::data_local_dir()
                .unwrap_or_else(|| PathBuf::from("."))
                .join("LunathBox")
                .join("extension")
                .join("extension-key.bin")
        })
}

/// 运行时入口：测试重定向到可写临时目录（本机安全软件拒写测试进程对用户
/// 配置目录的写入 os error 5，同 battery_guard 测试口径；#[cfg(test)] 不参与
/// 发行编译，不影响产品行为）。
fn shared_key_path() -> PathBuf {
    #[cfg(test)]
    {
        std::env::temp_dir()
            .join("lunathbox_test_data")
            .join("LunathBox")
            .join("extension-key.bin")
    }
    #[cfg(not(test))]
    {
        shared_key_path_impl()
    }
}

/// 共享扩展 CRX 的稳定路径（注册表 path 指这里）。
fn shared_crx_path() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("LunathBox")
        .join("extension")
        .join("Lunath_Download_Expand.crx")
}

/// 带重试的小工具（杀软/索引器偶尔会短暂占用文件）。
fn retry_io<T>(mut f: impl FnMut() -> std::io::Result<T>) -> std::io::Result<T> {
    let mut last = None;
    for _ in 0..3 {
        match f() {
            Ok(v) => return Ok(v),
            Err(e) => {
                last = Some(e);
                std::thread::sleep(std::time::Duration::from_millis(180));
            }
        }
    }
    Err(last.unwrap())
}

fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("tmp-write");
    retry_io(|| std::fs::write(&tmp, bytes))?;
    retry_io(|| std::fs::rename(&tmp, path))
}

fn load_or_create_key() -> Result<(Vec<u8>, Vec<u8>), String> {
    // 返回 (private_blob, spki)：生成路径直接用 RsaKey.spki，读取路径由私钥推公钥
    let file = shared_key_path();
    if let Ok(blob) = std::fs::read(&file) {
        if !blob.is_empty() {
            let spki = crate::extension_pack::spki_from_private_blob(&blob)
                .map_err(|e| format!("解析扩展公钥失败：{e}"))?;
            return Ok((blob, spki));
        }
    }
    #[cfg(windows)]
    {
        let mut last = String::new();
        for _ in 0..3 {
            match crate::extension_pack::cng_generate() {
                Ok(key) => {
                    retry_io(|| std::fs::write(&file, &key.private_blob))
                        .map_err(|e| format!("保存扩展密钥失败：{e}"))?;
                    return Ok((key.private_blob, key.spki));
                }
                Err(e) => last = e,
            }
        }
        Err(format!("生成本机扩展密钥失败：{last}"))
    }
    #[cfg(not(windows))]
    {
        Err("仅支持 Windows".into())
    }
}

/// 当前机器密钥推出的扩展 ID（与下载器侧同密钥同 ID）。
pub fn shared_ext_id() -> Result<String, String> {
    let (_blob, spki) = load_or_create_key()?;
    Ok(crate::extension_pack::extension_id(&spki))
}

// ---------------------------------------------------------------------------
// 注册表（外部安装表具名值 path/version，键名＝扩展 ID）
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod registry {
    use super::{shared_crx_path, LEGACY_EXT_ID};
    use std::path::Path;
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WRITE};
    use winreg::RegKey;

    /// 外部安装表（Edge/Chrome；WOW6432Node 与安装脚本同槽；写入仅 HKCU，读取根键见 read_hives）。
    pub const EXTERNAL_BASES: [&str; 4] = [
        r"Software\Microsoft\Edge\Extensions",
        r"Software\Google\Chrome\Extensions",
        r"SOFTWARE\WOW6432Node\Microsoft\Edge\Extensions",
        r"SOFTWARE\WOW6432Node\Google\Chrome\Extensions",
    ];

    /// 写入用根键：应用侧只写 HKCU（当前用户），不动 HKLM 系统级配置
    /// （口径见 extension_policy.rs 顶部注释）。HKLM 需要管理员权限，非管理员下
    /// 写入必失败，不应再把它混入注册成功判定。
    fn write_hives() -> [isize; 1] {
        [HKEY_CURRENT_USER]
    }

    /// 读取/扫描/清理用根键：历史残留与下载器侧注册可能落在 HKLM，只读不写。
    fn read_hives() -> [isize; 2] {
        [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE]
    }

    /// 注册外部扩展：浏览器启动时按 path/version 装载本地 CRX（无需开发者模式）。
    pub fn register_external(ext_id: &str, crx: &Path, version: &str) -> bool {
        let crx_text = crx.to_string_lossy().to_string();
        let mut ok = false;
        for base in EXTERNAL_BASES {
            for root in write_hives() {
                let path = format!(r"{base}\{ext_id}");
                let Ok((key, _)) = RegKey::predef(root).create_subkey(&path) else {
                    continue;
                };
                // 具名值写入结果必须落判定：失败不再被 `let _ =` 静默吞掉
                let path_written = key.set_value("path", &crx_text).is_ok();
                let ver_written = key.set_value("version", &version).is_ok();
                if path_written && ver_written {
                    ok = true;
                } else {
                    log::warn!("[ext-shared] 注册表具名值写入失败: {path}");
                }
            }
        }
        ok
    }

    /// 回读确认 path/version 与期望一致。
    pub fn external_ok(ext_id: &str, crx: &Path, version: &str) -> bool {
        let want_path = crx.to_string_lossy().to_string();
        EXTERNAL_BASES.iter().any(|base| {
            let path = format!(r"{base}\{ext_id}");
            read_hives().iter().any(|root| {
                RegKey::predef(*root)
                    .open_subkey_with_flags(&path, KEY_READ)
                    .map(|key| {
                        let got_path = key.get_value::<String, _>("path").ok();
                        let got_ver = key.get_value::<String, _>("version").ok();
                        got_path.as_deref() == Some(want_path.as_str())
                            && got_ver.as_deref() == Some(version)
                    })
                    .unwrap_or(false)
            })
        })
    }

    /// 下载器侧是否已装共享扩展（注册路径指向其安装目录）——它的安装归它管，Box 不碰。
    pub fn download_tool_install_present() -> bool {
        for base in EXTERNAL_BASES {
            for root in read_hives() {
                let Ok(key) = RegKey::predef(root).open_subkey_with_flags(base, KEY_READ) else {
                    continue;
                };
                for name in key.enum_keys().flatten() {
                    let Ok(sub) = key.open_subkey(&name) else {
                        continue;
                    };
                    let path: String = sub.get_value("path").unwrap_or_default();
                    if path.to_ascii_lowercase().contains("lunathdownloadtool") {
                        return true;
                    }
                }
            }
        }
        false
    }

    /// 清理旧固定 ID 扩展的注册残留（外部安装表＋策略值），避免双扩展双重接管。
    pub fn cleanup_legacy_id() {
        for base in EXTERNAL_BASES {
            for root in read_hives() {
                let path = format!(r"{base}\{LEGACY_EXT_ID}");
                let _ = RegKey::predef(root).delete_subkey_all(&path);
            }
        }
        for base in [
            r"Software\Policies\Microsoft\Edge",
            r"Software\Policies\Google\Chrome",
            r"Software\Policies\BraveSoftware\Brave",
            r"Software\Policies\Vivaldi",
        ] {
            for list in ["ExtensionInstallForcelist", "ExtensionInstallAllowlist"] {
                let path = format!(r"{base}\{list}");
                if let Ok(key) = RegKey::predef(HKEY_CURRENT_USER)
                    .open_subkey_with_flags(&path, KEY_READ | KEY_WRITE)
                {
                    let victims: Vec<String> = key
                        .enum_values()
                        .flatten()
                        .filter(|(_, v)| v.to_string().contains(LEGACY_EXT_ID))
                        .map(|(n, _)| n)
                        .collect();
                    for name in victims {
                        let _ = key.delete_value(&name);
                    }
                }
            }
        }
    }

    /// 老注册还在吗（决定要不要清）。
    pub fn legacy_registered() -> bool {
        EXTERNAL_BASES.iter().any(|base| {
            let path = format!(r"{base}\{LEGACY_EXT_ID}");
            read_hives().iter().any(|root| {
                RegKey::predef(*root)
                    .open_subkey_with_flags(&path, KEY_READ)
                    .is_ok()
            })
        })
    }

    /// 稳定 CRX 路径（给外部引用）。
    pub fn crx_path() -> std::path::PathBuf {
        shared_crx_path()
    }
}

#[cfg(not(windows))]
mod registry {
    pub fn register_external(_id: &str, _crx: &Path, _version: &str) -> bool {
        false
    }
    pub fn external_ok(_id: &str, _crx: &Path, _version: &str) -> bool {
        false
    }
    pub fn download_tool_install_present() -> bool {
        false
    }
    pub fn cleanup_legacy_id() {}
    pub fn legacy_registered() -> bool {
        false
    }
    pub fn crx_path() -> std::path::PathBuf {
        std::path::PathBuf::new()
    }
}

/// 就位共享扩展（幂等）：密钥 → CRX3 → 稳定路径 → 注册表 → 清旧 ID。
/// 返回扩展 ID。下载器侧已装时不覆盖它的注册，只清旧 ID。
pub fn ensure_shared_extension() -> Result<String, String> {
    let ext_id = shared_ext_id()?;
    let version = shared_version();

    if registry::download_tool_install_present() {
        log::info!(
            "[ext-shared] 下载器侧已装共享扩展（id={}），Box 不重复注册；仅清旧 ID 残留",
            ext_id
        );
        if registry::legacy_registered() {
            registry::cleanup_legacy_id();
            log::info!(
                "[ext-shared] 旧 ID {} 注册已清理（防双扩展）",
                LEGACY_EXT_ID
            );
        }
        return Ok(ext_id);
    }

    // 同密钥 + 同内嵌资源 → CRX 字节级可复现；完整则不重写
    let (blob, spki) = load_or_create_key()?;
    let zip = crate::extension_pack::build_zip(crate::extension_pack::EXT_FILES);
    let crx = crate::extension_pack::build_crx(&zip, &spki, &blob, &ext_id)?;
    let crx_file = registry::crx_path();
    let same = std::fs::read(&crx_file)
        .ok()
        .map(|have| have == crx)
        .unwrap_or(false);
    if !same {
        write_atomic(&crx_file, &crx).map_err(|e| format!("写入 CRX 失败：{e}"))?;
    }

    let registered = registry::register_external(&ext_id, &crx_file, version)
        && registry::external_ok(&ext_id, &crx_file, version);
    if !registered {
        return Err("外部扩展注册表写入失败（可能被安全软件拦截）".to_string());
    }

    if registry::legacy_registered() {
        registry::cleanup_legacy_id();
        log::info!(
            "[ext-shared] 旧 ID {} 注册已清理（防双扩展）",
            LEGACY_EXT_ID
        );
    }
    log::info!(
        "[ext-shared] 共享扩展就位 id={} v{} crx={}（{}）",
        ext_id,
        version,
        crx_file.display(),
        if same { "同版本复用" } else { "已重写" }
    );
    Ok(ext_id)
}

/// 安装/修复当前内嵌共享扩展（与下载器同一协议、同一密钥路径）。
#[tauri::command]
pub fn extension_install_shared() -> Result<String, String> {
    ensure_shared_extension()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 密钥路径必须与下载器侧相同（双端同 ID 的前提）。
    #[test]
    fn key_path_is_shared_with_download_tool() {
        let p = shared_key_path_impl();
        let s = p.to_string_lossy();
        assert!(
            s.ends_with(r"LunathDownloadTool\extension-key.bin"),
            "实际: {s}"
        );
    }

    /// 幂等：连续两次就位，扩展 ID 稳定不变。
    #[test]
    #[cfg(windows)]
    fn ext_id_stable_across_calls() {
        let a = shared_ext_id().expect("取 ID 失败");
        let b = shared_ext_id().expect("取 ID 失败");
        assert_eq!(a, b);
        assert_eq!(a.len(), 32);
    }
}
