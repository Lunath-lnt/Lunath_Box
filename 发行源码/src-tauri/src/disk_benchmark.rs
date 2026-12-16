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
/// 可选顺序块大小（UI 档位）：512B / 4K / 64K / 1M
const BLOCK_CHOICES: [u64; 4] = [512, 4096, 65536, 1024 * 1024];
/// 可选并发提交线程数（UI 档位）
const THREAD_CHOICES: [u32; 3] = [1, 4, 8];
const RAND_BLOCK: usize = 4096;
/// 随机窗口：太大没意义，太小会让随机偏移全部命中缓存
const RAND_SPAN: u64 = 128 * 1024 * 1024;
/// 随机阶段每段的时长上限与操作数上限，谁先到算谁
const RAND_SECONDS: u64 = 5;
const RAND_MAX_OPS: u64 = 20_000;
const PHASE_COUNT: u32 = 4;
/// 单个顺序阶段的时间上限（秒）：512B 块跑满 256MiB 是几十万次 IO，
/// 不设上限在机械盘 / U 盘上会拖到用户以为卡死
const SEQ_MAX_SECONDS: u64 = 20;
/// 档位对比每档的数据量与秒级上限（四档跑完仍可控）
const LEVEL_TOTAL: u64 = 32 * 1024 * 1024;
const LEVEL_MAX_SECONDS: u64 = 8;
/// SLC 缓存衰减默认采样秒数，以及单次写入的字节上限（按剩余空间再收一道）
const SLC_DEFAULT_SECONDS: u64 = 30;
const SLC_MAX_BYTES: u64 = 48 * 1024 * 1024 * 1024;

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct DiskBenchResults {
    pub seq_write_mbps: f64,
    pub seq_read_mbps: f64,
    pub rand_read_iops: f64,
    pub rand_read_mbps: f64,
    pub rand_write_iops: f64,
    pub rand_write_mbps: f64,
    /// 每次操作的延迟分位（微秒，p50/p99），按阶段分别记录
    pub seq_write_p50_us: f64,
    pub seq_write_p99_us: f64,
    pub seq_read_p50_us: f64,
    pub seq_read_p99_us: f64,
    pub rand_read_p50_us: f64,
    pub rand_read_p99_us: f64,
    pub rand_write_p50_us: f64,
    pub rand_write_p99_us: f64,
}

/// 本次测速使用的参数（回显给前端，避免 UI 与实际执行不一致）
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DiskBenchConfigView {
    /// 顺序阶段使用的块大小（字节）
    pub block_size: u64,
    /// 顺序阶段的并发提交线程数
    pub threads: u32,
    /// 是否额外跑「各档位吞吐」对比
    pub sweep: bool,
    /// SLC 衰减采样秒数（0 = 本次跳过）
    pub slc_seconds: u64,
}

impl Default for DiskBenchConfigView {
    fn default() -> Self {
        Self {
            block_size: SEQ_BLOCK as u64,
            threads: 1,
            sweep: false,
            slc_seconds: SLC_DEFAULT_SECONDS,
        }
    }
}

/// 单个档位（块大小 + 线程数）的顺序读写吞吐
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LevelThroughput {
    pub block_size: u64,
    pub threads: u32,
    pub seq_write_mbps: f64,
    pub seq_read_mbps: f64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DiskBenchSnapshot {
    /// idle | running | done | cancelled | failed
    pub state: String,
    /// seq_write | seq_read | rand_read | rand_write | levels | slc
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
    /// 本次实际使用的块大小 / 线程数 / 档位对比与 SLC 开关
    pub config: DiskBenchConfigView,
    /// 各档位（块大小 × 线程数）的顺序读写吞吐
    pub levels: Vec<LevelThroughput>,
    /// SLC 缓存衰减：连续写时每秒采样的吞吐（MB/s）
    pub slc_samples: Vec<f64>,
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
            config: DiskBenchConfigView::default(),
            levels: Vec::new(),
            slc_samples: Vec::new(),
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

/// 开始测速。block_size / threads 取自 UI 档位（非法值回落到 1 MiB / 1 线程），
/// sweep = 额外跑四档块大小的顺序读写对比，slc_seconds = SLC 衰减采样秒数（0 = 跳过）
#[tauri::command]
pub async fn start_disk_benchmark(
    path: String,
    block_size: Option<u64>,
    threads: Option<u32>,
    sweep: Option<bool>,
    slc_seconds: Option<u64>,
) -> Result<(), String> {
    imp::start(
        &path,
        block_size.unwrap_or(SEQ_BLOCK as u64),
        threads.unwrap_or(1),
        sweep.unwrap_or(false),
        slc_seconds.unwrap_or(SLC_DEFAULT_SECONDS),
    )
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
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Mutex, OnceLock};
    use std::thread::JoinHandle;
    use std::time::Instant;

    use rand::Rng;

    use super::{
        BenchPartition, DiskBenchConfigView, DiskBenchResults, DiskBenchSnapshot, LevelThroughput,
        BLOCK_CHOICES, LEVEL_MAX_SECONDS, LEVEL_TOTAL, PHASE_COUNT, RAND_BLOCK, RAND_MAX_OPS,
        RAND_SECONDS, RAND_SPAN, SEQ_BLOCK, SEQ_MAX_SECONDS, SEQ_TOTAL, SLC_MAX_BYTES,
        THREAD_CHOICES,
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
        let sys_temp = crate::app_paths::safe_temp_dir();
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

    /// 指定大小的伪随机数据（LCG）；随机阶段固定取前 4 KiB
    fn pattern_block(size: usize) -> Vec<u8> {
        let mut buf = vec![0u8; size];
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

    pub fn start(
        path: &str,
        block_size: u64,
        threads: u32,
        sweep: bool,
        slc_seconds: u64,
    ) -> Result<(), String> {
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

        // 档位只认白名单值，前端传了非法值就回落到默认，避免 0 字节块把阶段卡死
        let block_size = if BLOCK_CHOICES.contains(&block_size) {
            block_size
        } else {
            SEQ_BLOCK as u64
        };
        let threads = if THREAD_CHOICES.contains(&threads) {
            threads
        } else {
            1
        };
        // SLC 阶段是持续写入：写入上限取剩余空间的 20%（再封顶 48 GiB），
        // 剩余空间不足 1 GiB 时直接跳过这一阶段，绝不把目标盘写满
        let free_bytes = (target.free_gb * 1024.0 * 1024.0 * 1024.0) as u64;
        let slc_budget = (free_bytes / 5).min(SLC_MAX_BYTES);
        let slc_seconds = if slc_seconds > 0 && slc_budget >= 1024 * 1024 * 1024 {
            slc_seconds.min(120)
        } else {
            0
        };
        let phase_count = PHASE_COUNT + u32::from(sweep) + u32::from(slc_seconds > 0);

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
                phase_count,
                config: DiskBenchConfigView {
                    block_size,
                    threads,
                    sweep,
                    slc_seconds,
                },
                target: target_path,
                file_path: file_label,
                ..DiskBenchSnapshot::default()
            };
        });

        let handle = std::thread::spawn(move || {
            let started = Instant::now();
            let outcome = run_bench(
                &dir,
                &file_path,
                created_dir,
                started,
                block_size as usize,
                threads,
                sweep,
                slc_seconds,
                slc_budget,
            );
            RUNNING.store(false, Ordering::SeqCst);
            match outcome {
                Ok(was_cancelled) => write_state(|s| {
                    s.state = if was_cancelled { "cancelled" } else { "done" }.to_string();
                    s.phase = String::new();
                    s.phase_index = if was_cancelled {
                        s.phase_index
                    } else {
                        phase_count
                    };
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
    #[allow(clippy::too_many_arguments)]
    fn run_bench(
        dir: &Path,
        file_path: &Path,
        created_dir: bool,
        started: Instant,
        block_size: usize,
        threads: u32,
        sweep: bool,
        slc_seconds: u64,
        slc_budget: u64,
    ) -> Result<bool, String> {
        if created_dir {
            std::fs::create_dir_all(dir).map_err(|e| format!("创建测试目录失败: {e}"))?;
        }
        sweep_stale(dir, file_path);
        // 随机阶段固定用 4K，而顺序块可能是 512B，所以取样块按两者的较大值生成
        let block = pattern_block(block_size.max(RAND_BLOCK));
        let mut results = DiskBenchResults::default();

        // 阶段序号：1 顺序写 / 2 顺序读 / 3 随机读 / 4 随机写 / [档位对比] / [SLC 衰减]
        let levels_idx = PHASE_COUNT + 1;
        let slc_idx = PHASE_COUNT + 1 + u32::from(sweep);

        // 1. 顺序写（多线程时每个线程各持句柄、按块序号轮转分摊，块之间不重叠）
        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(true)
            .open(file_path)
            .map_err(|e| format!("创建测试文件失败: {e}"))?;
        // 先按总量预分配，避免多线程每写一块都要改文件长度
        file.set_len(SEQ_TOTAL)
            .map_err(|e| format!("预分配测试文件失败: {e}"))?;
        let write_stat = match seq_phase(
            file_path,
            &block,
            block_size,
            threads,
            SEQ_TOTAL,
            true,
            1,
            "seq_write",
            started,
            SEQ_MAX_SECONDS,
        )? {
            Some(st) => st,
            None => {
                drop(file);
                finish_cleanup(file_path, dir, created_dir);
                return Ok(true);
            }
        };
        file.sync_all().map_err(|e| format!("写入刷新失败: {e}"))?;
        let written = write_stat.bytes;
        results.seq_write_mbps = written as f64 / write_stat.secs / 1_048_576.0;
        results.seq_write_p50_us = percentile_us(&write_stat.lat_us, 50.0);
        results.seq_write_p99_us = percentile_us(&write_stat.lat_us, 99.0);

        // 2. 顺序读（只读已经写出来的那段：超时提前收尾时不会读到预分配的空洞）
        let read_total = written.min(SEQ_TOTAL);
        let read_stat = match seq_phase(
            file_path,
            &block,
            block_size,
            threads,
            read_total,
            false,
            2,
            "seq_read",
            started,
            SEQ_MAX_SECONDS,
        )? {
            Some(st) => st,
            None => {
                finish_cleanup(file_path, dir, created_dir);
                return Ok(true);
            }
        };
        results.seq_read_mbps = read_stat.bytes as f64 / read_stat.secs / 1_048_576.0;
        results.seq_read_p50_us = percentile_us(&read_stat.lat_us, 50.0);
        results.seq_read_p99_us = percentile_us(&read_stat.lat_us, 99.0);
        let partial = results.clone();
        write_state(|s| s.results = partial);

        // 3. 4K 随机读
        let span = RAND_SPAN.min(written.max(RAND_BLOCK as u64));
        let mut reader = File::open(file_path).map_err(|e| format!("重新打开测试文件失败: {e}"))?;
        match timed_random(&mut reader, false, span, &block, 3, "rand_read", started)? {
            Some((ops, ms, lats)) => {
                let secs = ms.max(1) as f64 / 1000.0;
                results.rand_read_iops = ops as f64 / secs;
                results.rand_read_mbps = ops as f64 * RAND_BLOCK as f64 / secs / 1_048_576.0;
                results.rand_read_p50_us = percentile_us(&lats, 50.0);
                results.rand_read_p99_us = percentile_us(&lats, 99.0);
            }
            None => {
                finish_cleanup(file_path, dir, created_dir);
                return Ok(true);
            }
        }
        let partial = results.clone();
        write_state(|s| s.results = partial);

        // 4. 4K 随机写
        match timed_random(&mut file, true, span, &block, 4, "rand_write", started)? {
            Some((ops, ms, lats)) => {
                let secs = ms.max(1) as f64 / 1000.0;
                results.rand_write_iops = ops as f64 / secs;
                results.rand_write_mbps = ops as f64 * RAND_BLOCK as f64 / secs / 1_048_576.0;
                results.rand_write_p50_us = percentile_us(&lats, 50.0);
                results.rand_write_p99_us = percentile_us(&lats, 99.0);
            }
            None => {
                finish_cleanup(file_path, dir, created_dir);
                return Ok(true);
            }
        }
        let partial = results.clone();
        write_state(|s| s.results = partial);

        // 5. 各档位吞吐对比：四档块大小各跑一小段顺序读写，结果并列展示。
        // 放在随机阶段之后跑，避免它改写文件前 32MiB 影响前面的随机窗口
        if sweep {
            for bs in BLOCK_CHOICES {
                if cancelled() {
                    finish_cleanup(file_path, dir, created_dir);
                    return Ok(true);
                }
                let lblock = pattern_block(bs as usize);
                let w = match seq_phase(
                    file_path,
                    &lblock,
                    bs as usize,
                    threads,
                    LEVEL_TOTAL,
                    true,
                    levels_idx,
                    "levels",
                    started,
                    LEVEL_MAX_SECONDS,
                )? {
                    Some(st) => st,
                    None => {
                        finish_cleanup(file_path, dir, created_dir);
                        return Ok(true);
                    }
                };
                let r_total = w.bytes.min(LEVEL_TOTAL);
                let r = match seq_phase(
                    file_path,
                    &lblock,
                    bs as usize,
                    threads,
                    r_total,
                    false,
                    levels_idx,
                    "levels",
                    started,
                    LEVEL_MAX_SECONDS,
                )? {
                    Some(st) => st,
                    None => {
                        finish_cleanup(file_path, dir, created_dir);
                        return Ok(true);
                    }
                };
                write_state(|s| {
                    s.levels.push(LevelThroughput {
                        block_size: bs,
                        threads,
                        seq_write_mbps: w.bytes as f64 / w.secs / 1_048_576.0,
                        seq_read_mbps: r.bytes as f64 / r.secs / 1_048_576.0,
                    });
                });
            }
        }

        // 6. SLC 缓存衰减：连续写一段（默认 30s），每秒采样一次吞吐看掉速
        if slc_seconds > 0 {
            match slc_phase(
                file_path,
                block_size,
                slc_seconds,
                slc_budget,
                started,
                slc_idx,
            )? {
                Some(_) => {}
                None => {
                    finish_cleanup(file_path, dir, created_dir);
                    return Ok(true);
                }
            }
        }

        finish_cleanup(file_path, dir, created_dir);
        let final_results = results.clone();
        write_state(|s| s.results = final_results);
        Ok(false)
    }

    /// 4K 随机读写；None 表示被取消。返回值附带每次操作的延迟（微秒）用于分位统计
    fn timed_random(
        f: &mut File,
        writing: bool,
        span: u64,
        block: &[u8],
        phase_index: u32,
        phase_name: &str,
        started: Instant,
    ) -> Result<Option<(u64, u64, Vec<u32>)>, String> {
        let max_blocks = (span / RAND_BLOCK as u64).max(2) - 1;
        let mut small = [0u8; RAND_BLOCK];
        let mut rng = rand::thread_rng();
        let phase = Instant::now();
        let mut ops: u64 = 0;
        // 操作数上限 2 万，延迟样本最多 2 万条，内存可控
        let mut lats: Vec<u32> = Vec::new();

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
            let t0 = Instant::now();
            f.seek(SeekFrom::Start(offset))
                .map_err(|e| format!("随机定位失败: {e}"))?;
            if writing {
                f.write_all(&block[..RAND_BLOCK])
                    .map_err(|e| format!("随机写失败: {e}"))?;
            } else {
                f.read_exact(&mut small)
                    .map_err(|e| format!("随机读失败: {e}"))?;
            }
            lats.push(t0.elapsed().as_micros().min(u32::MAX as u128) as u32);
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
        Ok(Some((ops, phase.elapsed().as_millis() as u64, lats)))
    }

    /// 最近秩法取延迟分位（微秒）；空样本返回 0
    fn percentile_us(samples: &[u32], pct: f64) -> f64 {
        if samples.is_empty() {
            return 0.0;
        }
        let mut v: Vec<u32> = samples.to_vec();
        v.sort_unstable();
        let idx = ((v.len() as f64 * pct / 100.0).ceil() as usize)
            .saturating_sub(1)
            .min(v.len() - 1);
        v[idx] as f64
    }

    /// 单个顺序阶段的统计：字节数、耗时（秒）、每次操作的延迟（微秒）
    struct PhaseStat {
        bytes: u64,
        secs: f64,
        lat_us: Vec<u32>,
    }

    /// 顺序读写阶段（支持 1/4/8 路并发提交）。
    /// 每个线程各持一个句柄、按块序号轮转分摊，彼此写/读的区域不重叠；
    /// 主线程只负责推进度，并在超时 / 取消 / 出错时让各线程收摊。None 表示用户取消。
    #[allow(clippy::too_many_arguments)]
    fn seq_phase(
        file_path: &Path,
        block: &[u8],
        block_size: usize,
        threads: u32,
        total: u64,
        writing: bool,
        phase_index: u32,
        phase_name: &str,
        started: Instant,
        max_seconds: u64,
    ) -> Result<Option<PhaseStat>, String> {
        let threads = threads.max(1) as u64;
        write_state(|s| {
            s.phase = phase_name.to_string();
            s.phase_index = phase_index;
            s.progress = 0.0;
            s.speed_mbps = 0.0;
        });

        let done = AtomicU64::new(0);
        let lats: Mutex<Vec<u32>> = Mutex::new(Vec::new());
        let err: Mutex<Option<String>> = Mutex::new(None);
        let stop = AtomicBool::new(false);
        let phase = Instant::now();

        std::thread::scope(|s| {
            for t in 0..threads {
                let done_ref = &done;
                let lats_ref = &lats;
                let err_ref = &err;
                let stop_ref = &stop;
                let slice: &[u8] = &block[..block_size];
                s.spawn(move || {
                    let mut f = match OpenOptions::new()
                        .read(true)
                        .write(true)
                        .create(true)
                        // 显式不截断（本就是默认值）：测试文件多线程重复打开写块，保持既有语义
                        .truncate(false)
                        .open(file_path)
                    {
                        Ok(f) => f,
                        Err(e) => {
                            let mut slot = err_ref.lock().unwrap_or_else(|e| e.into_inner());
                            if slot.is_none() {
                                *slot = Some(format!("{phase_name} 打开测试文件失败: {e}"));
                            }
                            return;
                        }
                    };
                    let mut buf = vec![0u8; block_size];
                    let mut local: Vec<u32> = Vec::new();
                    let mut idx = t;
                    while (idx + 1) * block_size as u64 <= total {
                        if stop_ref.load(Ordering::Relaxed) {
                            break;
                        }
                        let offset = idx * block_size as u64;
                        let t0 = Instant::now();
                        let step = (|| -> std::io::Result<()> {
                            f.seek(SeekFrom::Start(offset))?;
                            if writing {
                                f.write_all(slice)
                            } else {
                                f.read_exact(&mut buf)
                            }
                        })();
                        if let Err(e) = step {
                            let mut slot = err_ref.lock().unwrap_or_else(|e| e.into_inner());
                            if slot.is_none() {
                                *slot = Some(format!("{phase_name} 失败: {e}"));
                            }
                            return;
                        }
                        local.push(t0.elapsed().as_micros().min(u32::MAX as u128) as u32);
                        done_ref.fetch_add(block_size as u64, Ordering::Relaxed);
                        idx += threads;
                    }
                    lats_ref
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .extend(local);
                });
            }

            loop {
                let d = done.load(Ordering::Relaxed);
                let secs = phase.elapsed().as_secs_f64().max(0.001);
                write_state(|s| {
                    s.progress = (d as f64 / total.max(1) as f64).min(1.0);
                    s.speed_mbps = d as f64 / secs / 1_048_576.0;
                    s.elapsed_ms = started.elapsed().as_millis() as u64;
                });
                let timed_out = phase.elapsed().as_secs() >= max_seconds;
                let user_cancel = cancelled();
                let failed = err.lock().unwrap_or_else(|e| e.into_inner()).is_some();
                if d >= total || timed_out || user_cancel || failed {
                    // 只有非正常结束才通知线程提前收摊：跑满正常结束时若置停止位，
                    // 正在收尾的线程会把还没回传的延迟样本丢掉
                    if timed_out || user_cancel || failed {
                        stop.store(true, Ordering::Relaxed);
                    }
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        });

        if let Some(e) = err.into_inner().unwrap_or(None) {
            return Err(e);
        }
        if cancelled() {
            return Ok(None);
        }
        let bytes = done.load(Ordering::Relaxed);
        let lat_us = lats.into_inner().unwrap_or_default();
        write_state(|s| s.progress = 1.0);
        Ok(Some(PhaseStat {
            bytes,
            secs: phase.elapsed().as_secs_f64().max(0.001),
            lat_us,
        }))
    }

    /// SLC 缓存衰减：连续写入 seconds 秒，每秒采样一次吞吐（MB/s），
    /// 总写入量受 budget 限制。None 表示用户取消。
    fn slc_phase(
        file_path: &Path,
        block_size: usize,
        seconds: u64,
        budget: u64,
        started: Instant,
        phase_index: u32,
    ) -> Result<Option<Vec<f64>>, String> {
        write_state(|s| {
            s.phase = "slc".to_string();
            s.phase_index = phase_index;
            s.progress = 0.0;
            s.speed_mbps = 0.0;
        });

        let mut f = OpenOptions::new()
            .read(true)
            .write(true)
            .open(file_path)
            .map_err(|e| format!("打开测试文件失败: {e}"))?;
        // 追加到现有文件末尾：SLC 阶段写的是新 LBA，缓存写满后的掉速才看得出来
        let mut offset = f.metadata().map(|m| m.len()).unwrap_or(0);
        let block = pattern_block(block_size);
        let phase = Instant::now();
        let mut samples: Vec<f64> = Vec::new();
        let mut sec_bytes: u64 = 0;
        let mut total_written: u64 = 0;
        let mut sec_start = Instant::now();

        while phase.elapsed().as_secs() < seconds && total_written < budget {
            if cancelled() {
                return Ok(None);
            }
            f.seek(SeekFrom::Start(offset))
                .map_err(|e| format!("SLC 阶段定位失败: {e}"))?;
            f.write_all(&block)
                .map_err(|e| format!("SLC 阶段写入失败: {e}"))?;
            offset += block_size as u64;
            sec_bytes += block_size as u64;
            total_written += block_size as u64;

            if sec_start.elapsed().as_millis() >= 1000 {
                let mbps =
                    sec_bytes as f64 / sec_start.elapsed().as_secs_f64().max(0.001) / 1_048_576.0;
                samples.push(mbps);
                sec_bytes = 0;
                sec_start = Instant::now();
                let snapshot = samples.clone();
                write_state(move |s| {
                    s.speed_mbps = snapshot.last().copied().unwrap_or(0.0);
                    s.progress = (snapshot.len() as f64 / seconds.max(1) as f64).min(1.0);
                    s.elapsed_ms = started.elapsed().as_millis() as u64;
                    s.slc_samples = snapshot;
                });
            }
        }

        // 收尾：不足 1 秒的尾段按实际耗时折算，别丢掉趋势的最后一段
        if sec_bytes > 0 {
            samples.push(
                sec_bytes as f64 / sec_start.elapsed().as_secs_f64().max(0.001) / 1_048_576.0,
            );
        }
        let _ = f.sync_all();
        let out = samples.clone();
        write_state(move |s| {
            s.progress = 1.0;
            s.slc_samples = out;
        });
        Ok(Some(samples))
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

    pub fn start(
        _path: &str,
        _block_size: u64,
        _threads: u32,
        _sweep: bool,
        _slc_seconds: u64,
    ) -> Result<(), String> {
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
