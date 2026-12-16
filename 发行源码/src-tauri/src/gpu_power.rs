// GPU power limit query via nvidia-smi (NVIDIA only).
// Returns max power in watts for the GPU whose name matches the query.

#[tauri::command]
pub fn get_gpu_power_limit(gpu_name: Option<String>) -> Option<f64> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let out = std::process::Command::new("nvidia-smi")
        .args([
            "--query-gpu=name,power.max_limit,power.default_limit,power.limit",
            "--format=csv,noheader,nounits",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let want = gpu_name.unwrap_or_default().trim().to_lowercase();
    for line in text.lines() {
        let parts: Vec<&str> = line.split(',').map(|s| s.trim()).collect();
        if parts.len() < 4 {
            continue;
        }
        let watt = |i: usize| -> Option<f64> {
            let v = parts.get(i)?.parse::<f64>().ok()?;
            if v.is_finite() && v > 0.0 {
                Some((v * 10.0).round() / 10.0)
            } else {
                None
            }
        };
        let max_w = match watt(1).or_else(|| watt(2)).or_else(|| watt(3)) {
            Some(v) => v,
            None => continue,
        };
        let name = parts[0].to_lowercase();
        if want.is_empty() || (!name.is_empty() && (name.contains(&want) || want.contains(&name))) {
            return Some(max_w);
        }
    }
    None
}

/// 实时 GPU 功耗（瓦，保留 1 位小数）。
/// 优先 NVML 进程内查询：轮询间隔 0.5s 时不产生子进程开销；
/// NVML 不可用（非 N 卡 / 驱动未装）时退回 nvidia-smi 的 power.draw。
#[tauri::command]
pub fn get_gpu_power_usage(gpu_name: Option<String>) -> Option<f64> {
    if let Some(w) = nvml_power_usage(gpu_name.as_deref()) {
        return Some(w);
    }
    smi_power_usage(gpu_name.as_deref())
}

fn round1(v: f64) -> Option<f64> {
    if v.is_finite() && v > 0.0 {
        Some((v * 10.0).round() / 10.0)
    } else {
        None
    }
}

/// NVML 实时功耗（mW -> W）。按名称模糊匹配，空名时取第 0 张卡。
fn nvml_power_usage(gpu_name: Option<&str>) -> Option<f64> {
    use nvml_wrapper::Nvml;

    let nvml = Nvml::init().ok()?;
    let count = nvml.device_count().ok()?;
    let want = gpu_name.unwrap_or_default().trim().to_lowercase();

    let mut fallback: Option<f64> = None;
    for i in 0..count {
        let device = match nvml.device_by_index(i) {
            Ok(d) => d,
            Err(_) => continue,
        };
        let name = device.name().unwrap_or_default().to_lowercase();
        let watts = device.power_usage().ok().and_then(|mw| round1(mw as f64 / 1000.0));
        if want.is_empty() {
            if watts.is_some() {
                return watts;
            }
            continue;
        }
        let matched = !name.is_empty() && (name.contains(&want) || want.contains(&name));
        if matched {
            return watts;
        }
        if fallback.is_none() {
            fallback = watts;
        }
    }
    fallback
}

/// nvidia-smi 兜底：取 power.draw（瓦，一位小数）。
fn smi_power_usage(gpu_name: Option<&str>) -> Option<f64> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let out = std::process::Command::new("nvidia-smi")
        .args([
            "--query-gpu=name,power.draw",
            "--format=csv,noheader,nounits",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let want = gpu_name.unwrap_or_default().trim().to_lowercase();
    for line in text.lines() {
        let parts: Vec<&str> = line.split(',').map(|s| s.trim()).collect();
        if parts.len() < 2 {
            continue;
        }
        let watts = parts[1].parse::<f64>().ok().and_then(round1);
        let name = parts[0].to_lowercase();
        if want.is_empty() || (!name.is_empty() && (name.contains(&want) || want.contains(&name))) {
            return watts;
        }
    }
    None
}
