// 自 display_filter.rs 拆出：显示器状态与协调层（DisplayState/DisplayOps/写屏协调）

use super::*;

// ─── Per-display state ───

#[derive(Clone)]
pub(crate) struct DisplayState {
    pub(crate) temperature: i32,
    pub(crate) brightness: i32,
    pub(crate) contrast: i32,
    pub(crate) saturation: i32,
    pub(crate) r_gamma: f64,
    pub(crate) g_gamma: f64,
    pub(crate) b_gamma: f64,
    pub(crate) mode: i32,
    pub(crate) icc_ramp: Option<[[u16; 256]; 3]>,
    pub(crate) icc_active: bool,
    pub(crate) active_icc_id: Option<String>,
    pub(crate) filter_active: bool,
    /// 本进程可能已修改该显示器的显示效果，尚未确认恢复成功。
    /// 在第一次可能修改屏幕的底层写入前置为 true；即使写入返回错误也保留 true；
    /// 仅在确认恢复成功后清除。用于退出/重复关闭时决定是否仍需恢复，避免仅凭
    /// `filter_active == false` 提前跳过恢复。
    pub(crate) restore_pending: bool,
    /// 是否处于多滤镜叠加模式（已应用叠加组合）
    pub(crate) stacked: bool,
    /// 已应用的叠加组合（应用顺序，即卡片点选顺序）
    pub(crate) stack_preset_ids: Vec<String>,
    /// Monotonic last-intent token. Older physical display writes are skipped.
    pub(crate) operation_generation: u64,
}

impl Default for DisplayState {
    fn default() -> Self {
        Self {
            temperature: 6500,
            brightness: 100,
            contrast: 100,
            saturation: 100,
            r_gamma: 1.0,
            g_gamma: 1.0,
            b_gamma: 1.0,
            mode: 0,
            icc_ramp: None,
            icc_active: false,
            active_icc_id: None,
            filter_active: false,
            restore_pending: false,
            stacked: false,
            stack_preset_ids: Vec::new(),
            operation_generation: 0,
        }
    }
}

pub(crate) static DISPLAY_STATES: Mutex<Option<Vec<Mutex<DisplayState>>>> = Mutex::new(None);
/// Serialize physical ICC/gamma writes per display, while different displays remain independent.
static DISPLAY_OPERATION_LOCKS: Mutex<Vec<Arc<Mutex<()>>>> = Mutex::new(Vec::new());
pub(crate) static ACTIVE_DISPLAY_INDEX: AtomicUsize = AtomicUsize::new(0);

/// 一条 gamma ramp（3 通道 × 256 项，每项 0..=65535）。
pub(crate) type GammaRamp = [[u16; 256]; 3];

/// 物理写屏后端。只负责“读当前 ramp / 写 ramp / 用 ICC 落屏 / 清成线性”，
/// **不参与版本号、退出准入、原始 Ramp 管理或 `restore_pending`** —— 那些属于协调层。
/// 生产实现复用现有 GDI + xcalib；测试实现可记录调用顺序并注入失败与暂停。
///
/// `read` 返回 `Result`（而非 `Option`），以保留捕获失败的具体原因。
pub(crate) trait GammaBackend: Send + Sync {
    fn read(&self, display: usize) -> Result<GammaRamp, String>;
    fn write(&self, display: usize, ramp: &GammaRamp) -> Result<(), String>;
    fn apply_icc(&self, display: usize, path: &Path) -> Result<(), String>;
    fn clear(&self, display: usize) -> Result<(), String>;
}

/// 真实后端：直接转发到现有 GDI / xcalib 实现（这些函数本身不再做协调，避免递归）。
pub(crate) struct SystemGammaBackend;

impl GammaBackend for SystemGammaBackend {
    fn read(&self, display: usize) -> Result<GammaRamp, String> {
        read_gamma_ramp(display).ok_or_else(|| format!("GetDeviceGammaRamp[{}] 读取失败", display))
    }
    fn write(&self, display: usize, ramp: &GammaRamp) -> Result<(), String> {
        write_gamma_ramp(display, ramp)
    }
    fn apply_icc(&self, display: usize, path: &Path) -> Result<(), String> {
        apply_icc_via_xcalib(path, display)
    }
    fn clear(&self, display: usize) -> Result<(), String> {
        clear_gamma_ramp_via_xcalib(display)
    }
}

static SYSTEM_BACKEND: SystemGammaBackend = SystemGammaBackend;

/// 首次应用滤镜前捕获的原始硬件 gamma ramp（按显示器 index 对齐，与 DISPLAY_STATES 键位一致）。
/// 退出/禁用时据此精确恢复，而不是用 `xcalib -c` 清成线性——那会把图形控制台 /
/// 系统颜色管理里设置的 sRGB 校色一并抹掉。
static ORIGINAL_RAMPS: Mutex<Vec<Mutex<Option<GammaRamp>>>> = Mutex::new(Vec::new());

/// 一次恢复的实际结果。用于把“精确恢复”与“降级线性清除”区分开，
/// 避免把降级清除当成普通“已恢复”报给用户。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RestoreOutcome {
    /// 已用捕获的原始 ramp 精确恢复。
    Restored,
    /// 无原始 ramp，用线性清除兜底：滤镜已移除，但**原有校色未保证恢复**。
    DegradedCleared,
    /// 该显示器未受影响、无待恢复记录：未执行任何写屏。
    NothingToDo,
}

/// 一次版本化执行器调用的结果：区分“实际执行”与“因版本过期而跳过”。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RunResult<T> {
    /// 操作已实际执行，携带操作返回值。
    Executed(T),
    /// 操作因已有更新意图（版本不匹配）而跳过，未发生任何物理写屏。
    SkippedStale,
}

/// cleanup 的汇总计数（供调用方/测试直接断言，例如“清除失败计入 failed”）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct CleanupSummary {
    pub restored: usize,
    pub degraded: usize,
    pub idle: usize,
    pub failed: usize,
}

/// 失败回滚的明确结果：调用方按此收尾归属/记录，不得用单个布尔混义
/// “提交关闭成功”与“恢复成功”。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RollbackOutcome {
    /// 已精确恢复应用前的原始 ramp，回滚完成。
    Restored,
    /// 无原始 ramp，用线性清除兜底：滤镜已移除，原有校色未保证恢复。
    DegradedCleared,
    /// 该显示器无待恢复记录（未受影响），无需写屏。
    NoRestoreNeeded,
    /// 关闭未提交（版本已被取代/退出中/归属已失效）：未写屏，调用方应条件弃权。
    Superseded,
    /// 恢复失败：Restoring 归属 + restore_pending 保留，调用方不得清除记录。
    RestoreFailed(String),
}

/// 协调层上下文。生产路径用全局静态构造（[`global_ops`]）；测试用独立实例 +
/// 假后端，从而**不替换全局状态**也能并行运行真实协调逻辑。
#[derive(Clone, Copy)]
pub(crate) struct DisplayOps<'a> {
    pub(crate) states: &'a Mutex<Option<Vec<Mutex<DisplayState>>>>,
    pub(crate) op_locks: &'a Mutex<Vec<Arc<Mutex<()>>>>,
    pub(crate) ramps: &'a Mutex<Vec<Mutex<Option<GammaRamp>>>>,
    pub(crate) shutting_down: &'a AtomicBool,
    pub(crate) count: usize,
    pub(crate) backend: &'a dyn GammaBackend,
}

/// 一次“捕获原始 ramp 并复查版本”的结果：区分捕获被跳过（版本过期/退出）与
/// 已成功捕获。捕获期间可能被新的关闭意图推进版本，因此捕获完成后必须复查。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CaptureOutcome {
    /// 已确认捕获成功，且操作版本仍为最新（可继续写屏）。
    Captured,
    /// 捕获未执行或捕获期间版本已过期：调用方必须中止写屏（视为跳过）。
    Skip,
}

/// 构造生产用协调层上下文（短暂获取状态锁完成初始化，不跨驱动调用持有）。
pub(crate) fn global_ops() -> DisplayOps<'static> {
    ensure_display_states();
    DisplayOps {
        states: &DISPLAY_STATES,
        op_locks: &DISPLAY_OPERATION_LOCKS,
        ramps: &ORIGINAL_RAMPS,
        shutting_down: &SHUTTING_DOWN,
        count: display_count(),
        backend: &SYSTEM_BACKEND,
    }
}

/// Build a `DisplayState` for a given display index, loading any persisted
/// parameters/ICC from disk. `filter_active` is forced to `false` so we never
/// auto-apply a filter just because the per-display state vector is (re)built.
fn display_state_from_persisted(
    saved: &HashMap<usize, PersistentFilterState>,
    idx: usize,
) -> DisplayState {
    let mut st = DisplayState::default();
    if let Some(p) = saved.get(&idx) {
        st.filter_active = false; // never auto-apply on (re)init
        st.temperature = p.temperature;
        st.brightness = p.brightness;
        st.contrast = p.contrast;
        st.saturation = p.saturation;
        st.r_gamma = p.r_gamma;
        st.g_gamma = p.g_gamma;
        st.b_gamma = p.b_gamma;
        st.mode = p.mode;
        st.icc_active = p.icc_active;
        st.active_icc_id = p.active_icc_id.clone();
        st.stacked = p.stacked;
        st.stack_preset_ids = p.stack_preset_ids.clone();
        st.icc_ramp = p.icc_ramp.as_ref().map(|r| {
            let mut arr = [[0u16; 256]; 3];
            for ch in 0..3.min(r.len()) {
                for (i, &v) in r[ch].iter().enumerate().take(256) {
                    arr[ch][i] = v;
                }
            }
            arr
        });
    }
    st
}

/// Ensure the per-display state vector exists and matches the actual number of
/// connected displays. Each display keeps its own independent filter state, so
/// switching monitors must not collapse onto a shared state.
///
/// This is critical: the frontend may call `get_filter_settings` (which triggers
/// this) before `get_displays` has populated `DISPLAY_DEVICES`. We therefore
/// lazily enumerate displays here and (re)size the state vector to the real
/// display count, preserving in-memory state for indexes that persist and only
/// defaulting for newly-added indexes.
pub(crate) fn ensure_display_states() {
    // Lazily enumerate displays so we know how many per-display states to keep.
    {
        let dev_lock = DISPLAY_DEVICES.lock().unwrap();
        if dev_lock.is_none() {
            drop(dev_lock);
            enumerate_displays_inner();
        }
    }

    let count = {
        let dev_lock = DISPLAY_DEVICES.lock().unwrap();
        dev_lock.as_ref().map(|d| d.len()).unwrap_or(1).max(1)
    };

    ensure_display_operation_locks(count);

    let mut lock = DISPLAY_STATES.lock().unwrap();
    match lock.as_mut() {
        // Already sized correctly — nothing to do.
        Some(states) if states.len() == count => {}
        // Resize: keep existing in-memory state, default only new indexes.
        Some(states) => {
            if states.len() > count {
                states.truncate(count);
            } else {
                let saved = load_all_filter_states();
                while states.len() < count {
                    let idx = states.len();
                    states.push(Mutex::new(display_state_from_persisted(&saved, idx)));
                }
            }
        }
        // First init.
        None => {
            let saved = load_all_filter_states();
            let states = (0..count)
                .map(|idx| Mutex::new(display_state_from_persisted(&saved, idx)))
                .collect::<Vec<_>>();
            *lock = Some(states);
        }
    }
}

/// 操作锁表维护：只增长、不截断。执行器会克隆 Arc 锁句柄，截断会在显示器数量
/// 减少再增加时于同一槽位创建新锁，破坏同槽位串行保证（新旧任务各持一把锁）。
/// 状态层仍有严格边界检查（with_state/submit/op_lock 对越界返回 None），
/// 锁存在不代表设备存在。生产与测试共用此函数，保证测试验证的正是生产逻辑。
pub(crate) fn grow_operation_locks(locks: &mut Vec<Arc<Mutex<()>>>, count: usize) {
    while locks.len() < count {
        locks.push(Arc::new(Mutex::new(())));
    }
}

fn ensure_display_operation_locks(count: usize) {
    let mut locks = DISPLAY_OPERATION_LOCKS.lock().unwrap();
    grow_operation_locks(&mut locks, count);
}

pub(crate) fn bump_operation_generation(state: &mut DisplayState) -> u64 {
    state.operation_generation = state.operation_generation.wrapping_add(1);
    if state.operation_generation == 0 {
        state.operation_generation = 1;
    }
    state.operation_generation
}

/// 协调层核心实现。所有方法都假定调用方按约定取锁：
/// - 状态锁（`states`）只在短暂修改/读取字段时持有，**绝不跨驱动调用或外部进程**；
/// - 显示器操作锁（`op_locks[i]`）串行化同一显示器的物理写屏；
/// - 锁顺序统一为「先操作锁 → 再短暂状态锁」，不存在反向嵌套。
impl<'a> DisplayOps<'a> {
    /// 短暂获取状态锁读取/修改单个显示器状态（不跨驱动调用）。
    /// **严格边界检查**：空集合或越界索引返回 `None`，不做夹取——
    /// 滤镜操作不能因索引失效而作用于另一台显示器。
    pub(crate) fn with_state<F, R>(&self, idx: usize, f: F) -> Option<R>
    where
        F: FnOnce(&mut DisplayState) -> R,
    {
        let lock = self.states.lock().unwrap();
        let states = lock.as_ref()?;
        let state = states.get(idx)?;
        let mut state = state.lock().unwrap();
        Some(f(&mut state))
    }

    /// **退出准入的原子边界**：在同一状态锁内先检查退出标志，通过后才允许
    /// 修改期望状态、递增版本并取得任务数据。返回 `None` 表示正在退出、意图被拒绝。
    ///
    /// cleanup 也在同一状态锁内置位退出标志，因此“检查退出 + 接受意图”整体原子，
    /// 不会出现“入口检查通过后、cleanup 已递增版本，本任务又递增更高版本”的竞态。
    pub(crate) fn submit<F, R>(&self, idx: usize, f: F) -> Option<R>
    where
        F: FnOnce(&mut DisplayState) -> R,
    {
        let lock = self.states.lock().unwrap();
        let states = lock.as_ref()?;
        let state = states.get(idx)?;
        if self.shutting_down.load(Ordering::SeqCst) {
            return None;
        }
        let mut state = state.lock().unwrap();
        Some(f(&mut state))
    }

    /// 退出第一步：在**同一状态锁保护下**置位退出标志并使所有已有任务失效。
    /// 返回每台显示器的新代号，供后续在操作锁内校验。
    pub(crate) fn begin_shutdown(&self) -> Vec<u64> {
        let lock = self.states.lock().unwrap();
        let states = lock.as_ref().expect("display states not initialized");
        // 先置标志：之后任何 submit 都会在本锁内看到它并拒绝新意图。
        self.shutting_down.store(true, Ordering::SeqCst);
        states
            .iter()
            .map(|state_mutex| {
                let mut state = state_mutex.lock().unwrap();
                state.filter_active = false;
                state.icc_active = false;
                state.active_icc_id = None;
                bump_operation_generation(&mut state)
            })
            .collect()
    }

    pub(crate) fn is_shutting_down(&self) -> bool {
        self.shutting_down.load(Ordering::SeqCst)
    }

    /// 取指定显示器的操作锁句柄（只增长不截断，避免截断时新旧锁并存）。
    /// 越界索引返回 `None`——调用方必须先确认目标显示器存在，不能静默夹取到最后一台。
    pub(crate) fn op_lock(&self, idx: usize) -> Option<Arc<Mutex<()>>> {
        let mut locks = self.op_locks.lock().unwrap();
        while locks.len() < self.count.max(1) {
            locks.push(Arc::new(Mutex::new(())));
        }
        locks.get(idx).cloned()
    }

    /// 版本化执行器：取得显示器操作锁后，**在锁内**复查版本与退出标志。
    /// `allow_during_shutdown == false` 的普通应用/关闭任务在退出期间会被拒绝；
    /// 退出恢复走 `allow_during_shutdown == true` 的内部路径，不被该检查拦截。
    pub(crate) fn run_if_current<F, R>(
        &self,
        idx: usize,
        expected_generation: u64,
        operation_name: &str,
        allow_during_shutdown: bool,
        operation: F,
    ) -> Result<RunResult<R>, String>
    where
        F: FnOnce() -> Result<R, String>,
    {
        // 越界索引：明确拒绝（不夹取到其他显示器）。
        let operation_lock = self
            .op_lock(idx)
            .ok_or_else(|| format!("{}[{}]: 显示器索引越界，已拒绝操作", operation_name, idx))?;
        let _guard = operation_lock.lock().unwrap();
        // 锁内复查：退出标志 + 当前版本。
        let shutting_down = self.is_shutting_down();
        let current_generation = self
            .with_state(idx, |state| state.operation_generation)
            .ok_or_else(|| format!("{}[{}]: 显示器状态不存在，已拒绝操作", operation_name, idx))?;
        if current_generation != expected_generation {
            log::info!(
                "{}[{}]: stale display operation skipped (expected={}, current={})",
                operation_name,
                idx,
                expected_generation,
                current_generation
            );
            return Ok(RunResult::SkippedStale);
        }
        if shutting_down && !allow_during_shutdown {
            return Err(format!(
                "{}[{}]: 应用正在退出，普通写屏任务被拒绝",
                operation_name, idx
            ));
        }
        Ok(RunResult::Executed(operation()?))
    }

    /// 使 ramps 槽位与显示器数量对齐（只增长）。
    fn ensure_ramps(&self) {
        let mut lock = self.ramps.lock().unwrap();
        while lock.len() < self.count.max(1) {
            lock.push(Mutex::new(None));
        }
    }

    /// 首次写屏前捕获原始 ramp。已有捕获则复用；捕获失败返回 Err（调用方必须中止应用）。
    /// 要求调用方已持有该显示器的操作锁。**不**做版本复查（慢操作；由
    /// [`DisplayOps::capture_if_current`] 在捕获完成后复查版本）。
    pub(crate) fn capture(&self, idx: usize) -> Result<(), String> {
        self.ensure_ramps();
        let slot = self.ramps.lock().unwrap();
        let Some(cell) = slot.get(idx) else {
            return Err(format!("capture_original_ramp[{}]: 无此显示器", idx));
        };
        let mut guard = cell.lock().unwrap();
        if guard.is_some() {
            return Ok(()); // 已捕获，复用；不重新捕获以免被已加过滤镜的 ramp 覆盖
        }
        match self.backend.read(idx) {
            Ok(ramp) => {
                log::info!(
                    "capture_original_ramp[{}]: 已捕获原始 gamma ramp（含用户 sRGB 校色）",
                    idx
                );
                *guard = Some(ramp);
                Ok(())
            }
            Err(e) => {
                // 捕获失败：不中止已有“可能被修改”的记录，也不继续写屏。
                log::error!(
                    "capture_original_ramp[{}]: 读取原始 ramp 失败，已中止应用: {}",
                    idx,
                    e
                );
                Err(format!(
                    "无法读取显示器 {} 的原始 gamma ramp，已中止应用: {}",
                    idx, e
                ))
            }
        }
    }

    /// 捕获 + 捕获后复查版本：捕获原始 ramp（如果尚未捕获），**完成后在操作锁内
    /// 复查版本与退出标志**——捕获是慢操作（GDI 读取/外部进程），期间可能被新的
    /// 关闭意图推进版本。版本已过期或正在退出时返回 `Skip`，调用方必须中止写屏。
    /// 要求调用方已持有该显示器的操作锁。
    pub(crate) fn capture_if_current(
        &self,
        idx: usize,
        expected_generation: u64,
        operation_name: &str,
    ) -> Result<CaptureOutcome, String> {
        self.capture(idx)?;
        let current_generation = self
            .with_state(idx, |s| s.operation_generation)
            .ok_or_else(|| format!("{}[{}]: 显示器状态不存在，已拒绝操作", operation_name, idx))?;
        if current_generation != expected_generation {
            log::info!(
                "{}[{}]: 捕获完成后版本已变化 (expected={}, current={})，中止写屏",
                operation_name,
                idx,
                expected_generation,
                current_generation
            );
            return Ok(CaptureOutcome::Skip);
        }
        if self.is_shutting_down() {
            log::info!("{}[{}]: 应用正在退出，捕获后中止写屏", operation_name, idx);
            return Ok(CaptureOutcome::Skip);
        }
        Ok(CaptureOutcome::Captured)
    }

    /// 读取保存的原始 ramp（副本，不移除）。
    pub(crate) fn peek_ramp(&self, idx: usize) -> Option<GammaRamp> {
        self.ensure_ramps();
        let slot = self.ramps.lock().unwrap();
        let cell = slot.get(idx)?;
        let guard = cell.lock().unwrap();
        *guard
    }

    /// 确认恢复成功后清除保存的原始 ramp。
    pub(crate) fn clear_ramp(&self, idx: usize) {
        self.ensure_ramps();
        let slot = self.ramps.lock().unwrap();
        if let Some(cell) = slot.get(idx) {
            *cell.lock().unwrap() = None;
        }
    }

    pub(crate) fn set_restore_pending(&self, idx: usize, pending: bool) {
        self.with_state(idx, |s| s.restore_pending = pending);
    }

    /// 协调层落屏入口：在调用**可能修改屏幕**的后端操作前置位 restore_pending。
    /// 即使写屏失败也保留 true（可能已部分修改），仅在确认恢复成功后清除。
    pub(crate) fn apply_icc(&self, idx: usize, path: &Path) -> Result<(), String> {
        self.set_restore_pending(idx, true);
        self.backend.apply_icc(idx, path)
    }

    /// 应用本次生成的临时 ICC，结束后清理该临时文件（外部进程已退出，安全）。
    pub(crate) fn apply_generated_icc(&self, idx: usize, path: &Path) -> Result<(), String> {
        let result = self.apply_icc(idx, path);
        if let Err(e) = std::fs::remove_file(path) {
            if e.kind() != std::io::ErrorKind::NotFound {
                log::warn!("临时 ICC 文件清理失败 '{}': {}", path.display(), e);
            }
        }
        result
    }

    /// 恢复显示器。要求调用方已持有该显示器的操作锁（因此锁内判断 pending / ramp）。
    /// 越界索引返回 Err（不夹取到其他显示器）。
    pub(crate) fn restore(&self, idx: usize) -> Result<RestoreOutcome, String> {
        let pending = self
            .with_state(idx, |s| s.restore_pending)
            .ok_or_else(|| format!("restore[{}]: 显示器状态不存在，已拒绝操作", idx))?;
        if let Some(ramp) = self.peek_ramp(idx) {
            // 写回可能修改屏幕：在底层调用前置位待恢复标记，失败也保留（可能已部分修改）。
            self.set_restore_pending(idx, true);
            return match self.backend.write(idx, &ramp) {
                Ok(()) => {
                    // 确认恢复成功后才删除原始 ramp、清除待恢复标记。
                    self.clear_ramp(idx);
                    self.set_restore_pending(idx, false);
                    log::info!("restore[{}]: 已精确恢复应用前的原始 gamma ramp", idx);
                    Ok(RestoreOutcome::Restored)
                }
                Err(e) => {
                    // 写回失败：保留原始 ramp 与 restore_pending 供重试。不自动用 xcalib -c
                    // 清成线性——那不等于恢复用户原来的校色，不能据此报“恢复成功”。
                    log::error!(
                        "restore[{}]: 精确恢复失败，保留原始 ramp 供重试: {}",
                        idx,
                        e
                    );
                    Err(e)
                }
            };
        }
        if pending {
            // 待恢复但无原始 ramp：只能降级线性清除。同样在调用前保留标记，失败可重试。
            self.set_restore_pending(idx, true);
            log::warn!("restore[{}]: 无原始 ramp，降级用线性清除兜底", idx);
            return match self.backend.clear(idx) {
                Ok(()) => {
                    self.set_restore_pending(idx, false);
                    Ok(RestoreOutcome::DegradedCleared)
                }
                // 清除失败（含系统关机/注销时跳过外部进程）：标记保留，
                // 调用方/cleanup 必须将其计入失败，不得当作清除成功。
                Err(e) => Err(e),
            };
        }
        // 从未修改过该显示器：无事可做，不写屏。
        Ok(RestoreOutcome::NothingToDo)
    }

    /// 退出清理：先在同一状态锁内禁止新意图并使旧任务失效，再逐台取操作锁、
    /// **在锁内**判断并执行恢复。不持状态锁等待操作锁或外部进程。
    /// 返回各显示器恢复的汇总计数（调用方可用于观测；失败计数不得计入 restored/degraded）。
    pub(crate) fn cleanup(&self) -> CleanupSummary {
        let cleanup_generations = self.begin_shutdown();
        let num_displays = cleanup_generations.len();
        let mut summary = CleanupSummary::default();

        for (i, gen) in cleanup_generations.iter().enumerate().take(num_displays) {
            // 迭代索引来自 begin_shutdown 返回的长度，恒有效；仍防御性处理 None。
            let operation_lock = self.op_lock(i);
            let Some(operation_lock) = operation_lock else {
                log::error!("cleanup[{}]: 操作锁不存在，跳过该显示器恢复", i);
                summary.failed += 1;
                continue;
            };
            let _guard = operation_lock.lock().unwrap();
            // 已在操作锁内：退出期间不应再有普通任务递增版本（submit 已拒绝）。
            // 若仍观察到版本变化，不能当作“已清理”，而是继续在本锁内恢复。
            let current_generation = self
                .with_state(i, |s| s.operation_generation)
                .unwrap_or(u64::MAX); // 状态缺失视为异常版本，仍尝试恢复（restore 会报错）
            if current_generation != *gen {
                log::error!(
                    "cleanup[{}]: 意外版本变化 ({} -> {})，仍在本锁内执行恢复",
                    i,
                    *gen,
                    current_generation
                );
            }
            match self.restore(i) {
                Ok(RestoreOutcome::Restored) => summary.restored += 1,
                Ok(RestoreOutcome::DegradedCleared) => summary.degraded += 1,
                Ok(RestoreOutcome::NothingToDo) => summary.idle += 1,
                Err(e) => {
                    // 恢复失败：restore_pending 保留 true，不声称已恢复。
                    log::error!("cleanup[{}]: 恢复失败，保留待恢复标记: {}", i, e);
                    summary.failed += 1;
                }
            }
        }
        log::info!(
            "cleanup: restored={} degraded={} idle={} failed={}",
            summary.restored,
            summary.degraded,
            summary.idle,
            summary.failed
        );
        summary
    }
}

/// 退出准入的快速检查（入口提前拒绝，优化体验）。
/// **权威检查在 [`DisplayOps::submit`] 的状态锁内**，此处不能代替它。
pub(crate) fn ensure_not_shutting_down() -> Result<(), String> {
    if SHUTTING_DOWN.load(Ordering::SeqCst) {
        return Err("应用正在退出，已拒绝新的滤镜操作".to_string());
    }
    Ok(())
}

/// 提交意图的统一入口：在状态锁内检查退出标志，通过后才修改状态 + 递增版本。
pub(crate) fn submit_intent<F, R>(idx: usize, f: F) -> Result<R, String>
where
    F: FnOnce(&mut DisplayState) -> R,
{
    global_ops()
        .submit(idx, f)
        .ok_or_else(|| "应用正在退出，已拒绝新的滤镜操作".to_string())
}

pub(crate) fn with_display_state<F, R>(idx: usize, f: F) -> R
where
    F: FnOnce(&mut DisplayState) -> R,
{
    ensure_display_states();
    let lock = DISPLAY_STATES.lock().unwrap();
    let states = lock.as_ref().unwrap();
    let idx = idx.min(states.len() - 1);
    let mut state = states[idx].lock().unwrap();
    f(&mut state)
}

/// 当前连接的显示器数量（与 DISPLAY_STATES 键位一致，至少为 1）。
fn display_count() -> usize {
    DISPLAY_DEVICES
        .lock()
        .unwrap()
        .as_ref()
        .map(|d| d.len())
        .unwrap_or(1)
        .max(1)
}

/// 条件开启：在**单一状态锁闭包内**完成「当前未开启 → 置开启 → 递增版本」三件事。
/// 返回 `Some(新版本)`：本任务赢得开启权，可据此登记归属并派发版本化应用；
/// 返回 `None`：正在退出，或用户已在锁外预检查之后、本提交之前手动开启（版本已被
/// 推进）——资格不成立时**不创建有效自动归属，也不覆盖手动意图**。
/// 自动登记控制锁 + 控制状态：关闭命令与自动开启/登记共享的同步边界。
/// 控制状态（enabled + generation）的读取、修改和登记遵守**同一把锁边界**——
/// 锁外读取的 bool/代次快照不作为锁内依据。锁内不得等待物理恢复或跨 await。
pub(crate) fn auto_registration_guard() -> std::sync::MutexGuard<'static, AutoControlState> {
    static STATE: std::sync::Mutex<AutoControlState> = std::sync::Mutex::new(AutoControlState {
        enabled: false,
        generation: 0,
    });
    STATE.lock().unwrap()
}

/// 自动控制状态（由 auto_registration_guard 保护）。
pub(crate) struct AutoControlState {
    pub enabled: bool,
    pub generation: u64,
}

/// 自动开启入口：在**同一次控制锁持有**内完成「锁内读取 enabled → 锁内比较
/// generation 与 expected → 条件开启 → 登记归属」——**控制锁保持到归属登记完成
/// 之后才释放**，防止「检查通过 → 关闭命令清除归属 → 旧任务再登记」的窗口。
/// `expected_generation` 是调用方轮询线程启动时获得的代次，在锁内与实际当前代次
/// 比较——关闭后重开时旧代次即使当前 enabled=true 也会被拒绝。
/// 返回 `(display_idx, session, operation_generation)`：登记成功；
/// 返回 `None`：功能已关闭/代次已过期/滤镜已开启/正在退出——不创建归属、不写屏。
pub(crate) fn auto_register_owned(
    idx: usize,
    expected_generation: u64,
    session_counter: &AtomicU64,
    slot: &AutoOwnershipSlot,
) -> Option<(usize, u64, u64)> {
    let guard = auto_registration_guard();
    auto_register_owned_with(
        guard,
        idx,
        expected_generation,
        session_counter,
        slot,
        &global_ops(),
        display_topology,
        None,
    )
}

/// 可测试变体：对注入的控制状态锁、DisplayOps 与拓扑查询执行（生产在全局控制锁内
/// 调用并传全局实例；测试传独立实例）。**测试路径内部不得隐式调用 global_ops() 或
/// 全局设备表。**
/// 控制锁保持到条件开启与归属登记**完成之后**才释放；锁内短暂取得状态锁/归属锁，
/// 不跨物理写屏或 await。
/// `before_enable` 测试钩子：在条件开启前于控制锁内调用（生产传 None）。
#[allow(clippy::too_many_arguments)]
pub(crate) fn auto_register_owned_with(
    guard: std::sync::MutexGuard<'_, AutoControlState>,
    idx: usize,
    expected_generation: u64,
    session_counter: &AtomicU64,
    slot: &AutoOwnershipSlot,
    ops: &DisplayOps,
    topology: impl FnOnce(usize) -> Option<(String, usize)>,
    before_enable: Option<Box<dyn FnOnce() + Send>>,
) -> Option<(usize, u64, u64)> {
    if !guard.enabled {
        return None;
    }
    if guard.generation != expected_generation {
        return None;
    }
    // 测试钩子：交错测试在条件开启前暂停登记（仍持控制锁）。
    if let Some(hook) = before_enable {
        hook();
    }
    // 条件开启：同一状态锁闭包内「当前未开启 → 置开启 → 递增版本」。
    // 注意：仍在控制锁持有中——关闭命令需等到登记完成才能取得控制锁。
    let operation_generation = conditional_set_active_with(ops, idx, true)?;
    let session = session_counter.fetch_add(1, Ordering::Relaxed) + 1;
    let (device_name, display_count) = topology(idx).unwrap_or_else(|| (String::new(), 1));
    *slot.lock().unwrap() = Some(AutoOwnership {
        session,
        display_idx: idx,
        device_name,
        display_count,
        operation_generation,
        state: AutoSessionState::Applying,
        restore_generation: None,
    });
    drop(guard); // 控制锁在登记完成后释放；物理应用在锁外执行。
    Some((idx, session, operation_generation))
}

/// 开关命令的锁内状态更新：**在同一控制锁边界内**检查当前状态 → 更新 enabled 与
/// generation（旧代次失效）→ 关闭时处置归属。返回 `(keep_restoring, new_generation)`：
/// keep_restoring 表示存在 Restoring 归属（调用方应安排恢复重试，锁外执行）；
/// new_generation 供开启分支启动新轮询线程。若开关状态未变化，返回 None。
pub(crate) fn auto_update_control_state(
    slot: &AutoOwnershipSlot,
    enabled: bool,
) -> Option<(bool, u64)> {
    let guard = auto_registration_guard();
    auto_update_control_state_with(guard, slot, enabled)
}

/// 可测试变体：对注入的控制状态锁执行（生产在全局控制锁内调用；测试用独立
/// Mutex<AutoControlState> 驱动，执行与生产共用的状态更新逻辑）。
pub(crate) fn auto_update_control_state_with(
    mut guard: std::sync::MutexGuard<'_, AutoControlState>,
    slot: &AutoOwnershipSlot,
    enabled: bool,
) -> Option<(bool, u64)> {
    if guard.enabled == enabled {
        return None;
    }
    let mut new_generation = guard.generation.wrapping_add(1);
    if new_generation == 0 {
        new_generation = 1;
    }
    guard.enabled = enabled;
    guard.generation = new_generation;
    let keep_restoring = {
        let mut ownership = slot.lock().unwrap();
        match ownership.as_ref() {
            Some(rec) if rec.state == AutoSessionState::Restoring => true,
            _ => {
                *ownership = None;
                false
            }
        }
    };
    Some((keep_restoring, new_generation))
}

/// 轮询线程启动时读取当前控制代次（锁内读取，用于与 expected 后续比较）。
pub(crate) fn auto_current_generation() -> u64 {
    auto_registration_guard().generation
}

/// 条件开启的可测试变体：对注入的 DisplayOps 实例执行（测试用独立上下文驱动）。
pub(crate) fn conditional_set_active_with(
    ops: &DisplayOps,
    idx: usize,
    active: bool,
) -> Option<u64> {
    ops.submit(idx, |s| {
        if s.filter_active == active {
            return None;
        }
        s.filter_active = active;
        Some(bump_operation_generation(s))
    })
    .flatten()
}

pub(crate) fn get_active_index() -> usize {
    let idx = ACTIVE_DISPLAY_INDEX.load(Ordering::SeqCst);
    ensure_display_states();
    let lock = DISPLAY_STATES.lock().unwrap();
    let states = lock.as_ref().unwrap();
    idx.min(states.len() - 1)
}
