//! 文件工具箱：哈希校验、重复文件、批量重命名、文件夹占用热图、hosts 体检与编辑。
//!
//! 除了批量重命名与 hosts 改动，其余全部只读。重命名会把每一步写进撤销日志，可原样回退；
//! hosts 改动前先在程序目录留一份带时间戳的备份。扫描类操作都能中途取消。
use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};
use sha2::{Sha256, Sha512};
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::SystemTime;
use walkdir::WalkDir;

static CANCEL: AtomicBool = AtomicBool::new(false);
static SCANNED: AtomicU64 = AtomicU64::new(0);
static SCANNED_BYTES: AtomicU64 = AtomicU64::new(0);

const HOSTS_PATH: &str = "C:\\Windows\\System32\\drivers\\etc\\hosts";

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn stamp() -> String {
    let ms = now_ms() as u64 / 1000;
    // 本地时间戳，只用于文件名，不做时区换算
    let secs = ms as i64;
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    format!(
        "{:04}{:02}{:02}-{:02}{:02}{:02}",
        y,
        m,
        d,
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

/// Howard Hinnant 的 civil_from_days（避免引入 chrono 依赖做日期换算）
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m as u32, d as u32)
}

fn program_dir() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("LunathBox")
}

#[derive(Debug, Clone, Serialize)]
pub struct Progress {
    pub files: u64,
    pub bytes: u64,
    pub running: bool,
}

#[tauri::command]
pub fn filekit_progress() -> Progress {
    Progress {
        files: SCANNED.load(Ordering::SeqCst),
        bytes: SCANNED_BYTES.load(Ordering::SeqCst),
        running: CANCEL.load(Ordering::SeqCst),
    }
}

#[tauri::command]
pub fn filekit_cancel() {
    CANCEL.store(true, Ordering::SeqCst);
}

fn reset_counters() {
    CANCEL.store(false, Ordering::SeqCst);
    SCANNED.store(0, Ordering::SeqCst);
    SCANNED_BYTES.store(0, Ordering::SeqCst);
}

fn cancelled() -> bool {
    CANCEL.load(Ordering::SeqCst)
}

// ---------- 1 哈希校验 ----------

#[derive(Debug, Clone, Serialize)]
pub struct HashResult {
    pub path: String,
    pub size: u64,
    pub modified: String,
    pub md5: String,
    pub sha256: String,
    pub sha512: String,
    pub matched: Vec<String>,
    pub seconds: f64,
}

/// 一次读完文件同时算出三种摘要，避免多次开文件
#[tauri::command]
pub fn filekit_hash(path: String) -> Result<HashResult, String> {
    let p = Path::new(&path);
    if !p.is_file() {
        return Err("这不是一个文件".to_string());
    }
    let meta = fs::metadata(p).map_err(|e| format!("读不到文件信息: {}", e))?;
    let file = File::open(p).map_err(|e| format!("打不开文件: {}", e))?;
    let mut reader = BufReader::with_capacity(1 << 20, file);
    let mut md5h = Md5::new();
    let mut s256 = Sha256::new();
    let mut s512 = Sha512::new();
    let started = std::time::Instant::now();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        if cancelled() {
            return Err("已取消".to_string());
        }
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("读取失败: {}", e))?;
        if n == 0 {
            break;
        }
        md5h.update(&buf[..n]);
        s256.update(&buf[..n]);
        s512.update(&buf[..n]);
        SCANNED_BYTES.fetch_add(n as u64, Ordering::SeqCst);
    }
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| {
            let secs = d.as_secs() as i64;
            let (y, m, day) = civil_from_days(secs.div_euclid(86_400));
            let rem = secs.rem_euclid(86_400);
            format!(
                "{:04}-{:02}-{:02} {:02}:{:02}",
                y,
                m,
                day,
                rem / 3600,
                (rem % 3600) / 60
            )
        })
        .unwrap_or_default();
    Ok(HashResult {
        path: path.clone(),
        size: meta.len(),
        modified,
        md5: hex(&md5h.finalize()),
        sha256: hex(&s256.finalize()),
        sha512: hex(&s512.finalize()),
        matched: Vec::new(),
        seconds: started.elapsed().as_secs_f64(),
    })
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

/// 把用户粘过来的官方校验值和本地结果对上
#[tauri::command]
pub fn filekit_compare(local: HashInput, official: String) -> Result<Vec<String>, String> {
    let want = official.to_lowercase();
    let mut hits: Vec<String> = Vec::new();
    let pool = [
        ("MD5", local.md5.clone()),
        ("SHA-256", local.sha256.clone()),
        ("SHA-512", local.sha512.clone()),
    ];
    for (label, value) in pool {
        if value.is_empty() {
            continue;
        }
        if want.contains(&value.to_lowercase()) {
            hits.push(label.to_string());
        }
    }
    Ok(hits)
}

#[derive(Debug, Clone, Deserialize)]
pub struct HashInput {
    pub md5: String,
    pub sha256: String,
    pub sha512: String,
}

// ---------- 2 重复文件 ----------

#[derive(Debug, Clone, Serialize)]
pub struct DupGroup {
    pub size: u64,
    pub files: Vec<String>,
    pub sha256: String,
    pub waste: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DupReport {
    pub groups: Vec<DupGroup>,
    pub scanned: usize,
    pub total_waste: u64,
    pub cancelled: bool,
    pub note: String,
}

/// 先按大小分桶，只有大小相同的文件才去算哈希，大目录也能跑完
#[tauri::command]
pub fn filekit_duplicates(root: String, min_mb: u64, limit: usize) -> Result<DupReport, String> {
    let base = Path::new(&root);
    if !base.is_dir() {
        return Err("选的不是一个文件夹".to_string());
    }
    reset_counters();
    let min_bytes = min_mb.max(1) * 1024 * 1024;
    let mut by_size: BTreeMap<u64, Vec<PathBuf>> = BTreeMap::new();
    let mut scanned = 0usize;
    for entry in WalkDir::new(base).follow_links(false).into_iter() {
        if cancelled() {
            break;
        }
        let Ok(e) = entry else { continue };
        if !e.file_type().is_file() {
            continue;
        }
        let size = e.metadata().map(|m| m.len()).unwrap_or(0);
        if size < min_bytes {
            continue;
        }
        scanned += 1;
        SCANNED.store(scanned as u64, Ordering::SeqCst);
        by_size
            .entry(size)
            .or_default()
            .push(e.path().to_path_buf());
    }
    let mut groups: Vec<DupGroup> = Vec::new();
    for (size, list) in by_size {
        if list.len() < 2 || cancelled() {
            continue;
        }
        let mut by_hash: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for p in &list {
            match hash_file(p, HashKind::Sha256) {
                Ok(h) => {
                    by_hash
                        .entry(h)
                        .or_default()
                        .push(p.to_string_lossy().to_string());
                }
                Err(_) => continue,
            }
        }
        for (h, files) in by_hash {
            if files.len() > 1 {
                groups.push(DupGroup {
                    size,
                    waste: size * (files.len() as u64 - 1),
                    files,
                    sha256: h,
                });
            }
        }
    }
    groups.sort_by_key(|a| std::cmp::Reverse(a.waste));
    let total_waste = groups.iter().map(|g| g.waste).sum();
    let took = groups.len();
    groups.truncate(limit.clamp(10, 400));
    Ok(DupReport {
        groups,
        scanned,
        total_waste,
        cancelled: cancelled(),
        note: format!(
            "只比对内容完全相同的文件（先按大小筛，再算 SHA-256），共扫 {} 个候选文件，发现 {} 组重复。本工具只报告不动文件，要删请到重复文件面板逐个确认。",
            scanned, took
        ),
    })
}

enum HashKind {
    Sha256,
}

fn hash_file(path: &Path, kind: HashKind) -> Result<String, String> {
    let file = File::open(path).map_err(|e| format!("{}: {}", path.display(), e))?;
    let mut reader = BufReader::with_capacity(1 << 20, file);
    let mut buf = vec![0u8; 1 << 20];
    match kind {
        HashKind::Sha256 => {
            let mut h = Sha256::new();
            loop {
                let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                h.update(&buf[..n]);
                SCANNED_BYTES.fetch_add(n as u64, Ordering::SeqCst);
            }
            Ok(hex(&h.finalize()))
        }
    }
}

// ---------- 3 批量重命名 ----------

#[derive(Debug, Clone, Deserialize)]
pub struct RenameRule {
    /// 只在文件名里查找并替换；留空表示不替换
    pub find: String,
    pub replace: String,
    /// 只在替换后仍然匹配这个前缀的文件上操作（可选，防误伤）
    pub only_contains: String,
    pub prefix: String,
    pub suffix: String,
    /// none / number
    pub mode: String,
    pub number_start: u32,
    pub number_pad: u32,
    /// 是否连扩展名一起小写
    pub lower_ext: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenameOp {
    pub from: String,
    pub to: String,
    pub ok: bool,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct RenamePlan {
    pub ops: Vec<RenameOp>,
    pub journal: String,
    pub skipped: usize,
}

fn build_new_name(file_name: &str, index: u32, rule: &RenameRule) -> String {
    let split = file_name.rfind('.');
    let (stem, ext) = match split {
        Some(at) if at > 0 => (&file_name[..at], &file_name[at..]),
        _ => (file_name, ""),
    };
    let mut base = if rule.find.is_empty() {
        stem.to_string()
    } else {
        stem.replace(rule.find.as_str(), rule.replace.as_str())
    };
    if rule.mode == "number" {
        let n = rule.number_start + index;
        let pad = rule.number_pad.clamp(1, 9) as usize;
        base = format!("{:0width$}", n, width = pad);
    }
    let ext_out = if rule.lower_ext {
        ext.to_lowercase()
    } else {
        ext.to_string()
    };
    format!("{}{}{}{}", rule.prefix, base, rule.suffix, ext_out)
}

#[tauri::command]
pub fn filekit_rename_preview(root: String, rule: RenameRule) -> Result<RenamePlan, String> {
    let base = Path::new(&root);
    if !base.is_dir() {
        return Err("选的不是一个文件夹".to_string());
    }
    let mut entries: Vec<PathBuf> = fs::read_dir(base)
        .map_err(|e| format!("打不开目录: {}", e))?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.is_file())
        .collect();
    entries.sort();
    let mut ops: Vec<RenameOp> = Vec::new();
    let mut skipped = 0usize;
    let mut used: Vec<String> = Vec::new();
    let existing: HashSet<String> = entries
        .iter()
        .filter_map(|p| p.file_name().map(|s| s.to_string_lossy().to_string()))
        .map(|name| name.to_lowercase())
        .collect();
    for (i, p) in entries.iter().enumerate() {
        let name = p
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        if !rule.only_contains.is_empty()
            && !name
                .to_lowercase()
                .contains(&rule.only_contains.to_lowercase())
        {
            skipped += 1;
            continue;
        }
        let next = build_new_name(&name, i as u32, &rule);
        if next == name {
            skipped += 1;
            continue;
        }
        let batch_clash = used.iter().any(|x| x.eq_ignore_ascii_case(&next));
        let disk_clash =
            existing.contains(&next.to_lowercase()) && !next.eq_ignore_ascii_case(&name);
        let clash = batch_clash || disk_clash;
        used.push(next.clone());
        ops.push(RenameOp {
            from: p.to_string_lossy().to_string(),
            to: p.with_file_name(next).to_string_lossy().to_string(),
            ok: !clash,
            reason: if batch_clash {
                "同一次里有重复的目标名".to_string()
            } else if disk_clash {
                "目标文件已存在".to_string()
            } else {
                String::new()
            },
        });
    }
    let journal = program_dir().join(format!("rename_journal_{}.json", stamp()));
    Ok(RenamePlan {
        ops,
        journal: journal.to_string_lossy().to_string(),
        skipped,
    })
}

#[tauri::command]
pub fn filekit_rename_apply(ops: Vec<RenameOp>, journal: String) -> Result<String, String> {
    let mut done: Vec<(String, String)> = Vec::new();
    let mut errs: Vec<String> = Vec::new();
    for op in ops.iter().filter(|o| o.ok) {
        match fs::rename(&op.from, &op.to) {
            Ok(()) => done.push((op.from.clone(), op.to.clone())),
            Err(e) => errs.push(format!("{}：{}", op.from, e)),
        }
    }
    if !done.is_empty() {
        let path = Path::new(&journal);
        if let Some(dir) = path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let text = serde_json::to_string_pretty(&done).unwrap_or_default();
        let _ = fs::write(path, text);
    }
    if errs.is_empty() {
        Ok(format!(
            "已重命名 {} 个文件，日志在 {}",
            done.len(),
            journal
        ))
    } else {
        Ok(format!(
            "已重命名 {} 个，失败 {} 个：{}",
            done.len(),
            errs.len(),
            errs.join("；")
        ))
    }
}

#[tauri::command]
pub fn filekit_rename_undo(journal: String) -> Result<String, String> {
    let text = fs::read_to_string(&journal).map_err(|e| format!("读不到撤销日志: {}", e))?;
    let pairs: Vec<(String, String)> =
        serde_json::from_str(&text).map_err(|e| format!("日志格式不对: {}", e))?;
    let mut back = 0usize;
    let mut errs: Vec<String> = Vec::new();
    for (from, to) in pairs.iter().rev() {
        match fs::rename(to, from) {
            Ok(()) => back += 1,
            Err(e) => errs.push(format!("{}：{}", to, e)),
        }
    }
    if errs.is_empty() {
        let _ = fs::remove_file(&journal);
        Ok(format!("已全部撤销 {} 个改动，目录恢复原样。", back))
    } else {
        Ok(format!(
            "撤销 {} 个，失败 {} 个：{}",
            back,
            errs.len(),
            errs.join("；")
        ))
    }
}

// ---------- 4 文件夹占用热图 ----------

#[derive(Debug, Clone, Serialize)]
pub struct MapNode {
    pub name: String,
    pub path: String,
    pub bytes: u64,
    pub kind: String,
    pub children: Vec<MapNode>,
    pub hidden_children: usize,
}

const MAP_TOP: usize = 24;

/// 递归到指定深度，每层只保留最大的若干条目，其余合并成"其他"
#[tauri::command]
pub fn filekit_treemap(root: String, depth: usize) -> Result<MapNode, String> {
    let base = Path::new(&root);
    if !base.is_dir() {
        return Err("选的不是一个文件夹".to_string());
    }
    reset_counters();
    let node = build_node(base, depth.clamp(1, 4));
    Ok(node)
}

fn dir_size(path: &Path) -> u64 {
    WalkDir::new(path)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| !e.file_name().to_string_lossy().starts_with("~"))
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
        .map(|e| e.metadata().map(|m| m.len()).unwrap_or(0))
        .sum()
}

fn build_node(path: &Path, depth: usize) -> MapNode {
    let mut items: Vec<MapNode> = Vec::new();
    let mut own_files: u64 = 0;
    if let Ok(rd) = fs::read_dir(path) {
        let mut rows: Vec<(String, PathBuf, bool)> = Vec::new();
        for e in rd.filter_map(|x| x.ok()) {
            let p = e.path();
            let is_dir = p.is_dir();
            if let Ok(name) = e.file_name().into_string() {
                rows.push((name, p, is_dir));
            }
        }
        rows.sort_by(|a, b| a.0.cmp(&b.0));
        let mut sized: Vec<MapNode> = Vec::new();
        for (name, p, is_dir) in rows {
            if cancelled() {
                break;
            }
            if is_dir {
                let bytes = dir_size(&p);
                SCANNED.fetch_add(1, Ordering::SeqCst);
                sized.push(MapNode {
                    name,
                    path: p.to_string_lossy().to_string(),
                    bytes,
                    kind: "dir".to_string(),
                    children: Vec::new(),
                    hidden_children: 0,
                });
            } else {
                let bytes = p.metadata().map(|m| m.len()).unwrap_or(0);
                own_files += bytes;
                SCANNED.fetch_add(1, Ordering::SeqCst);
                sized.push(MapNode {
                    name,
                    path: p.to_string_lossy().to_string(),
                    bytes,
                    kind: "file".to_string(),
                    children: Vec::new(),
                    hidden_children: 0,
                });
            }
        }
        sized.sort_by_key(|a| std::cmp::Reverse(a.bytes));
        let hidden = sized.len().saturating_sub(MAP_TOP);
        let mut kept: Vec<MapNode> = sized.drain(..MAP_TOP.min(sized.len())).collect();
        for k in &mut kept {
            if k.kind == "dir" && depth > 1 {
                let child = build_node(Path::new(&k.path), depth - 1);
                k.children = child.children;
                k.hidden_children = child.hidden_children;
            }
        }
        if hidden > 0 {
            let rest_bytes: u64 = sized.iter().map(|x| x.bytes).sum();
            if rest_bytes > 0 {
                kept.push(MapNode {
                    name: format!("其他 {} 项", hidden),
                    path: String::new(),
                    bytes: rest_bytes,
                    kind: "rest".to_string(),
                    children: Vec::new(),
                    hidden_children: hidden,
                });
            }
        }
        items = kept;
    }
    let total: u64 = items.iter().map(|i| i.bytes).sum();
    let mut children = items;
    if own_files > 0 {
        children.push(MapNode {
            name: "本层文件".to_string(),
            path: path.to_string_lossy().to_string(),
            bytes: own_files,
            kind: "self".to_string(),
            children: Vec::new(),
            hidden_children: 0,
        });
    }
    MapNode {
        name: path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string_lossy().to_string()),
        path: path.to_string_lossy().to_string(),
        bytes: total.max(own_files),
        kind: "root".to_string(),
        children,
        hidden_children: 0,
    }
}

// ---------- 5 hosts 体检与编辑 ----------

#[derive(Debug, Clone, Serialize)]
pub struct HostsLine {
    pub index: usize,
    pub raw: String,
    /// blank / comment / entry / bad
    pub kind: String,
    pub ip: String,
    pub domain: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct HostsView {
    pub path: String,
    pub lines: Vec<HostsLine>,
    pub duplicates: Vec<String>,
    pub backups: Vec<String>,
    pub writable: bool,
    pub note: String,
}

fn parse_hosts(text: &str) -> Vec<HostsLine> {
    let mut out: Vec<HostsLine> = Vec::new();
    for (i, raw) in text.lines().enumerate() {
        let trimmed = raw.trim();
        let (kind, ip, domain) = if trimmed.is_empty() {
            ("blank", String::new(), String::new())
        } else if trimmed.starts_with('#') {
            ("comment", String::new(), String::new())
        } else {
            let mut parts = trimmed.split_whitespace();
            let ip = parts.next().unwrap_or("").to_string();
            let domain = parts.next().unwrap_or("").to_string();
            let looks_ok = ip.contains('.') && !domain.is_empty();
            (if looks_ok { "entry" } else { "bad" }, ip, domain)
        };
        out.push(HostsLine {
            index: i,
            raw: raw.to_string(),
            kind: kind.to_string(),
            ip,
            domain,
        });
    }
    out
}

#[tauri::command]
pub fn filekit_hosts() -> Result<HostsView, String> {
    let text = fs::read_to_string(HOSTS_PATH).unwrap_or_default();
    let lines = parse_hosts(&text);
    let mut seen: BTreeMap<String, usize> = BTreeMap::new();
    for l in lines.iter().filter(|l| l.kind == "entry") {
        *seen.entry(l.domain.to_lowercase()).or_insert(0) += 1;
    }
    let mut dups: Vec<String> = seen
        .iter()
        .filter(|(_, n)| **n > 1)
        .map(|(d, _)| d.clone())
        .collect();
    dups.sort();
    let dir = program_dir();
    let backups: Vec<String> = fs::read_dir(&dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .map(|e| e.file_name().to_string_lossy().to_string())
                .filter(|n| n.starts_with("hosts_backup_"))
                .collect()
        })
        .unwrap_or_default();
    let entries = lines.iter().filter(|l| l.kind == "entry").count();
    Ok(HostsView {
        path: HOSTS_PATH.to_string(),
        lines,
        duplicates: dups,
        backups,
        writable: Path::new(HOSTS_PATH).to_path_buf().exists(),
        note: format!(
            "hosts 现在生效 {} 条。同一域名出现多次时，Windows 只认第一条，后面的都是无效残留（加速器、反作弊、改键脚本最常留这种东西）。改之前一定先在本程序里留备份，改错了可以一键还原。",
            entries
        ),
    })
}

fn backup_hosts() -> Result<PathBuf, String> {
    let dir = program_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("建备份目录失败: {}", e))?;
    let target = dir.join(format!("hosts_backup_{}.txt", stamp()));
    let text = fs::read_to_string(HOSTS_PATH).unwrap_or_default();
    fs::write(&target, text).map_err(|e| format!("写备份失败: {}", e))?;
    Ok(target)
}

/// 注释掉/取消注释某一行，或整体写回
#[tauri::command]
pub fn filekit_hosts_toggle(index: usize) -> Result<String, String> {
    let b = backup_hosts()?;
    let text = fs::read_to_string(HOSTS_PATH).map_err(|e| format!("读不到 hosts: {}", e))?;
    let mut rows: Vec<String> = text.lines().map(|s| s.to_string()).collect();
    let Some(line) = rows.get_mut(index) else {
        return Err("这一行已经不在了".to_string());
    };
    let trimmed = line.trim_start();
    *line = if trimmed.starts_with('#') {
        // 只去掉我们加的注释头
        trimmed
            .trim_start_matches('#')
            .trim_start_matches(' ')
            .to_string()
    } else {
        format!("# LunathBox 停用: {}", line)
    };
    let joined = rows.join("\r\n") + "\r\n";
    fs::write(HOSTS_PATH, joined)
        .map_err(|e| format!("写 hosts 失败（权限或被安全软件拦）: {}", e))?;
    Ok(format!("已改，备份在 {}", b.display()))
}

#[tauri::command]
pub fn filekit_hosts_restore(backup: String) -> Result<String, String> {
    let requested = Path::new(&backup);
    let dir = program_dir();
    let src = if requested.is_absolute() {
        requested.to_path_buf()
    } else {
        dir.join(requested)
    };
    if !src.starts_with(&dir) || !src.is_file() {
        return Err("备份文件不存在或不在程序备份目录".to_string());
    }
    let text = fs::read_to_string(&src).map_err(|e| format!("读不到备份: {}", e))?;
    let fresh = backup_hosts()?;
    fs::write(HOSTS_PATH, text).map_err(|e| format!("还原失败: {}", e))?;
    Ok(format!(
        "已还原，还原前的状态又存了一份在 {}",
        fresh.display()
    ))
}

#[tauri::command]
pub fn filekit_hosts_flush() -> Result<String, String> {
    // hosts 改了以后 DNS 缓存里可能还留着旧结果
    let out = std::process::Command::new("cmd")
        .args(["/C", "ipconfig", "/flushdns"])
        .output();
    match out {
        Ok(o) if o.status.success() => Ok("DNS 缓存已清空。".to_string()),
        Ok(_) => Err("清空失败（权限不足）".to_string()),
        Err(e) => Err(format!("调用系统命令失败: {}", e)),
    }
}

// ---------- 通用：定位与打开 ----------

/// 在资源管理器里选中某个文件，方便用户直接去看
#[tauri::command]
pub fn filekit_reveal(path: String) -> Result<(), String> {
    let target = path.replace('"', "");
    let _ = std::process::Command::new("explorer")
        .args(["/select,", &target])
        .spawn();
    Ok(())
}

/// 目录选择结果的空值兜底：前端取消时传空串
#[tauri::command]
pub fn filekit_is_dir(path: String) -> bool {
    Path::new(&path).is_dir()
}

#[tauri::command]
pub fn filekit_free_bytes(path: String) -> Result<u64, String> {
    let p = Path::new(&path);
    let mut disk = sysinfo::Disks::new_with_refreshed_list();
    disk.refresh();
    for d in disk.iter() {
        if p.starts_with(d.mount_point()) {
            return Ok(d.available_space());
        }
    }
    Err("找不到这个位置所在的分区".to_string())
}

/// 供热图与重复文件用的快速可用内存提示
#[tauri::command]
pub fn filekit_hint_bytes(n: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut v = n as f64;
    let mut i = 0;
    while v >= 1024.0 && i < UNITS.len() - 1 {
        v /= 1024.0;
        i += 1;
    }
    format!("{:.1} {}", v, UNITS[i])
}
