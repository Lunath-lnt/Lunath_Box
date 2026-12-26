//! 硬件报告 Markdown / PNG 导出。
//!
//! Markdown 由同一份硬件快照直接生成；PNG 由内置纯 Rust 位图字体渲染，不依赖
//! node、浏览器或系统字体。

use std::path::Path;

use super::hardware_png::{render_report_png, ReportRow};
use super::hardware_report::{
    load_disk_data, merge_data, HardwareSnapshot, RECORDER,
};

fn collect_report_data() -> Result<(Vec<HardwareSnapshot>, String, crate::hardware::HardwareInfo, String), String> {
    {
        let mut guard = RECORDER.lock().unwrap();
        if let Some(recorder) = guard.as_mut() {
            super::hardware_report::flush_disk_buffer(recorder);
        }
    }
    let disk_data = load_disk_data();
    let session_data = {
        let guard = RECORDER.lock().unwrap();
        match guard.as_ref() {
            Some(recorder) => recorder.samples.iter().cloned().collect::<Vec<_>>(),
            None => return Err("记录器未启动".to_string()),
        }
    };
    let all_data = merge_data(disk_data, session_data);
    let start_ts = all_data
        .first()
        .map(|s| s.timestamp.clone())
        .unwrap_or_else(|| chrono::Local::now().to_rfc3339());
    let hardware = crate::hardware::get_hardware_info()
        .map_err(|e| format!("获取硬件信息失败: {}", e))?;
    let os_version = crate::hardware::long_os_version().unwrap_or_else(|| "Unknown".to_string());
    Ok((all_data, start_ts, hardware, os_version))
}

/// 把硬件快照汇总成 PNG 报告条目（标签为英文，值为型号原文的 ASCII 安全形式）。
fn build_report_rows(
    hardware: &crate::hardware::HardwareInfo,
    os_version: &str,
) -> Vec<ReportRow> {
    let cpu = format!(
        "{} ({}C/{}T)",
        hardware.cpu.name, hardware.cpu.cores, hardware.cpu.threads
    );
    let gpu = hardware
        .gpu
        .iter()
        .map(|g| g.name.clone())
        .filter(|n| !n.is_empty())
        .collect::<Vec<_>>()
        .join(", ");
    let gpu = if gpu.is_empty() { "-".to_string() } else { gpu };
    let mem_total: f64 = hardware.memory.iter().map(|m| m.capacity_gb).sum();
    let mem_speed = hardware
        .memory
        .first()
        .map(|m| m.speed_mhz)
        .unwrap_or(0);
    let mem_type = hardware
        .memory
        .first()
        .map(|m| m.memory_type.clone())
        .unwrap_or_default();
    let memory = if hardware.memory.is_empty() {
        "-".to_string()
    } else {
        format!("{:.1}GB {} @{}MHz", mem_total, mem_type, mem_speed)
    };
    let mobo = if hardware.motherboard.product.is_empty() {
        hardware.motherboard.manufacturer.clone()
    } else {
        format!(
            "{} / {}",
            hardware.motherboard.product, hardware.motherboard.manufacturer
        )
    };
    let mobo = if mobo.is_empty() { "-".to_string() } else { mobo };
    let disk = format!("{} drives", hardware.disk.len());

    vec![
        ReportRow { label: "CPU".to_string(), value: cpu },
        ReportRow { label: "GPU".to_string(), value: gpu },
        ReportRow { label: "Memory".to_string(), value: memory },
        ReportRow { label: "Motherboard".to_string(), value: mobo },
        ReportRow { label: "Disk".to_string(), value: disk },
        ReportRow { label: "OS".to_string(), value: os_version.to_string() },
    ]
}

#[tauri::command]
pub async fn export_hardware_report_markdown(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let (all_data, start_ts, hardware, os_version) = collect_report_data()?;
        let markdown = generate_markdown_report(&all_data, &start_ts, &hardware, &os_version);
        std::fs::write(&path, markdown).map_err(|e| format!("写入文件失败: {}", e))?;
        Ok(format!("Markdown 报告已导出 ({} 条数据)", all_data.len()))
    })
    .await
    .map_err(|e| format!("导出任务失败: {}", e))?
}

#[tauri::command]
pub async fn export_hardware_report_png(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let (all_data, start_ts, hardware, os_version) = collect_report_data()?;
        let rows = build_report_rows(&hardware, &os_version);
        render_report_png(
            "Lunath Box Hardware Report",
            &rows,
            &format!("Generated: {}", start_ts),
            Path::new(&path),
        )?;
        Ok(format!("PNG 报告已导出 ({} 条数据)", all_data.len()))
    })
    .await
    .map_err(|e| format!("导出任务失败: {}", e))?
}

pub fn generate_markdown_report(
    samples: &[HardwareSnapshot],
    start_ts: &str,
    hardware: &crate::hardware::HardwareInfo,
    os_version: &str,
) -> String {
    let mut out = String::new();
    out.push_str("# Lunath Box 硬件报告\n\n");
    out.push_str(&format!("- 开始时间：{}\n", start_ts));
    out.push_str(&format!("- 操作系统：{}\n", os_version));
    out.push_str(&format!("- 采样点数：{}\n\n", samples.len()));
    out.push_str("## 静态硬件\n\n");
    if let Ok(value) = serde_json::to_value(hardware) {
        if let Some(obj) = value.as_object() {
        for (key, value) in obj {
            let text = value.as_str().map(|s| s.to_string()).unwrap_or_else(|| value.to_string());
            out.push_str(&format!("- {}：{}\n", key, text));
        }
        }
    } else {
        out.push_str(&format!("```json\n{}\n```\n", serde_json::to_string_pretty(hardware).unwrap_or_default()));
    }
    out.push_str("\n## 采样数据\n\n");
    out.push_str("| 时间 | 秒 | CPU% | CPU温度 | GPU% | GPU温度 | 显存Used/Total | 内存% | SSD温度 |\n");
    out.push_str("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |\n");
    let step = (samples.len() / 600).max(1);
    for sample in samples.iter().step_by(step) {
        let fmt = |v: Option<f64>| match v {
            Some(n) => format!("{:.1}", n),
            None => "-".to_string(),
        };
        let vram = match (sample.gpu_vram_used, sample.gpu_vram_total) {
            (Some(u), Some(t)) => format!("{:.1}/{:.1}", u, t),
            (Some(u), None) => format!("{:.1}/-", u),
            _ => "-".to_string(),
        };
        out.push_str(&format!(
            "| {} | {} | {} | {} | {} | {} | {} | {} | {} |\n",
            sample.timestamp,
            sample.elapsed_sec,
            fmt(sample.cpu_usage),
            fmt(sample.cpu_temp),
            fmt(sample.gpu_usage),
            fmt(sample.gpu_temp),
            vram,
            fmt(sample.memory_usage),
            fmt(sample.ssd_temp),
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_contains_hardware_and_samples() {
        let sample = HardwareSnapshot {
            timestamp: "2026-12-24T12:00:00".into(),
            elapsed_sec: 1,
            cpu_usage: Some(12.5),
            cpu_temp: Some(45.0),
            cpu_clock: None,
            cpu_voltage: None,
            cpu_power: None,
            cpu_fan_speed: None,
            gpu_usage: Some(20.0),
            gpu_temp: Some(50.0),
            gpu_clock: None,
            gpu_voltage: None,
            gpu_power: None,
            gpu_fan_speed: None,
            gpu_vram_used: Some(2.0),
            gpu_vram_total: Some(8.0),
            gpu_memory_clock: None,
            memory_usage: Some(40.0),
            ssd_temp: Some(35.0),
        };
    let hardware: crate::hardware::HardwareInfo = serde_json::from_value(serde_json::json!({
        "cpu": {
            "name": "Test CPU", "manufacturer": "Test", "cores": 4, "threads": 8,
            "max_clock_speed": 3000, "l2_cache_size": 0, "l3_cache_size": 0,
            "load_percentage": null, "architecture": "x64", "socket": "AM4",
            "l2_cache_speed": null, "l3_cache_speed": null, "current_clock_speed": null,
            "ext_clock": null, "processor_id": "test", "family": 0, "stepping": "",
            "revision": "", "enabled_cores": null, "voltage_caps": null
        },
        "gpu": [], "memory": [],
        "motherboard": {
            "product": "", "manufacturer": "", "serial_number": "", "version": "",
            "bios_vendor": "", "bios_version": "", "bios_release_date": "",
            "system_manufacturer": "", "system_model": "", "system_type": "", "chassis_type": ""
        },
        "disk": [], "sound_card": [], "network_card": [], "monitor": []
    })).expect("valid test hardware fixture");
        let md = generate_markdown_report(&[sample], "2026-12-24", &hardware, "Windows 11");
        assert!(md.contains("# Lunath Box 硬件报告"));
        assert!(md.contains("Test CPU"));
        assert!(md.contains("12.5"));
        assert!(md.contains("2.0/8.0"));
    }
}

#[cfg(test)]
mod export_file_roundtrip_tests {
    #[test]
    fn md_and_png_exports_write_non_empty_files_png_decodes_and_no_node_spawn() {
        let hw = crate::hardware::get_hardware_info().expect("collect hardware info");
        let rows = super::build_report_rows(&hw, "Windows 11 (26100)");
        let md = super::generate_markdown_report(&[], "2026-12-25T10:00:00+08:00", &hw, "Windows 11 (26100)");
        assert!(md.contains("CPU"), "MD missing CPU field");
        assert!(md.contains("Lunath Box"), "MD missing report header");
        assert!(md.contains("系统"), "MD missing OS/system field");

        let dir = std::env::temp_dir().join(format!("lunath-hw-export-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let png_path = dir.join("report.png");
        let md_path = dir.join("report.md");
        crate::hardware_png::render_report_png("Lunath Box Hardware Report", &rows, "audit", &png_path).unwrap();
        std::fs::write(&md_path, md.as_bytes()).unwrap();

        let png_bytes = std::fs::read(&png_path).unwrap();
        assert!(png_bytes.len() > 10_000);
        let decoded = image::load_from_memory(&png_bytes).expect("PNG must be decodable by image crate");
        assert!(decoded.width() >= 600 && decoded.height() >= 200);
        assert_eq!(std::fs::read_to_string(&md_path).unwrap(), md);
        assert!(rows.len() >= 6);

        let src = include_str!("hardware_report_formats.rs");
        let prod = src.split("#[cfg(test)]").next().unwrap();
        assert!(!prod.contains("Command::new(\"node\")"));
        assert!(!prod.contains("Command::new(\"powershell\")"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}