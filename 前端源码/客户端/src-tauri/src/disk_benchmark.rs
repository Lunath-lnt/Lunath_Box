//! 磁盘测速：在选定分区写一个临时文件，跑顺序写 / 顺序读 / 4K 随机读 / 4K 随机写，
//! 结束后删除临时文件（取消、出错、退出都会走同一条清理路径）。
//!
//! 数据块用 LCG 伪随机填充而不是全零，避免主控对零块的压缩/去重把成绩抬上去。
//! 顺序读走的是普通文件读，数据大概率已在系统缓存里，读数会明显高于真实盘速，
//! 这一点在界面上明确标注出来。

use serde::Serialize;

/// 顺序读写的总量：256 MiB
const SEQ_TOTAL: u64 = 256 * 1024 * 1024;
const SEQ_BLOCK: usize = 1024 * 1024;
const RAND_BLOCK: usize = 4096;
/// 随机窗口：太大没意义，太小会让随机偏移全部命中缓存
const RAND_SPAN: u64 = 128 * 1024 * 1024;
/// 随机阶段每段的时长上限与操作数上限，谁先到算谁
const RAND_SECONDS: u64 = 5;
const RAND_MAX_OPS: u64 = 20_000;
const PHASE_COUNT: u32 = 4;

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct DiskBenchResults {
    pub seq_write_mbps: f64,
    pub seq_read_mbps: f64,
    pub rand_read_iops: f64,
    pub rand_read_mbps: f64,
    pub rand_write_iops: f64,
    pub rand_write_mbps: f64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DiskBenchSnapshot {
    /// idle | running | done | cancelled | failed
    pub state: String,
    /// seq_write | seq_read | rand_read | rand_write
    pub phase: String,
    pub phase_index: u32,
    pub phase_count: u32,
    /// 当前阶段进度 0..1
    pub progress: f64,
    /// 当前阶段实时速度 MB/s
    pub speed_mbps: f64,
    pub target: String,
    pub file_path: String,
    pub elapsed_ms: u64,
    pub error: Option<String>,
    pub results: DiskBenchResults,
}

impl Default for DiskBenchSnapshot {
    fn default() -> Self {
        Self {
            state: "idle".to_string(),
            phase: String::new(),
            phase_index: 0,
            phase_count: PHASE_COUNT,
            progress: 0.0,
            speed_mbps: 0.0,
            target: String::new(),
            file_path: String::new(),
            elapsed_ms: 0,
            error: None,
            results: DiskBenchResults::default(),
        }
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BenchPartition {
    pub path: String,
    pub letter: String,
    pub model: String,
    pub file_system: String,
    pub total_gb: f64,
    pub free_gb: f64,
    pub removable: bool,
}

#[tauri::command]
pub async fn list_disk_bench_partitions() -> Vec<BenchPartition> {
    imp::partitions()
}

#[tauri::command]
pub async fn start_disk_benchmark(path: String) -> Result<(), String> {
    imp::start(&path)
}

#[tauri::command]
pub async fn cancel_disk_benchmark() -> Result<(), String> {
    imp::cancel();
    Ok(())
}

#[tauri::command]
pub async fn get_disk_benchmark_state() -> DiskBenchSnapshot {
    imp::snapshot()
}

pub fn cleanup() {
    imp::cancel_and_join();
}

#[cfg(windows)]
mod imp {
    use std::fs::{File, OpenOptions};
    use std::io::{Read, Seek, SeekFrom, Write};
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Mutex, OnceLock};
    use std::thread::JoinHandle;
    use std::time::Instant;

    use rand::Rng;

    use super::{
        DiskBenchResults, DiskBenchSnapshot, BenchPartition, RAND_BLOCK, RAND_MAX_OPS,
        RAND_SECONDS, RAND_SPAN, SEQ_BLOCK, SEQ_TOTAL,
    };

    static RUNNING: AtomicBool = AtomicBool::new(false);
    static CANCEL: AtomicBool = AtomicBool::new(false);

    fn state() -> &'static Mutex<DiskBenchSnapshot> {
        static STATE: OnceLock<Mutex<DiskBenchSnapshot>> = OnceLock::new();
        STATE.get_or_init(|| Mutex::new(DiskBenchSnapshot::default()))
    }

    fn worker() -> &'static Mutex<Option<JoinHandle<()>>> {
        static WORKER: OnceLock<Mutex<Option<JoinHandle<()>>>> = OnceLock::new();
        WORKER.get_or_init(|| Mutex::new(None))
    }

    fn write_state<F: FnOnce(&mut DiskBenchSnapshot)>(f: F) {
        if let Ok(mut s) = state().lock() {
            f(&mut s);
        }
    }

    pub fn snapshot() -> DiskBenchSnapshot {
        state().lock().map(|s| s.clone()).unwrap_or_default()
    }

    pub fn cancel() {
        CANCEL.store(true, Ordering::SeqCst);
    }

    /// 退出时用：置取消标志并等线程自己走完清理（每轮最多一个数据块的耗时）
    pub fn cancel_and_join() {
        CANCEL.store(true, Ordering::SeqCst);
        if let Ok(mut slot) = worker().lock() {
            if let Some(h) = slot.take() {
                let _ = h.join();
            }
        }
    }

    fn cancelled() -> bool {
        CANCEL.load(Ordering::SeqCst)
    }

    pub fn partitions() -> Vec<BenchPartition> {
        use sysinfo::Disks;

        let mut out: Vec<BenchPartition> = Vec::new();
        for disk in Disks::new_with_refreshed_list().iter() {
            let mount = disk.mount_point().to_string_lossy().to_string();
            if mount.is_empty() {
                continue;
            }
            let total = disk.total_space();
            // 容量为 0 或明显虚高的卷（虚拟盘、恢复分区）没有测速意义
            if total == 0 || total as f64 / 1_073_741_824.0 > 64_000.0 {
                continue;
            }
            let letter = mount
                .chars()
                .next()
                .filter(|c| c.is_ascii_alphabetic() && mount.as_bytes().get(1) == Some(&b':'))
                .map(|c| c.to_ascii_uppercase().to_string())
                .unwrap_or_else(|| mount.clone());
            out.push(BenchPartition {
                path: mount,
                letter,
                model: disk.name().to_string_lossy().to_string(),
                file_system: disk.file_system().to_string_lossy().to_string(),
                total_gb: total as f64 / 1_073_741_824.0,
                free_gb: disk.available_space() as f64 / 1_073_741_824.0,
                removable: disk.is_removable(),
            });
        }
        out.sort_by(|a, b| a.letter.cmp(&b.letter));
        out
    }

    fn drive_letter(p: &str) -> Option<char> {
        let c = p.chars().next()?.to_ascii_uppercase();
        if c.is_ascii_alphabetic() && p.as_bytes().get(1) == Some(&b':') {
            Some(c)
        } else {
            None
        }
    }

    /// 系统盘用 %TEMP%，其它盘在该盘根下建 LunathBoxTemp（只删自己建的那个）
    fn pick_dir(mount: &str) -> (PathBuf, bool) {
        let sys_temp = std::env::temp_dir();
        let sys_letter = drive_letter(&sys_temp.to_string_lossy());
        match drive_letter(mount) {
            None => (sys_temp, false),
            Some(letter) if Some(letter) == sys_letter => (sys_temp, false),
            Some(_) => (
                Path::new(mount.trim_end_matches(['\\', '/'])).join("LunathBoxTemp"),
                true,
            ),
        }
    }

    /// 1 MiB 伪随机数据（LCG）
    fn pattern_block() -> Vec<u8> {
        let mut buf = vec![0u8; SEQ_BLOCK];
        let mut seed: u64 = 0x2545_F491_4F6C_DD1D;
        for b in buf.iter_mut() {
            seed = seed
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            *b = (seed >> 33) as u8;
        }
        buf
    }

    /// 上一次异常退出留下的测试文件（该前缀只有本程序会写），开测前先清掉
    fn sweep_stale(dir: &Path, keep: &Path) {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path == keep {
                    continue;
                }
                if path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|name| name.starts_with("lunathbox_bench_"))
                {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
    }

    pub fn start(path: &str) -> Result<(), String> {
        if RUNNING.load(Ordering::SeqCst) {
            return Err("已有测速任务在运行".to_string());
        }
        let target = partitions()
            .into_iter()
            .find(|p| p.path == path || p.letter == path)
            .ok_or_else(|| "找不到该分区".to_string())?;
        let need_mb = SEQ_TOTAL as f64 / 1_048_576.0;
        if target.free_gb * 1024.0 < need_mb * 1.2 {
            return Err(format!(
                "剩余空间不足：需要约 {:.0} MB，当前剩余 {:.1} GB",
                need_mb * 1.2,
                target.free_gb
            ));
        }

        // 等上一轮彻底结束（它的清理路径会删掉自己的临时文件）
        if let Ok(mut slot) = worker().lock() {
            if let Some(h) = slot.take() {
                let _ = h.join();
            }
        }

        CANCEL.store(false, Ordering::SeqCst);
        RUNNING.store(true, Ordering::SeqCst);
        let (dir, created_dir) = pick_dir(&target.path);
        let file_path = dir.join(format!("lunathbox_bench_{}.tmp", std::process::id()));
        let target_path = target.path.clone();
        let file_label = file_path.to_string_lossy().to_string();

        write_state(|s| {
            *s = DiskBenchSnapshot {
                state: "running".to_string(),
                phase: "seq_write".to_string(),
                phase_index: 1,
                target: target_path,
                file_path: file_label,
                ..DiskBenchSnapshot::default()
            };
        });

        let handle = std::thread::spawn(move || {
            let started = Instant::now();
            let outcome = run_bench(&dir, &file_path, created_dir, started);
            RUNNING.store(false, Ordering::SeqCst);
            match outcome {
                Ok(was_cancelled) => write_state(|s| {
                    s.state = if was_cancelled { "cancelled" } else { "done" }.to_string();
                    s.phase = String::new();
                    s.phase_index = if was_cancelled { s.phase_index } else { 4 };
                    s.progress = 1.0;
                    s.speed_mbps = 0.0;
                    s.elapsed_ms = started.elapsed().as_millis() as u64;
                }),
                Err(err) => {
                    finish_cleanup(&file_path, &dir, created_dir);
                    write_state(|s| {
                        s.state = "failed".to_string();
                        s.phase = String::new();
                        s.speed_mbps = 0.0;
                        s.error = Some(err);
                        s.elapsed_ms = started.elapsed().as_millis() as u64;
                    });
                }
            }
        });
        if let Ok(mut slot) = worker().lock() {
            *slot = Some(handle);
        }
        Ok(())
    }

    /// Ok(true) 表示用户取消
    fn run_bench(
        dir: &Path,
        file_path: &Path,
        created_dir: bool,
        started: Instant,
    ) -> Result<bool, String> {
        if created_dir {
            std::fs::create_dir_all(dir).map_err(|e| format!("创建测试目录失败: {e}"))?;
        }
        sweep_stale(dir, file_path);
        let block = pattern_block();
        let mut results = DiskBenchResults::default();

        // 1. 顺序写
        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(true)
            .open(file_path)
            .map_err(|e| format!("创建测试文件失败: {e}"))?;
        let phase = Instant::now();
        let mut written: u64 = 0;
        while written < SEQ_TOTAL {
            if cancelled() {
                drop(file);
                finish_cleanup(file_path, dir, created_dir);
                return Ok(true);
            }
            file.write_all(&block)
                .map_err(|e| format!("顺序写失败: {e}"))?;
            written += SEQ_BLOCK as u64;
            let secs = phase.elapsed().as_secs_f64().max(0.001);
            let partial = results.clone();
            write_state(|s| {
                s.progress = written as f64 / SEQ_TOTAL as f64;
                s.speed_mbps = written as f64 / secs / 1_048_576.0;
                s.elapsed_ms = started.elapsed().as_millis() as u64;
                s.results = partial;
            });
        }
        file.sync_all().map_err(|e| format!("写入刷新失败: {e}"))?;
        let write_secs = phase.elapsed().as_secs_f64().max(0.001);
        results.seq_write_mbps = SEQ_TOTAL as f64 / write_secs / 1_048_576.0;

        // 2. 顺序读
        {
            let phase = Instant::now();
            let mut cursor = File::open(file_path).map_err(|e| format!("打开测试文件失败: {e}"))?;
            cursor
                .seek(SeekFrom::Start(0))
                .map_err(|e| format!("定位失败: {e}"))?;
            let mut read_buf = vec![0u8; SEQ_BLOCK];
            let mut read_bytes: u64 = 0;
            while read_bytes < SEQ_TOTAL {
                if cancelled() {
                    finish_cleanup(file_path, dir, created_dir);
                    return Ok(true);
                }
                let n = cursor
                    .read(&mut read_buf)
                    .map_err(|e| format!("顺序读失败: {e}"))?;
                if n == 0 {
                    break;
                }
                read_bytes += n as u64;
                let secs = phase.elapsed().as_secs_f64().max(0.001);
                let partial = results.clone();
                write_state(|s| {
                    s.phase = "seq_read".to_string();
                    s.phase_index = 2;
                    s.progress = read_bytes as f64 / SEQ_TOTAL as f64;
                    s.speed_mbps = read_bytes as f64 / secs / 1_048_576.0;
                    s.elapsed_ms = started.elapsed().as_millis() as u64;
                    s.results = partial;
                });
            }
            let secs = phase.elapsed().as_secs_f64().max(0.001);
            results.seq_read_mbps = read_bytes as f64 / secs / 1_048_576.0;
        }

        let span = RAND_SPAN.min(written.max(RAND_BLOCK as u64));

        // 3. 4K 随机读
        let mut reader = File::open(file_path).map_err(|e| format!("重新打开测试文件失败: {e}"))?;
        let random = timed_random(&mut reader, false, span, &block, 3, "rand_read", started)?;
        match random {
            Some((ops, ms)) => {
                let secs = ms.max(1) as f64 / 1000.0;
                results.rand_read_iops = ops as f64 / secs;
                results.rand_read_mbps = ops as f64 * RAND_BLOCK as f64 / secs / 1_048_576.0;
            }
            None => {
                finish_cleanup(file_path, dir, created_dir);
                return Ok(true);
            }
        }
        let partial = results.clone();
        write_state(|s| s.results = partial);

        // 4. 4K 随机写
        let random = timed_random(&mut file, true, span, &block, 4, "rand_write", started)?;
        match random {
            Some((ops, ms)) => {
                let secs = ms.max(1) as f64 / 1000.0;
                results.rand_write_iops = ops as f64 / secs;
                results.rand_write_mbps = ops as f64 * RAND_BLOCK as f64 / secs / 1_048_576.0;
            }
            None => {
                finish_cleanup(file_path, dir, created_dir);
                return Ok(true);
            }
        }

        finish_cleanup(file_path, dir, created_dir);
        write_state(|s| s.results = results.clone());
        Ok(false)
    }

    /// 4K 随机读写；None 表示被取消
    fn timed_random(
        f: &mut File,
        writing: bool,
        span: u64,
        block: &[u8],
        phase_index: u32,
        phase_name: &str,
        started: Instant,
    ) -> Result<Option<(u64, u64)>, String> {
        let max_blocks = (span / RAND_BLOCK as u64).max(2) - 1;
        let mut small = [0u8; RAND_BLOCK];
        let mut rng = rand::thread_rng();
        let phase = Instant::now();
        let mut ops: u64 = 0;

        write_state(|s| {
            s.phase = phase_name.to_string();
            s.phase_index = phase_index;
            s.progress = 0.0;
            s.speed_mbps = 0.0;
        });

        while ops < RAND_MAX_OPS && phase.elapsed().as_secs() < RAND_SECONDS {
            if cancelled() {
                return Ok(None);
            }
            let offset = rng.gen_range(0..max_blocks) * RAND_BLOCK as u64;
            f.seek(SeekFrom::Start(offset))
                .map_err(|e| format!("随机定位失败: {e}"))?;
            if writing {
                f.write_all(&block[..RAND_BLOCK])
                    .map_err(|e| format!("随机写失败: {e}"))?;
            } else {
                f.read_exact(&mut small)
                    .map_err(|e| format!("随机读失败: {e}"))?;
            }
            ops += 1;
            if ops % 32 == 0 {
                let secs = phase.elapsed().as_secs_f64().max(0.001);
                let iops = ops as f64 / secs;
                let progress = (ops as f64 / RAND_MAX_OPS as f64)
                    .min(phase.elapsed().as_secs_f64() / RAND_SECONDS as f64);
                write_state(|s| {
                    s.progress = progress;
                    s.speed_mbps = iops * RAND_BLOCK as f64 / 1_048_576.0;
                    s.elapsed_ms = started.elapsed().as_millis() as u64;
                });
            }
        }
        Ok(Some((ops, phase.elapsed().as_millis() as u64)))
    }

    fn finish_cleanup(file_path: &Path, dir: &Path, created_dir: bool) {
        let _ = std::fs::remove_file(file_path);
        if created_dir {
            let _ = std::fs::remove_dir(dir);
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::{BenchPartition, DiskBenchSnapshot};

    pub fn partitions() -> Vec<BenchPartition> {
        Vec::new()
    }

    pub fn start(_path: &str) -> Result<(), String> {
        Err("磁盘测速仅支持 Windows".to_string())
    }

    pub fn cancel() {}

    pub fn cancel_and_join() {}

    pub fn snapshot() -> DiskBenchSnapshot {
        DiskBenchSnapshot {
            error: Some("磁盘测速仅支持 Windows".to_string()),
            ..DiskBenchSnapshot::default()
        }
    }
}
