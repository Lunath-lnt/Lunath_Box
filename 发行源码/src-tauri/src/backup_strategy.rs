//! 智能备份策略（需求 36）：候选来源、全量/增量自动决策、带清单与哈希的备份点、还原前先干跑。
//!
//! 目标：用户勾选若干目录，程序按「变更量」自动决定全量还是增量，备份到
//! %LOCALAPPDATA%\LunathBox\backup\<时间戳>\，并在备份点里写 manifest.json
//! （相对路径、大小、修改时间、SHA-256）。增量清单记录 base 指向基准清单，形成可回溯的链。
//!
//! 安全边界：
//! - 只读用户目录；唯一的写操作是自己的数据目录 %LOCALAPPDATA%\LunathBox\backup
//!   （备份文件、manifest.json、config.json），不碰源码目录、注册表、系统设置与其他应用数据；
//! - 从不删除、从不移动、从不改写源文件；还原只在清单里记录的来源根目录内落文件；
//! - 来自配置与清单的所有路径都做词法规范化，拒绝绝对路径、.. 与盘符前缀逃逸（safe_join）；
//! - 备份时跳过备份目录自身，避免自我复制把磁盘撑爆；不跟随符号链接，避免绕圈；
//! - 命中 exclude_keywords（默认含 key/token/secret/password/credential/.pem/.pfx/id_rsa）的文件
//!   一律不复制，跳过数量在结果里计数；超过 max_file_mb 的单文件跳过；
//!   累计字节达到 max_total_mb 立即停止，并在结果的中文说明里写明剩余未备份数量。

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use walkdir::WalkDir;

/// 备份根目录名（位于 %LOCALAPPDATA%\LunathBox 下）
const ROOT_DIR_NAME: &str = "backup";
/// 配置文件名
const CONFIG_NAME: &str = "config.json";
/// 清单文件名
const MANIFEST_NAME: &str = "manifest.json";
/// 强制生效的凭据/密钥类关键词：即使配置里被删掉也照样排除，避免把私钥备份出去
const MANDATORY_EXCLUDE: [&str; 8] = [
    "key",
    "token",
    "secret",
    "password",
    "credential",
    ".pem",
    ".pfx",
    "id_rsa",
];
/// 单次扫描的文件数上限（防止超大目录把界面拖死）
const SCAN_MAX_FILES: usize = 200_000;
/// 单次扫描的最长耗时（毫秒），超时只统计已扫到的部分
const SCAN_DEADLINE_MS: u64 = 8_000;
/// 单个备份点的清单条目上限
const ENTRY_MAX: usize = 200_000;
/// backup_list / 基准查找最多读取的备份点数量
const BACKUP_MAX_SCAN: usize = 200;
/// 增量基准链的最大深度
const CHAIN_MAX: usize = 64;
/// 复制缓冲区
const BUF_SIZE: usize = 1 << 20;
/// max_total_mb 的上限（1 TB）
const MAX_TOTAL_MB_CAP: u64 = 1024 * 1024;
/// max_file_mb 的上限（64 GB）
const MAX_FILE_MB_CAP: u64 = 64 * 1024;
/// auto 模式下「变更文件占比」超过它就改走全量（%）
const FULL_FILE_PCT: f64 = 40.0;
/// auto 模式下「变更/删除字节占比」超过它就改走全量（%）
const FULL_BYTE_PCT: f64 = 30.0;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 本模块的数据根：%LOCALAPPDATA%\LunathBox\backup
fn backup_root() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("LunathBox")
        .join(ROOT_DIR_NAME)
}

fn config_path() -> PathBuf {
    backup_root().join(CONFIG_NAME)
}

// ---------------------------------------------------------------------------
// 对外数据结构（骨架已定，字段不删不改名；BackupRun 追加 notes 用于中文说明）
// ---------------------------------------------------------------------------

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BackupConfig {
    /// 用户勾选的来源目录（绝对路径）
    pub sources: Vec<String>,
    /// auto | full | incremental
    pub mode: String,
    /// 单次备份的总字节上限（MB）
    pub max_total_mb: u64,
    /// 单个文件的大小上限（MB）
    pub max_file_mb: u64,
    /// 命中即跳过的文件名/路径关键词（不区分大小写子串匹配）
    pub exclude_keywords: Vec<String>,
}

impl Default for BackupConfig {
    fn default() -> Self {
        Self {
            sources: Vec::new(),
            mode: "auto".into(),
            max_total_mb: 2048,
            max_file_mb: 512,
            exclude_keywords: vec![
                "key".into(),
                "token".into(),
                "secret".into(),
                "password".into(),
                "credential".into(),
                ".pem".into(),
                ".pfx".into(),
                "id_rsa".into(),
            ],
        }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BackupSource {
    pub path: String,
    pub label: String,
    pub exists: bool,
    pub bytes: u64,
    pub files: usize,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BackupPlan {
    pub kind: String,
    pub reason: String,
    pub files: usize,
    pub bytes: u64,
    pub changed: usize,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BackupRun {
    pub id: String,
    pub kind: String,
    pub started_at: i64,
    pub ended_at: i64,
    pub files: usize,
    pub bytes: u64,
    pub skipped: usize,
    pub manifest: String,
    pub errors: Vec<String>,
    /// 本轮的中文说明（跳过凭据文件、达到上限停止等），errors 只放真正的失败
    pub notes: Vec<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BackupMeta {
    pub id: String,
    pub kind: String,
    pub at: i64,
    pub files: usize,
    pub bytes: u64,
    pub manifest: String,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RestoreResult {
    pub dry_run: bool,
    pub planned: usize,
    pub restored: usize,
    pub skipped: Vec<String>,
}

// ---------------------------------------------------------------------------
// 清单结构（新增；不含任何凭据，只记录相对路径、大小、修改时间与 SHA-256）
// ---------------------------------------------------------------------------

/// 清单里的一条文件记录
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BackupEntry {
    /// 备份点内的相对路径，形如 Desktop/子目录/a.txt（分隔符统一为 /）
    pub path: String,
    /// 来源根目录（绝对路径），还原时按它拼回原位置
    pub source: String,
    /// 相对来源根目录的路径
    pub rel: String,
    pub size: u64,
    /// 修改时间（Unix 毫秒）
    pub mtime: i64,
    pub sha256: String,
}

/// 一个备份点的清单
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BackupManifest {
    pub id: String,
    /// full | incremental
    pub kind: String,
    /// 创建时间（Unix 毫秒）
    pub at: i64,
    pub files: usize,
    pub bytes: u64,
    /// 增量备份的基准备份点 id；全量为空串
    pub base: String,
    /// 本次备份覆盖的来源目录
    pub sources: Vec<String>,
    pub entries: Vec<BackupEntry>,
    /// 中文说明（跳过统计、上限停止等）
    pub notes: Vec<String>,
}

// ---------------------------------------------------------------------------
// 路径安全
// ---------------------------------------------------------------------------

/// 词法规范化：只压平 . 与 ..，不访问磁盘，也不跟随符号链接
fn normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::Prefix(_) | Component::RootDir => out.push(c.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                let _ = out.pop();
            }
            Component::Normal(s) => out.push(s),
        }
    }
    out
}

/// child 是否位于 root 之内（Windows 上不区分大小写）
fn under(child: &Path, root: &Path) -> bool {
    let c = normalize(child).to_string_lossy().to_ascii_lowercase();
    let r = normalize(root).to_string_lossy().to_ascii_lowercase();
    if r.is_empty() {
        return false;
    }
    if c == r {
        return true;
    }
    let mut prefix = r;
    if !prefix.ends_with('\\') && !prefix.ends_with('/') {
        prefix.push('\\');
    }
    c.starts_with(&prefix)
}

fn same_path(a: &Path, b: &Path) -> bool {
    normalize(a)
        .to_string_lossy()
        .eq_ignore_ascii_case(&normalize(b).to_string_lossy())
}

/// 把不可信的相对路径拼到根目录下：拒绝绝对路径、.. 与盘符逃逸
fn safe_join(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel = rel.trim();
    if rel.is_empty() {
        return Err("相对路径为空".to_string());
    }
    let rp = Path::new(rel);
    if rp.is_absolute() {
        return Err(format!("相对路径不允许写成绝对路径：{rel}"));
    }
    if rp.components().any(|c| {
        matches!(
            c,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        )
    }) {
        return Err(format!("相对路径包含 .. 或盘符，已拒绝：{rel}"));
    }
    let root_n = normalize(root);
    let joined = normalize(&root_n.join(rp));
    if !under(&joined, &root_n) {
        return Err(format!("路径越出根目录，已拒绝：{rel}"));
    }
    Ok(joined)
}

/// 备份点 id 只允许单层目录名
fn safe_backup_id(id: &str) -> Result<String, String> {
    let t = id.trim();
    if t.is_empty() {
        return Err("备份 id 不能为空".to_string());
    }
    if t.len() > 64 || t.contains("..") {
        return Err("备份 id 不合法".to_string());
    }
    let mut comps = Path::new(t).components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => Ok(t.to_string()),
        _ => Err("备份 id 不合法（不允许路径分隔符或 ..）".to_string()),
    }
}

/// 目录项转成以 / 分隔的相对路径字符串
fn rel_string(p: &Path) -> String {
    p.components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().to_string()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// 目录名清洗：去掉 Windows 非法字符与控制字符
fn sanitize_name(s: &str) -> String {
    s.chars()
        .filter(|c| {
            !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') && !c.is_control()
        })
        .collect::<String>()
        .trim_matches(|c| c == ' ' || c == '.')
        .to_string()
}

// ---------------------------------------------------------------------------
// 配置读写
// ---------------------------------------------------------------------------

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let dir = path
        .parent()
        .ok_or_else(|| "目标路径没有父目录".to_string())?;
    std::fs::create_dir_all(dir).map_err(|e| format!("创建目录失败：{e}"))?;
    let text = serde_json::to_string_pretty(value).map_err(|e| format!("序列化失败：{e}"))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写入临时文件失败：{e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("替换文件失败：{e}"))
}

/// 配置约束：mode 归一化、上限封顶、来源去重；排除关键词始终并入强制名单
fn sanitize_config(mut cfg: BackupConfig) -> BackupConfig {
    cfg.mode = match cfg.mode.trim().to_ascii_lowercase().as_str() {
        "full" => "full",
        "incremental" => "incremental",
        _ => "auto",
    }
    .to_string();
    cfg.max_total_mb = cfg.max_total_mb.min(MAX_TOTAL_MB_CAP);
    cfg.max_file_mb = cfg.max_file_mb.min(MAX_FILE_MB_CAP);

    let sources = std::mem::take(&mut cfg.sources);
    let mut seen: HashSet<String> = HashSet::new();
    cfg.sources = sources
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .filter(|s| seen.insert(s.to_ascii_lowercase()))
        .take(32)
        .collect();

    let keywords = std::mem::take(&mut cfg.exclude_keywords);
    let mut list: Vec<String> = MANDATORY_EXCLUDE.iter().map(|s| s.to_string()).collect();
    let mut kw_seen: HashSet<String> = list.iter().map(|s| s.to_ascii_lowercase()).collect();
    for k in keywords {
        let t = k.trim().to_ascii_lowercase();
        if t.is_empty() {
            continue;
        }
        if kw_seen.insert(t.clone()) {
            list.push(t);
        }
    }
    list.truncate(64);
    cfg.exclude_keywords = list;
    cfg
}

fn load_config() -> BackupConfig {
    read_json(&config_path())
        .map(sanitize_config)
        .unwrap_or_default()
}

fn save_config(cfg: &BackupConfig) -> Result<(), String> {
    write_json_atomic(&config_path(), cfg)
}

/// 命中排除关键词即视为凭据/密钥类文件：与相对路径（含文件名）做不区分大小写子串匹配
fn is_secret(rel: &str, cfg: &BackupConfig) -> bool {
    let lower = rel.to_ascii_lowercase();
    MANDATORY_EXCLUDE
        .iter()
        .copied()
        .chain(cfg.exclude_keywords.iter().map(|s| s.as_str()))
        .any(|k| {
            let k = k.trim().to_ascii_lowercase();
            !k.is_empty() && lower.contains(&k)
        })
}

fn fmt_bytes(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    let b = bytes as f64;
    if b < KB {
        format!("{bytes} B")
    } else if b < KB * KB {
        format!("{:.1} KB", b / KB)
    } else if b < KB * KB * KB {
        format!("{:.1} MB", b / (KB * KB))
    } else {
        format!("{:.2} GB", b / (KB * KB * KB))
    }
}

// ---------------------------------------------------------------------------
// 扫描
// ---------------------------------------------------------------------------

/// 扫描到的一个文件（rel 相对来源根目录）
struct Scanned {
    rel: String,
    abs: PathBuf,
    size: u64,
    mtime: i64,
}

#[derive(Default, Clone)]
struct ScanStat {
    files: usize,
    bytes: u64,
    /// 命中排除关键词而跳过的数量
    secret: usize,
    /// 超过单文件上限而跳过的数量
    oversize: usize,
    /// 读不到的目录项数量
    errors: usize,
    /// 是否因为时间/数量上限提前结束
    timed_out: bool,
}

/// 扫描一棵目录树。rules 为 None 时只统计（候选来源概览），
/// 为 Some 时按单文件上限与排除关键词过滤，并跳过备份目录自身。
fn scan_tree(root: &Path, rules: Option<&BackupConfig>) -> (Vec<Scanned>, ScanStat) {
    let mut out: Vec<Scanned> = Vec::new();
    let mut stat = ScanStat::default();
    let deadline = Instant::now() + Duration::from_millis(SCAN_DEADLINE_MS);
    let self_root = backup_root();

    let walker = WalkDir::new(root)
        .min_depth(1)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            // 不跟随符号链接/联接点，也不进备份目录（防绕圈与自我复制）
            if e.file_type().is_symlink() {
                return false;
            }
            !(e.depth() > 0 && under(e.path(), &self_root))
        });

    for item in walker {
        if Instant::now() >= deadline || stat.files >= SCAN_MAX_FILES {
            stat.timed_out = true;
            break;
        }
        let entry = match item {
            Ok(e) => e,
            Err(_) => {
                stat.errors += 1;
                continue;
            }
        };
        if !entry.file_type().is_file() {
            continue;
        }
        let rel = match entry.path().strip_prefix(root) {
            Ok(r) => rel_string(r),
            Err(_) => continue,
        };
        if rel.is_empty() {
            continue;
        }
        let meta = entry.metadata().ok();
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        if let Some(cfg) = rules {
            if size > cfg.max_file_mb.saturating_mul(1024 * 1024) {
                stat.oversize += 1;
                continue;
            }
            if is_secret(&rel, cfg) {
                stat.secret += 1;
                continue;
            }
        }
        let mtime = meta
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        stat.files += 1;
        stat.bytes = stat.bytes.saturating_add(size);
        out.push(Scanned {
            rel,
            abs: entry.path().to_path_buf(),
            size,
            mtime,
        });
    }
    (out, stat)
}

/// 默认候选来源：桌面、文档、下载、图片
fn default_candidates() -> Vec<(&'static str, PathBuf)> {
    let mut out: Vec<(&'static str, PathBuf)> = Vec::new();
    if let Some(p) = dirs::desktop_dir() {
        out.push(("桌面", p));
    }
    if let Some(p) = dirs::document_dir() {
        out.push(("文档", p));
    }
    if let Some(p) = dirs::download_dir() {
        out.push(("下载", p));
    }
    if let Some(p) = dirs::picture_dir() {
        out.push(("图片", p));
    }
    out
}

/// 为来源目录取一个备份点内的子目录名（Desktop / Documents / ... / custom-xxx），并去重
fn slot_for(path: &Path, used: &mut HashSet<String>) -> String {
    let known: [(&str, Option<PathBuf>); 4] = [
        ("Desktop", dirs::desktop_dir()),
        ("Documents", dirs::document_dir()),
        ("Downloads", dirs::download_dir()),
        ("Pictures", dirs::picture_dir()),
    ];
    let mut base = String::new();
    for (name, dir) in known {
        if let Some(d) = dir {
            if same_path(&d, path) {
                base = name.to_string();
                break;
            }
        }
    }
    if base.is_empty() {
        let last = path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let cleaned = sanitize_name(&last);
        base = if cleaned.is_empty() {
            "dir".to_string()
        } else {
            format!("custom-{cleaned}")
        };
    }
    let mut name = base.clone();
    let mut n = 2;
    while used.contains(&name.to_ascii_lowercase()) {
        name = format!("{base}-{n}");
        n += 1;
    }
    used.insert(name.to_ascii_lowercase());
    name
}

/// 待备份文件（key 为备份点内的相对路径）
struct PlanFile {
    key: String,
    source: String,
    rel: String,
    abs: PathBuf,
    size: u64,
    mtime: i64,
}

/// 扫描配置里勾选的全部来源；不存在的目录只记一条中文说明，不报错
fn scan_selected(cfg: &BackupConfig) -> (Vec<PlanFile>, ScanStat, Vec<String>) {
    let mut files: Vec<PlanFile> = Vec::new();
    let mut stat = ScanStat::default();
    let mut notes: Vec<String> = Vec::new();
    let mut used: HashSet<String> = HashSet::new();

    for raw in cfg.sources.iter().take(32) {
        let text = raw.trim();
        if text.is_empty() {
            continue;
        }
        let p = normalize(Path::new(text));
        if !p.is_absolute() {
            notes.push(format!("来源目录不是绝对路径，已跳过：{text}"));
            continue;
        }
        if !p.is_dir() {
            notes.push(format!("来源目录不存在或不是目录，已跳过：{text}"));
            continue;
        }
        let slot = slot_for(&p, &mut used);
        let (entries, s) = scan_tree(&p, Some(cfg));
        stat.files += s.files;
        stat.bytes = stat.bytes.saturating_add(s.bytes);
        stat.secret += s.secret;
        stat.oversize += s.oversize;
        stat.errors += s.errors;
        stat.timed_out |= s.timed_out;
        if s.timed_out {
            notes.push(format!(
                "{text} 的扫描达到时间或数量上限，可能有文件未纳入本次计划"
            ));
        }
        let source = p.to_string_lossy().to_string();
        for e in entries {
            files.push(PlanFile {
                key: format!("{slot}/{}", e.rel),
                source: source.clone(),
                rel: e.rel,
                abs: e.abs,
                size: e.size,
                mtime: e.mtime,
            });
        }
    }
    files.sort_by(|a, b| a.key.cmp(&b.key));
    files.dedup_by(|a, b| a.key == b.key);
    (files, stat, notes)
}

// ---------------------------------------------------------------------------
// 计划：与最近一次成功清单比对
// ---------------------------------------------------------------------------

struct Change {
    added: usize,
    modified: usize,
    deleted: usize,
    /// 新增 + 修改的字节数
    bytes: u64,
    /// 已删除文件的字节数（按旧清单里的大小算）
    deleted_bytes: u64,
}

fn entries_map(prev: Option<&BackupManifest>) -> BTreeMap<String, (u64, i64)> {
    let mut map = BTreeMap::new();
    if let Some(m) = prev {
        for e in &m.entries {
            if !e.path.is_empty() {
                map.insert(e.path.clone(), (e.size, e.mtime));
            }
        }
    }
    map
}

/// 大小或修改时间任一不同即视为已修改；两者都没变就不重新复制内容
fn is_changed(prev: &BTreeMap<String, (u64, i64)>, f: &PlanFile) -> bool {
    match prev.get(&f.key) {
        None => true,
        Some((size, mtime)) => *size != f.size || *mtime != f.mtime,
    }
}

fn diff_against(prev: &BTreeMap<String, (u64, i64)>, files: &[PlanFile]) -> Change {
    let mut c = Change {
        added: 0,
        modified: 0,
        deleted: 0,
        bytes: 0,
        deleted_bytes: 0,
    };
    let mut now: HashSet<&str> = HashSet::new();
    for f in files {
        now.insert(f.key.as_str());
        match prev.get(&f.key) {
            None => {
                c.added += 1;
                c.bytes = c.bytes.saturating_add(f.size);
            }
            Some((size, mtime)) => {
                if *size != f.size || *mtime != f.mtime {
                    c.modified += 1;
                    c.bytes = c.bytes.saturating_add(f.size);
                }
            }
        }
    }
    for (key, (size, _)) in prev {
        if !now.contains(key.as_str()) {
            c.deleted += 1;
            c.deleted_bytes = c.deleted_bytes.saturating_add(*size);
        }
    }
    c
}

/// 返回（kind, 中文理由, 本次需复制的文件数, 本次需复制的字节数）
fn decide_kind(
    cfg: &BackupConfig,
    has_base: bool,
    total_files: usize,
    total_bytes: u64,
    change: &Change,
) -> (String, String, usize, u64) {
    if total_files == 0 {
        return (
            "full".to_string(),
            "勾选的目录里没有可备份的文件（可能是空目录，或都被单文件上限与排除关键词跳过了）"
                .to_string(),
            0,
            0,
        );
    }
    if !has_base {
        return (
            "full".to_string(),
            format!(
                "首次备份没有可比的清单，本次走全量（{} 个文件共 {}）",
                total_files,
                fmt_bytes(total_bytes)
            ),
            total_files,
            total_bytes,
        );
    }

    let changed_files = change.added + change.modified;
    let fpct = changed_files as f64 * 100.0 / total_files as f64;
    let bpct = if total_bytes > 0 {
        change.bytes as f64 * 100.0 / total_bytes as f64
    } else {
        0.0
    };
    let dpct = if total_bytes > 0 {
        change.deleted_bytes as f64 * 100.0 / total_bytes as f64
    } else {
        0.0
    };
    let del_note = if change.deleted > 0 {
        format!(
            "，另有 {} 个文件已删除（{}）",
            change.deleted,
            fmt_bytes(change.deleted_bytes)
        )
    } else {
        String::new()
    };

    match cfg.mode.as_str() {
        "full" => (
            "full".to_string(),
            format!(
                "配置为每次全量：共 {} 个文件 {}",
                total_files,
                fmt_bytes(total_bytes)
            ),
            total_files,
            total_bytes,
        ),
        "incremental" => {
            if changed_files == 0 {
                (
                    "incremental".to_string(),
                    format!("配置为只做增量，本次没有变更文件{del_note}，不会复制任何文件"),
                    0,
                    0,
                )
            } else {
                (
                    "incremental".to_string(),
                    format!(
                        "配置为只做增量：变更文件 {} 个共 {}{del_note}",
                        changed_files,
                        fmt_bytes(change.bytes)
                    ),
                    changed_files,
                    change.bytes,
                )
            }
        }
        _ => {
            if changed_files == 0 && change.deleted == 0 {
                (
                    "incremental".to_string(),
                    format!(
                        "与上次备份一致，没有新增或修改（共 {} 个文件 {}），无需复制",
                        total_files,
                        fmt_bytes(total_bytes)
                    ),
                    0,
                    0,
                )
            } else if fpct > FULL_FILE_PCT || bpct > FULL_BYTE_PCT || dpct > FULL_BYTE_PCT {
                (
                    "full".to_string(),
                    format!(
                        "变更文件 {} 个共 {}（占 {:.0}%）{del_note}，变更面较大，走全量",
                        changed_files,
                        fmt_bytes(change.bytes),
                        fpct.max(bpct)
                    ),
                    total_files,
                    total_bytes,
                )
            } else {
                (
                    "incremental".to_string(),
                    format!(
                        "变更文件 {} 个共 {}{del_note}，走增量",
                        changed_files,
                        fmt_bytes(change.bytes)
                    ),
                    changed_files,
                    change.bytes,
                )
            }
        }
    }
}

fn build_plan(cfg: &BackupConfig, files: &[PlanFile], prev: Option<&BackupManifest>) -> BackupPlan {
    let total_files = files.len();
    let total_bytes: u64 = files
        .iter()
        .map(|f| f.size)
        .fold(0u64, |a, b| a.saturating_add(b));
    let prev_map = entries_map(prev);
    let change = diff_against(&prev_map, files);
    let (kind, reason, run_files, run_bytes) =
        decide_kind(cfg, prev.is_some(), total_files, total_bytes, &change);
    BackupPlan {
        kind,
        reason,
        files: run_files,
        bytes: run_bytes,
        changed: change.added + change.modified,
    }
}

// ---------------------------------------------------------------------------
// 备份点读取
// ---------------------------------------------------------------------------

/// 最近一次有清单的备份点
fn latest_manifest() -> Option<BackupManifest> {
    let root = backup_root();
    let rd = std::fs::read_dir(&root).ok()?;
    let mut best: Option<BackupManifest> = None;
    let mut scanned = 0usize;
    for item in rd.flatten() {
        scanned += 1;
        if scanned > BACKUP_MAX_SCAN * 4 {
            break;
        }
        let path = item.path();
        if !path.is_dir() {
            continue;
        }
        let Some(m) = read_json::<BackupManifest>(&path.join(MANIFEST_NAME)) else {
            continue;
        };
        let better = match &best {
            None => true,
            Some(b) => m.at > b.at,
        };
        if better {
            best = Some(m);
        }
    }
    best
}

/// 备份点 id -> 备份目录（校验单层目录名并限制在备份根目录内）
fn backup_dir_of(id: &str) -> Result<PathBuf, String> {
    let id = safe_backup_id(id)?;
    safe_join(&backup_root(), &id)
}

/// 沿 base 链解析出（最旧 -> 最新）的清单序列，带循环与深度保护
fn load_chain(id: &str) -> Result<Vec<(BackupManifest, PathBuf)>, String> {
    let mut chain: Vec<(BackupManifest, PathBuf)> = Vec::new();
    let mut cur = safe_backup_id(id)?;
    let mut seen: HashSet<String> = HashSet::new();
    let mut depth = 0usize;
    loop {
        if depth >= CHAIN_MAX {
            return Err("基准链过深，已停止解析".to_string());
        }
        if !seen.insert(cur.clone()) {
            return Err("基准链出现循环，已停止解析".to_string());
        }
        let dir = backup_dir_of(&cur)?;
        let manifest: BackupManifest = read_json(&dir.join(MANIFEST_NAME))
            .ok_or_else(|| format!("备份 {cur} 的清单缺失或损坏"))?;
        let base = manifest.base.trim().to_string();
        chain.push((manifest, dir));
        if base.is_empty() {
            break;
        }
        cur = safe_backup_id(&base)?;
        depth += 1;
    }
    chain.reverse();
    Ok(chain)
}

fn unique_id(root: &Path) -> String {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    let mut id = stamp.clone();
    let mut n = 0;
    while root.join(&id).exists() {
        n += 1;
        if n > 50 {
            id = format!("{stamp}-{}", uuid::Uuid::new_v4().simple());
            break;
        }
        id = format!("{stamp}-{n}");
    }
    id
}

// ---------------------------------------------------------------------------
// 复制与哈希
// ---------------------------------------------------------------------------

fn hash_file(path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|e| format!("打不开文件：{e}"))?;
    let mut reader = BufReader::with_capacity(BUF_SIZE, file);
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; BUF_SIZE];
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("读取失败：{e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// 复制并同时算 SHA-256，避免把文件读两遍
fn copy_with_hash(src: &Path, dst: &Path) -> Result<(String, u64), String> {
    let input = File::open(src).map_err(|e| format!("打不开源文件：{e}"))?;
    let mut reader = BufReader::with_capacity(BUF_SIZE, input);
    let output = File::create(dst).map_err(|e| format!("创建目标文件失败：{e}"))?;
    let mut writer = BufWriter::with_capacity(BUF_SIZE, output);
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; BUF_SIZE];
    let mut total = 0u64;
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("读取源文件失败：{e}"))?;
        if n == 0 {
            break;
        }
        writer
            .write_all(&buf[..n])
            .map_err(|e| format!("写入备份文件失败：{e}"))?;
        hasher.update(&buf[..n]);
        total = total.saturating_add(n as u64);
    }
    writer
        .flush()
        .map_err(|e| format!("落盘备份文件失败：{e}"))?;
    Ok((format!("{:x}", hasher.finalize()), total))
}

/// 还原时尽量把修改时间也恢复回去
fn apply_mtime(path: &Path, ms: i64) {
    if ms <= 0 {
        return;
    }
    let secs = ms / 1000;
    let nanos = ((ms.rem_euclid(1000)) as u32) * 1_000_000;
    let _ = filetime::set_file_mtime(path, filetime::FileTime::from_unix_time(secs, nanos));
}

// ---------------------------------------------------------------------------
// 命令
// ---------------------------------------------------------------------------

/// 候选来源：桌面、文档、下载、图片，以及配置里用户自己加的路径。
/// 这里报的是目录本身的文件数与字节数（已排除符号链接与备份目录自身）。
#[tauri::command]
pub async fn backup_sources() -> Result<Vec<BackupSource>, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<BackupSource>, String> {
        let cfg = load_config();
        let mut out: Vec<BackupSource> = Vec::new();
        let mut seen: Vec<PathBuf> = Vec::new();
        for (label, path) in default_candidates() {
            let exists = path.is_dir();
            let (files, bytes) = if exists {
                let (_entries, stat) = scan_tree(&path, None);
                (stat.files, stat.bytes)
            } else {
                (0, 0)
            };
            seen.push(normalize(&path));
            out.push(BackupSource {
                path: path.to_string_lossy().to_string(),
                label: label.to_string(),
                exists,
                bytes,
                files,
            });
        }
        for raw in cfg.sources.iter().take(32) {
            let text = raw.trim();
            if text.is_empty() {
                continue;
            }
            let p = normalize(Path::new(text));
            if seen.iter().any(|s| same_path(s, &p)) {
                continue;
            }
            let exists = p.is_dir();
            let (files, bytes) = if exists {
                let (_entries, stat) = scan_tree(&p, None);
                (stat.files, stat.bytes)
            } else {
                (0, 0)
            };
            let name = p
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| text.to_string());
            seen.push(p.clone());
            out.push(BackupSource {
                path: p.to_string_lossy().to_string(),
                label: format!("自定义：{name}"),
                exists,
                bytes,
                files,
            });
        }
        Ok(out)
    })
    .await
    .map_err(|e| format!("扫描来源线程异常：{e}"))?
}

#[tauri::command]
pub async fn backup_get_config() -> Result<BackupConfig, String> {
    Ok(load_config())
}

/// 保存配置；mode 归一化、上限封顶、来源去重，排除关键词始终保留强制名单
#[tauri::command]
pub async fn backup_set_config(config: BackupConfig) -> Result<BackupConfig, String> {
    let cfg = sanitize_config(config);
    save_config(&cfg)?;
    Ok(cfg)
}

/// 备份计划：与最近一次成功清单比对，算出新增/修改/删除与字节数，给出 kind 与中文理由
#[tauri::command]
pub async fn backup_plan() -> Result<BackupPlan, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<BackupPlan, String> {
        let cfg = load_config();
        let (files, _stat, notes) = scan_selected(&cfg);
        let prev = latest_manifest();
        let mut plan = build_plan(&cfg, &files, prev.as_ref());
        if !notes.is_empty() {
            plan.reason = format!("{}；{}", notes.join("；"), plan.reason);
        }
        Ok(plan)
    })
    .await
    .map_err(|e| format!("备份计划线程异常：{e}"))?
}

/// 真正执行备份。kind 传 None / auto 时按计划自动决定，也可显式 full / incremental。
#[tauri::command]
pub async fn backup_run(kind: Option<String>) -> Result<BackupRun, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<BackupRun, String> { run_backup(kind) })
        .await
        .map_err(|e| format!("备份线程异常：{e}"))?
}

fn run_backup(kind: Option<String>) -> Result<BackupRun, String> {
    let cfg = load_config();
    let requested = kind
        .unwrap_or_else(|| "auto".to_string())
        .trim()
        .to_ascii_lowercase();
    if !matches!(requested.as_str(), "auto" | "full" | "incremental") {
        return Err(format!(
            "未知的备份类型：{requested}（只支持 auto / full / incremental）"
        ));
    }

    let (files, stat, scan_notes) = scan_selected(&cfg);
    if files.is_empty() {
        return Err("没有可备份的文件：请先勾选来源目录，或检查单文件上限与排除关键词".to_string());
    }

    let prev = latest_manifest();
    let prev_map = entries_map(prev.as_ref());
    let auto_plan = build_plan(&cfg, &files, prev.as_ref());
    let mut kind = if requested == "auto" {
        auto_plan.kind.clone()
    } else {
        requested.clone()
    };
    let mut notes: Vec<String> = scan_notes;
    if kind == "incremental" && prev.is_none() {
        kind = "full".to_string();
        notes.push("没有可用的基准清单，本次按全量执行".to_string());
    }

    let selected: Vec<&PlanFile> = if kind == "full" {
        files.iter().collect()
    } else {
        files.iter().filter(|f| is_changed(&prev_map, f)).collect()
    };
    if selected.is_empty() {
        return Err("自上次备份以来没有变化，本次无需备份".to_string());
    }

    let max_total = cfg.max_total_mb.saturating_mul(1024 * 1024);
    let max_file = cfg.max_file_mb.saturating_mul(1024 * 1024);

    let root = backup_root();
    std::fs::create_dir_all(&root).map_err(|e| format!("创建备份目录失败：{e}"))?;
    let id = unique_id(&root);
    let dest = safe_join(&root, &id)?;
    std::fs::create_dir_all(&dest).map_err(|e| format!("创建备份点目录失败：{e}"))?;

    let started_at = now_ms();
    let mut entries: Vec<BackupEntry> = Vec::new();
    let mut errors: Vec<String> = Vec::new();
    let mut copied_bytes = 0u64;
    let mut stopped = false;
    let mut remaining = 0usize;

    for (idx, f) in selected.iter().enumerate() {
        if f.size > max_file {
            // scan 已过滤，这里只做兜底判断
            continue;
        }
        if copied_bytes.saturating_add(f.size) > max_total {
            stopped = true;
            remaining = selected.len() - idx;
            break;
        }
        let dst = match safe_join(&dest, &f.key) {
            Ok(v) => v,
            Err(e) => {
                errors.push(format!("{}：{e}", f.key));
                continue;
            }
        };
        if let Some(parent) = dst.parent() {
            if let Err(e) = std::fs::create_dir_all(parent) {
                errors.push(format!("{}：创建目录失败（{e}）", f.key));
                continue;
            }
        }
        match copy_with_hash(&f.abs, &dst) {
            Ok((sha, bytes)) => {
                copied_bytes = copied_bytes.saturating_add(bytes);
                entries.push(BackupEntry {
                    path: f.key.clone(),
                    source: f.source.clone(),
                    rel: f.rel.clone(),
                    size: bytes,
                    mtime: f.mtime,
                    sha256: sha,
                });
            }
            Err(e) => errors.push(format!("{}：复制失败（{e}）", f.key)),
        }
        if entries.len() >= ENTRY_MAX {
            stopped = true;
            remaining = selected.len() - idx - 1;
            errors.push("清单条目达到上限，剩余文件本次未备份".to_string());
            break;
        }
    }

    if entries.is_empty() {
        let _ = std::fs::remove_dir_all(&dest);
        let detail = errors
            .first()
            .cloned()
            .unwrap_or_else(|| "没有文件被复制".to_string());
        return Err(format!("本次没有任何文件备份成功：{detail}"));
    }

    if stat.secret > 0 {
        notes.push(format!(
            "跳过 {} 个命中排除关键词的文件（凭据/密钥类），未复制",
            stat.secret
        ));
    }
    if stat.oversize > 0 {
        notes.push(format!(
            "跳过 {} 个超过单文件上限 {} MB 的文件",
            stat.oversize, cfg.max_file_mb
        ));
    }
    if stopped {
        notes.push(format!(
            "累计字节达到总上限 {} MB，已停止复制，剩余 {} 个文件本次未备份（可调高 maxTotalMb 后重试）",
            cfg.max_total_mb, remaining
        ));
    }
    if stat.timed_out {
        notes.push("目录扫描达到时间或数量上限，可能有文件未纳入本次清单".to_string());
    }
    if !errors.is_empty() {
        notes.push(format!("{} 个文件复制失败，详见 errors", errors.len()));
    }
    notes.truncate(20);

    let manifest = BackupManifest {
        id: id.clone(),
        kind: kind.clone(),
        at: started_at,
        files: entries.len(),
        bytes: copied_bytes,
        base: if kind == "incremental" {
            prev.as_ref().map(|m| m.id.clone()).unwrap_or_default()
        } else {
            String::new()
        },
        sources: cfg.sources.clone(),
        entries,
        notes: notes.clone(),
    };

    let manifest_path = dest.join(MANIFEST_NAME);
    if let Err(e) = write_json_atomic(&manifest_path, &manifest) {
        let _ = std::fs::remove_dir_all(&dest);
        return Err(format!("写入清单失败，已回滚本次备份点：{e}"));
    }

    Ok(BackupRun {
        id,
        kind,
        started_at,
        ended_at: now_ms(),
        files: manifest.files,
        bytes: manifest.bytes,
        skipped: stat.secret + stat.oversize + remaining,
        manifest: manifest_path.to_string_lossy().to_string(),
        errors: errors.into_iter().take(50).collect(),
        notes,
    })
}

/// 历史备份点，按时间倒序
#[tauri::command]
pub async fn backup_list() -> Result<Vec<BackupMeta>, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<BackupMeta>, String> {
        let root = backup_root();
        let mut out: Vec<BackupMeta> = Vec::new();
        let Ok(rd) = std::fs::read_dir(&root) else {
            return Ok(out);
        };
        for item in rd.flatten() {
            let path = item.path();
            if !path.is_dir() {
                continue;
            }
            let manifest_path = path.join(MANIFEST_NAME);
            let Some(m) = read_json::<BackupManifest>(&manifest_path) else {
                continue;
            };
            let id = if m.id.trim().is_empty() {
                path.file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_default()
            } else {
                m.id.clone()
            };
            out.push(BackupMeta {
                id,
                kind: m.kind,
                at: m.at,
                files: m.files,
                bytes: m.bytes,
                manifest: manifest_path.to_string_lossy().to_string(),
            });
            if out.len() >= BACKUP_MAX_SCAN {
                break;
            }
        }
        out.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| b.id.cmp(&a.id)));
        Ok(out)
    })
    .await
    .map_err(|e| format!("读取备份列表线程异常：{e}"))?
}

/// 还原一个备份点；dry_run 为真只返回计划，不写任何文件。
/// 目标文件已存在且 SHA-256 与清单一致时跳过；从不删除源文件。
#[tauri::command]
pub async fn backup_restore(id: String, dry_run: bool) -> Result<RestoreResult, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<RestoreResult, String> {
        let id = safe_backup_id(&id)?;
        let chain = load_chain(&id)?;

        // 增量链从最旧到最新叠加，后写的记录覆盖同名条目
        let mut merged: BTreeMap<String, (BackupEntry, PathBuf)> = BTreeMap::new();
        for (manifest, dir) in chain {
            for entry in manifest.entries {
                if entry.path.trim().is_empty() {
                    continue;
                }
                merged.insert(entry.path.clone(), (entry, dir.clone()));
            }
        }

        let mut result = RestoreResult {
            dry_run,
            planned: 0,
            restored: 0,
            skipped: Vec::new(),
        };
        for (processed, (key, (entry, dir))) in merged.into_iter().enumerate() {
            if processed >= ENTRY_MAX {
                result
                    .skipped
                    .push("清单条目达到上限，剩余条目未处理".to_string());
                break;
            }

            if entry.rel.trim().is_empty() || entry.source.trim().is_empty() {
                result
                    .skipped
                    .push(format!("{key}（清单缺少来源信息，跳过）"));
                continue;
            }
            let src_root = PathBuf::from(entry.source.trim());
            if !src_root.is_absolute() {
                result
                    .skipped
                    .push(format!("{key}（来源目录不是绝对路径，跳过）"));
                continue;
            }
            let target = match safe_join(&src_root, &entry.rel) {
                Ok(t) => t,
                Err(e) => {
                    result.skipped.push(format!("{key}（{e}）"));
                    continue;
                }
            };
            let src_file = match safe_join(&dir, &key) {
                Ok(t) => t,
                Err(e) => {
                    result.skipped.push(format!("{key}（{e}）"));
                    continue;
                }
            };
            if !src_file.is_file() {
                result.skipped.push(format!("{key}（备份文件缺失，跳过）"));
                continue;
            }
            // N01：复制前复核备份归档自身的 SHA-256，与清单不一致或读不出则不还原
            if !entry.sha256.trim().is_empty() {
                match hash_file(&src_file) {
                    Ok(src_hash) => {
                        if !src_hash.eq_ignore_ascii_case(entry.sha256.trim()) {
                            result.skipped.push(format!("{key}（备份文件校验失败，跳过）"));
                            continue;
                        }
                    }
                    Err(e) => {
                        result.skipped.push(format!("{key}（备份文件读取校验失败：{e}）"));
                        continue;
                    }
                }
            }
            if target.is_file() && !entry.sha256.trim().is_empty() {
                if let Ok(h) = hash_file(&target) {
                    if h.eq_ignore_ascii_case(entry.sha256.trim()) {
                        result.skipped.push(key);
                        continue;
                    }
                }
            }

            result.planned += 1;
            if dry_run {
                continue;
            }
            if let Some(parent) = target.parent() {
                if let Err(e) = std::fs::create_dir_all(parent) {
                    result.skipped.push(format!("{key}（创建目录失败：{e}）"));
                    continue;
                }
            }
            match std::fs::copy(&src_file, &target) {
                Ok(_) => {
                    // N01：复制后回读复核目标文件哈希，不一致也记入 skipped 回报
                    if entry.sha256.trim().is_empty() {
                        apply_mtime(&target, entry.mtime);
                        result.restored += 1;
                    } else {
                        match hash_file(&target) {
                            Ok(dst_hash) if dst_hash.eq_ignore_ascii_case(entry.sha256.trim()) => {
                                apply_mtime(&target, entry.mtime);
                                result.restored += 1;
                            }
                            Ok(_) => result.skipped.push(format!("{key}（还原后回读校验失败）")),
                            Err(e) => result.skipped.push(format!("{key}（回读校验失败：{e}）")),
                        }
                    }
                }
                Err(e) => result.skipped.push(format!("{key}（还原失败：{e}）")),
            }
        }
        Ok(result)
    })
    .await
    .map_err(|e| format!("还原线程异常：{e}"))?
}

// ====================== 安全与规则自检 ======================

#[cfg(test)]
mod tests {
    use super::*;

    /// 备份最敏感的两条边界：路径不能逃出根目录，凭据类文件必须被排除。
    #[test]
    fn safe_join_blocks_traversal() {
        let root = Path::new("C:/tmp/backuproot");
        assert!(safe_join(root, "sub/file.txt").is_ok());
        assert!(safe_join(root, "../outside.txt").is_err(), ".. 必须被拒绝");
        assert!(
            safe_join(root, "sub/../../outside.txt").is_err(),
            "多层 .. 必须被拒绝"
        );
        assert!(safe_join(root, "a/../../b").is_err(), "夹带 .. 必须被拒绝");
        assert!(
            safe_join(root, "C:/windows/system32").is_err(),
            "绝对路径必须被拒绝"
        );
    }

    #[test]
    fn secret_files_are_excluded() {
        let cfg = BackupConfig::default();
        for name in [
            "id_rsa",
            "server.pem",
            "token.txt",
            "app.key",
            "passwords.txt",
            "my.credentials",
            "config.apikey",
        ] {
            assert!(is_secret(name, &cfg), "凭据类文件 {name} 必须被排除");
        }
        for name in ["readme.md", "photo.png", "main.rs", "notes.txt"] {
            assert!(!is_secret(name, &cfg), "普通文件 {name} 不该被当成凭据");
        }
    }

    #[test]
    fn backup_id_is_validated() {
        assert!(safe_backup_id("20260715-120000").is_ok());
        assert!(safe_backup_id("../../etc").is_err());
        assert!(safe_backup_id("a/b").is_err());
        assert!(safe_backup_id("").is_err());
    }
}
