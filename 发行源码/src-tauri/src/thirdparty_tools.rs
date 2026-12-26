use serde::{Deserialize, Serialize};
use std::fs;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::Emitter;

const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThirdPartyTool {
    pub id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    pub tool_type: String,
    pub download_url: String,
    pub file_name: String,
    pub website_url: Option<String>,
    pub check_executable: Option<String>,
}

fn get_tools_directory() -> PathBuf {
    let mut path = dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("."));
    path.push("LunathBox");
    path.push("Tools");
    if !path.exists() {
        let _ = fs::create_dir_all(&path);
    }
    path
}

fn get_tools_list() -> Vec<ThirdPartyTool> {
    vec![
        ThirdPartyTool {
            id: "memreduct".to_string(),
            name: "Memreduct".to_string(),
            description: "内存清理工具".to_string(),
            category: "optimization".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://memreduct.org".to_string()),
            check_executable: Some("memreduct.exe".to_string()),
        },
        ThirdPartyTool {
            id: "optimizer".to_string(),
            name: "Optimizer".to_string(),
            description: "Windows系统优化工具".to_string(),
            category: "optimization".to_string(),
            tool_type: "portable".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://github.com/hellzerg/optimizer/".to_string()),
            check_executable: None,
        },
        ThirdPartyTool {
            id: "cpu-z".to_string(),
            name: "CPU-Z".to_string(),
            description: "CPU信息检测工具".to_string(),
            category: "hardware".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://www.cpuid.com/softwares/cpu-z.html".to_string()),
            check_executable: Some("cpuz.exe".to_string()),
        },
        ThirdPartyTool {
            id: "gpu-z".to_string(),
            name: "GPU-Z".to_string(),
            description: "显卡信息检测工具".to_string(),
            category: "hardware".to_string(),
            tool_type: "portable".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://www.techpowerup.com/gpuz/".to_string()),
            check_executable: None,
        },
        ThirdPartyTool {
            id: "process-lasso".to_string(),
            name: "Process Lasso".to_string(),
            description: "系统进程优化工具".to_string(),
            category: "optimization".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://bitsum.com/download-process-lasso/".to_string()),
            check_executable: Some("ProcessLassoLauncher.exe".to_string()),
        },
        ThirdPartyTool {
            id: "fxsound".to_string(),
            name: "FxSound".to_string(),
            description: "音频增强工具".to_string(),
            category: "assistant".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://www.fxsound.com/download".to_string()),
            check_executable: Some("FxSound.exe".to_string()),
        },
        ThirdPartyTool {
            id: "msi-afterburner".to_string(),
            name: "MSI Afterburner".to_string(),
            description: "显卡超频监控工具".to_string(),
            category: "hardware".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://www.msi.cn/Landing/afterburner/graphics-cards".to_string()),
            check_executable: Some("MSIAfterburner.exe".to_string()),
        },
        ThirdPartyTool {
            id: "geek".to_string(),
            name: "Geek".to_string(),
            description: "软件卸载清理工具".to_string(),
            category: "assistant".to_string(),
            tool_type: "portable".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://geekuninstaller.com/".to_string()),
            check_executable: None,
        },
        ThirdPartyTool {
            id: "hwinfo".to_string(),
            name: "HWiNFO".to_string(),
            description: "硬件信息检测工具".to_string(),
            category: "hardware".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://www.hwinfo.com/".to_string()),
            check_executable: Some("HWiNFO64.exe".to_string()),
        },
        ThirdPartyTool {
            id: "crystaldiskinfo".to_string(),
            name: "CrystalDiskInfo".to_string(),
            description: "硬盘健康检测工具".to_string(),
            category: "hardware".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://crystalmark.info/en/software/crystaldiskinfo/".to_string()),
            check_executable: Some("DiskInfo64.exe".to_string()),
        },
        ThirdPartyTool {
            id: "core-temp".to_string(),
            name: "Core Temp".to_string(),
            description: "CPU温度监控工具".to_string(),
            category: "hardware".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://www.alcpu.com/CoreTemp/".to_string()),
            check_executable: Some("Core Temp.exe".to_string()),
        },
        ThirdPartyTool {
            id: "aida64".to_string(),
            name: "AIDA64".to_string(),
            description: "系统诊断基准测试工具".to_string(),
            category: "hardware".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://www.aida64.com/".to_string()),
            check_executable: Some("aida64.exe".to_string()),
        },
        ThirdPartyTool {
            id: "ddu".to_string(),
            name: "DDU".to_string(),
            description: "显卡驱动卸载工具".to_string(),
            category: "optimization".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some(
                "https://www.wagnardsoft.com/display-driver-uninstaller-DDU-".to_string(),
            ),
            check_executable: Some("Display Driver Uninstaller.exe".to_string()),
        },
        ThirdPartyTool {
            id: "lossless-scaling".to_string(),
            name: "Lossless Scaling".to_string(),
            description: "游戏帧生成缩放工具".to_string(),
            category: "optimization".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://store.steampowered.com/app/993090/".to_string()),
            check_executable: Some("LosslessScaling.exe".to_string()),
        },
        ThirdPartyTool {
            id: "everything".to_string(),
            name: "Everything".to_string(),
            description: "文件快速搜索工具".to_string(),
            category: "assistant".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://www.voidtools.com/".to_string()),
            check_executable: Some("Everything.exe".to_string()),
        },
        ThirdPartyTool {
            id: "dismpp".to_string(),
            name: "Dism++".to_string(),
            description: "系统维护优化工具".to_string(),
            category: "assistant".to_string(),
            tool_type: "portable".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://github.com/Chuyu-Team/Dism-Multi-language".to_string()),
            check_executable: None,
        },
        ThirdPartyTool {
            id: "snipaste".to_string(),
            name: "Snipaste".to_string(),
            description: "截图贴图工具".to_string(),
            category: "assistant".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://www.snipaste.com/".to_string()),
            check_executable: Some("Snipaste.exe".to_string()),
        },
        ThirdPartyTool {
            id: "powertoys".to_string(),
            name: "PowerToys".to_string(),
            description: "微软官方增强工具集".to_string(),
            category: "assistant".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://github.com/microsoft/PowerToys".to_string()),
            check_executable: Some("PowerToys.exe".to_string()),
        },
        ThirdPartyTool {
            id: "wiztree".to_string(),
            name: "WizTree".to_string(),
            description: "磁盘空间分析工具".to_string(),
            category: "assistant".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://diskanalyzer.com/".to_string()),
            check_executable: Some("WizTree.exe".to_string()),
        },
        ThirdPartyTool {
            id: "7zip".to_string(),
            name: "7-Zip".to_string(),
            description: "开源压缩解压工具".to_string(),
            category: "assistant".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://www.7-zip.org/".to_string()),
            check_executable: Some("7zFM.exe".to_string()),
        },
        ThirdPartyTool {
            id: "watt-toolkit".to_string(),
            name: "Watt Toolkit".to_string(),
            description: "开源网络加速工具".to_string(),
            category: "network".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://steampp.net/".to_string()),
            check_executable: Some("Steam++.exe".to_string()),
        },
        ThirdPartyTool {
            id: "trafficmonitor".to_string(),
            name: "TrafficMonitor".to_string(),
            description: "任务栏网速监控工具".to_string(),
            category: "network".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://github.com/zhongyang219/TrafficMonitor".to_string()),
            check_executable: Some("TrafficMonitor.exe".to_string()),
        },
        ThirdPartyTool {
            id: "rtss".to_string(),
            name: "RTSS".to_string(),
            description: "帧率统计显示工具".to_string(),
            category: "hardware".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some(
                "https://www.guru3d.com/download/rtss-rivatuner-statistics-server-download/"
                    .to_string(),
            ),
            check_executable: Some("RTSS.exe".to_string()),
        },
        ThirdPartyTool {
            id: "playnite".to_string(),
            name: "Playnite".to_string(),
            description: "全平台游戏库管理工具".to_string(),
            category: "assistant".to_string(),
            tool_type: "install".to_string(),
            download_url: String::new(),
            file_name: String::new(),
            website_url: Some("https://playnite.link/".to_string()),
            check_executable: Some("Playnite.DesktopApp.exe".to_string()),
        },
    ]
}

#[tauri::command]
pub fn get_thirdparty_tools() -> Vec<ThirdPartyTool> {
    get_tools_list()
}

#[tauri::command]
pub fn get_tool_install_path(tool_id: String) -> Option<String> {
    let tools = get_tools_list();
    if let Some(tool) = tools.iter().find(|t| t.id == tool_id) {
        if tool.tool_type == "install" {
            if let Some(check_exe) = &tool.check_executable {
                return find_via_desktop_shortcut(check_exe)
                    .map(|p| p.to_string_lossy().into_owned());
            }
        }
    }
    None
}

fn find_via_desktop_shortcut(exe_name: &str) -> Option<PathBuf> {
    let desktop_paths = get_desktop_paths();
    let mut lnk_files: Vec<PathBuf> = Vec::new();

    for desktop_path in desktop_paths {
        if !desktop_path.exists() {
            continue;
        }
        if let Ok(entries) = fs::read_dir(&desktop_path) {
            for entry in entries.flatten() {
                let path = entry.path();
                if let Some(ext) = path.extension() {
                    if ext.eq_ignore_ascii_case("lnk") {
                        lnk_files.push(path);
                    }
                }
            }
        }
    }

    if lnk_files.is_empty() {
        return None;
    }

    let lnk_paths: Vec<String> = lnk_files
        .iter()
        .map(|p| format!("'{}'", p.to_string_lossy().escape_default()))
        .collect();

    let ps_script = format!(
        r#"$shell = New-Object -ComObject WScript.Shell; @({}) | ForEach-Object {{ $shell.CreateShortcut($_).TargetPath }}"#,
        lnk_paths.join(",")
    );

    if let Ok(output) = Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &ps_script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        if output.status.success() {
            let output_str = String::from_utf8_lossy(&output.stdout);
            for line in output_str.lines() {
                let target = line.trim();
                if !target.is_empty() {
                    let target_path = PathBuf::from(target);
                    if let Some(file_name) = target_path.file_name() {
                        if file_name.to_string_lossy().eq_ignore_ascii_case(exe_name) {
                            return Some(target_path);
                        }
                    }
                }
            }
        }
    }

    None
}

fn get_desktop_paths() -> Vec<PathBuf> {
    let mut paths = Vec::new();

    if let Some(user_profile) = dirs::home_dir() {
        paths.push(user_profile.join("Desktop"));
    }

    paths.push(PathBuf::from("C:\\Users\\Public\\Desktop"));

    paths
}

/// 工具专属目录内主程序文件名关键词（不使用未核实的硬编码包内 exe 名）
fn portable_keywords(tool_id: &str) -> Vec<&'static str> {
    match tool_id {
        "optimizer" => vec!["optimizer"],
        "gpu-z" => vec!["gpu-z", "gpuz"],
        "geek" => vec!["geek"],
        "dismpp" => vec!["dism"],
        _ => vec![],
    }
}

fn is_non_launcher_exe_name(lower_name: &str) -> bool {
    !lower_name.contains("unins")
        && !lower_name.contains("uninstall")
        && !lower_name.contains("setup")
        && !lower_name.contains("installer")
}

/// 解析便携工具真实可执行文件路径：只返回真实存在的 .exe 文件，绝不返回目录路径。
fn resolve_portable_exe(tools_dir: &Path, tool: &ThirdPartyTool) -> Result<PathBuf, String> {
    let rel = tool.file_name.trim();
    if !rel.is_empty() {
        let direct = tools_dir.join(rel);
        if direct.is_file() {
            return Ok(direct);
        }
    }

    // 兼容用户手动解压到 Tools/<tool_id>/ 目录的情况：仅在专属子目录内匹配主程序名
    let sub_dir = tools_dir.join(&tool.id);
    let keywords = portable_keywords(&tool.id);
    if sub_dir.is_dir() && !keywords.is_empty() {
        let mut candidates: Vec<PathBuf> = Vec::new();
        let mut scan_dirs = vec![sub_dir.clone()];
        if let Ok(entries) = fs::read_dir(&sub_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    scan_dirs.push(p);
                }
            }
        }
        for dir in scan_dirs {
            if let Ok(entries) = fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if !p.is_file() {
                        continue;
                    }
                    let fname = entry.file_name().to_string_lossy().to_lowercase();
                    if !fname.ends_with(".exe") || !is_non_launcher_exe_name(&fname) {
                        continue;
                    }
                    if keywords.iter().any(|kw| fname.contains(kw)) {
                        candidates.push(p);
                    }
                }
            }
        }
        if !candidates.is_empty() {
            candidates.sort_by(|a, b| {
                let la = a.file_name().map(|s| s.len()).unwrap_or(usize::MAX);
                let lb = b.file_name().map(|s| s.len()).unwrap_or(usize::MAX);
                la.cmp(&lb).then_with(|| a.cmp(b))
            });
            return Ok(candidates.remove(0));
        }
    }

    Err(format!(
        "未找到「{}」的可执行程序（尚未下载解压或程序路径未指定）。请点击卡片前往官网下载解压，然后点击卡片右下角「+」手动指定主程序 .exe 后再运行。",
        tool.name
    ))
}

fn validate_tool_download(tool: &ThirdPartyTool) -> Result<(), String> {
    if tool.download_url.trim().is_empty() {
        return Err(format!(
            "「{}」暂未提供内置直链下载地址。请点击卡片前往官网下载，下载后用卡片右下角「+」指定主程序 .exe 运行。",
            tool.name
        ));
    }
    if tool.file_name.trim().is_empty() {
        return Err(format!(
            "「{}」未配置下载文件名，为避免写入无效路径已阻止下载。请前往官网下载后手动指定程序路径。",
            tool.name
        ));
    }
    Ok(())
}

#[tauri::command]
pub fn get_tool_download_path(tool_id: String) -> String {
    let tools = get_tools_list();
    if let Some(tool) = tools.iter().find(|t| t.id == tool_id) {
        if tool.file_name.trim().is_empty() {
            // 绝不把 tools_dir 目录路径当文件路径返回（避免被当成 exe 去 launch_game 弹文件夹）
            return String::new();
        }
        let tools_dir = get_tools_directory();
        return tools_dir
            .join(&tool.file_name)
            .to_string_lossy()
            .into_owned();
    }
    String::new()
}

#[tauri::command]
pub fn run_tool(tool_id: String) -> Result<(), String> {
    let tools = get_tools_list();
    if let Some(tool) = tools.iter().find(|t| t.id == tool_id) {
        match tool.tool_type.as_str() {
            "install" => {
                if let Some(check_exe) = &tool.check_executable {
                    if let Some(exe_path) = find_via_desktop_shortcut(check_exe) {
                        crate::utils::shell_open::shell_open_path(&exe_path)?;
                        return Ok(());
                    }
                    return Err("Executable not found".to_string());
                }
            }
            "portable" => {
                let tools_dir = get_tools_directory();
                let exe_path = resolve_portable_exe(&tools_dir, tool)?;
                if !exe_path.is_file() {
                    return Err(format!("未找到可执行文件: {}", exe_path.display()));
                }
                crate::utils::shell_open::shell_open_path(&exe_path)?;
            }
            _ => {}
        }
        Ok(())
    } else {
        Err("Tool not found".to_string())
    }
}

#[tauri::command]
pub async fn download_tool(tool_id: String, window: tauri::Window) -> Result<String, String> {
    let tools = get_tools_list();
    if let Some(tool) = tools.iter().find(|t| t.id == tool_id) {
        validate_tool_download(tool)?;
        let tools_dir = get_tools_directory();
        let file_path = tools_dir.join(&tool.file_name);

        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::limited(10))
            .build()
            .map_err(|e| e.to_string())?;
        let response = client
            .get(&tool.download_url)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !response.status().is_success() {
            return Err(format!("下载失败：HTTP {}", response.status().as_u16()));
        }

        let total_size = response.content_length().unwrap_or(0);

        let mut file = std::fs::File::create(&file_path).map_err(|e| e.to_string())?;

        use futures_util::StreamExt;
        let download_result = async {
            let mut stream = response.bytes_stream();
            let mut downloaded: u64 = 0;

            while let Some(chunk) = stream.next().await {
                let chunk = chunk.map_err(|e| e.to_string())?;
                std::io::Write::write_all(&mut file, &chunk).map_err(|e| e.to_string())?;
                downloaded += chunk.len() as u64;

                let progress = (downloaded * 100).checked_div(total_size).unwrap_or(0) as u32;

                let _ = window.emit(
                    "tool-download-progress",
                    serde_json::json!({
                        "tool_id": tool_id,
                        "progress": progress,
                    }),
                );
            }

            if total_size > 0 && downloaded != total_size {
                return Err(format!("下载不完整：声明 {total_size} 字节，实得 {downloaded} 字节"));
            }
            file.sync_all().map_err(|e| e.to_string())?;
            Ok(downloaded)
        }
        .await;

        if download_result.is_err() {
            drop(file);
            let _ = fs::remove_file(&file_path);
        }
        download_result?;

        Ok(file_path.to_string_lossy().into_owned())
    } else {
        Err("Tool not found".to_string())
    }
}

#[tauri::command]
pub async fn open_tool_installer(file_path: String) -> Result<(), String> {
    crate::utils::shell_open::shell_open(&file_path)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn portable_tools_never_resolve_directories_or_empty_urls() {
        let base = std::env::temp_dir().join(format!("lbx-tp-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let tools = get_tools_list();
        let optimizer = tools.iter().find(|t| t.id == "optimizer").unwrap();
        let gpuz = tools.iter().find(|t| t.id == "gpu-z").unwrap();

        let miss = resolve_portable_exe(&base, optimizer);
        assert!(miss.is_err());
        assert!(miss.unwrap_err().contains("未找到"));

        assert!(validate_tool_download(optimizer).is_err());
        assert_eq!(get_tool_download_path("optimizer".to_string()), "");
        assert_eq!(get_tool_download_path("gpu-z".to_string()), "");

        let opt_dir = base.join("optimizer");
        fs::create_dir_all(&opt_dir).unwrap();
        fs::write(opt_dir.join("uninstall.exe"), b"MZ").unwrap();
        fs::write(opt_dir.join("random-other.exe"), b"MZ").unwrap();
        let main_exe = opt_dir.join("Optimizer-Win10.exe");
        fs::write(&main_exe, b"MZ").unwrap();
        let found = resolve_portable_exe(&base, optimizer).unwrap();
        assert_eq!(found, main_exe);
        assert!(found.is_file());

        let gpu_dir = base.join("gpu-z");
        fs::create_dir_all(&gpu_dir).unwrap();
        let gpu_exe = gpu_dir.join("GPU-Z.exe");
        fs::write(&gpu_exe, b"MZ").unwrap();
        assert_eq!(resolve_portable_exe(&base, gpuz).unwrap(), gpu_exe);

        let _ = fs::remove_dir_all(&base);
    }
}
