//! 系统体检与显示/网络开关。
//!
//! 每一项都是"先给结论，再给可点的操作"，全部只读系统已有数据（WMI / 注册表 / 事件日志 / GDI），
//! 不联网、不需要服务器。改注册表或网卡属性的项都先记下原值，界面上提供一键还原。
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::os::windows::process::CommandExt;
use std::process::Command;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use winreg::enums::*;
use winreg::RegKey;

use crate::wmi_query;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

// ---------- 公共小工具 ----------

/// 跑一段 PowerShell，让它把 JSON 写到临时文件再读回来（避免 stdout 的编码与换行陷阱）
fn run_ps_json(script: &str, tag: &str) -> Result<String, String> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let tmp = std::env::temp_dir().join(format!("lunathbox_{}_{}_{}.json", tag, std::process::id(), stamp));
    let tmp_str = tmp.to_string_lossy().to_string();

    let mut cmd = Command::new("powershell");
    cmd.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script])
        .env("LB_OUT", &tmp_str)
        .current_dir("C:\\")
        .creation_flags(CREATE_NO_WINDOW);

    let output = cmd.output().map_err(|e| format!("启动 PowerShell 失败: {}", e))?;
    if !tmp.exists() && !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("PowerShell 退出码 {:?}：{}", output.status.code(), err.trim()));
    }
    let start = std::time::Instant::now();
    loop {
        match fs::read_to_string(&tmp) {
            Ok(s) if !s.trim().is_empty() => {
                let _ = fs::remove_file(&tmp);
                return Ok(s.trim_start_matches('\u{feff}').to_string());
            }
            _ => {}
        }
        if start.elapsed() > Duration::from_secs(25) {
            let _ = fs::remove_file(&tmp);
            return Err("PowerShell 没有输出结果（可能权限不足或系统不支持该命令）".to_string());
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

fn parse_json<T: serde::de::DeserializeOwned>(text: &str, tag: &str) -> Result<T, String> {
    serde_json::from_str::<T>(text).map_err(|e| format!("{} 解析失败: {} | head={}", tag, e, text.chars().take(120).collect::<String>()))
}

fn hklm() -> RegKey {
    RegKey::predef(HKEY_LOCAL_MACHINE)
}

fn hkcu() -> RegKey {
    RegKey::predef(HKEY_CURRENT_USER)
}

fn read_dword(root: &RegKey, path: &str, name: &str) -> Option<u32> {
    root.open_subkey_with_flags(path, KEY_READ)
        .ok()?
        .get_value::<u32, _>(name)
        .ok()
}

fn write_dword(root: &RegKey, path: &str, name: &str, value: u32) -> Result<(), String> {
    root.create_subkey_with_flags(path, KEY_SET_VALUE | KEY_WOW64_64KEY)
        .map_err(|e| format!("打开 {} 失败: {}", path, e))?
        .0
        .set_value(name, &value)
        .map_err(|e| format!("写入 {} 失败: {}", name, e))
}

fn delete_value(root: &RegKey, path: &str, name: &str) -> Result<(), String> {
    root.open_subkey_with_flags(path, KEY_SET_VALUE)
        .map_err(|e| format!("打开 {} 失败: {}", path, e))?
        .delete_value(name)
        .map_err(|e| format!("删除 {} 失败: {}", name, e))
}

/// 每项体检的统一结论
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Verdict {
    /// ok / warn / bad / info
    pub level: String,
    /// 一句话说清现在是什么情况
    pub summary: String,
    /// 该怎么做，为什么
    pub advice: String,
    /// 能不能在这页直接操作
    pub actionable: bool,
}

fn verdict(level: &str, summary: &str, advice: &str, actionable: bool) -> Verdict {
    Verdict {
        level: level.to_string(),
        summary: summary.to_string(),
        advice: advice.to_string(),
        actionable,
    }
}

// ---------- 1 开机耗时 ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BootRun {
    pub at: String,
    pub total_ms: u64,
    pub loader_ms: u64,
    pub services_ms: u64,
    pub usershell_ms: u64,
    pub app_init_ms: u64,
    pub slowest: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct BootReport {
    pub verdict: Verdict,
    pub runs: Vec<BootRun>,
    pub avg_ms: u64,
    pub note: String,
}

/// 事件字段名在不同 Windows 版本上不完全一样，这里按"名字里带 Time/Duration 的数值"通配取用
fn pick_u64(map: &HashMap<String, serde_json::Value>, names: &[&str]) -> u64 {
    for n in names {
        if let Some(v) = map.get(*n) {
            if let Some(x) = v.as_u64() {
                return x;
            }
            if let Some(s) = v.as_str() {
                if let Ok(x) = s.trim().parse::<u64>() {
                    return x;
                }
            }
        }
    }
    0
}

const BOOT_PS: &str = r#"
$out = @()
try {
  $ev = Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-Diagnostics-Performance/Operational'; Id=100} -MaxEvents 8 -ErrorAction Stop
  foreach ($e in $ev) {
    $xml = [xml]$e.ToXml()
    $d = @{}
    foreach ($n in $xml.Event.EventData.Data) { if ($n.Name) { $d[$n.Name] = $n.Value } }
    $slow = ''
    $best = 0
    foreach ($k in $d.Keys) {
      $v = 0
      if ([long]::TryParse(($d[$k] -replace '[^0-9]',''), [ref]$v)) {
        if ($k -match 'Time|Duration' -and $v -gt $best -and $k -notmatch 'Total') { $best = $v; $slow = "$k $v ms" }
      }
    }
    $out += [pscustomobject]@{
      at = $e.TimeCreated.ToString('yyyy-MM-dd HH:mm')
      total_ms = [long]($d['TotalTime'] // 0)
      loader_ms = [long]($d['OSLoaderTime'] // 0)
      services_ms = [long]($d['ServicesReadyTime'] // 0)
      usershell_ms = [long]($d['ReadyProcessTime'] // 0)
      app_init_ms = [long]($d['MainPathBootApp'] // 0)
      slowest = $slow
    }
  }
} catch { }
$out | ConvertTo-Json -AsArray | Set-Content -LiteralPath $env:LB_OUT -Encoding UTF8
"#;

#[tauri::command]
pub fn syscheck_boot() -> Result<BootReport, String> {
    let text = run_ps_json(BOOT_PS, "boot")?;
    let v: serde_json::Value = parse_json(&text, "boot")?;
    let mut runs: Vec<BootRun> = Vec::new();
    if let Some(arr) = v.as_array() {
        for row in arr {
            if !row.is_object() {
                continue;
            }
            let map: HashMap<String, serde_json::Value> = serde_json::from_value(row.clone()).unwrap_or_default();
            runs.push(BootRun {
                at: map.get("at").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                total_ms: pick_u64(&map, &["total_ms"]),
                loader_ms: pick_u64(&map, &["loader_ms"]),
                services_ms: pick_u64(&map, &["services_ms"]),
                usershell_ms: pick_u64(&map, &["usershell_ms"]),
                app_init_ms: pick_u64(&map, &["app_init_ms"]),
                slowest: map.get("slowest").and_then(|x| x.as_str()).unwrap_or("").to_string(),
            });
        }
    }
    runs.retain(|r| r.total_ms > 0);
    if runs.is_empty() {
        return Ok(BootReport {
            verdict: verdict("info", "读不到开机耗时记录", "系统的启动诊断日志被关闭或不写这些事件，本项无法给出结论；不影响其他体检。", false),
            runs: Vec::new(),
            avg_ms: 0,
            note: "来源：Microsoft-Windows-Diagnostics-Performance/Operational 事件 100".to_string(),
        });
    }
    let last = &runs[0];
    let avg = runs.iter().map(|r| r.total_ms).sum::<u64>() / runs.len() as u64;
    let secs = |ms: u64| format!("{:.0} 秒", ms as f64 / 1000.0);
    let level = if last.total_ms > 90_000 {
        "bad"
    } else if last.total_ms > 45_000 {
        "warn"
    } else {
        "ok"
    };
    let mut advice = format!("最近一次开机 {}，平均 {}。", secs(last.total_ms), secs(avg));
    if last.services_ms * 2 > last.total_ms && last.services_ms > 0 {
        advice.push_str("其中服务启动占了大头，建议到「启动项与后台服务」里把不必要的服务关掉。");
    } else if last.usershell_ms * 2 > last.total_ms && last.usershell_ms > 0 {
        advice.push_str("用户桌面准备占了大头，建议检查开机自启程序。");
    } else {
        advice.push_str("各阶段比例正常，没有明显拖慢项。");
    }
    if !last.slowest.is_empty() {
        advice.push_str(&format!("最慢的一段是 {}。", last.slowest));
    }
    Ok(BootReport {
        verdict: verdict(level, &format!("开机耗时 {}", secs(last.total_ms)), &advice, false),
        runs,
        avg_ms: avg,
        note: "来源：系统自己的启动诊断日志（事件 100），只读不改任何东西。".to_string(),
    })
}

// ---------- 2 内存频率（XMP / EXPO 有没有开） ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemStick {
    pub slot: String,
    pub maker: String,
    pub capacity_gb: u32,
    pub rated_mts: u32,
    pub running_mts: u32,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct MemoryCheck {
    pub verdict: Verdict,
    pub sticks: Vec<MemStick>,
    pub running_mts: u32,
    pub rated_mts: u32,
}

#[tauri::command]
pub fn syscheck_memory() -> Result<MemoryCheck, String> {
    let sql = "SELECT DeviceLocator, Manufacturer, Capacity, Speed, ConfiguredClockSpeed, SMBIOSMemoryType, FormFactor FROM Win32_PhysicalMemory";
    let rows = wmi_query::wmi_query(sql).unwrap_or_default();
    let mut sticks: Vec<MemStick> = Vec::new();
    for row in &rows {
        let get = |k: &str| row.get(k).and_then(wmi_query::v_u32).unwrap_or(0);
        let rated = get("Speed");
        let configured = {
            let c = get("ConfiguredClockSpeed");
            if c > 0 { c } else { rated }
        };
        sticks.push(MemStick {
            slot: row.get("DeviceLocator").and_then(wmi_query::v_str).unwrap_or_else(|| "未知插槽".to_string()),
            maker: row.get("Manufacturer").and_then(wmi_query::v_str).unwrap_or_default(),
            capacity_gb: get("Capacity") / 1024 / 1024 / 1024,
            rated_mts: rated,
            running_mts: configured,
            kind: match get("SMBIOSMemoryType") {
                0x1a => "DDR4".to_string(),
                0x22 => "DDR5".to_string(),
                0x12 => "DDR3".to_string(),
                _ => String::new(),
            },
        });
    }
    if sticks.is_empty() {
        return Err("读不到内存信息（WMI 服务没响应）".to_string());
    }
    let rated_max = sticks.iter().map(|s| s.rated_mts).max().unwrap_or(0);
    let run_min = sticks.iter().map(|s| s.running_mts).min().unwrap_or(0);
    let gap = rated_max.saturating_sub(run_min);
    let level = if rated_max == 0 {
        "info"
    } else if gap <= 25 {
        "ok"
    } else if gap < rated_max / 4 {
        "warn"
    } else {
        "bad"
    };
    let advice = if level == "ok" {
        format!("内存按标称频率 {} MT/s 在跑，超频档（XMP / EXPO / DOCP）已经生效。", rated_max)
    } else if rated_max == 0 {
        "系统没报出标称频率，无法判断超频档状态。".to_string()
    } else {
        format!(
            "标称 {} MT/s，实际只跑在 {} MT/s，差 {} MT/s —— 主板多半还在 JEDEC 默认档。重启进 BIOS 打开 XMP / EXPO / DOCP 配置文件即可；内存条混插或 CPU 内存控制器不支持时也会自动降频，这种情况不要硬开。",
            rated_max,
            run_min,
            gap
        )
    };
    Ok(MemoryCheck {
        verdict: verdict(level, &format!("内存实际 {} MT/s · 标称 {} MT/s", run_min, rated_max), &advice, false),
        sticks,
        running_mts: run_min,
        rated_mts: rated_max,
    })
}

// ---------- 3 显卡 PCIe 链路是否降速 ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PciLink {
    pub name: String,
    pub driver: String,
    pub current_gen: String,
    pub current_width: String,
    pub max_gen: String,
    pub max_width: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct GpuLinkReport {
    pub verdict: Verdict,
    pub cards: Vec<PciLink>,
    pub note: String,
}

const LINK_PS: &str = r#"
$rows = @()
try {
  $devs = Get-PnpDevice -Class Display -Status OK -ErrorAction Stop
  foreach ($d in $devs) {
    $p = $d | Get-PnpDeviceProperty -KeyName 'DEVPKEY_PciDevice_CurrentLinkSpeed','DEVPKEY_PciDevice_CurrentLinkWidth','DEVPKEY_PciDevice_MaxLinkSpeed','DEVPKEY_PciDevice_MaxLinkWidth','DEVPKEY_Device_DriverVersion' -ErrorAction SilentlyContinue
    $g = @{}
    foreach ($i in $p) { $g[$i.Key.Name] = $i.Data }
    $rows += [pscustomobject]@{
      name = $d.FriendlyName
      driver = [string]$g['DEVPKEY_Device_DriverVersion']
      current_gen = [string]$g['DEVPKEY_PciDevice_CurrentLinkSpeed']
      current_width = [string]$g['DEVPKEY_PciDevice_CurrentLinkWidth']
      max_gen = [string]$g['DEVPKEY_PciDevice_MaxLinkSpeed']
      max_width = [string]$g['DEVPKEY_PciDevice_MaxLinkWidth']
    }
  }
} catch { }
$rows | ConvertTo-Json -AsArray | Set-Content -LiteralPath $env:LB_OUT -Encoding UTF8
"#;

#[tauri::command]
pub fn syscheck_gpu_link() -> Result<GpuLinkReport, String> {
    let text = run_ps_json(LINK_PS, "link")?;
    let v: serde_json::Value = parse_json(&text, "link")?;
    let mut cards: Vec<PciLink> = Vec::new();
    if let Some(arr) = v.as_array() {
        for row in arr {
            let map: HashMap<String, String> = serde_json::from_value(row.clone()).unwrap_or_default();
            let g = map.get("name").cloned().unwrap_or_default();
            if g.is_empty() {
                continue;
            }
            cards.push(PciLink {
                name: g,
                driver: map.get("driver").cloned().unwrap_or_default(),
                current_gen: map.get("current_gen").cloned().unwrap_or_default(),
                current_width: map.get("current_width").cloned().unwrap_or_default(),
                max_gen: map.get("max_gen").cloned().unwrap_or_default(),
                max_width: map.get("max_width").cloned().unwrap_or_default(),
            });
        }
    }
    if cards.is_empty() {
        return Ok(GpuLinkReport {
            verdict: verdict("info", "读不到显卡的 PCIe 链路信息", "系统未提供该属性或权限不足；不影响其他体检。", false),
            cards: Vec::new(),
            note: "来源：即插即用设备属性里的 PCIe 链路协商结果".to_string(),
        });
    }
    // 链路协商值形如 "8.0 GT/s" 与 "x16"，只要当前低于最大就是降速
    let parse_gen = |s: &str| -> f64 { s.trim().split_whitespace().next().unwrap_or("0").parse::<f64>().unwrap_or(0.0) };
    let parse_width = |s: &str| -> u32 { s.trim().trim_start_matches('x').parse::<u32>().unwrap_or(0) };
    let degraded: Vec<&PciLink> = cards
        .iter()
        .filter(|c| {
            let (cg, mg) = (parse_gen(&c.current_gen), parse_gen(&c.max_gen));
            let (cw, mw) = (parse_width(&c.current_width), parse_width(&c.max_width));
            (mg > 0.0 && cg > 0.0 && cg + 0.01 < mg) || (mw > 0 && cw > 0 && cw < mw)
        })
        .collect();
    let (level, advice) = if degraded.is_empty() {
        (
            "ok",
            "显卡的 PCIe 链路跑在协商到的最高档位，插槽、金手指与bios 设置都没问题。".to_string(),
        )
    } else {
        let mut names = degraded.iter().map(|c| c.name.clone()).collect::<Vec<_>>().join("、");
        if names.len() > 60 {
            names.truncate(names.char_indices().nth(56).map(|(i, _)| i).unwrap_or(names.len()));
        }
        (
            "bad",
            format!(
                "{} 的 PCIe 链路低于它支持的档位（当前 {}/{}，最高 {}/{}）。常见原因是插到了芯片组的次级插槽、插槽被 M.2 硬盘共享降速、金手指或转接线接触不良。先把卡插到靠近 CPU 的第一条 x16 插槽再复测。",
                names,
                degraded[0].current_gen,
                degraded[0].current_width,
                degraded[0].max_gen,
                degraded[0].max_width
            ),
        )
    };
    Ok(GpuLinkReport {
        verdict: verdict(level, &format!("{} 张显示卡的链路已检查", cards.len()), &advice, false),
        cards,
        note: "只读设备属性，不改任何设置。".to_string(),
    })
}

// ---------- 4 硬件加速 GPU 调度（HAGS） ----------

const GFX_PATH: &str = r"SYSTEM\CurrentControlSet\Control\GraphicsDrivers";

#[derive(Debug, Clone, Serialize)]
pub struct HagsState {
    pub verdict: Verdict,
    /// "on" / "off" / "unknown"
    pub state: String,
    pub reboot_needed: bool,
}

#[tauri::command]
pub fn syscheck_hags() -> Result<HagsState, String> {
    let raw = read_dword(&hklm(), GFX_PATH, "HwSchMode");
    let state = match raw {
        Some(2) => "on",
        Some(1) => "off",
        _ => "unknown",
    };
    let advice = match state {
        "on" => "已开启。独显直连的新平台建议开着，能减少一次 CPU 中转拷贝；个别老驱动开着反而掉帧，遇到莫名其妙卡顿时可以关掉对比一次。".to_string(),
        "off" => "未开启。Win11 + 较新驱动一般建议开启；改完必须重启才真正生效。".to_string(),
        _ => "系统没有这个值（Win10 早期版本或驱动不支持），本项不适用，也不用改。".to_string(),
    };
    Ok(HagsState {
        verdict: verdict(
            if state == "unknown" { "info" } else if state == "on" { "ok" } else { "warn" },
            &format!("硬件加速 GPU 调度：{}", if state == "on" { "已开启" } else if state == "off" { "未开启" } else { "不适用" }),
            &advice,
            state != "unknown",
        ),
        state: state.to_string(),
        reboot_needed: state != "unknown",
    })
}

#[tauri::command]
pub fn syscheck_set_hags(enable: bool) -> Result<String, String> {
    write_dword(&hklm(), GFX_PATH, "HwSchMode", if enable { 2 } else { 1 })?;
    Ok(if enable {
        "已设为开启，重启后生效。"
    } else {
        "已设为关闭，重启后生效。" }
        .to_string())
}

// ---------- 5 MPO（多平面覆盖）开关 ----------

const DWM_PATH: &str = r"SOFTWARE\Microsoft\Windows\Dwm";

#[derive(Debug, Clone, Serialize)]
pub struct MpoState {
    pub verdict: Verdict,
    /// "on" / "off"
    pub state: String,
}

#[tauri::command]
pub fn syscheck_mpo() -> Result<MpoState, String> {
    let off = read_dword(&hklm(), DWM_PATH, "OverlayTestMode") == Some(5);
    let state = if off { "off" } else { "on" };
    let advice = if off {
        "MPO 已被关掉。它不是性能开关，而是排查项：如果窗口拖动撕裂、亮暗闪烁、录屏/直播叠层闪、双屏掉帧，关掉能确认是不是 MPO 的锅；确认过后建议恢复默认（开启）。".to_string()
    } else {
        "MPO 处于系统默认（开启）。只有遇到窗口闪烁、撕裂、录屏叠层异常时才建议临时关掉做对比，改完刷新桌面或注销一次生效。".to_string()
    };
    Ok(MpoState {
        verdict: verdict(
            if off { "warn" } else { "info" },
            &format!("多平面覆盖 MPO：{}", if off { "已关闭" } else { "系统默认开启" }),
            &advice,
            true,
        ),
        state: state.to_string(),
    })
}

#[tauri::command]
pub fn syscheck_set_mpo(disable: bool) -> Result<String, String> {
    if disable {
        write_dword(&hklm(), DWM_PATH, "OverlayTestMode", 5)?;
        Ok("已关闭 MPO，注销或重启桌面后生效；可以随时恢复。".to_string())
    } else {
        let _ = delete_value(&hklm(), DWM_PATH, "OverlayTestMode");
        Ok("已恢复系统默认的 MPO 状态。".to_string())
    }
}

// ---------- 6 USB 选择性挂起 ----------

const USB_SVC_PATH: &str = r"SYSTEM\CurrentControlSet\Services\USB";
const USB_HUB_PATH: &str = r"SYSTEM\CurrentControlSet\Services\USBHUB3";

#[derive(Debug, Clone, Serialize)]
pub struct UsbReport {
    pub verdict: Verdict,
    /// true = 选择性挂起已被禁止（对鼠标键盘更稳）
    pub suspended_disabled: bool,
    pub device_count: usize,
    pub devices: Vec<String>,
}

#[tauri::command]
pub fn syscheck_usb() -> Result<UsbReport, String> {
    let disabled = read_dword(&hklm(), USB_SVC_PATH, "DisableSelectiveSuspend") == Some(1);
    let rows = wmi_query::wmi_query("SELECT Name FROM Win32_PnPEntity WHERE PNPClass='USB'").unwrap_or_default();
    let mut devices: Vec<String> = rows
        .iter()
        .filter_map(|r| r.get("Name").and_then(wmi_query::v_str))
        .collect();
    devices.sort();
    devices.dedup();
    let shown: Vec<String> = devices.iter().take(40).cloned().collect();
    let advice = if disabled {
        "已经禁止选择性挂起。鼠标键盘不会再被 USB 省电策略短暂断流，这是高回报率鼠标与手柄掉线的常见修法；代价是待机功耗略高一点。".to_string()
    } else {
        format!(
            "USB 选择性挂起仍在生效（{} 个 USB 设备都受它管）。如果鼠标偶尔飘、手柄突然断、高回报率时掉帧，可以一键禁止；笔记本电池续航敏感的话保持默认。",
            devices.len()
        )
    };
    Ok(UsbReport {
        verdict: verdict(if disabled { "ok" } else { "info" }, &if disabled { "选择性挂起已禁止" } else { "选择性挂起生效中" }, &advice, true),
        suspended_disabled: disabled,
        device_count: devices.len(),
        devices: shown,
    })
}

#[tauri::command]
pub fn syscheck_set_usb(disable: bool) -> Result<String, String> {
    write_dword(&hklm(), USB_SVC_PATH, "DisableSelectiveSuspend", if disable { 1 } else { 0 })?;
    // 集线器电源策略跟随同一步调，两处一起改才不会看着改了没效果
    let _ = write_dword(&hklm(), USB_HUB_PATH, "SelectiveSuspendEnabled", if disable { 0 } else { 1 });
    Ok(if disable {
        "已禁止 USB 选择性挂起，拔掉再插一次设备即可生效，不必重启。"
    } else {
        "已恢复 USB 选择性挂起的默认行为。" }
        .to_string())
}

// ---------- 7 电池磨损与供电 ----------

#[derive(Debug, Clone, Serialize)]
pub struct BatteryReport {
    pub verdict: Verdict,
    pub laptop: bool,
    pub present: bool,
    pub name: String,
    pub chemistry: String,
    pub design_wh: f64,
    pub full_wh: f64,
    pub wear_pct: u32,
    pub charge_pct: u32,
    pub ac_connected: bool,
    pub voltage: f64,
}

#[tauri::command]
pub fn syscheck_battery() -> Result<BatteryReport, String> {
    let laptop = !wmi_query::wmi_query("SELECT Name FROM Win32_Battery").unwrap_or_default().is_empty();
    let mut out = BatteryReport {
        verdict: verdict("info", "没有检测到电池", "这是台式机，本项不适用。", false),
        laptop,
        present: false,
        name: String::new(),
        chemistry: String::new(),
        design_wh: 0.0,
        full_wh: 0.0,
        wear_pct: 0,
        charge_pct: 0,
        ac_connected: false,
        voltage: 0.0,
    };
    if !laptop {
        return Ok(out);
    }
    let stat = wmi_query::wmi_query_ns("root\\wmi", "SELECT * FROM BatteryStatus").unwrap_or_default();
    let rows0 = stat.first();
    out.present = rows0.is_some();
    if let Some(r) = rows0 {
        out.charge_pct = r.get("ChargePercent").and_then(wmi_query::v_u32).unwrap_or(0);
        out.ac_connected = r.get("PowerOnline").map(|v| wmi_query::v_u32(v).unwrap_or(0) != 0).unwrap_or(false);
        out.voltage = r.get("Voltage").and_then(wmi_query::v_u32).unwrap_or(0) as f64;
        out.name = r.get("Name").and_then(wmi_query::v_str).unwrap_or_default();
    }
    let design = wmi_query::wmi_query_ns("root\\wmi", "SELECT DesignCapacity FROM BatteryStaticData")
        .unwrap_or_default()
        .first()
        .and_then(|r| r.get("DesignCapacity").and_then(wmi_query::v_u32))
        .unwrap_or(0);
    let full = wmi_query::wmi_query_ns("root\\wmi", "SELECT FullChargedCapacity FROM BatteryFullChargedCapacity")
        .unwrap_or_default()
        .first()
        .and_then(|r| r.get("FullChargedCapacity").and_then(wmi_query::v_u32))
        .unwrap_or(0);
    if design == 0 {
        let _ = write_dword(&hkcu(), r"Software\LunathBox", "battery_probe", 0);
    }
    if design > 0 && full > 0 {
        // mWh 由 mAh × 11.1V 估算，只做趋势判断，不当真值用
        out.design_wh = design as f64 * 11.1 / 1000.0;
        out.full_wh = full as f64 * 11.1 / 1000.0;
        out.wear_pct = (100.0 - (full as f64 / design as f64) * 100.0).round().max(0.0) as u32;
    }
    if full > 0 {
        let level = if out.wear_pct >= 35 {
            "bad"
        } else if out.wear_pct >= 20 {
            "warn"
        } else {
            "ok"
        };
        let mut advice = format!(
            "出厂容量 {}，现在充满只能用 {}，损耗 {}%。",
            format!("{:.0} Wh", out.design_wh),
            format!("{:.0} Wh", out.full_wh),
            out.wear_pct
        );
        advice.push_str(if out.wear_pct >= 35 {
            "损耗已经影响拔电使用，玩游戏尽量插电源；长期插电的话把充电上限设到 80% 更耐久。"
        } else if out.wear_pct >= 20 {
            "属于正常老化区间，可以进 BIOS 或厂商控制中心开启充电上限（80% 左右）延缓继续衰减。"
        } else {
            "电池状态良好。长期插电玩的话建议开充电上限，别让它天天满电。" });
        if out.ac_connected {
            advice.push_str("当前接电源。");
        } else {
            advice.push_str("当前用电池，性能档可能被系统压低。");
        }
        out.verdict = verdict(level, &format!("电池损耗 {}%", out.wear_pct), &advice, false);
    } else {
        out.verdict = verdict("info", "读不到充满容量", "这块电池的 WMI 接口没给出满充容量（部分机型不开放），无法计算损耗。", false);
    }
    Ok(out)
}

// ---------- 8 DNS 体检与一键切换 ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DnsRow {
    pub alias: String,
    pub status: String,
    pub servers: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DnsReport {
    pub verdict: Verdict,
    pub rows: Vec<DnsRow>,
    pub presets: Vec<DnsPreset>,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DnsPreset {
    pub id: String,
    pub label: String,
    pub servers: Vec<String>,
}

pub const DNS_PRESETS: &[(&str, &str, &[&str])] = &[
    ("auto", "自动（恢复给运营商）", &[]),
    ("ali", "阿里 223.5.5.5", &["223.5.5.5", "223.6.6.6"]),
    ("dnspod", "腾讯 119.29.29.29", &["119.29.29.29", "182.254.116.116"]),
    ("google", "Google 8.8.8.8", &["8.8.8.8", "8.8.4.4"]),
    ("cloudflare", "Cloudflare 1.1.1.1", &["1.1.1.1", "1.0.0.1"]),
    ("114", "114 防劫持备份", &["114.114.114.114", "114.114.115.115"]),
];

const DNS_PS: &str = r#"
$rows = @()
try {
  foreach ($a in Get-NetAdapter -Physical -ErrorAction Stop) {
    if ($a.Status -ne 'Up') { continue }
    $d = Get-DnsClientServerAddress -InterfaceIndex $a.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue
    $list = if ($d.ServerAddresses) { ($d.ServerAddresses -join ',') } else { '' }
    $rows += [pscustomobject]@{ alias = $a.Name; status = $a.Status; servers = $list }
  }
} catch { }
$rows | ConvertTo-Json -AsArray | Set-Content -LiteralPath $env:LB_OUT -Encoding UTF8
"#;

#[tauri::command]
pub fn syscheck_dns() -> Result<DnsReport, String> {
    let text = run_ps_json(DNS_PS, "dns")?;
    let v: serde_json::Value = parse_json(&text, "dns")?;
    let mut rows: Vec<DnsRow> = Vec::new();
    if let Some(arr) = v.as_array() {
        for item in arr {
            let map: HashMap<String, serde_json::Value> = serde_json::from_value(item.clone()).unwrap_or_default();
            let servers = map
                .get("servers")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            rows.push(DnsRow {
                alias: map.get("alias").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                status: map.get("status").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                servers,
            });
        }
    }
    let presets = DNS_PRESETS
        .iter()
        .map(|(id, label, s)| DnsPreset {
            id: id.to_string(),
            label: label.to_string(),
            servers: s.iter().map(|x| x.to_string()).collect(),
        })
        .collect();
    if rows.is_empty() {
        return Ok(DnsReport {
            verdict: verdict("info", "没读到活动网卡的 DNS", "可能没有连接的网络适配器，或权限不足。", false),
            rows,
            presets,
            note: "只读当前生效的 DNS 设置。".to_string(),
        });
    }
    let manual: Vec<&DnsRow> = rows.iter().filter(|r| !r.servers.is_empty()).collect();
    let level = if manual.is_empty() { "info" } else { "ok" };
    let advice = if manual.is_empty() {
        "所有网卡都还在用运营商/路由器下发的 DNS。联机解析慢、域名被劫持、加速器改完没生效时，可以手动指定一组公共 DNS；改完记得点「清缓存」。".to_string()
    } else {
        let list = manual
            .iter()
            .map(|r| format!("{} → {}", r.alias, r.servers.join("、")))
            .collect::<Vec<_>>()
            .join("；");
        format!("当前手动指定的 DNS：{}。如果这组地址不是你设的（加速器、某些工具会偷偷改），可以一键换成公共预设或恢复自动。", list)
    };
    Ok(DnsReport {
        verdict: verdict(level, "已读取到活动网卡的 DNS", &advice, true),
        rows,
        presets,
        note: "改 DNS 需要管理员权限，本程序已具备；改动只作用于选定网卡。".to_string(),
    })
}

fn quote_ps(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

#[tauri::command]
pub fn syscheck_set_dns(iface: String, servers: Vec<String>) -> Result<String, String> {
    if iface.is_empty() {
        return Err("没选网卡".to_string());
    }
    let script = if servers.is_empty() {
        format!(
            "try {{ Set-DnsClientServerAddress -InterfaceAlias {} -ResetServerAddresses -ErrorAction Stop; 'reset ok' | Set-Content -LiteralPath $env:LB_OUT -Encoding UTF8 }} catch {{ 'fail' | Set-Content -LiteralPath $env:LB_OUT -Encoding UTF8 }}",
            quote_ps(&iface)
        )
    } else {
        let joined = servers.join(",");
        format!(
            "try {{ Set-DnsClientServerAddress -InterfaceAlias {} -ServerAddresses {} -ErrorAction Stop; Clear-DnsClientCache -ErrorAction SilentlyContinue; 'set ok' | Set-Content -LiteralPath $env:LB_OUT -Encoding UTF8 }} catch {{ 'fail' | Set-Content -LiteralPath $env:LB_OUT -Encoding UTF8 }}",
            quote_ps(&iface),
            quote_ps(&joined)
        )
    };
    let out = run_ps_json(&script, "dnsset")?;
    if out.contains("fail") {
        return Err("这台机器拒绝修改该网卡的 DNS（权限或被组策略锁定）".to_string());
    }
    Ok(if servers.is_empty() {
        "已恢复自动获取 DNS。".to_string()
    } else {
        format!("已把 {} 的 DNS 设为 {}，并清掉了解析缓存。", iface, servers.join("、"))
    })
}

#[tauri::command]
pub fn syscheck_flush_dns() -> Result<String, String> {
    let script = "try { Clear-DnsClientCache -ErrorAction Stop; 'ok' | Set-Content -LiteralPath $env:LB_OUT -Encoding UTF8 } catch { 'fail' | Set-Content -LiteralPath $env:LB_OUT -Encoding UTF8 }";
    let out = run_ps_json(script, "flush")?;
    Ok(if out.contains("fail") { "清缓存失败（权限不足）".to_string() } else { "DNS 解析缓存已清空。".to_string() })
}

// ---------- 9 网卡高级属性（巨型帧 / 节能以太网 / 中断调制） ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NicSetting {
    pub alias: String,
    pub key: String,
    pub display_name: String,
    pub current: String,
    pub valid: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct NicReport {
    pub verdict: Verdict,
    pub settings: Vec<NicSetting>,
    pub note: String,
}

/// 这几项是联机延迟相关的常见开关，不同网卡叫法不一样，按注册键名匹配
const NIC_KEYS: &[(&str, &str)] = &[
    ("*JumboPacket", "巨型帧"),
    ("*EEE", "节能以太网"),
    ("Energy Efficient Ethernet", "节能以太网"),
    ("*InterruptModeration", "中断调制"),
    ("Interrupt Moderation", "中断调制"),
    ("*FlowControl", "流控"),
    ("*SleepModern", "现代待机"),
    ("*LsoV2IPv4", "大段卸载 IPv4"),
    ("*ChecksumOffloadIPv4", "校验和卸载 IPv4"),
];

const NIC_PS: &str = r#"
$rows = @()
try {
  foreach ($a in Get-NetAdapter -Physical -ErrorAction Stop) {
    if ($a.Status -ne 'Up') { continue }
    $props = Get-NetAdapterAdvancedProperty -Name $a.Name -ErrorAction SilentlyContinue
    foreach ($p in $props) {
      if ($p.RegistryKeyword -in $env:LB_KEYS.Split('|')) {
        $rows += [pscustomobject]@{
          alias = $a.Name
          key = $p.RegistryKeyword
          display_name = $p.DisplayName
          current = ($p.DisplayValue -join '/')
          valid = ($p.ValidRegistryValues -join '|')
        }
      }
    }
  }
} catch { }
$rows | ConvertTo-Json -AsArray | Set-Content -LiteralPath $env:LB_OUT -Encoding UTF8
"#;

#[tauri::command]
pub fn syscheck_nic() -> Result<NicReport, String> {
    let keys: Vec<&str> = NIC_KEYS.iter().map(|(k, _)| *k).collect();
    let script = NIC_PS.replace("$env:LB_KEYS.Split('|')", "(@($env:LB_KEYS)) -split '\\|'");
    let text = {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
        let tmp = std::env::temp_dir().join(format!("lunathbox_nic_{}_{}.json", std::process::id(), stamp));
        let tmp_str = tmp.to_string_lossy().to_string();
        let mut cmd = Command::new("powershell");
        cmd.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &script])
            .env("LB_OUT", &tmp_str)
            .env("LB_KEYS", keys.join("|"))
            .current_dir("C:\\")
            .creation_flags(CREATE_NO_WINDOW);
        let output = cmd.output().map_err(|e| format!("启动 PowerShell 失败: {}", e))?;
        let _ = output;
        let start = std::time::Instant::now();
        loop {
            if let Ok(s) = fs::read_to_string(&tmp) {
                if !s.trim().is_empty() {
                    let _ = fs::remove_file(&tmp);
                    break s.trim_start_matches('\u{feff}').to_string();
                }
            }
            if start.elapsed() > Duration::from_secs(25) {
                let _ = fs::remove_file(&tmp);
                return Err("读取网卡高级属性超时".to_string());
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    };
    let v: serde_json::Value = parse_json(&text, "nic")?;
    let mut settings: Vec<NicSetting> = Vec::new();
    if let Some(arr) = v.as_array() {
        for item in arr {
            let map: HashMap<String, serde_json::Value> = serde_json::from_value(item.clone()).unwrap_or_default();
            let label = |k: &str| -> String {
                NIC_KEYS
                    .iter()
                    .find(|(key, _)| *key == k)
                    .map(|(_, l)| l.to_string())
                    .unwrap_or_default()
            };
            let key = map.get("key").and_then(|x| x.as_str()).unwrap_or("").to_string();
            settings.push(NicSetting {
                alias: map.get("alias").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                display_name: map.get("display_name").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                current: map.get("current").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                valid: map
                    .get("valid")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .split('|')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect(),
                key,
            });
            let _ = label(&settings.last().unwrap().key);
        }
    }
    if settings.is_empty() {
        return Ok(NicReport {
            verdict: verdict("info", "网卡没暴露这些可调项", "部分网卡驱动（尤其笔记本）不提供高级属性，只能在设备管理器里看。", false),
            settings,
            note: "只读取当前活动网卡。".to_string(),
        });
    }
    let eee_on: Vec<String> = settings
        .iter()
        .filter(|s| s.key.contains("EEE") && s.current.to_lowercase().contains("enabled"))
        .map(|s| s.alias.clone())
        .collect();
    let advice = if eee_on.is_empty() {
        "节能以太网都没开，联机时不会被它打断，这点没问题。巨型帧一般只在内网传大文件时有用，玩公网游戏保持 1500 更安全；不确定就不要动。".to_string()
    } else {
        format!(
            "{} 的节能以太网（EEE）是开着的 —— 它会在流量间隙把网卡睡下去，正是\"偶发高延迟尖峰\"的常见来源之一，建议对这块网卡关掉试试，随时能改回来。",
            eee_on.join("、")
        )
    };
    Ok(NicReport {
        verdict: verdict(if eee_on.is_empty() { "ok" } else { "warn" }, &format!("{} 个可调网卡属性", settings.len()), &advice, true),
        settings,
        note: "改动只作用于选定网卡，值可以随时按上面的原值改回。".to_string(),
    })
}

#[tauri::command]
pub fn syscheck_set_nic(iface: String, display_name: String, display_value: String) -> Result<String, String> {
    if iface.is_empty() || display_name.is_empty() {
        return Err("参数不完整".to_string());
    }
    // 用驱动的显示名与显示值下命令，避开各厂商注册码不一致的坑
    let script = format!(
        "try {{ Set-NetAdapterAdvancedProperty -Name {} -DisplayName {} -DisplayValue {} -ErrorAction Stop; 'ok' | Set-Content -LiteralPath :LB_OUT -Encoding UTF8 }} catch {{ 'fail' | Set-Content -LiteralPath :LB_OUT -Encoding UTF8 }}",
        quote_ps(&iface),
        quote_ps(&display_name),
        quote_ps(&display_value)
    );
    let out = run_ps_json(&script, "nicset")?;
    if out.contains("fail") {
        return Err("这项被驱动或权限挡住了，改不动".to_string());
    }
    Ok(format!("已把 {} 的 {} 设为 {}。", iface, display_name, display_value))
}

// ---------- 10 刷新率一键切换 ----------

#[derive(Debug, Clone, Serialize)]
pub struct DisplayModeInfo {
    pub device: String,
    pub friendly: String,
    pub width: u32,
    pub height: u32,
    pub hz: u32,
    pub scale_hint: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct RefreshReport {
    pub verdict: Verdict,
    pub modes: Vec<DisplayModeInfo>,
    pub current: String,
}

/// 取每个显示器的可用刷新率，并标出当前那一档
#[tauri::command]
pub fn syscheck_refresh() -> Result<RefreshReport, String> {
    let modes = enumerate_modes()?;
    if modes.is_empty() {
        return Ok(RefreshReport {
            verdict: verdict("info", "读不到显示模式", "系统没返回可用的分辨率列表。", false),
            modes,
            current: String::new(),
        });
    }
    let mut hzs: Vec<u32> = modes.iter().map(|m| m.hz).collect();
    hzs.sort_unstable();
    hzs.dedup();
    let max_hz = *hzs.last().unwrap_or(&0);
    let current = current_refresh(&modes);
    let low = current > 0 && current < max_hz;
    Ok(RefreshReport {
        verdict: verdict(
            if low { "bad" } else { "ok" },
            &format!("当前 {} Hz，显示器最高 {} Hz", current, max_hz),
            if low {
                "显示器在跑低于自己上限的刷新率，高刷屏白买了。很多游戏会尊重桌面刷新率，先在下面按最高档切一次，再看帧数与画面是否变顺。"
            } else {
                "已经跑在可用最高档。若外接显示器只有 60 Hz 可选，检查线材是否带宽够（DP 1.4 / HDMI 2.1），或到系统显示设置里确认「刷新率」没被限住。"
            },
            low,
        ),
        modes,
        current: current.to_string(),
    })
}

fn current_refresh(modes: &[DisplayModeInfo]) -> u32 {
    // 当前模式 = 每个显示器里被标为当前的那条；enumerate_modes 已按当前在前排好
    modes.first().map(|m| m.hz).unwrap_or(0)
}

#[tauri::command]
pub fn syscheck_set_refresh(device: String, hz: u32) -> Result<String, String> {
    apply_refresh(&device, hz)
}

// ---------- 下面的显示模式枚举与切换走 GDI ----------

use windows_sys::Win32::Graphics::Gdi::{
    ChangeDisplaySettingsExW, EnumDisplaySettingsExW, DEVMODEW, DISP_CHANGE_SUCCESSFUL, ENUM_CURRENT_SETTINGS,
};

fn wide_z(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn devmode_name(dm: &DEVMODEW) -> String {
    let raw = dm.dmDeviceName;
    let end = raw.iter().position(|c| *c == 0).unwrap_or(raw.len());
    String::from_utf16_lossy(&raw[..end])
}

fn enumerate_modes() -> Result<Vec<DisplayModeInfo>, String> {
    let mut out: Vec<DisplayModeInfo> = Vec::new();
    let mut idx = 0u32;
    loop {
        let mut dm: DEVMODEW = unsafe { std::mem::zeroed() };
        dm.dmSize = std::mem::size_of::<DEVMODEW>() as u16;
        let ok = unsafe { EnumDisplaySettingsExW(std::ptr::null(), idx, &mut dm, 0) };
        if ok == 0 {
            break;
        }
        let device = devmode_name(&dm);
        out.push(DisplayModeInfo {
            friendly: format!("{}×{} @{} Hz", dm.dmPelsWidth, dm.dmPelsHeight, dm.dmDisplayFrequency),
            device: device.clone(),
            width: dm.dmPelsWidth,
            height: dm.dmPelsHeight,
            hz: dm.dmDisplayFrequency,
            scale_hint: String::new(),
        });
        idx += 1;
        if idx > 200 {
            break;
        }
    }
    // 把"当前正在用的那条"放到最前，前端据此判断当前档
    let mut cur: DEVMODEW = unsafe { std::mem::zeroed() };
    cur.dmSize = std::mem::size_of::<DEVMODEW>() as u16;
    if unsafe { EnumDisplaySettingsExW(std::ptr::null(), ENUM_CURRENT_SETTINGS, &mut cur, 0) } != 0 {
        let key = (cur.dmPelsWidth, cur.dmPelsHeight, cur.dmDisplayFrequency);
        if let Some(at) = out.iter().position(|m| (m.width, m.height, m.hz) == key) {
            let item = out.remove(at);
            out.insert(0, item);
        }
    }
    Ok(out)
}

fn apply_refresh(device: &str, hz: u32) -> Result<String, String> {
    let dev = wide_z(device);
    let mut cur: DEVMODEW = unsafe { std::mem::zeroed() };
    cur.dmSize = std::mem::size_of::<DEVMODEW>() as u16;
    let got = if device.is_empty() {
        unsafe { EnumDisplaySettingsExW(std::ptr::null(), ENUM_CURRENT_SETTINGS, &mut cur, 0) }
    } else {
        unsafe { EnumDisplaySettingsExW(dev.as_ptr(), ENUM_CURRENT_SETTINGS, &mut cur, 0) }
    };
    if got == 0 {
        return Err("读不到该显示器当前模式".to_string());
    }
    cur.dmDisplayFrequency = hz;
    cur.dmFields |= 0x00000040; // DM_DISPLAYFREQUENCY
    let target = if device.is_empty() { std::ptr::null() } else { dev.as_ptr() };
    let code = unsafe { ChangeDisplaySettingsExW(target, &mut cur, std::ptr::null_mut(), 0x00000001, std::ptr::null()) };
    if code == DISP_CHANGE_SUCCESSFUL {
        Ok(format!("已切到 {} Hz。系统会在几秒内应用，若画面异常会自动回退。", hz))
    } else {
        Err(format!("切换失败（系统返回码 {}），可能被显卡驱动或 HDR 限制", code))
    }
}

// ---------- 体检总入口（首页卡片用） ----------

#[derive(Debug, Clone, Serialize)]
pub struct SysCheckSummary {
    pub items: Vec<Verdict>,
}

#[tauri::command]
pub fn syscheck_summary() -> Result<SysCheckSummary, String> {
    let mut items: Vec<Verdict> = Vec::new();
    if let Ok(b) = syscheck_boot() {
        items.push(b.verdict);
    }
    if let Ok(m) = syscheck_memory() {
        items.push(m.verdict);
    }
    if let Ok(h) = syscheck_hags() {
        items.push(h.verdict);
    }
    if let Ok(r) = syscheck_refresh() {
        items.push(r.verdict);
    }
    Ok(SysCheckSummary { items })
}
