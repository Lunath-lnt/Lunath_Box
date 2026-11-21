use serde::Serialize;
use std::collections::HashMap;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptParam {
    pub key: String,
    pub label: String,
    pub placeholder: String,
    pub required: bool,
    pub kind: String,
    pub default_value: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptTemplate {
    pub id: String,
    pub title: String,
    pub desc: String,
    pub params: Vec<ScriptParam>,
    pub warnings: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedScript {
    pub id: String,
    pub title: String,
    pub script: String,
    pub warnings: Vec<String>,
}

fn mk(
    key: &str,
    label: &str,
    placeholder: &str,
    kind: &str,
    required: bool,
    def: &str,
) -> ScriptParam {
    ScriptParam {
        key: key.into(),
        label: label.into(),
        placeholder: placeholder.into(),
        required,
        kind: kind.into(),
        default_value: def.into(),
    }
}

/// 数字参数：只接受 0-9，超范围夹紧
fn num(
    params: &HashMap<String, String>,
    key: &str,
    def: i64,
    min: i64,
    max: i64,
) -> Result<i64, String> {
    match params.get(key) {
        None => Ok(def),
        Some(raw) if raw.trim().is_empty() => Ok(def),
        Some(raw) => {
            let t = raw.trim();
            if !t.chars().all(|c| c.is_ascii_digit()) {
                return Err(format!("{key} 只能是数字"));
            }
            let v: i64 = t.parse().map_err(|_| format!("{key} 解析失败"))?;
            Ok(v.clamp(min, max))
        }
    }
}

/// 进程名一类的短文本：只允许字母数字与点下划线连字符
fn ident(params: &HashMap<String, String>, key: &str) -> Result<String, String> {
    let raw = params.get(key).cloned().unwrap_or_default();
    let t = raw.trim().to_string();
    if t.is_empty() {
        return Err(format!("{key} 不能为空"));
    }
    if !t
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return Err(format!("{key} 只能包含字母、数字、点、下划线与连字符"));
    }
    Ok(t)
}

/// 路径：挡掉会在 PowerShell 单引号串里出问题的字符，单引号双写转义
fn path(params: &HashMap<String, String>, key: &str) -> Result<String, String> {
    let raw = params.get(key).cloned().unwrap_or_default();
    let t = raw.trim().to_string();
    if t.is_empty() {
        return Err(format!("{key} 不能为空"));
    }
    if t.contains(['"', '`', '$', ';', '|', '&', '\n', '\r', '<', '>']) {
        return Err(format!("{key} 含有不该出现的字符"));
    }
    Ok(t.replace('\'', "''"))
}

const HEADER: &str =
    "# 由 Lunath Box 脚本生成器生成\n# 执行前请逐行确认，确认无误再以管理员身份运行 PowerShell\n\n";

#[tauri::command]
pub fn script_gen_templates() -> Vec<ScriptTemplate> {
    vec![
        ScriptTemplate {
            id: "clean_temp".into(),
            title: "清理临时文件（按天数）".into(),
            desc: "先列出将删除的文件，确认后再删除用户临时目录里超过指定天数的文件。".into(),
            params: vec![mk("days", "保留天数", "7", "number", true, "7")],
            warnings: vec![
                "删除不可恢复，脚本先列清单再删，建议先把删除那行留成注释跑一遍".into(),
                "正在被占用的文件会跳过，这是正常的".into(),
            ],
        },
        ScriptTemplate {
            id: "backup_folder".into(),
            title: "备份一个目录".into(),
            desc: "用 robocopy 把一个目录复制到目标目录，带日志，失败项单独列出。".into(),
            params: vec![
                mk("src", "源目录", "D:\\要备份的目录", "path", true, ""),
                mk("dst", "目标目录", "E:\\备份\\目标目录", "path", true, ""),
            ],
            warnings: vec![
                "这是追加式复制，不会删除目标目录里的旧文件；要镜像模式请自己把 /E 改成 /MIR"
                    .into(),
            ],
        },
        ScriptTemplate {
            id: "stop_process".into(),
            title: "结束指定进程".into(),
            desc: "按进程名列出匹配的进程并结束。".into(),
            params: vec![mk("name", "进程名", "game", "text", true, "")],
            warnings: vec![
                "未保存的数据会丢失".into(),
                "系统关键进程不要用这个脚本处理".into(),
            ],
        },
        ScriptTemplate {
            id: "shutdown_timer".into(),
            title: "定时关机".into(),
            desc: "在指定分钟数后关机，可以用 shutdown /a 取消。".into(),
            params: vec![mk("minutes", "分钟", "30", "number", true, "30")],
            warnings: vec!["到点直接关机，有未保存的工作请先取消".into()],
        },
        ScriptTemplate {
            id: "flush_dns".into(),
            title: "清空 DNS 缓存".into(),
            desc: "刷新本机 DNS 解析缓存，用于解析异常或换了 DNS 之后。".into(),
            params: vec![],
            warnings: vec!["会短暂影响正在进行的解析，几秒后恢复".into()],
        },
        ScriptTemplate {
            id: "export_sysinfo".into(),
            title: "导出系统信息".into(),
            desc: "把系统信息、CPU 与显卡信息导出到指定目录，便于排查问题时发给别人。".into(),
            params: vec![mk("outdir", "导出目录", "D:\\诊断", "path", true, "")],
            warnings: vec!["导出内容可能包含用户名与本机路径，外发前先检查".into()],
        },
    ]
}

#[tauri::command]
pub fn script_gen_make(
    id: String,
    params: HashMap<String, String>,
) -> Result<GeneratedScript, String> {
    let templates = script_gen_templates();
    let tpl = templates
        .iter()
        .find(|t| t.id == id)
        .ok_or_else(|| format!("未知模板：{id}"))?
        .clone();
    let body: String = match id.as_str() {
        "clean_temp" => {
            let days = num(&params, "days", 7, 1, 3650)?;
            let mut v: Vec<String> = Vec::new();
            v.push(format!("$days = {days}"));
            v.push("$cut = (Get-Date).AddDays(-$days)".into());
            v.push("$root = $env:TEMP".into());
            v.push("Write-Host \"临时目录: $root，删除 $days 天前的文件\"".into());
            v.push("$targets = Get-ChildItem -LiteralPath $root -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -lt $cut }".into());
            v.push("$total = ($targets | Measure-Object Length -Sum).Sum".into());
            v.push("Write-Host (\"待删除 {0} 个文件，合计 {1:N1} MB\" -f $targets.Count, ($total / 1MB))".into());
            v.push("$targets | Select-Object -First 20 FullName, LastWriteTime | Format-Table -AutoSize".into());
            v.push("# 确认清单没问题后，把下面这行的注释去掉再执行".into());
            v.push("# $targets | Remove-Item -Force -ErrorAction SilentlyContinue".into());
            v.join("\n")
        }
        "backup_folder" => {
            let src = path(&params, "src")?;
            let dst = path(&params, "dst")?;
            let mut v: Vec<String> = Vec::new();
            v.push(format!("$src = '{src}'"));
            v.push(format!("$dst = '{dst}'"));
            v.push("$log = Join-Path $env:TEMP (\"robocopy-\" + (Get-Date -Format yyyyMMdd-HHmmss) + \".log\")".into());
            v.push(
                "if (-not (Test-Path -LiteralPath $src)) { Write-Host '源目录不存在'; exit 1 }"
                    .into(),
            );
            v.push("robocopy $src $dst /E /R:2 /W:2 /NP /TEE /LOG:$log".into());
            v.push("Write-Host (\"robocopy 退出码 $LASTEXITCODE，日志：$log\")".into());
            v.push("Write-Host '退出码小于 8 表示成功，8 以上要去看日志里的失败项'".into());
            v.join("\n")
        }
        "stop_process" => {
            let name = ident(&params, "name")?;
            let mut v: Vec<String> = Vec::new();
            v.push(format!("$name = '{name}'"));
            v.push("$procs = Get-Process -Name $name -ErrorAction SilentlyContinue".into());
            v.push("if (-not $procs) { Write-Host '没有找到该进程'; exit 0 }".into());
            v.push("$procs | Select-Object Id, ProcessName | Format-Table -AutoSize".into());
            v.push("$procs | Stop-Process -Force".into());
            v.push("Write-Host ('已结束 ' + $procs.Count + ' 个进程')".into());
            v.join("\n")
        }
        "shutdown_timer" => {
            let minutes = num(&params, "minutes", 30, 1, 1440)?;
            let mut v: Vec<String> = Vec::new();
            v.push(format!("$minutes = {minutes}"));
            v.push("Write-Host \"$minutes 分钟后关机，取消请执行 shutdown /a\"".into());
            v.push("shutdown /s /t ($minutes * 60)".into());
            v.join("\n")
        }
        "flush_dns" => [
            "ipconfig /flushdns".to_string(),
            "Clear-DnsClientCache -ErrorAction SilentlyContinue".to_string(),
            "Write-Host 'DNS 缓存已清空'".to_string(),
        ]
        .join("\n"),
        "export_sysinfo" => {
            let outdir = path(&params, "outdir")?;
            let mut v: Vec<String> = Vec::new();
            v.push(format!("$out = '{outdir}'"));
            v.push("New-Item -ItemType Directory -Path $out -Force | Out-Null".into());
            v.push("$stamp = Get-Date -Format yyyyMMdd-HHmmss".into());
            v.push("systeminfo | Out-File -FilePath (Join-Path $out \"systeminfo-$stamp.txt\") -Encoding utf8".into());
            v.push("Get-CimInstance Win32_VideoController | Select-Object Name, DriverVersion, DriverDate | Format-List | Out-File -FilePath (Join-Path $out \"gpu-$stamp.txt\") -Encoding utf8".into());
            v.push("Get-CimInstance Win32_Processor | Select-Object Name, NumberOfCores, MaxClockSpeed | Format-List | Out-File -FilePath (Join-Path $out \"cpu-$stamp.txt\") -Encoding utf8".into());
            v.push("Write-Host (\"已导出到 $out\")".into());
            v.join("\n")
        }
        other => return Err(format!("模板 {other} 还没有实现")),
    };
    Ok(GeneratedScript {
        id: tpl.id.clone(),
        title: tpl.title.clone(),
        script: format!("{HEADER}{body}\n"),
        warnings: tpl.warnings.clone(),
    })
}

/// 保存脚本到用户选定的路径。只允许脚本与文本后缀。
#[tauri::command]
pub fn script_gen_save(path: String, content: String) -> Result<String, String> {
    let p = std::path::PathBuf::from(path.trim());
    let ext = p
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "ps1" | "cmd" | "bat" | "txt") {
        return Err("只允许保存为 .ps1 / .cmd / .bat / .txt".into());
    }
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("建目录失败: {e}"))?;
    }
    std::fs::write(&p, content).map_err(|e| format!("写入失败: {e}"))?;
    Ok(p.to_string_lossy().to_string())
}
