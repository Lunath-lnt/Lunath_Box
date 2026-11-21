//! 截图识字（OCR）：把取色器框选的那套交互复用过来，框一块屏幕区域，
//! 后端裁出这块图，交给 Windows 自带的 OCR 引擎（Windows.Media.Ocr）识别成文字。
//!
//! 为什么走 PowerShell 桥：OCR 是 WinRT API，Rust 侧没有引入 windows-core 依赖，
//! 而系统自带的 PowerShell 可以直接激活 WinRT 类型，零第三方库、零额外下载。
//! 识别语言用用户配置的系统语言列表，找不到引擎时回退 en-US，再不行就明说
//! 本机没装 OCR 语言包，不假装能识别。

use base64::Engine as _;
use serde::Serialize;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrOutcome {
    /// 识别出的文本；没有文字时为空串
    pub text: String,
    /// 实际使用的识别语言标签（BCP-47，如 zh-Hans-CN）
    pub lang: String,
}

/// 识别一张前端传来的截图（data URL）里指定的矩形区域。
/// 坐标是截图的物理像素坐标，与取色器一致。
#[tauri::command]
pub async fn ocr_recognize(
    data_url: String,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
) -> Result<OcrOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || ocr_blocking(&data_url, x, y, w, h))
        .await
        .map_err(|e| format!("OCR 线程异常: {e}"))?
}

fn ocr_blocking(data_url: &str, x: i32, y: i32, w: i32, h: i32) -> Result<OcrOutcome, String> {
    let b64 = data_url
        .split_once("base64,")
        .map(|(_, rest)| rest)
        .unwrap_or(data_url);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64.trim().as_bytes())
        .map_err(|_| "截图数据不是合法的 base64".to_string())?;

    let img = image::load_from_memory(&bytes).map_err(|e| format!("截图解码失败: {e}"))?;
    let iw = img.width() as i32;
    let ih = img.height() as i32;
    // 框选区域夹紧到图内，宽高不足 1 就直接拒绝
    let sx = x.clamp(0, iw.saturating_sub(1));
    let sy = y.clamp(0, ih.saturating_sub(1));
    let sw = w.clamp(1, iw - sx);
    let sh = h.clamp(1, ih - sy);
    let cropped = img.crop_imm(sx as u32, sy as u32, sw as u32, sh as u32);

    let tmp = crate::app_paths::safe_temp_dir().join(format!("lunathbox_ocr_{}.png", now_ms()));
    cropped
        .save(&tmp)
        .map_err(|e| format!("写入临时图片失败: {e}"))?;

    let result = run_ocr_ps(&tmp.to_string_lossy());
    let _ = std::fs::remove_file(&tmp);
    result
}

fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

#[cfg(windows)]
fn run_ocr_ps(image_path: &str) -> Result<OcrOutcome, String> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    // 结果由 PowerShell 侧用 UTF-8 亲手写进结果文件，绕开控制台代码页的坑：
    // PS 5.1 重定向 stdout 的编码随宿主变（GBK/UTF-16），靠读回stdout必然踩雷。
    // WinRT 投影类型必须先加载 System.Runtime.WindowsRuntime，否则 System.WindowsRuntimeSystemExtensions 不存在。
    // 引擎优先用户语言列表，其次系统已装的中文识别语言，最后 en-US。
    let script = format!(
        r#"$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$in='{image_path}'
$out='{out_path}'
function Write-Result([string]$s){{ [IO.File]::WriteAllText($out, $s, (New-Object System.Text.UTF8Encoding($false))) }}
try {{
$null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime]
$null=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$at=([System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object{{($_.Name -eq 'AsTask') -and ($_.GetParameters().Count -eq 1) -and ($_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1')}})[0]
function Await($op,$t){{ $m=$at.MakeGenericMethod($t); $n=$m.Invoke($null,@($op)); $n.Wait(-1)|Out-Null; $n.Result }}
$f=Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($in)) ([Windows.Storage.StorageFile])
$s=Await ($f.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$d=Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($s)) ([Windows.Graphics.Imaging.BitmapDecoder])
$b=Await ($d.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$e=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
$lang=''
if(-not $e){{
  $zh=$null
  foreach($l in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages){{ if($l.LanguageTag -like 'zh*'){{ $zh=$l; break }} }}
  if($zh){{ $e=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($zh); $lang=$zh.LanguageTag }}
}}
if(-not $e){{ $e=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage((New-Object Windows.Globalization.Language('en-US'))); $lang='en-US' }}
if(-not $e){{ Write-Result '__NO_ENGINE__'; exit 2 }}
$r=Await ($e.RecognizeAsync($b)) ([Windows.Media.Ocr.OcrResult])
if(-not $lang){{ $lang=$e.RecognizedLanguage.LanguageTag }}
Write-Result ('__LANG__'+$lang+"`n__TEXT__`n"+$r.Text)
}} catch {{ Write-Result ('__ERR__'+$_.Exception.Message); exit 1 }}
"#,
        image_path = image_path.replace('\\', "\\\\").replace('\'', "''"),
        out_path = "",
    );

    let out_path =
        crate::app_paths::safe_temp_dir().join(format!("lunathbox_ocr_out_{}.txt", now_ms()));
    let script = script.replace(
        "{out_path}",
        &out_path
            .to_string_lossy()
            .replace('\\', "\\\\")
            .replace('\'', "''"),
    );

    let encoded = {
        use base64::engine::general_purpose::STANDARD;
        let utf16: Vec<u16> = script.encode_utf16().collect();
        let bytes: Vec<u8> = utf16.iter().flat_map(|u| u.to_le_bytes()).collect();
        STANDARD.encode(&bytes)
    };

    let mut child = Command::new("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-EncodedCommand",
            &encoded,
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .spawn()
        .map_err(|e| format!("启动 PowerShell 失败: {e}"))?;

    // 30 秒兜底：WinRT 卡死时杀掉，不把线程挂死
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) => {
                if std::time::Instant::now() > deadline {
                    let _ = child.kill();
                    let _ = std::fs::remove_file(&out_path);
                    return Err("OCR 识别超时（30 秒），引擎没响应".into());
                }
                std::thread::sleep(std::time::Duration::from_millis(120));
            }
            Err(e) => return Err(format!("等待 OCR 进程失败: {e}")),
        }
    };
    let text = std::fs::read_to_string(&out_path).unwrap_or_default();
    let _ = std::fs::remove_file(&out_path);
    parse_ocr_output(&text, status.map(|s| s.success()).unwrap_or(false))
}

fn parse_ocr_output(text: &str, ok: bool) -> Result<OcrOutcome, String> {
    if text.contains("__NO_ENGINE__") {
        return Err("本机没有可用的 OCR 引擎：请在系统设置 → 时间和语言 → 语言里安装中文或英文的「文本识别」可选功能后重试".into());
    }
    if let Some(rest) = text.strip_prefix("__ERR__") {
        return Err(format!(
            "OCR 调用失败: {}",
            rest.lines().next().unwrap_or("")
        ));
    }
    let mut lang = String::new();
    let mut body: Option<String> = None;
    for line in text.lines() {
        if let Some(l) = line.strip_prefix("__LANG__") {
            lang = l.trim().to_string();
        } else if line.trim() == "__TEXT__" {
            body = Some(String::new());
        } else if let Some(b) = body.as_mut() {
            b.push_str(line);
            b.push('\n');
        }
    }
    match body {
        Some(t) if ok || !t.trim().is_empty() => {
            // 成功路径或识别结果非空；失败且无输出时按错误处理
            Ok(OcrOutcome {
                text: t.trim_end().to_string(),
                lang,
            })
        }
        _ => Err("OCR 没有返回结果".into()),
    }
}

#[cfg(not(windows))]
fn run_ocr_ps(_image_path: &str) -> Result<OcrOutcome, String> {
    Err("仅支持 Windows".into())
}
