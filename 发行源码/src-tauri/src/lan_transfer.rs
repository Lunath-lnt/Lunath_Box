//! 局域网高速传输核心（PC <-> PC / PC <-> 手机共用协议 lb-lan-transfer/1）
//!
//! 协议要点（详见 D:\AI_Workspace\lan-protocol-spec.md 与 lan-golden-vectors.json）：
//! - HTTP 默认端口 52712，占用自动顺延 52712–52720；UDP 发现端口 52711。
//! - 专属码 8–16 位字母数字（默认生成 10 位），IP 失败 5 次锁 5 分钟，仅允许局域网来源 IP。
//! - GET /api/lan-transfer/prepare?name=<percent-UTF8>&size=<u64>&sha256=<lower-hex>&code=<CODE>&on_conflict=<rename|skip|error>
//!   返回 session、chunk_size(默认推荐 1048576，兼容 256KiB 块)、next_offset、target_name、skipped、completed。
//! - POST /api/lan-transfer/chunk/<offset>?session=<id>&code=<CODE>，Body 为 XOR 后二进制（application/octet-stream）。
//! - key = SHA-256("lb-lan-transfer/1" || code || UTF8(name) || u64_le(size) || UTF8(lower_hex_sha256))（32 字节）
//!   cipher[i] = plain[i] XOR key[(offset + i) % 32]；offset 为文件内绝对字节偏移。
//! - 接收端写 `<文件名>.part` 明文（服务端逆 XOR 后写入），支持按 `.part` 长度断点续传，SHA-256 终检后原子改名。
//! - 冲突策略：rename（自动 `名 (1).ext`，默认）/ skip（跳过不写入）/ error（返回 409 由客户端询问），绝不静默覆盖。

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::body::{to_bytes, Body};
use axum::extract::{ConnectInfo, Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::response::{IntoResponse, Json, Response};
use axum::routing::{get, post};
use axum::Router;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use tower_http::cors::{Any, CorsLayer};

const DISCOVERY_PORT: u16 = 52711;
const TRANSFER_PORT_START: u16 = 52712;
const TRANSFER_PORT_END: u16 = 52720;
const DISCOVERY_MAGIC: &[u8; 8] = b"LBXFER01";
const CHUNK_SIZE: usize = 1024 * 1024; // 服务端推荐块大小 1 MiB；仍兼容接收任意 1..=1MiB 块（含旧版 256 KiB）
const MAX_FILE_SIZE: u64 = 10 * 1024 * 1024 * 1024;
const CODE_LEN: usize = 10;
const CODE_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_FAILS: u32 = 5;
const LOCK_DURATION: Duration = Duration::from_secs(300);
const SESSION_TTL: Duration = Duration::from_secs(900);

pub const PROTOCOL_V1: &str = "lb-lan-transfer/1";

struct ServerCore {
    code: Mutex<String>,
    receive_dir: Mutex<PathBuf>,
    port: u16,
    instance_id: String,
    transferred_bytes: AtomicU64,
    sessions: Mutex<HashMap<String, Session>>,
    fail_records: Mutex<HashMap<String, FailRecord>>,
}

static SERVER_CORE: OnceLock<Mutex<Option<Arc<ServerCore>>>> = OnceLock::new();
static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
static HEADLESS_SINK: OnceLock<Arc<dyn Fn(&str) + Send + Sync>> = OnceLock::new();

/// 为无 Tauri AppHandle 的 CLI 设置服务端事件输出回调（纯 stdout 行，不影响线上协议）。
pub fn set_headless_event_sink(sink: Arc<dyn Fn(&str) + Send + Sync>) {
    let _ = HEADLESS_SINK.set(sink);
}

fn emit_headless(line: &str) {
    if let Some(sink) = HEADLESS_SINK.get() {
        sink(line);
    }
}
static TASK: OnceLock<Mutex<Option<tokio::task::JoinHandle<()>>>> = OnceLock::new();
static DISCOVERY_TASK: OnceLock<Mutex<Option<tokio::task::JoinHandle<()>>>> = OnceLock::new();
static PEER_CACHE: OnceLock<Mutex<HashMap<String, CachedPeer>>> = OnceLock::new();
static INSTANCE_ID: OnceLock<String> = OnceLock::new();
static HISTORY_PATH_OVERRIDE: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();

struct FailRecord {
    fails: u32,
    locked_until: Option<Instant>,
}

struct Session {
    total_size: u64,
    sha256: String,
    key: Vec<u8>,
    tmp_path: PathBuf,
    final_path: PathBuf,
    received: u64,
    expires_at: Instant,
    completed: bool,
    started_at: Instant,
    session_bytes: u64,
    display_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredPeer {
    pub name: String,
    pub ip: String,
    pub port: u16,
    pub addr: String,
    pub code: String,
    pub last_seen_ms: u64,
}

#[derive(Clone)]
struct CachedPeer {
    peer: DiscoveredPeer,
    seen_at: Instant,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferStatus {
    pub enabled: bool,
    pub protocol: &'static str,
    pub code: Option<String>,
    pub receive_dir: Option<String>,
    pub port: u16,
    pub transferred_bytes: u64,
    pub instance_id: String,
    pub local_ip: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct StartReceiveRequest {
    pub receive_dir: String,
    pub code: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PrepareQuery {
    pub name: String,
    pub size: u64,
    pub sha256: String,
    pub code: String,
    pub on_conflict: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PingQuery {
    pub code: String,
}

#[derive(Debug, Deserialize)]
pub struct SpeedTestQuery {
    pub code: String,
    pub size: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub struct ChunkQuery {
    pub session: String,
    pub code: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PrepareResponse {
    pub session: String,
    pub chunk_size: usize,
    pub next_offset: u64,
    pub target_name: String,
    pub skipped: bool,
    pub completed: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ChunkResponse {
    pub received: u64,
    pub completed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct LanSendResult {
    pub name: String,
    pub size: u64,
    pub sha256: String,
    pub bytes_transferred: u64,
    pub resumed_from: u64,
    pub duration_ms: u64,
    pub speed_mbps: f64,
    pub skipped: bool,
    pub target_name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LanDiagnoseResult {
    pub ok: bool,
    pub rtt_ms: Option<f64>,
    pub download_mbps: Option<f64>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanTransferHistoryEntry {
    pub id: String,
    pub timestamp_ms: u64,
    pub direction: String, // "send" | "receive"
    pub peer: String,
    pub name: String,
    pub size: u64,
    pub duration_ms: u64,
    pub speed_mbps: f64,
    pub result: String, // "success" | "failed" | "skipped"
    pub error: Option<String>,
}

#[derive(Serialize)]
struct ErrorBody {
    error: String,
    message: String,
}

fn api_error(status: StatusCode, code: &str, message: impl Into<String>) -> Response {
    (
        status,
        Json(ErrorBody {
            error: code.to_string(),
            message: message.into(),
        }),
    )
        .into_response()
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn instance_id() -> &'static str {
    INSTANCE_ID.get_or_init(|| {
        let mut b = [0u8; 8];
        rand::thread_rng().fill_bytes(&mut b);
        hex::encode(b)
    })
}

fn server_slot() -> &'static Mutex<Option<Arc<ServerCore>>> {
    SERVER_CORE.get_or_init(|| Mutex::new(None))
}

fn task_slot() -> &'static Mutex<Option<tokio::task::JoinHandle<()>>> {
    TASK.get_or_init(|| Mutex::new(None))
}

fn discovery_slot() -> &'static Mutex<Option<tokio::task::JoinHandle<()>>> {
    DISCOVERY_TASK.get_or_init(|| Mutex::new(None))
}

fn peer_cache() -> &'static Mutex<HashMap<String, CachedPeer>> {
    PEER_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn history_path() -> PathBuf {
    if let Some(p) = HISTORY_PATH_OVERRIDE
        .get_or_init(|| Mutex::new(None))
        .lock()
        .unwrap()
        .clone()
    {
        return p;
    }
    dirs::data_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("LunathBox")
        .join("lan-transfer-history.jsonl")
}

fn append_history(entry: &LanTransferHistoryEntry) {
    let path = history_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&path) {
        if let Ok(line) = serde_json::to_string(entry) {
            let _ = writeln!(f, "{}", line);
        }
    }
}

fn read_history(limit: usize) -> Vec<LanTransferHistoryEntry> {
    let path = history_path();
    let Ok(content) = fs::read_to_string(&path) else {
        return Vec::new();
    };
    let mut items: Vec<LanTransferHistoryEntry> = content
        .lines()
        .filter_map(|l| serde_json::from_str::<LanTransferHistoryEntry>(l).ok())
        .collect();
    let limit = limit.clamp(1, 1000);
    if items.len() > limit {
        items = items.split_off(items.len() - limit);
    }
    items.reverse();
    items
}

fn random_session_id() -> String {
    let mut id = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut id);
    hex::encode(id)
}

fn generate_code() -> String {
    let mut bytes = [0u8; CODE_LEN];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes
        .iter()
        .map(|b| CODE_ALPHABET[(*b as usize) % CODE_ALPHABET.len()] as char)
        .collect()
}

fn constant_time_eq(expected: &str, got: &str) -> bool {
    if expected.len() != got.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in expected.bytes().zip(got.bytes()) {
        diff |= a ^ b;
    }
    diff == 0
}

fn check_code(core: &ServerCore, ip: &str, provided: &str) -> Result<(), Response> {
    let now = Instant::now();
    {
        let mut records = core.fail_records.lock().unwrap();
        if let Some(rec) = records.get_mut(ip) {
            if let Some(until) = rec.locked_until {
                if now >= until {
                    *rec = FailRecord { fails: 0, locked_until: None };
                }
            }
        }
    }
    {
        let records = core.fail_records.lock().unwrap();
        if records.get(ip).and_then(|r| r.locked_until).is_some() {
            return Err(api_error(
                StatusCode::TOO_MANY_REQUESTS,
                "code_locked",
                "too many invalid code attempts; locked for 5 minutes",
            ));
        }
    }
    let expected = core.code.lock().unwrap();
    let ok = constant_time_eq(&expected, provided);
    drop(expected);
    if ok {
        core.fail_records.lock().unwrap().remove(ip);
        return Ok(());
    }
    let mut records = core.fail_records.lock().unwrap();
    let rec = records.entry(ip.to_string()).or_insert(FailRecord {
        fails: 0,
        locked_until: None,
    });
    rec.fails += 1;
    if rec.fails >= MAX_FAILS {
        rec.locked_until = Some(now + LOCK_DURATION);
    }
    Err(api_error(
        StatusCode::UNAUTHORIZED,
        "invalid_code",
        "invalid transfer code",
    ))
}

fn is_lan_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_private()
                || v4.is_link_local()
                || v4.is_loopback()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0xc0) == 0x40)
        }
        IpAddr::V6(v6) => v6.is_loopback() || v6.is_unique_local() || v6.is_unicast_link_local(),
    }
}

fn is_windows_reserved_name(stem: &str) -> bool {
    let s = stem.to_ascii_uppercase();
    matches!(s.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (s.len() == 4 && (s.starts_with("COM") || s.starts_with("LPT")) && s.as_bytes()[3].is_ascii_digit() && s.as_bytes()[3] != b'0')
}

fn sanitize_file_name(raw: &str) -> Option<String> {
    // axum Query 使用 serde_urlencoded，已经按 UTF-8 正确百分号解码；这里只做路径与 Windows 非法字符收敛。
    let name = raw.rsplit(['/', '\\']).next()?.trim().to_string();
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.len() > 240
        || name.ends_with('.')
        || name.ends_with(' ')
    {
        return None;
    }
    let stem = Path::new(&name)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| name.clone());
    if is_windows_reserved_name(&stem) {
        return None;
    }
    if name.chars().any(|c| {
        c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
    }) {
        return None;
    }
    Some(name)
}

fn part_path_for(final_path: &Path) -> PathBuf {
    let fname = final_path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    final_path.with_file_name(format!("{}.part", fname))
}

fn resolve_receive_path(root: &Path, name: &str) -> Option<PathBuf> {
    let safe = sanitize_file_name(name)?;
    let canonical_root = fs::canonicalize(root).ok()?;
    let final_path = canonical_root.join(&safe);
    if !final_path.starts_with(&canonical_root) || final_path.parent() != Some(canonical_root.as_path()) {
        return None;
    }
    Some(final_path)
}

/// 按冲突策略选择最终落盘路径（rename / skip / error），绝不覆盖已有成品文件。
fn pick_target_path(
    root: &Path,
    raw_name: &str,
    on_conflict: &str,
) -> Result<Option<PathBuf>, Response> {
    let Some(base) = resolve_receive_path(root, raw_name) else {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "unsafe_name",
            "unsafe or invalid target file name",
        ));
    };
    let canonical_root = base.parent().unwrap().to_path_buf();
    let safe = base.file_name().unwrap().to_string_lossy().into_owned();
    if !base.exists() {
        return Ok(Some(base));
    }
    match on_conflict {
        "skip" => Ok(None),
        "error" => Err(api_error(
            StatusCode::CONFLICT,
            "target_exists",
            "target file already exists",
        )),
        _ => {
            // rename：挑第一个不存在的 `stem (n).ext`
            let p = Path::new(&safe);
            let stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| safe.clone());
            let ext = p.extension().map(|e| e.to_string_lossy().to_string());
            for idx in 1..=10000u32 {
                let candidate_name = match &ext {
                    Some(e) => format!("{} ({}).{}", stem, idx, e),
                    None => format!("{} ({})", stem, idx),
                };
                let candidate = canonical_root.join(candidate_name);
                if !candidate.exists() {
                    return Ok(Some(candidate));
                }
            }
            Err(api_error(
                StatusCode::CONFLICT,
                "too_many_conflicts",
                "unable to allocate non-conflicting file name",
            ))
        }
    }
}

fn detect_lan_ip() -> Option<String> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    let addr = socket.local_addr().ok()?;
    if addr.ip().is_unspecified() {
        None
    } else {
        Some(addr.ip().to_string())
    }
}

fn stream_key(code: &str, name: &str, size: u64, sha256: &str) -> Vec<u8> {
    let mut hasher = Sha256::new();
    hasher.update(PROTOCOL_V1.as_bytes());
    hasher.update(code.as_bytes());
    hasher.update(name.as_bytes());
    hasher.update(size.to_le_bytes());
    hasher.update(sha256.to_ascii_lowercase().as_bytes());
    hasher.finalize().to_vec()
}

fn xor_in_place(data: &mut [u8], key: &[u8], offset: u64) {
    for (i, byte) in data.iter_mut().enumerate() {
        let pos = ((offset + i as u64) % key.len() as u64) as usize;
        *byte ^= key[pos];
    }
}

fn sha256_file(path: &Path) -> Result<String, std::io::Error> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn clear_expired_sessions(core: &ServerCore) {
    let now = Instant::now();
    let mut map = core.sessions.lock().unwrap();
    let expired: Vec<String> = map
        .iter()
        .filter(|(_, s)| !s.completed && now >= s.expires_at)
        .map(|(k, _)| k.clone())
        .collect();
    for k in expired {
        if let Some(s) = map.remove(&k) {
            // 过期会话保留 .part 以便后续续传（不删除用户已传部分）
            let _ = s;
        }
    }
}

async fn handle_prepare(
    State(core): State<Arc<ServerCore>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<PrepareQuery>,
) -> Result<Json<PrepareResponse>, Response> {
    if !is_lan_ip(addr.ip()) {
        return Err(api_error(StatusCode::FORBIDDEN, "lan_only", "only LAN clients are allowed"));
    }
    check_code(&core, &addr.ip().to_string(), &q.code)?;
    if q.size > MAX_FILE_SIZE
        || q.sha256.len() != 64
        || !q.sha256.bytes().all(|c| c.is_ascii_hexdigit())
    {
        return Err(api_error(StatusCode::BAD_REQUEST, "invalid_metadata", "invalid file metadata"));
    }
    let on_conflict = q.on_conflict.as_deref().unwrap_or("rename");
    let root = core.receive_dir.lock().unwrap().clone();
    let Some(final_path) = pick_target_path(&root, &q.name, on_conflict)? else {
        emit_headless(&format!(
            "PREPARE {}",
            serde_json::json!({"name": q.name, "size": q.size, "next_offset": q.size, "skipped": true, "completed": false})
        ));        return Ok(Json(PrepareResponse {
            session: String::new(),
            chunk_size: CHUNK_SIZE,
            next_offset: q.size,
            target_name: q.name.clone(),
            skipped: true,
            completed: false,
        }));
    };
    let target_name = final_path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| q.name.clone());
    let tmp_path = part_path_for(&final_path);
    let existing_len = fs::metadata(&tmp_path).map(|m| m.len()).unwrap_or(0);
    let next_offset = existing_len.min(q.size);
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(&tmp_path)
        .map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, "create_failed", format!("cannot create temporary file: {}", e)))?;
    if existing_len != next_offset {
        file.set_len(next_offset).map_err(|e| {
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "resize_failed", format!("cannot resize temporary file: {}", e))
        })?;
    }
    drop(file);

    clear_expired_sessions(&core);
    let session_id = random_session_id();
    let sha_lower = q.sha256.to_ascii_lowercase();
    let key = stream_key(&q.code, &q.name, q.size, &sha_lower);

    // 空文件（或 .part 已等于总长）直接校验并完成原子改名；若满长 .part 内容损坏则清空从 0 重传
    let mut next_offset = next_offset;
    if next_offset == q.size {
        let digest = sha256_file(&tmp_path).map_err(|e| {
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "verify_failed", format!("cannot verify file: {}", e))
        })?;
        if digest == sha_lower {
            fs::rename(&tmp_path, &final_path).map_err(|e| {
                api_error(StatusCode::INTERNAL_SERVER_ERROR, "rename_failed", format!("cannot finalize file: {}", e))
            })?;
            append_history(&LanTransferHistoryEntry {
                id: session_id.clone(),
                timestamp_ms: now_ms(),
                direction: "receive".to_string(),
                peer: addr.ip().to_string(),
                name: q.name.clone(),
                size: q.size,
                duration_ms: 0,
                speed_mbps: 0.0,
                result: "success".to_string(),
                error: None,
            });
            emit_headless(&format!(
                "RECEIVE_COMPLETE {}",
                serde_json::json!({
                    "path": final_path.to_string_lossy(),
                    "name": q.name,
                    "bytes": q.size,
                    "sha256": digest,
                    "elapsed_ms": 0,
                    "mbps": 0.0,
                })
            ));            return Ok(Json(PrepareResponse {
                session: session_id,
                chunk_size: CHUNK_SIZE,
                next_offset: q.size,
                target_name,
                skipped: false,
                completed: true,
            }));
        } else if q.size > 0 {
            let _ = fs::remove_file(&tmp_path);
            let f = OpenOptions::new().create(true).write(true).open(&tmp_path).map_err(|e| {
                api_error(StatusCode::INTERNAL_SERVER_ERROR, "create_failed", format!("cannot recreate temporary file: {}", e))
            })?;
            drop(f);
            next_offset = 0;
        } else {
            return Err(api_error(StatusCode::BAD_REQUEST, "sha256_mismatch", "sha256 mismatch"));
        }
    }

    core.sessions.lock().unwrap().insert(
        session_id.clone(),
        Session {
            total_size: q.size,
            sha256: sha_lower,
            key,
            tmp_path,
            final_path,
            received: next_offset,
            expires_at: Instant::now() + SESSION_TTL,
            completed: false,
            started_at: Instant::now(),
            session_bytes: 0,
            display_name: q.name.clone(),
        },
    );
    Ok(Json(PrepareResponse {
        session: session_id,
        chunk_size: CHUNK_SIZE,
        next_offset,
        target_name,
        skipped: false,
        completed: false,
    }))
}

async fn handle_chunk(
    State(core): State<Arc<ServerCore>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    AxumPath(offset_param): AxumPath<String>,
    Query(q): Query<ChunkQuery>,
    headers: HeaderMap,
    body: Body,
) -> Result<Json<ChunkResponse>, Response> {
    if !is_lan_ip(addr.ip()) {
        return Err(api_error(StatusCode::FORBIDDEN, "lan_only", "only LAN clients are allowed"));
    }
    check_code(&core, &addr.ip().to_string(), &q.code)?;
    let offset: u64 = offset_param
        .parse()
        .map_err(|_| api_error(StatusCode::BAD_REQUEST, "invalid_offset", "invalid offset"))?;
    let bytes = to_bytes(body, CHUNK_SIZE + 1024)
        .await
        .map_err(|_| api_error(StatusCode::BAD_REQUEST, "invalid_body", "invalid chunk body"))?;
    if bytes.is_empty() || bytes.len() > CHUNK_SIZE {
        return Err(api_error(StatusCode::BAD_REQUEST, "invalid_chunk_size", "invalid chunk size"));
    }
    let content_type_ok = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.split(';').next().unwrap_or("").trim() == "application/octet-stream")
        .unwrap_or(false);
    if !content_type_ok {
        return Err(api_error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_media_type",
            "expected application/octet-stream",
        ));
    }

    let mut sessions = core.sessions.lock().unwrap();
    let Some(existing) = sessions.get(&q.session) else {
        return Err(api_error(StatusCode::NOT_FOUND, "unknown_session", "unknown session"));
    };
    if existing.completed {
        let done = existing.total_size;
        return Ok(Json(ChunkResponse { received: done, completed: true }));
    }
    if Instant::now() >= existing.expires_at {
        sessions.remove(&q.session);
        return Err(api_error(StatusCode::GONE, "session_expired", "session expired; call prepare again to resume"));
    }
    let session = sessions.get_mut(&q.session).unwrap();
    if offset != session.received || offset + bytes.len() as u64 > session.total_size {
        return Err(api_error(
            StatusCode::CONFLICT,
            "unexpected_offset",
            format!("unexpected chunk offset (expected {})", session.received),
        ));
    }
    let mut plain = bytes.to_vec();
    xor_in_place(&mut plain, &session.key, offset);
    {
        let mut file = OpenOptions::new()
            .write(true)
            .open(&session.tmp_path)
            .map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, "open_failed", format!("cannot open chunk file: {}", e)))?;
        file.seek(SeekFrom::Start(offset)).map_err(|e| {
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "seek_failed", format!("cannot seek chunk: {}", e))
        })?;
        file.write_all(&plain).map_err(|e| {
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "write_failed", format!("cannot write chunk: {}", e))
        })?;
        file.flush().map_err(|e| {
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "flush_failed", format!("cannot flush chunk: {}", e))
        })?;
    }
    session.received += bytes.len() as u64;
    session.session_bytes += bytes.len() as u64;
    core.transferred_bytes.fetch_add(bytes.len() as u64, Ordering::Relaxed);

    if session.received == session.total_size {
        let digest = sha256_file(&session.tmp_path).map_err(|e| {
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "verify_failed", format!("cannot verify file: {}", e))
        })?;
        if digest != session.sha256 {
            let tmp = session.tmp_path.clone();
            let name = session.display_name.clone();
            let peer_ip = addr.ip().to_string();
            let elapsed_ms = session.started_at.elapsed().as_millis() as u64;
            let bytes_done = session.session_bytes;
            let total = session.total_size;
            sessions.remove(&q.session);
            let _ = fs::remove_file(&tmp);
            append_history(&LanTransferHistoryEntry {
                id: q.session.clone(),
                timestamp_ms: now_ms(),
                direction: "receive".to_string(),
                peer: peer_ip,
                name,
                size: total.max(bytes_done),
                duration_ms: elapsed_ms.max(1),
                speed_mbps: 0.0,
                result: "failed".to_string(),
                error: Some("sha256 mismatch".to_string()),
            });
            return Err(api_error(StatusCode::BAD_REQUEST, "sha256_mismatch", "sha256 mismatch"));
        }
        fs::rename(&session.tmp_path, &session.final_path).map_err(|e| {
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "rename_failed", format!("cannot finalize file: {}", e))
        })?;
        session.completed = true;
        let elapsed_ms = session.started_at.elapsed().as_millis() as u64;
        let speed = if elapsed_ms > 0 {
            (session.session_bytes as f64 / (elapsed_ms as f64 / 1000.0)) / 1_000_000.0
        } else {
            0.0
        };
        append_history(&LanTransferHistoryEntry {
            id: q.session.clone(),
            timestamp_ms: now_ms(),
            direction: "receive".to_string(),
            peer: addr.ip().to_string(),
            name: session.display_name.clone(),
            size: session.total_size,
            duration_ms: elapsed_ms,
            speed_mbps: speed,
            result: "success".to_string(),
            error: None,
        });
        emit_headless(&format!(
            "RECEIVE_COMPLETE {}",
            serde_json::json!({
                "path": session.final_path.to_string_lossy(),
                "name": session.display_name,
                "bytes": session.total_size,
                "sha256": digest,
                "elapsed_ms": elapsed_ms,
                "mbps": speed,
            })
        ));        if let Some(app) = APP_HANDLE.get() {
            let _ = app.emit("lan-transfer-receive-done", &session.display_name);
        }
    }
    Ok(Json(ChunkResponse {
        received: session.received,
        completed: session.completed,
    }))
}

async fn handle_ping(
    State(core): State<Arc<ServerCore>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<PingQuery>,
) -> Result<Json<serde_json::Value>, Response> {
    if !is_lan_ip(addr.ip()) {
        return Err(api_error(StatusCode::FORBIDDEN, "lan_only", "only LAN clients are allowed"));
    }
    check_code(&core, &addr.ip().to_string(), &q.code)?;
    Ok(Json(serde_json::json!({
        "ok": true,
        "protocol": PROTOCOL_V1,
        "port": core.port,
        "server_time_ms": now_ms(),
    })))
}

async fn handle_speed_test(
    State(core): State<Arc<ServerCore>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<SpeedTestQuery>,
) -> Result<Response, Response> {
    if !is_lan_ip(addr.ip()) {
        return Err(api_error(StatusCode::FORBIDDEN, "lan_only", "only LAN clients are allowed"));
    }
    check_code(&core, &addr.ip().to_string(), &q.code)?;
    let size = q.size.unwrap_or(4 * 1024 * 1024).clamp(1024, 64 * 1024 * 1024);
    let buf: Vec<u8> = (0..size).map(|i| (i % 251) as u8).collect();
    Ok((
        [(header::CONTENT_TYPE, "application/octet-stream")],
        buf,
    )
        .into_response())
}

fn build_router(core: Arc<ServerCore>) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers(Any);
    Router::new()
        .route("/api/lan-transfer/prepare", get(handle_prepare))
        .route("/api/lan-transfer/chunk/:offset", post(handle_chunk))
        .route("/api/lan-transfer/ping", get(handle_ping))
        .route("/api/lan-transfer/speed-test", get(handle_speed_test))
        .layer(cors)
        .with_state(core)
}

fn announce_json(core: &ServerCore) -> Vec<u8> {
    let code = core.code.lock().unwrap().clone();
    let ip = detect_lan_ip().unwrap_or_else(|| "127.0.0.1".to_string());
    let name = hostname_string();
    serde_json::to_vec(&serde_json::json!({
        "magic": "LBXFER01",
        "type": "announce",
        "protocol": PROTOCOL_V1,
        "code": code,
        "name": name,
        "ip": ip,
        "port": core.port,
        "instance_id": core.instance_id,
    }))
    .unwrap_or_default()
}

fn hostname_string() -> String {
    std::env::var("COMPUTERNAME")
        .ok()
        .filter(|s| !s.is_empty())
        .or_else(|| std::env::var("HOSTNAME").ok().filter(|s| !s.is_empty()))
        .unwrap_or_else(|| "LunathBox-PC".to_string())
}

fn record_peer_from_announce(core: &ServerCore, bytes: &[u8], src: SocketAddr) -> Option<DiscoveredPeer> {
    let v: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    if v.get("magic").and_then(|x| x.as_str()) != Some("LBXFER01")
        || v.get("type").and_then(|x| x.as_str()) != Some("announce")
    {
        return None;
    }
    let code = v.get("code").and_then(|x| x.as_str())?.to_string();
    let local_code = core.code.lock().unwrap().clone();
    if !constant_time_eq(&local_code, &code) {
        return None;
    }
    let inst = v.get("instance_id").and_then(|x| x.as_str()).unwrap_or("");
    if !inst.is_empty() && inst == core.instance_id {
        return None;
    }
    let port = v.get("port").and_then(|x| x.as_u64()).unwrap_or(TRANSFER_PORT_START as u64) as u16;
    let ip = if src.ip().is_loopback() {
        v.get("ip").and_then(|x| x.as_str()).unwrap_or("127.0.0.1").to_string()
    } else {
        src.ip().to_string()
    };
    let name = v
        .get("name")
        .and_then(|x| x.as_str())
        .unwrap_or("LunathBox 设备")
        .to_string();
    let peer = DiscoveredPeer {
        addr: format!("{}:{}", ip, port),
        ip: ip.clone(),
        port,
        name,
        code,
        last_seen_ms: now_ms(),
    };
    peer_cache().lock().unwrap().insert(
        peer.addr.clone(),
        CachedPeer {
            peer: peer.clone(),
            seen_at: Instant::now(),
        },
    );
    Some(peer)
}

async fn handle_udp_packet(core: &Arc<ServerCore>, socket: &tokio::net::UdpSocket, buf: &[u8], src: SocketAddr) {
    // 兼容旧版 8 字节纯 magic 主动探测：回复旧二进制 announce 格式
    if buf == DISCOVERY_MAGIC {
        if let Some(legacy) = legacy_binary_announce(core) {
            let _ = socket.send_to(&legacy, src).await;
        }
        return;
    }
    if let Ok(v) = serde_json::from_slice::<serde_json::Value>(buf) {
        if v.get("magic").and_then(|x| x.as_str()) == Some("LBXFER01")
            && v.get("type").and_then(|x| x.as_str()) == Some("probe")
        {
            let probe_code = v.get("code").and_then(|x| x.as_str()).unwrap_or("");
            let expected = core.code.lock().unwrap().clone();
            if constant_time_eq(&expected, probe_code) {
                let reply = announce_json(core);
                let _ = socket.send_to(&reply, src).await;
            }
        } else {
            let _ = record_peer_from_announce(core, buf, src);
        }
    }
}

fn legacy_binary_announce(core: &ServerCore) -> Option<Vec<u8>> {
    let code = core.code.lock().unwrap().clone();
    let ip = detect_lan_ip()?;
    let mut payload = Vec::new();
    payload.extend_from_slice(DISCOVERY_MAGIC);
    payload.push(PROTOCOL_V1.len() as u8);
    payload.extend_from_slice(PROTOCOL_V1.as_bytes());
    payload.push(code.len() as u8);
    payload.extend_from_slice(code.as_bytes());
    payload.push(ip.len() as u8);
    payload.extend_from_slice(ip.as_bytes());
    Some(payload)
}

async fn discovery_loop(core: Arc<ServerCore>) {
    let std_sock = UdpSocket::bind(("0.0.0.0", DISCOVERY_PORT))
        .or_else(|_| UdpSocket::bind(("0.0.0.0", 0)));
    let Ok(std_sock) = std_sock else { return };
    let _ = std_sock.set_broadcast(true);
    let _ = std_sock.set_nonblocking(true);
    let Ok(socket) = tokio::net::UdpSocket::from_std(std_sock) else { return };
    let mut buf = [0u8; 2048];
    let mut ticker = tokio::time::interval(Duration::from_secs(10));
    loop {
        tokio::select! {
            _ = ticker.tick() => {
                let payload = announce_json(&core);
                let _ = socket.send_to(&payload, ("255.255.255.255", DISCOVERY_PORT)).await;
            }
            res = socket.recv_from(&mut buf) => {
                if let Ok((len, src)) = res {
                    handle_udp_packet(&core, &socket, &buf[..len], src).await;
                }
            }
        }
    }
}

pub async fn start_receive(app: AppHandle, request: StartReceiveRequest) -> Result<TransferStatus, String> {
    start_receive_with_options(Some(app), request, None).await
}

/// 无 AppHandle 的服务端入口：与桌面 Tauri 命令完全共用同一 Router、监听与校验逻辑。
pub async fn start_receive_headless(
    receive_dir: &str,
    code: Option<String>,
    start_port: u16,
) -> Result<TransferStatus, String> {
    start_receive_with_options(
        None,
        StartReceiveRequest { receive_dir: receive_dir.to_string(), code },
        Some(start_port),
    )
    .await
}

async fn start_receive_with_options(
    app: Option<AppHandle>,
    request: StartReceiveRequest,
    preferred_port: Option<u16>,
) -> Result<TransferStatus, String> {
    let root = fs::canonicalize(&request.receive_dir)
        .map_err(|e| format!("接收目录不存在或无法访问：{}", e))?;
    if !root.is_dir() {
        return Err("接收目标必须是文件夹".to_string());
    }
    let code = request
        .code
        .filter(|c| !c.trim().is_empty())
        .unwrap_or_else(generate_code)
        .trim()
        .to_uppercase();
    if code.len() < 8 || code.len() > 16 || !code.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err("传输码必须为 8–16 位字母或数字".to_string());
    }
    if let Some(a) = app {
        let _ = APP_HANDLE.set(a);
    }
    if let Some(existing) = server_slot().lock().unwrap().as_ref().cloned() {
        *existing.code.lock().unwrap() = code;
        *existing.receive_dir.lock().unwrap() = root;
        return Ok(status());
    }

    let (port_start, port_end) = match preferred_port {
        Some(p) if p > 0 => (p, p.saturating_add(8)),
        _ => (TRANSFER_PORT_START, TRANSFER_PORT_END),
    };
    let mut bound = None;
    for p in port_start..=port_end {
        match tokio::net::TcpListener::bind(("0.0.0.0", p)).await {
            Ok(l) => {
                bound = Some((p, l));
                break;
            }
            Err(_) => continue,
        }
    }
    let Some((port, listener)) = bound else {
        return Err(format!("无法监听局域网传输端口 {}–{}，端口均被占用", port_start, port_end));
    };
    let core = Arc::new(ServerCore {
        code: Mutex::new(code),
        receive_dir: Mutex::new(root),
        port,
        instance_id: instance_id().to_string(),
        transferred_bytes: AtomicU64::new(0),
        sessions: Mutex::new(HashMap::new()),
        fail_records: Mutex::new(HashMap::new()),
    });
    let router = build_router(core.clone());
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, router.into_make_service_with_connect_info::<SocketAddr>()).await;
    });
    *task_slot().lock().unwrap() = Some(server);
    let disc = tokio::spawn(discovery_loop(core.clone()));
    *discovery_slot().lock().unwrap() = Some(disc);
    *server_slot().lock().unwrap() = Some(core);
    Ok(status())
}

pub fn stop_receive() -> TransferStatus {
    *server_slot().lock().unwrap() = None;
    if let Some(task) = task_slot().lock().unwrap().take() {
        task.abort();
    }
    if let Some(task) = discovery_slot().lock().unwrap().take() {
        task.abort();
    }
    status()
}

pub fn status() -> TransferStatus {
    let guard = server_slot().lock().unwrap();
    if let Some(core) = guard.as_ref() {
        return TransferStatus {
            enabled: true,
            protocol: PROTOCOL_V1,
            code: Some(core.code.lock().unwrap().clone()),
            receive_dir: Some(core.receive_dir.lock().unwrap().to_string_lossy().to_string()),
            port: core.port,
            transferred_bytes: core.transferred_bytes.load(Ordering::Relaxed),
            instance_id: core.instance_id.clone(),
            local_ip: detect_lan_ip(),
        };
    }
    TransferStatus {
        enabled: false,
        protocol: PROTOCOL_V1,
        code: None,
        receive_dir: None,
        port: 0,
        transferred_bytes: 0,
        instance_id: instance_id().to_string(),
        local_ip: detect_lan_ip(),
    }
}

/// 校验本机文件并生成发送清单；返回 (文件名, 大小, 小写 sha256 hex)。
pub fn inspect_send_file(path: &str) -> Result<(String, u64, String), String> {
    let file = File::open(path).map_err(|e| format!("无法读取发送文件：{}", e))?;
    let meta = file.metadata().map_err(|e| format!("无法读取文件信息：{}", e))?;
    if !meta.is_file() {
        return Err("只能发送单个文件".to_string());
    }
    let name = Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .ok_or_else(|| "无效文件名".to_string())?;
    let mut hasher = Sha256::new();
    let mut reader = file;
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("读取失败：{}", e))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok((name, meta.len(), format!("{:x}", hasher.finalize())))
}

fn normalize_peer_base(peer: &str) -> String {
    let trimmed = peer.trim().trim_end_matches('/');
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else if trimmed.contains(':') {
        format!("http://{}", trimmed)
    } else {
        format!("http://{}:{}", trimmed, TRANSFER_PORT_START)
    }
}

async fn post_chunk_once(
    client: &reqwest::Client,
    base: &str,
    session: &str,
    code: &str,
    offset: u64,
    cipher: Vec<u8>,
) -> Result<ChunkResponse, String> {
    let url = format!(
        "{}/api/lan-transfer/chunk/{}?session={}&code={}",
        base, offset, session, code
    );
    let resp = client
        .post(&url)
        .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
        .body(cipher)
        .send()
        .await
        .map_err(|e| format!("分块网络错误(offset={}): {}", offset, e))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| format!("读取分块响应失败: {}", e))?;
    if !status.is_success() {
        return Err(format!("分块发送失败(offset={}, HTTP {}): {}", offset, status.as_u16(), text));
    }
    serde_json::from_str::<ChunkResponse>(&text).map_err(|e| format!("分块响应解析失败: {} ({})", e, text))
}

async fn prepare_remote(
    client: &reqwest::Client,
    base: &str,
    name: &str,
    size: u64,
    sha256: &str,
    code: &str,
    on_conflict: &str,
) -> Result<PrepareResponse, String> {
    let url = format!(
        "{}/api/lan-transfer/prepare?name={}&size={}&sha256={}&code={}&on_conflict={}",
        base,
        urlencoding::encode(name),
        size,
        sha256,
        urlencoding::encode(code),
        on_conflict
    );
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("无法连接目标设备 {}: {}", base, e))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| format!("读取 prepare 响应失败: {}", e))?;
    if !status.is_success() {
        return Err(format!("传输准备失败（HTTP {}）：{}", status.as_u16(), text));
    }
    serde_json::from_str::<PrepareResponse>(&text).map_err(|e| format!("prepare 响应解析失败: {}", e))
}

pub async fn send_lan_file_native(
    app: Option<AppHandle>,
    path: &str,
    peer: &str,
    code: &str,
    on_conflict: Option<&str>,
) -> Result<LanSendResult, String> {
    let (name, size, sha256) = inspect_send_file(path)?;
    let code_upper = code.trim().to_uppercase();
    let base = normalize_peer_base(peer);
    let conflict = on_conflict.unwrap_or("rename");
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(6))
        .tcp_nodelay(true)
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {}", e))?;
    let started_all = Instant::now();
    let key = stream_key(&code_upper, &name, size, &sha256);

    let prepared = prepare_remote(&client, &base, &name, size, &sha256, &code_upper, conflict).await;
    let prepared = match prepared {
        Ok(p) => p,
        Err(e) => {
            append_history(&LanTransferHistoryEntry {
                id: random_session_id(),
                timestamp_ms: now_ms(),
                direction: "send".to_string(),
                peer: peer.to_string(),
                name: name.clone(),
                size,
                duration_ms: started_all.elapsed().as_millis() as u64,
                speed_mbps: 0.0,
                result: "failed".to_string(),
                error: Some(e.clone()),
            });
            return Err(e);
        }
    };
    if prepared.skipped {
        append_history(&LanTransferHistoryEntry {
            id: prepared.session.clone(),
            timestamp_ms: now_ms(),
            direction: "send".to_string(),
            peer: peer.to_string(),
            name: name.clone(),
            size,
            duration_ms: started_all.elapsed().as_millis() as u64,
            speed_mbps: 0.0,
            result: "skipped".to_string(),
            error: None,
        });
        return Ok(LanSendResult {
            name,
            size,
            sha256,
            bytes_transferred: 0,
            resumed_from: 0,
            duration_ms: started_all.elapsed().as_millis() as u64,
            speed_mbps: 0.0,
            skipped: true,
            target_name: prepared.target_name,
        });
    }

    let resumed_from = prepared.next_offset.min(size);
    let mut offset = resumed_from;
    if prepared.completed || offset == size {
        let result = LanSendResult {
            name,
            size,
            sha256,
            bytes_transferred: 0,
            resumed_from,
            duration_ms: started_all.elapsed().as_millis() as u64,
            speed_mbps: 0.0,
            skipped: false,
            target_name: prepared.target_name,
        };
        append_history(&LanTransferHistoryEntry {
            id: prepared.session.clone(),
            timestamp_ms: now_ms(),
            direction: "send".to_string(),
            peer: peer.to_string(),
            name: result.name.clone(),
            size: result.size,
            duration_ms: result.duration_ms,
            speed_mbps: 0.0,
            result: "success".to_string(),
            error: None,
        });
        return Ok(result);
    }

    let chunk_size = if prepared.chunk_size == 0 {
        CHUNK_SIZE
    } else {
        prepared.chunk_size.min(CHUNK_SIZE)
    };
    let mut session_id = prepared.session;
    let loop_start = Instant::now();
    let mut file = tokio::fs::File::open(path)
        .await
        .map_err(|e| format!("打开发送文件失败: {}", e))?;
    let mut reconnects = 0u32;
    loop {
        if offset >= size {
            break;
        }
        tokio::io::AsyncSeekExt::seek(&mut file, std::io::SeekFrom::Start(offset))
            .await
            .map_err(|e| format!("定位文件失败: {}", e))?;
        let to_read = (size - offset).min(chunk_size as u64) as usize;
        let mut buf = vec![0u8; to_read];
        tokio::io::AsyncReadExt::read_exact(&mut file, &mut buf)
            .await
            .map_err(|e| format!("读取文件分块失败(offset={}): {}", offset, e))?;
        xor_in_place(&mut buf, &key, offset);
        match post_chunk_once(&client, &base, &session_id, &code_upper, offset, buf).await {
            Ok(res) => {
                if res.received < offset {
                    return Err(format!("服务端返回异常 received={} < offset={}", res.received, offset));
                }
                offset = res.received;
                let elapsed_s = (loop_start.elapsed().as_secs_f64()).max(0.001);
                let done_bytes = offset.saturating_sub(resumed_from);
                let speed = (done_bytes as f64 / elapsed_s) / 1_000_000.0;
                if let Some(a) = &app {
                    let _ = a.emit(
                        "lan-transfer-progress",
                        serde_json::json!({
                            "peer": base,
                            "name": name,
                            "sent": offset,
                            "total": size,
                            "speed_mbps": speed,
                            "done": res.completed || offset >= size,
                        }),
                    );
                }
                if res.completed {
                    break;
                }
            }
            Err(e) => {
                reconnects += 1;
                if reconnects > 3 {
                    let msg = format!("{}（自动重连续传已重试 3 次仍失败）", e);
                    append_history(&LanTransferHistoryEntry {
                        id: session_id.clone(),
                        timestamp_ms: now_ms(),
                        direction: "send".to_string(),
                        peer: peer.to_string(),
                        name: name.clone(),
                        size,
                        duration_ms: loop_start.elapsed().as_millis() as u64,
                        speed_mbps: 0.0,
                        result: "failed".to_string(),
                        error: Some(msg.clone()),
                    });
                    return Err(msg);
                }
                // 断线重连后重新 prepare 获取服务端 .part 真实偏移，从断点继续而不重传全部
                tokio::time::sleep(Duration::from_millis(300)).await;
                let p = prepare_remote(&client, &base, &name, size, &sha256, &code_upper, "rename")
                    .await
                    .map_err(|re| format!("重连续传失败: {} (原错误: {})", re, e))?;
                if p.skipped || p.completed {
                    offset = p.next_offset.min(size);
                    if p.completed {
                        break;
                    }
                    if p.skipped {
                        return Err("重连续传时目标文件已存在且策略为跳过".to_string());
                    }
                } else {
                    offset = p.next_offset.min(size);
                    session_id = p.session;
                }
            }
        }
    }
    if offset != size {
        return Err(format!("文件传输未完成：已发送 {} / {}", offset, size));
    }
    let dur_ms = loop_start.elapsed().as_millis() as u64;
    let transferred = size.saturating_sub(resumed_from);
    let speed = if dur_ms > 0 {
        (transferred as f64 / (dur_ms as f64 / 1000.0)) / 1_000_000.0
    } else {
        0.0
    };
    let result = LanSendResult {
        name: name.clone(),
        size,
        sha256,
        bytes_transferred: transferred,
        resumed_from,
        duration_ms: dur_ms,
        speed_mbps: speed,
        skipped: false,
        target_name: prepared.target_name,
    };
    append_history(&LanTransferHistoryEntry {
        id: session_id,
        timestamp_ms: now_ms(),
        direction: "send".to_string(),
        peer: peer.to_string(),
        name: name.clone(),
        size,
        duration_ms: dur_ms,
        speed_mbps: speed,
        result: "success".to_string(),
        error: None,
    });
    Ok(result)
}

fn parse_announce_for_discovery(
    bytes: &[u8],
    src: std::net::SocketAddr,
    own_inst: &str,
    own_port: u16,
    target_code: Option<&str>,
) -> Option<DiscoveredPeer> {
    let v: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    if v.get("magic").and_then(|x| x.as_str()) != Some("LBXFER01")
        || v.get("type").and_then(|x| x.as_str()) != Some("announce")
    {
        return None;
    }
    let inst = v.get("instance_id").and_then(|x| x.as_str()).unwrap_or("");
    if !inst.is_empty() && inst == own_inst {
        return None;
    }
    let code = v.get("code").and_then(|x| x.as_str())?.to_string();
    if !target_code.map(|tc| constant_time_eq(tc, &code)).unwrap_or(true) {
        return None;
    }
    let port = v
        .get("port")
        .and_then(|x| x.as_u64())
        .unwrap_or(TRANSFER_PORT_START as u64) as u16;
    if src.ip().is_loopback() && port == own_port && own_port != 0 {
        return None;
    }
    let ip = if src.ip().is_loopback() {
        v.get("ip").and_then(|x| x.as_str()).unwrap_or("127.0.0.1").to_string()
    } else {
        src.ip().to_string()
    };
    let name = v
        .get("name")
        .and_then(|x| x.as_str())
        .unwrap_or("LunathBox 设备")
        .to_string();
    Some(DiscoveredPeer {
        addr: format!("{}:{}", ip, port),
        ip,
        port,
        name,
        code,
        last_seen_ms: now_ms(),
    })
}

pub async fn discover_lan_devices(code_filter: Option<String>, timeout_ms: u64) -> Vec<DiscoveredPeer> {
    let local_core = server_slot().lock().unwrap().clone();
    let target_code = code_filter
        .filter(|c| !c.trim().is_empty())
        .map(|c| c.trim().to_uppercase())
        .or_else(|| local_core.as_ref().map(|c| c.code.lock().unwrap().clone()));

    if let Some(core) = &local_core {
        // 触发一次本机缓存探测请求也由临时 socket 完成；此处仅确保后台循环活跃
        let _ = core;
    }

    if let Ok(socket) = tokio::net::UdpSocket::bind(("0.0.0.0", 0)).await {
        let _ = socket.set_broadcast(true);
        let probe_code = target_code.clone().unwrap_or_default();
        if !probe_code.is_empty() {
            let probe = serde_json::to_vec(&serde_json::json!({
                "magic": "LBXFER01",
                "type": "probe",
                "protocol": PROTOCOL_V1,
                "code": probe_code,
                "name": hostname_string(),
            }))
            .unwrap_or_default();
            let _ = socket.send_to(&probe, ("255.255.255.255", DISCOVERY_PORT)).await;
            let own_inst = local_core.as_ref().map(|c| c.instance_id.as_str()).unwrap_or(instance_id()).to_string();
            let own_port = local_core.as_ref().map(|c| c.port).unwrap_or(0);
            let deadline = Instant::now() + Duration::from_millis(timeout_ms.clamp(200, 5000));
            let mut buf = [0u8; 2048];
            loop {
                let now = Instant::now();
                if now >= deadline {
                    break;
                }
                let remaining = deadline - now;
                match tokio::time::timeout(remaining, socket.recv_from(&mut buf)).await {
                    Ok(Ok((len, src))) => {
                        // 按「目标码 target_code」过滤对端 announce 中的码，而非本机接收监听码：
                        // 否则本机开着码 A 的接收监听时永远搜不到码 B 的目标设备。
                        if let Some(peer) = parse_announce_for_discovery(
                            &buf[..len],
                            src,
                            &own_inst,
                            own_port,
                            target_code.as_deref(),
                        ) {
                            peer_cache().lock().unwrap().insert(
                                peer.addr.clone(),
                                CachedPeer { peer: peer.clone(), seen_at: Instant::now() },
                            );
                        }
                    }
                    _ => break,
                }
            }
        }
    }

    let mut out: Vec<DiscoveredPeer> = Vec::new();
    let mut cache = peer_cache().lock().unwrap();
    cache.retain(|_, c| c.seen_at.elapsed() < Duration::from_secs(30));
    for c in cache.values() {
        let matches = match &target_code {
            Some(tc) => constant_time_eq(tc, &c.peer.code),
            None => true,
        };
        if matches {
            out.push(c.peer.clone());
        }
    }
    out.sort_by(|a, b| a.addr.cmp(&b.addr));
    out.dedup_by(|a, b| a.addr == b.addr);
    out
}

#[tauri::command]
pub fn cmd_transfer_status() -> TransferStatus {
    status()
}

#[tauri::command]
pub async fn cmd_start_receive(
    app: AppHandle,
    receive_dir: String,
    code: Option<String>,
) -> Result<TransferStatus, String> {
    start_receive(app, StartReceiveRequest { receive_dir, code }).await
}

#[tauri::command]
pub fn cmd_stop_receive() -> TransferStatus {
    stop_receive()
}

#[tauri::command]
pub fn cmd_inspect_send_file(path: String) -> Result<(String, u64, String), String> {
    inspect_send_file(&path)
}

#[tauri::command]
pub async fn cmd_discover_peers(code: String) -> Vec<String> {
    discover_lan_devices(Some(code), 1200)
        .await
        .into_iter()
        .map(|p| p.addr)
        .collect()
}

#[tauri::command]
pub async fn cmd_discover_lan_devices(code: Option<String>) -> Vec<DiscoveredPeer> {
    discover_lan_devices(code, 1200).await
}

#[tauri::command]
pub async fn cmd_send_lan_file(
    app: AppHandle,
    path: String,
    peer: String,
    code: String,
    on_conflict: Option<String>,
) -> Result<LanSendResult, String> {
    send_lan_file_native(Some(app), &path, &peer, &code, on_conflict.as_deref()).await
}

#[tauri::command]
pub async fn cmd_lan_diagnose(peer: String, code: String, test_size: Option<usize>) -> LanDiagnoseResult {
    let base = normalize_peer_base(&peer);
    let client = match reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(20))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return LanDiagnoseResult {
                ok: false,
                rtt_ms: None,
                download_mbps: None,
                message: format!("客户端初始化失败：{}", e),
            }
        }
    };
    let ping_url = format!(
        "{}/api/lan-transfer/ping?code={}",
        base,
        urlencoding::encode(code.trim())
    );
    let t0 = Instant::now();
    let ping_res = client.get(&ping_url).send().await;
    let rtt_ms = match ping_res {
        Ok(resp) => {
            let status = resp.status();
            let rtt = t0.elapsed().as_secs_f64() * 1000.0;
            if !status.is_success() {
                let txt = resp.text().await.unwrap_or_default();
                return LanDiagnoseResult {
                    ok: false,
                    rtt_ms: Some(rtt),
                    download_mbps: None,
                    message: format!("目标可达但校验未通过（HTTP {}）：{}（请检查专属码是否一致）", status.as_u16(), txt),
                };
            }
            rtt
        }
        Err(e) => {
            return LanDiagnoseResult {
                ok: false,
                rtt_ms: None,
                download_mbps: None,
                message: format!("无法连接 {}：{}（请确认对方已开启接收且处于同一局域网/防火墙已放行）", base, e),
            }
        }
    };
    let size = test_size.unwrap_or(8 * 1024 * 1024).clamp(65536, 32 * 1024 * 1024);
    let speed_url = format!(
        "{}/api/lan-transfer/speed-test?code={}&size={}",
        base,
        urlencoding::encode(code.trim()),
        size
    );
    let t1 = Instant::now();
    match client.get(&speed_url).send().await {
        Ok(resp) => {
            let status = resp.status();
            match resp.bytes().await {
                Ok(b) if status.is_success() => {
                    let secs = t1.elapsed().as_secs_f64().max(0.001);
                    let mbps = (b.len() as f64 / secs) / 1_000_000.0;
                    LanDiagnoseResult {
                        ok: true,
                        rtt_ms: Some(rtt_ms),
                        download_mbps: Some(mbps),
                        message: format!("连接正常：RTT {:.1} ms，下行测速 {:.2} MB/s（样本 {:.1} MB）", rtt_ms, mbps, b.len() as f64 / 1_000_000.0),
                    }
                }
                Ok(_) => LanDiagnoseResult {
                    ok: false,
                    rtt_ms: Some(rtt_ms),
                    download_mbps: None,
                    message: format!("测速请求失败（HTTP {}）", status.as_u16()),
                },
                Err(e) => LanDiagnoseResult {
                    ok: false,
                    rtt_ms: Some(rtt_ms),
                    download_mbps: None,
                    message: format!("读取测速数据失败：{}", e),
                },
            }
        }
        Err(e) => LanDiagnoseResult {
            ok: false,
            rtt_ms: Some(rtt_ms),
            download_mbps: None,
            message: format!("测速连接失败：{}", e),
        },
    }
}

#[tauri::command]
pub fn cmd_get_lan_transfer_history(limit: Option<usize>) -> Vec<LanTransferHistoryEntry> {
    read_history(limit.unwrap_or(200))
}

#[tauri::command]
pub fn cmd_clear_lan_transfer_history() -> bool {
    let path = history_path();
    match OpenOptions::new().write(true).create(true).truncate(true).open(&path) {
        Ok(_) => true,
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU64;

    static NEXT_ID: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(tag: &str) -> PathBuf {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "lb-lan-test-{}-{}-{}",
            tag,
            std::process::id(),
            id
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn test_core(dir: &Path, code: &str) -> Arc<ServerCore> {
        Arc::new(ServerCore {
            code: Mutex::new(code.to_string()),
            receive_dir: Mutex::new(fs::canonicalize(dir).unwrap()),
            port: 52712,
            instance_id: format!("test-{}", NEXT_ID.fetch_add(1, Ordering::Relaxed)),
            transferred_bytes: AtomicU64::new(0),
            sessions: Mutex::new(HashMap::new()),
            fail_records: Mutex::new(HashMap::new()),
        })
    }

    async fn spawn_test_server(core: Arc<ServerCore>) -> (String, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let router = build_router(core);
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, router.into_make_service_with_connect_info::<SocketAddr>()).await;
        });
        (format!("http://127.0.0.1:{}", addr.port()), handle)
    }

    #[test]
    fn sanitize_rejects_traversal_and_illegal_characters() {
        assert_eq!(sanitize_file_name("报告.txt"), Some("报告.txt".to_string()));
        assert_eq!(sanitize_file_name("测试 文档(1).txt"), Some("测试 文档(1).txt".to_string()));
        assert_eq!(sanitize_file_name("../secret.txt"), Some("secret.txt".to_string()));
        assert_eq!(sanitize_file_name("a/b.txt"), Some("b.txt".to_string()));
        assert_eq!(sanitize_file_name(".."), None);
        assert_eq!(sanitize_file_name("a:b*.txt"), None);
        assert_eq!(sanitize_file_name("CON.txt"), None);
        assert_eq!(sanitize_file_name("NUL"), None);
        assert_eq!(sanitize_file_name("foo."), None);
    }

    #[test]
    fn conflict_policy_rename_skip_error_never_overwrites() {
        let root = temp_dir("conflict");
        fs::write(root.join("报告.txt"), b"original").unwrap();
        let picked = pick_target_path(&root, "报告.txt", "rename").unwrap().unwrap();
        assert_eq!(picked.file_name().unwrap().to_str().unwrap(), "报告 (1).txt");
        assert!(pick_target_path(&root, "报告.txt", "skip").unwrap().is_none());
        assert!(pick_target_path(&root, "报告.txt", "error").is_err());
        assert_eq!(fs::read(root.join("报告.txt")).unwrap(), b"original");
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn stream_key_and_xor_match_golden_vectors() {
        let raw = include_str!("lan_golden_vectors.json");
        let doc: serde_json::Value = serde_json::from_str(raw).unwrap();
        assert_eq!(doc["protocol"], PROTOCOL_V1);
        let vectors = doc["vectors"].as_array().unwrap();
        assert!(vectors.len() >= 5);
        for v in vectors {
            let code = v["code"].as_str().unwrap();
            let name = v["file_name"].as_str().unwrap();
            let size = v["size"].as_u64().unwrap();
            let sha256 = v["sha256"].as_str().unwrap();
            let offset = v["offset"].as_u64().unwrap();
            let key = stream_key(code, name, size, sha256);
            assert_eq!(hex::encode(&key), v["key_hex"].as_str().unwrap(), "key mismatch {}", v["label"]);
            let mut plain = hex::decode(v["plain_hex"].as_str().unwrap()).unwrap();
            let expected_cipher = hex::decode(v["cipher_hex"].as_str().unwrap()).unwrap();
            xor_in_place(&mut plain, &key, offset);
            assert_eq!(plain, expected_cipher, "cipher mismatch {}", v["label"]);
            // 可逆性
            let mut restored = expected_cipher.clone();
            xor_in_place(&mut restored, &key, offset);
            assert_eq!(hex::encode(&restored), v["plain_hex"].as_str().unwrap());
        }
        // 外部共享 golden vectors 若存在，必须与内置 fixture 完全一致
        let external = Path::new(r"D:\AI_Workspace\lan-golden-vectors.json");
        if external.exists() {
            assert_eq!(
                fs::read_to_string(external).unwrap().trim(),
                raw.trim(),
                "external golden vectors diverged from embedded fixture"
            );
        }
    }

    #[test]
    fn code_matching_and_lan_filter() {
        assert!(constant_time_eq("ABCDEFGHJK", "ABCDEFGHJK"));
        assert!(!constant_time_eq("ABCDEFGHJK", "ABCDEFGHJL"));
        assert!(is_lan_ip("192.168.1.10".parse().unwrap()));
        assert!(is_lan_ip("10.0.1.3".parse().unwrap()));
        assert!(is_lan_ip("127.0.0.1".parse().unwrap()));
        assert!(!is_lan_ip("8.8.8.8".parse().unwrap()));
    }

    #[tokio::test]
    async fn http_real_axum_chinese_resume_conflict_empty_and_cors() {
        let root = temp_dir("http");
        let hist = root.join("history.jsonl");
        *HISTORY_PATH_OVERRIDE.get_or_init(|| Mutex::new(None)).lock().unwrap() = Some(hist.clone());
        let code = "TESTCODE99";
        let core = test_core(&root, code);
        let (base, server) = spawn_test_server(core).await;
        let client = reqwest::Client::new();

        // 1) OPTIONS CORS preflight
        let preflight = client
            .request(reqwest::Method::OPTIONS, format!("{}/api/lan-transfer/prepare", base))
            .header(reqwest::header::ORIGIN, "http://tauri.localhost")
            .header(reqwest::header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
            .header(reqwest::header::ACCESS_CONTROL_REQUEST_HEADERS, "content-type")
            .send()
            .await
            .unwrap();
        assert!(preflight.status().is_success());
        assert_eq!(
            preflight.headers().get("access-control-allow-origin").and_then(|v| v.to_str().ok()),
            Some("*")
        );
        let allow_methods = preflight
            .headers()
            .get("access-control-allow-methods")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        assert!(allow_methods.contains("GET") && allow_methods.contains("POST") && allow_methods.contains("OPTIONS"), "methods={}", allow_methods);

        // 2) 中文文件名（encodeURIComponent 等价的 UTF-8 百分号编码）
        let file_name = "测试 文档(1).txt";
        let content: Vec<u8> = (0..700_000u32).map(|i| (i % 251) as u8).collect();
        let sha256 = hex::encode(Sha256::digest(&content));
        let enc_name = urlencoding::encode(file_name);
        assert!(enc_name.contains("%E6%B5%8B"), "percent encoded={}", enc_name);
        let prep_url = format!(
            "{}/api/lan-transfer/prepare?name={}&size={}&sha256={}&code={}",
            base, enc_name, content.len(), sha256, code
        );
        let r1 = client.get(&prep_url).send().await.unwrap();
        assert_eq!(r1.headers().get("access-control-allow-origin").and_then(|v| v.to_str().ok()), Some("*"));
        assert!(r1.status().is_success());
        let p1: PrepareResponse = r1.json().await.unwrap();
        assert_eq!(p1.target_name, file_name);
        assert_eq!(p1.next_offset, 0);
        assert!(!p1.skipped && !p1.completed);

        let key = stream_key(code, file_name, content.len() as u64, &sha256);
        // 先发送单个 256 KiB 旧版尺寸分块（验证旧尺寸兼容与断点落盘），再断开
        let first_len = 262_144usize;
        let mut part1 = content[..first_len].to_vec();
        xor_in_place(&mut part1, &key, 0);
        let c1 = client
            .post(format!("{}/api/lan-transfer/chunk/0?session={}&code={}", base, p1.session, code))
            .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
            .body(part1)
            .send()
            .await
            .unwrap();
        assert!(c1.status().is_success());
        let cr1: ChunkResponse = c1.json().await.unwrap();
        assert_eq!(cr1.received, first_len as u64);
        assert!(!cr1.completed);
        // 模拟断连：客户端中断剩余分块，接收端保留 .part

        // 3) 重新 prepare 断点续传
        let r2 = client.get(&prep_url).send().await.unwrap();
        assert!(r2.status().is_success());
        let p2: PrepareResponse = r2.json().await.unwrap();
        assert_eq!(p2.next_offset, first_len as u64, "should resume from existing .part length");
        let mut rest = content[first_len..].to_vec();
        xor_in_place(&mut rest, &key, first_len as u64);
        let c2 = client
            .post(format!("{}/api/lan-transfer/chunk/{}?session={}&code={}", base, p2.next_offset, p2.session, code))
            .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
            .body(rest)
            .send()
            .await
            .unwrap();
        assert!(c2.status().is_success());
        let cr2: ChunkResponse = c2.json().await.unwrap();
        assert!(cr2.completed && cr2.received == content.len() as u64);

        let saved = fs::read(root.join(file_name)).unwrap();
        assert_eq!(saved.len(), content.len());
        assert_eq!(hex::encode(Sha256::digest(&saved)), sha256);
        assert!(!root.join(format!("{}.part", file_name)).exists(), ".part should be renamed away");
        // 中文文件名在磁盘上的原始 UTF-16/UTF-8 名称完全一致
        assert!(root.join("测试 文档(1).txt").exists());

        // 4) 冲突策略：默认 rename、显式 skip、显式 error
        let r_rename = client.get(&prep_url).send().await.unwrap();
        assert!(r_rename.status().is_success());
        let pr: PrepareResponse = r_rename.json().await.unwrap();
        assert_eq!(pr.target_name, "测试 文档(1) (1).txt");
        // 清理这个未完成的重命名会话与 .part
        fs::remove_file(root.join("测试 文档(1) (1).txt.part")).ok();

        let r_skip = client
            .get(format!("{}&on_conflict=skip", prep_url))
            .send()
            .await
            .unwrap();
        let ps: PrepareResponse = r_skip.json().await.unwrap();
        assert!(ps.skipped);
        let r_err = client
            .get(format!("{}&on_conflict=error", prep_url))
            .send()
            .await
            .unwrap();
        assert_eq!(r_err.status().as_u16(), 409);

        // 5) 空文件边界
        let empty_name = "空文件.txt";
        let empty_sha = hex::encode(Sha256::digest(b""));
        let empty_prep = client
            .get(format!(
                "{}/api/lan-transfer/prepare?name={}&size=0&sha256={}&code={}",
                base,
                urlencoding::encode(empty_name),
                empty_sha,
                code
            ))
            .send()
            .await
            .unwrap();
        assert!(empty_prep.status().is_success());
        let ep: PrepareResponse = empty_prep.json().await.unwrap();
        assert!(ep.completed);
        assert_eq!(ep.target_name, empty_name);
        assert_eq!(fs::metadata(root.join(empty_name)).unwrap().len(), 0);

        // 6) ping 与 speed-test
        let ping = client
            .get(format!("{}/api/lan-transfer/ping?code={}", base, code))
            .send()
            .await
            .unwrap();
        assert!(ping.status().is_success());
        let st = client
            .get(format!("{}/api/lan-transfer/speed-test?code={}&size=131072", base, code))
            .send()
            .await
            .unwrap();
        assert!(st.status().is_success());
        assert_eq!(st.bytes().await.unwrap().len(), 131072);

        server.abort();
        fs::remove_dir_all(&root).ok();
    }

    #[tokio::test]
    async fn wrong_code_returns_401_and_locks_after_five_failures() {
        let root = temp_dir("lock");
        let core = test_core(&root, "RIGHTCODE88");
        let (base, server) = spawn_test_server(core).await;
        let client = reqwest::Client::new();
        let url = format!("{}/api/lan-transfer/ping?code=WRONGCODE1", base);
        for i in 1..=4 {
            let r = client.get(&url).send().await.unwrap();
            assert_eq!(r.status().as_u16(), 401, "attempt {}", i);
        }
        let fifth = client.get(&url).send().await.unwrap();
        assert_eq!(fifth.status().as_u16(), 401);
        let after = client
            .get(format!("{}/api/lan-transfer/ping?code=RIGHTCODE88", base))
            .send()
            .await
            .unwrap();
        assert_eq!(after.status().as_u16(), 429, "should lock after 5 failures");
        server.abort();
        fs::remove_dir_all(&root).ok();
    }

    #[tokio::test]
    async fn native_sender_10mb_chinese_and_resume_sha256_and_speed_and_history() {
        let src_dir = temp_dir("native-src");
        let dst_dir = temp_dir("native-dst");
        let hist = temp_dir("native-hist").join("audit.jsonl");
        *HISTORY_PATH_OVERRIDE.get_or_init(|| Mutex::new(None)).lock().unwrap() = Some(hist.clone());
        let code = "NATIVE88AB";
        let core = test_core(&dst_dir, code);
        let (base, server) = spawn_test_server(core).await;
        let peer = base.trim_start_matches("http://").to_string();

        // 11.5 MB + 123 字节确定性伪随机内容
        let total = 11 * 1024 * 1024 + 1024 * 512 + 123;
        let mut data = vec![0u8; total];
        let mut state = 0x12345678u32;
        for b in data.iter_mut() {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            *b = (state & 0xff) as u8;
        }
        let name = "大文件 测试(3).bin";
        let src_path = src_dir.join(name);
        fs::write(&src_path, &data).unwrap();

        // 预置 4 MiB 已接收 .part（明文前缀），模拟上次传到一半中断
        let preseed = 4 * 1024 * 1024usize;
        fs::write(part_path_for(&dst_dir.join(name)), &data[..preseed]).unwrap();

        let res = send_lan_file_native(None, src_path.to_str().unwrap(), &peer, code, None)
            .await
            .expect("native 10MB+ send failed");
        assert_eq!(res.resumed_from, preseed as u64);
        assert_eq!(res.bytes_transferred, (total - preseed) as u64);
        assert!(res.speed_mbps > 0.0);
        println!(
            "NATIVE_10MB_RESULT: total={} resumed_from={} transferred={} duration_ms={} speed_mbps={:.2}",
            total, res.resumed_from, res.bytes_transferred, res.duration_ms, res.speed_mbps
        );
        let saved = fs::read(dst_dir.join(name)).unwrap();
        assert_eq!(saved.len(), data.len());
        assert_eq!(res.sha256, hex::encode(Sha256::digest(&data)));
        assert_eq!(saved, data);

        // 全新完整 12MB 无预置 .part 传输，测纯吞吐
        let name2 = "吞吐测试 纯速.bin";
        let src2 = src_dir.join(name2);
        let data2: Vec<u8> = (0..12 * 1024 * 1024usize).map(|i| ((i * 7 + 13) % 256) as u8).collect();
        fs::write(&src2, &data2).unwrap();
        let res2 = send_lan_file_native(None, src2.to_str().unwrap(), &peer, code, None)
            .await
            .expect("fresh 12MB send failed");
        assert_eq!(res2.resumed_from, 0);
        assert_eq!(fs::read(dst_dir.join(name2)).unwrap(), data2);
        println!(
            "NATIVE_FRESH_12MB_SPEED: duration_ms={} speed_mbps={:.2}",
            res2.duration_ms, res2.speed_mbps
        );

        // 审计历史包含成功接收与发送记录
        let entries = read_history(50);
        assert!(entries.iter().any(|e| e.direction == "receive" && e.result == "success" && e.name == name));
        assert!(entries.iter().any(|e| e.direction == "send" && e.result == "success" && e.name == name2));

        server.abort();
        fs::remove_dir_all(&src_dir).ok();
        fs::remove_dir_all(&dst_dir).ok();
        fs::remove_dir_all(hist.parent().unwrap()).ok();
    }

    #[test]
    fn discovery_filters_announce_by_target_code_not_local_listen_code() {
        let src_b: std::net::SocketAddr = "192.168.1.50:53000".parse().unwrap();
        let announce_b = serde_json::to_vec(&serde_json::json!({
            "magic": "LBXFER01",
            "type": "announce",
            "protocol": "lb-lan-transfer/1",
            "code": "BBBB1111",
            "instance_id": "peer-inst-b",
            "port": 52712,
            "name": "Peer B",
            "ip": "192.168.1.50",
        })).unwrap();
        let got_b = parse_announce_for_discovery(&announce_b, src_b, "own-inst-a", 52712, Some("BBBB1111"));
        assert!(got_b.is_some(), "local listen code must not block target-code discovery");
        assert_eq!(got_b.unwrap().code, "BBBB1111");

        let got_wrong = parse_announce_for_discovery(&announce_b, src_b, "own-inst-a", 52712, Some("CCCC2222"));
        assert!(got_wrong.is_none());

        let announce_self = serde_json::to_vec(&serde_json::json!({
            "magic": "LBXFER01",
            "type": "announce",
            "code": "BBBB1111",
            "instance_id": "own-inst-a",
            "port": 52712,
        })).unwrap();
        assert!(parse_announce_for_discovery(&announce_self, src_b, "own-inst-a", 52712, Some("BBBB1111")).is_none());
    }
}
