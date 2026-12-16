//! Lunath Box 内置浏览器扩展教程：释放共享扩展、复制路径和导出图文页。
//! 仅使用已内嵌的 extension_pack::EXT_FILES，不生成密钥、不安装扩展、不写浏览器配置。

use std::path::{Path, PathBuf};

const IMG_ADDRESS: &[u8] = include_bytes!("../tutorial/01-address.png");
const IMG_UNPACKED: &[u8] = include_bytes!("../tutorial/02-load-unpacked.png");
const IMG_SELECT: &[u8] = include_bytes!("../tutorial/03-select-folder.png");
const TUTORIAL_HTML: &str = include_str!("../tutorial/图文教程.html");

fn write_if_changed(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if std::fs::read(path).ok().as_deref() == Some(bytes) {
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    std::fs::write(path, bytes).map_err(|e| format!("写出 {} 失败：{e}", path.display()))
}

pub fn manual_extension_dir() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("拿不到程序目录：{e}"))?;
    let dir = exe.parent().ok_or_else(|| "拿不到程序目录".to_string())?;
    Ok(dir
        .join("浏览器扩展安装教程")
        .join("扩展")
        .join("Lunath_Download_Expand"))
}

#[derive(serde::Serialize)]
pub struct ManualExtensionResult {
    pub ok: bool,
    pub dir: String,
}

#[tauri::command]
pub async fn extension_prepare_manual() -> Result<ManualExtensionResult, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let dir = manual_extension_dir()?;
        crate::extension_pack::extract_files(&dir).map_err(|e| format!("释放共享扩展失败：{e}"))?;
        if !dir.join("manifest.json").is_file() {
            return Err("共享扩展释放不完整：缺少 manifest.json".to_string());
        }
        Ok(ManualExtensionResult {
            ok: true,
            dir: dir.to_string_lossy().to_string(),
        })
    })
    .await
    .map_err(|e| format!("准备共享扩展失败：{e}"))?
}

#[derive(serde::Serialize)]
pub struct GuideExportResult {
    pub ok: bool,
    pub dir: String,
    pub ext_dir: String,
    pub files: u32,
}

pub fn guide_dir() -> Result<PathBuf, String> {
    let desktop = dirs::desktop_dir()
        .or_else(dirs::home_dir)
        .ok_or_else(|| "找不到用户桌面目录".to_string())?;
    Ok(desktop.join("Lunath Box 浏览器扩展安装教程"))
}

#[tauri::command]
pub async fn extension_guide_export(ext_dir: String) -> Result<GuideExportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ext = PathBuf::from(&ext_dir);
        if !ext.join("manifest.json").is_file() {
            return Err("扩展目录无效，请先点“一键准备并复制路径”".to_string());
        }
        let dir = guide_dir()?;
        let html = TUTORIAL_HTML.replace("{EXT_DIR}", &ext_dir);
        let files = [
            ("图文教程.html", html.as_bytes().to_vec()),
            ("images/01-address.png", IMG_ADDRESS.to_vec()),
            ("images/02-load-unpacked.png", IMG_UNPACKED.to_vec()),
            ("images/03-select-folder.png", IMG_SELECT.to_vec()),
            ("使用说明.txt", format!(
                "Lunath Box 浏览器扩展安装教程\n\n1. 双击图文教程.html，按 5 步操作。\n2. 扩展目录：{}\n   加载解压缩的扩展时选这个文件夹本身。\n3. 主程序入口：设置 → 下载器扩展 → 安装教程。\n\n隐私：扩展只与本机 127.0.0.1 通信。\n", ext_dir).into_bytes()),
        ];
        for (rel, bytes) in &files {
            write_if_changed(&dir.join(rel), bytes)?;
        }
        Ok(GuideExportResult { ok: true, dir: dir.to_string_lossy().to_string(), ext_dir, files: files.len() as u32 })
    })
    .await
    .map_err(|e| format!("导出教程失败：{e}"))?
}

#[tauri::command]
pub fn extension_open_manager() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        // 只启动系统已装浏览器的普通扩展管理地址；不加载扩展、不写策略。
        // 外部启动若被 Chromium 拦截，教程同时给出可手动输入的地址。
        let candidates = [
            (
                r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                "edge://extensions/",
            ),
            (
                r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
                "edge://extensions/",
            ),
            (
                r"C:\Program Files\Google\Chrome\Application\chrome.exe",
                "chrome://extensions/",
            ),
        ];
        for (exe, url) in candidates {
            if Path::new(exe).is_file() {
                std::process::Command::new(exe)
                    .arg("--new-window")
                    .arg(url)
                    .spawn()
                    .map_err(|e| format!("打开浏览器失败：{e}"))?;
                return Ok(());
            }
        }
        Err("未检测到 Edge 或 Chrome，请手动打开 edge://extensions/".into())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("仅支持 Windows".into())
    }
}

#[tauri::command]
pub fn guide_open_folder(dir: String) -> Result<(), String> {
    let path = PathBuf::from(&dir);
    if !path.is_dir() {
        return Err(format!("不是有效目录：{dir}"));
    }
    std::process::Command::new("explorer.exe")
        .arg(&path)
        .spawn()
        .map_err(|e| format!("打开文件夹失败：{e}"))?;
    Ok(())
}
