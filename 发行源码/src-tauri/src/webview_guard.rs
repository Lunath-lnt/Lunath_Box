//! 主窗口 WebView 卡死检测（只重载一次，绝不重建窗口、绝不重启进程）
//!
//! 背景（#35）：客户端跑一段时间后整窗变白 —— DOM、布局、前端脚本都还活着，
//! 只是不再绘制。前端那侧已经改成「只有 Rust、页面、焦点三方都确认隐藏才暂停绘制」，
//! 但只靠前端自证清白不够稳：
//!   1. 用任务栏 / Alt+Tab / 退出全屏游戏唤回窗口时，WebView2 不一定会发
//!      visibilitychange，Rust 侧的 MAIN_WINDOW_VISIBLE 会一直停在「隐藏」，
//!      前端也就永远等不到那句「你回来了」；
//!   2. 渲染进程真崩了（#32 那类 WebView2 运行时异常）时，前端一行代码都跑不了，
//!      任何前端兜底都是空的。
//!
//! 所以这里在 Rust 侧补两件事，另加一条只留痕的主线程探针：
//!   - 每 2 秒读一次 OS 的真实可见性回灌 emit_main_visibility，让前端拿到正确状态；
//!   - 前端每 5 秒打一次心跳（webview_beat，附带页面自报可见性 / 是否正在编辑）。
//!     心跳只用于诊断，不因为单纯超时就重载页面；
//!   - 订阅 WebView2 ProcessFailed：GPU、帧渲染、工具 / 沙箱进程退出属于 Chromium
//!     自己会重建的正常生命周期；只有主渲染进程以异常原因 / 非零退出码退出，且宽限期
//!     内没有恢复心跳、窗口可见并聚焦时，才最多重载一次页面。
//!
//! 边界（v13.3.0 定稿：程序任何时候都不能自己重启自己或重建窗口）：
//!   - 窗口未获焦点、被隐藏、最小化 → 一律不算卡死，什么都不做。前端心跳在失焦时会暂停，
//!     不加这条就会把后台窗口误判成卡死；
//!   - 同一次主渲染进程异常只重载一次；重载后心跳仍不回来就只记
//!     一条日志，不循环重载；
//!   - 两次自动重载之间至少间隔 RELOAD_COOLDOWN_MS；
//!   - 进程失败事件做防抖，崩溃前页面正在编辑时使用更长宽限期，避免把瞬时重建或
//!     正在输入的状态误当成需要立刻刷新的故障。

use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU32, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// 前端心跳间隔
const HEARTBEAT_INTERVAL_MS: u64 = 5_000;
/// 心跳停摆多久记录一次诊断日志（前端 5 秒一跳，这里留 6 跳余量）
const HEARTBEAT_TIMEOUT: u64 = 30_000;
/// 页面自己说"我处于隐藏态"时（最小化 / 托盘）定时器会被 Chromium 压到分钟级，
/// 心跳断然是正常的，判卡死要宽松得多。
const HEARTBEAT_TIMEOUT_HIDDEN: u64 = 150_000;
/// 看门狗节奏（同时承担可见性真相轮询）
const TICK: Duration = Duration::from_millis(2_000);
/// 只守这一个窗口（其余窗口的心跳一律不收，见 `webview_beat`）
const MAIN_LABEL: &str = "main";
/// 一次 tick 实际间隔超过这个数就认定系统休眠过（线程 Sleep 在休眠期间不计时，
/// 醒来后"安静时长"会算出好几个小时，不误判就会在每次唤醒时白白重载一次页面）
const SUSPECT_SUSPEND: Duration = Duration::from_millis(60_000);
/// 两次自动重载之间的最小间隔：页面反复异常时最多 10 分钟重载一次，不会循环重载
const RELOAD_COOLDOWN_MS: u64 = 10 * 60_000;
/// 重载之后给页面多久把心跳发回来；过了还没有就只记日志，不再做任何事
const RELOAD_VERIFY_MS: u64 = 20_000;
/// 进程失败回调的防抖窗口：同一轮异常在短时间内可能重复上报
const PROCESS_FAILURE_DEBOUNCE_MS: u64 = 1_500;
/// 主渲染进程异常退出后，先给 WebView2 自恢复和页面补发心跳的时间
const CRASH_RECOVERY_GRACE_MS: u64 = 6_000;
/// 崩溃前用户正在编辑时延长观察窗口，避免打断输入状态
const CRASH_RECOVERY_GRACE_EDITING_MS: u64 = 15_000;
/// 至少连续收到两次新心跳才确认主页面已经恢复，排除退出前在途的一次心跳
const RECOVERY_CONFIRM_BEATS: u64 = 2;
/// WebView2 ProcessFailedKind 数值（与 webview2-com 绑定一致）
const KIND_BROWSER_PROCESS_EXITED: i32 = 0;
const KIND_RENDER_PROCESS_EXITED: i32 = 1;
/// WebView2 ProcessFailedReason 数值（与 webview2-com 绑定一致）
const REASON_UNRESPONSIVE: i32 = 1;
const REASON_TERMINATED: i32 = 2;
const REASON_PROFILE_DELETED: i32 = 6;
/// Ctrl+C 结束进程不是渲染崩溃
const STATUS_CONTROL_C_EXIT: i32 = 0xC000013A_u32 as i32;
/// 主线程探针节奏
const STALL_TICK: Duration = Duration::from_millis(2_000);
/// 主线程多久没回话就记一笔：Windows 大约 5 秒才给窗口挂"未响应"，
/// 但 1 秒已经足够让用户觉得卡，所以从 1.2 秒开始留痕。
const STALL_WARN: Duration = Duration::from_millis(1_200);
/// 单次要等多久就认定主线程彻底不动了
const STALL_DEAD: Duration = Duration::from_millis(10_000);
/// 探针两轮之间超过这个间隔同样按"休眠唤醒"处理，不把睡眠时长算成卡顿时长
const STALL_SUSPECT_SUSPEND: Duration = Duration::from_millis(60_000);

/// 前端最近一次心跳时刻（Unix 毫秒），只有 webview_beat 会写
static LAST_BEAT_MS: AtomicU64 = AtomicU64::new(0);
/// 前端心跳序号：用于区分崩溃前在途心跳与崩溃后的恢复心跳
static LAST_BEAT_SEQ: AtomicU64 = AtomicU64::new(0);
/// 最近一次心跳时页面自报的可见性（true = 页面说自己可见）
static LAST_BEAT_VISIBLE: AtomicU32 = AtomicU32::new(1);
/// 最近一次心跳时用户是否正在输入 / 编辑
static LAST_BEAT_EDITING: AtomicBool = AtomicBool::new(false);
/// 宽限截止时间：启动瞬间、以及窗口刚从托盘唤回时，心跳天然陈旧，不能当卡死算
static GRACE_UNTIL_MS: AtomicU64 = AtomicU64::new(0);
/// 最近一次自动重载的时刻（Unix 毫秒），0 = 本进程还没重载过
static LAST_AUTO_RELOAD_MS: AtomicU64 = AtomicU64::new(0);
/// 自动重载那一刻的心跳序号
static RELOAD_BASE_BEAT_SEQ: AtomicU64 = AtomicU64::new(0);
/// 这一次卡死已经重载过一次（心跳恢复后清零）
static RELOAD_USED: AtomicBool = AtomicBool::new(false);
/// 「重载后仍没恢复」「冷却中不重载」这两句只说一次，别刷日志
static RELOAD_GAVE_UP_LOGGED: AtomicBool = AtomicBool::new(false);
static RELOAD_COOLDOWN_LOGGED: AtomicBool = AtomicBool::new(false);
/// 最近一次被接受的主渲染进程异常事件时刻（防抖）
static LAST_PROCESS_FAILURE_AT_MS: AtomicU64 = AtomicU64::new(0);
/// 已收到主渲染进程异常退出信号，等待确认是否自行恢复
static PENDING_RENDERER_CRASH: AtomicBool = AtomicBool::new(false);
static CRASH_BASE_BEAT_SEQ: AtomicU64 = AtomicU64::new(0);
static CRASH_DETECTED_AT_MS: AtomicU64 = AtomicU64::new(0);
static CRASH_WAS_EDITING: AtomicBool = AtomicBool::new(false);
static CRASH_REASON: AtomicI32 = AtomicI32::new(0);
static CRASH_EXIT_CODE: AtomicI32 = AtomicI32::new(0);
/// 主线程探针：主线程实际执行到第几轮（由投进消息循环的空任务写）
static STALL_PONG: AtomicU64 = AtomicU64::new(0);
/// 只报"第一次"发现的彻底卡死，恢复前不重复刷屏
static STALL_REPORTED: AtomicBool = AtomicBool::new(false);
/// 最近一条进入 IPC 的命令名与时刻（lib.rs 的 invoke_handler 每条命令进来时记一笔）。
/// 只给主线程探针报卡死时用：否则日志里只有"卡了多久"，看不出卡在哪条命令上。
static LAST_INVOKE: Mutex<Option<(String, std::time::Instant)>> = Mutex::new(None);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProcessFailureClass {
    /// 整个浏览器进程退出，Reload 不可能恢复，只留日志
    BrowserGone,
    /// Chromium 自己负责重建 / 无响应等非主渲染崩溃，不自动重载
    RuntimeManaged,
    /// 主渲染进程以异常原因和非正常退出码退出，进入恢复确认窗口
    RendererCrashCandidate { exit_code: i32 },
}

fn classify_process_failure(kind: i32, reason: i32, exit_code: i32) -> ProcessFailureClass {
    if kind == KIND_BROWSER_PROCESS_EXITED {
        return ProcessFailureClass::BrowserGone;
    }
    if kind != KIND_RENDER_PROCESS_EXITED {
        // GPU / 帧渲染 / 工具 / 沙箱等子进程由 WebView2 自行重建，绝不据此刷新整个页面。
        return ProcessFailureClass::RuntimeManaged;
    }
    if matches!(
        reason,
        REASON_TERMINATED | REASON_UNRESPONSIVE | REASON_PROFILE_DELETED
    ) {
        return ProcessFailureClass::RuntimeManaged;
    }
    if exit_code == 0 || exit_code == STATUS_CONTROL_C_EXIT {
        return ProcessFailureClass::RuntimeManaged;
    }
    ProcessFailureClass::RendererCrashCandidate { exit_code }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CrashRecoveryState {
    Recovered,
    Waiting,
    Unrecovered,
}

fn crash_recovery_state(
    recovered_beats: u64,
    elapsed_ms: u64,
    since_last_recovery_beat_ms: Option<u64>,
    editing_at_crash: bool,
) -> CrashRecoveryState {
    if recovered_beats >= RECOVERY_CONFIRM_BEATS {
        return CrashRecoveryState::Recovered;
    }
    let grace = if editing_at_crash {
        CRASH_RECOVERY_GRACE_EDITING_MS
    } else {
        CRASH_RECOVERY_GRACE_MS
    };
    if elapsed_ms < grace {
        return CrashRecoveryState::Waiting;
    }
    // 只有一次心跳时可能是退出前在途消息，也可能是窗口刚恢复后的首跳；
    // 无论距崩溃多久，都从这次心跳起再观察一个完整心跳周期。
    if recovered_beats == 1 {
        if since_last_recovery_beat_ms
            .map(|age| age < HEARTBEAT_INTERVAL_MS)
            .unwrap_or(false)
        {
            return CrashRecoveryState::Waiting;
        }
    }
    CrashRecoveryState::Unrecovered
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ReloadGate {
    Allow,
    AlreadyUsed,
    Cooldown,
}

fn reload_gate(reload_used: bool, has_previous_reload: bool, since_last_reload_ms: u64) -> ReloadGate {
    if reload_used {
        return ReloadGate::AlreadyUsed;
    }
    if has_previous_reload && since_last_reload_ms < RELOAD_COOLDOWN_MS {
        return ReloadGate::Cooldown;
    }
    ReloadGate::Allow
}

fn should_accept_process_failure(
    now: u64,
    pending: bool,
    last_event_ms: u64,
    debounce_ms: u64,
) -> bool {
    if pending {
        return false;
    }
    last_event_ms == 0 || now.saturating_sub(last_event_ms) >= debounce_ms
}

fn failure_reason_label(reason: i32) -> &'static str {
    match reason {
        0 => "未知原因",
        1 => "无响应",
        2 => "被终止",
        3 => "崩溃",
        4 => "启动失败",
        5 => "内存不足",
        6 => "配置被删除",
        _ => "未分类原因",
    }
}

fn format_exit_code(exit_code: i32) -> String {
    format!("0x{:08X} ({exit_code})", exit_code as u32)
}

fn renderer_crash_reason(reason: i32, exit_code: i32) -> String {
    format!(
        "主 WebView 渲染进程异常退出（原因：{}，退出码：{}）且宽限期内未恢复",
        failure_reason_label(reason),
        format_exit_code(exit_code)
    )
}

fn clear_pending_crash() {
    PENDING_RENDERER_CRASH.store(false, Ordering::SeqCst);
}

/// 每条 IPC 命令进入处理前记一笔名字与时刻，供主线程探针报卡死时回查。
pub(crate) fn note_invoke(command: &str) {
    if let Ok(mut slot) = LAST_INVOKE.lock() {
        *slot = Some((command.to_string(), std::time::Instant::now()));
    }
}

/// 「最近一条命令」的日志片段
fn last_invoke_desc() -> String {
    let snapshot = LAST_INVOKE
        .lock()
        .ok()
        .and_then(|slot| slot.as_ref().map(|(name, at)| (name.clone(), at.elapsed())));
    match snapshot {
        Some((name, ago)) => format!("最近一条命令 {name}（{} 秒前进入）", ago.as_secs()),
        None => "启动后还没有收到过命令".to_string(),
    }
}

/// 给 Tauri 的命令处理器套一层：每条命令进来先记下名字，
/// 主线程探针报卡死时据此打出「卡在哪条命令上」（见 last_invoke_desc）。
pub(crate) fn log_invokes<R: tauri::Runtime>(
    handler: impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    move |invoke| {
        note_invoke(invoke.message.command());
        handler(invoke)
    }
}

/// 前端心跳：App.tsx 每 5 秒调一次，附带页面自报的可见性。
/// 心跳仅用于诊断；真正的重载只由主渲染进程异常退出且未恢复触发。
///
/// 只认主窗口的心跳。`App.tsx` 在 `/tray-menu`、`/desktop-lyrics`、`/mood` 这些独立窗口路由上
/// 会在心跳 `useEffect` 之前就 early-return，所以现状是"只有主窗口会跳"；但这条靠的是前端路由
/// 结构，将来谁把那几个 effect 挪到 early-return 之前、或者新增一个复用 App 根的窗口，
/// `LAST_BEAT_MS`（进程级单值）就会被别人的心跳顶住，看门狗从此判不出主窗口卡死。
/// 所以在后端把门：非 `main` 的心跳一律不收。窗口标签由 Tauri 从 IPC 请求里带进来
/// （`CommandArg for WebviewWindow` 走 `command.message.webview()`），前端伪造不了。
/// `page_visible` 用 Option 接，前端漏传参数时不至于让命令反序列化失败。
#[tauri::command]
pub fn webview_beat(
    window: tauri::WebviewWindow,
    page_visible: Option<bool>,
    editing: Option<bool>,
) {
    if window.label() != MAIN_LABEL {
        return;
    }
    LAST_BEAT_MS.store(now_ms(), Ordering::Relaxed);
    LAST_BEAT_VISIBLE.store(
        if page_visible.unwrap_or(true) { 1 } else { 0 },
        Ordering::Relaxed,
    );
    LAST_BEAT_EDITING.store(editing.unwrap_or(false), Ordering::Relaxed);
    LAST_BEAT_SEQ.fetch_add(1, Ordering::SeqCst);
}

/// 启动守护线程并挂上 WebView2 进程异常订阅。在主窗口创建之后调用（setup 里）。
pub fn init(app: &tauri::AppHandle) {
    let now = now_ms();
    GRACE_UNTIL_MS.store(now + HEARTBEAT_TIMEOUT * 2, Ordering::Relaxed);

    let handle = app.clone();
    std::thread::spawn(move || watchdog(handle));

    let handle = app.clone();
    std::thread::spawn(move || stall_watch(handle));

    watch_process_failures(app);
}

/// 主线程卡死探针。
///
/// 为什么要单独量这个：Tauri 只把 `async fn` 命令放到运行时线程，非 async 命令是
/// 在**主线程**上内联执行的（tauri-macros 的 body_blocking 直接调用函数本体）。
/// 本项目还有一批命令必须是同步的（rfd 文件对话框要求在拥有消息循环的线程上弹），
/// 于是一条慢命令 —— WMI、NVAPI、子进程 `.output()`、大文件读写 —— 都会让消息循环
/// 停摆，窗口在用户眼里就是"未响应"，而日志里什么都看不到，只能靠"重启一次就好了"
/// 猜。这条探针每 2 秒往主线程投一个空任务并等它执行：等到的时间就是主线程
/// 当时被占住的时长，概率性卡死从此变成一个可以查的数字。
fn stall_watch(app: tauri::AppHandle) {
    use std::time::Instant;

    let mut round: u64 = 0;
    let mut last_issue = Instant::now();
    loop {
        std::thread::sleep(STALL_TICK);

        // 和看门狗同一套休眠判据：整机睡过一觉不能算成主线程卡死
        let since_last = last_issue.elapsed();
        last_issue = Instant::now();
        if since_last > STALL_SUSPECT_SUSPEND {
            continue;
        }

        round += 1;
        let issued = round;
        if app
            .run_on_main_thread(move || {
                STALL_PONG.store(issued, Ordering::SeqCst);
            })
            .is_err()
        {
            return; // 应用正在退出，消息循环已经不收了
        }

        let t0 = Instant::now();
        while STALL_PONG.load(Ordering::SeqCst) != issued && t0.elapsed() < STALL_DEAD {
            std::thread::sleep(Duration::from_millis(50));
        }
        let waited = t0.elapsed();
        if waited < STALL_WARN {
            STALL_REPORTED.store(false, Ordering::SeqCst);
            continue;
        }

        // 窗口可见时卡住才是用户能看见的"未响应"，把可见性一起记下来便于分诊
        let visible = crate::MAIN_WINDOW_VISIBLE.load(Ordering::SeqCst);
        if waited >= STALL_DEAD {
            if !STALL_REPORTED.swap(true, Ordering::SeqCst) {
                log::error!(
                    "[stall] 主线程超过 {} 秒没处理消息（窗口可见={}）：\
                     多半是一条同步命令占住了消息循环，请对照这个时间点看用户在开哪个页面；{}",
                    STALL_DEAD.as_secs(),
                    visible,
                    last_invoke_desc()
                );
            }
        } else {
            STALL_REPORTED.store(false, Ordering::SeqCst);
            log::warn!(
                "[stall] 主线程被占住 {}ms 未处理消息（窗口可见={}）；{}",
                waited.as_millis(),
                visible,
                last_invoke_desc()
            );
        }
    }
}

fn watchdog(app: tauri::AppHandle) {
    use std::time::Instant;
    use tauri::Manager;

    let mut prev_visible = crate::MAIN_WINDOW_VISIBLE.load(Ordering::SeqCst);
    let mut last_tick = Instant::now();
    let mut heartbeat_stall_logged = false;
    loop {
        std::thread::sleep(TICK);

        // 系统休眠时线程跟着冻住，醒来后第一拍的间隔会是"睡了多久"，
        // 这时的心跳必然是睡着前的旧值 —— 先重给宽限，别把唤醒当成卡死去重载。
        let tick_gap = last_tick.elapsed();
        last_tick = Instant::now();
        if tick_gap > SUSPECT_SUSPEND {
            GRACE_UNTIL_MS.store(now_ms() + HEARTBEAT_TIMEOUT, Ordering::Relaxed);
            log::info!(
                "[webview-guard] 距上一拍 {} 秒，判定为休眠唤醒，已重给宽限",
                tick_gap.as_secs()
            );
            continue;
        }

        let Some(win) = app.get_webview_window(MAIN_LABEL) else {
            continue; // 主窗口还没建出来或已经销毁：没有可守护的对象
        };

        // 1) OS 的真实可见性。最小化时 Win32 的 IsWindowVisible 依旧返回 true，
        //    必须两个都看；这是任务栏/Alt+Tab/退全屏唤回窗口的唯一可靠信号。
        let visible = win.is_visible().unwrap_or(true) && !win.is_minimized().unwrap_or(false);
        // 每拍都做一次档位对齐：apply_power_state 是幂等的（档位一致时一个系统调用都不发），
        // 而可见性边沿一旦丢了，EcoQoS 小绿叶会一直挂在"开启"上 —— 整个界面被系统压到
        // 最低能效档，用户看到的就是"点什么都没反应，重启才好"。这里就是那个自愈点。
        crate::apply_power_state(&app, visible);
        // 判据不是"这拍和上拍不一样"，而是"OS 真相和进程自记的状态不一样"：
        // hide()/show() 那些路径会把 MAIN_WINDOW_VISIBLE 写成与真实窗口状态相反的值，
        // 而窗口可能长时间不产生变化沿 —— 那样 EcoQoS 小绿叶和 WebView 内存 LOW 就永久
        // 挂在"隐藏"档上（实测可见窗口被卡在"开启"后再没有"关闭"），用户侧就是操作卡顿；
        // 前端拿不到那句"你回来了"，也正是白屏卡死的另一半原因。
        let stale = crate::MAIN_WINDOW_VISIBLE.load(Ordering::SeqCst) != visible;
        if stale {
            // 这条就是"概率性未响应"的现场证据：只要出现过，说明边沿真的丢过。
            log::warn!(
                "[webview-guard] 自记可见性({})与窗口真实状态({})不一致，按真实状态纠正档位",
                !visible,
                visible
            );
        }
        if visible != prev_visible || stale {
            prev_visible = visible;
            crate::emit_main_visibility(&app, visible);
            if visible {
                // 刚唤回：隐藏期间 Chromium 把定时器节流到分钟级，心跳必然是旧的，先给宽限
                GRACE_UNTIL_MS.store(now_ms() + HEARTBEAT_TIMEOUT, Ordering::Relaxed);
            }
        }

        // 2) 上一次自动重载之后心跳回来了：这一轮结束，复位「只重载一次」。
        let beat = LAST_BEAT_MS.load(Ordering::Acquire);
        let beat_seq = LAST_BEAT_SEQ.load(Ordering::SeqCst);
        if RELOAD_USED.load(Ordering::SeqCst)
            && beat_seq > RELOAD_BASE_BEAT_SEQ.load(Ordering::SeqCst)
        {
            RELOAD_USED.store(false, Ordering::Relaxed);
            RELOAD_GAVE_UP_LOGGED.store(false, Ordering::Relaxed);
            clear_pending_crash();
            log::info!("[webview-guard] 页面心跳已恢复");
        }

        let focused = win.is_focused().unwrap_or(false);
        let now = now_ms();

        // 3) 主渲染进程异常退出后先等恢复确认。只有窗口可见且聚焦、宽限期已过、
        //    没有收到连续恢复心跳时，才允许走一次 Reload；后台窗口不动作。
        if PENDING_RENDERER_CRASH.load(Ordering::SeqCst) {
            let recovered_beats =
                beat_seq.saturating_sub(CRASH_BASE_BEAT_SEQ.load(Ordering::SeqCst));
            let elapsed_ms = now.saturating_sub(CRASH_DETECTED_AT_MS.load(Ordering::SeqCst));
            let since_last_recovery_beat_ms =
                (recovered_beats > 0).then(|| now.saturating_sub(beat));
            let editing_at_crash = CRASH_WAS_EDITING.load(Ordering::SeqCst);
            match crash_recovery_state(
                recovered_beats,
                elapsed_ms,
                since_last_recovery_beat_ms,
                editing_at_crash,
            ) {
                CrashRecoveryState::Recovered => {
                    clear_pending_crash();
                    log::info!(
                        "[webview-guard] 主渲染进程退出后已收到 {recovered_beats} 次新心跳，确认自恢复，不重载页面"
                    );
                }
                CrashRecoveryState::Waiting => {}
                CrashRecoveryState::Unrecovered => {
                    if visible && focused && beat_seq > 0 {
                        let reason = renderer_crash_reason(
                            CRASH_REASON.load(Ordering::SeqCst),
                            CRASH_EXIT_CODE.load(Ordering::SeqCst),
                        );
                        try_reload(&win, &reason);
                    }
                }
            }
            continue;
        }

        // 4) 只有窗口可见且在前台才做诊断 / 重载判断。
        if !(visible && focused) {
            continue;
        }

        // 5) 重载后 20 秒仍没有心跳：只留一条日志，不再循环重载。
        if RELOAD_USED.load(Ordering::SeqCst)
            && !RELOAD_GAVE_UP_LOGGED.load(Ordering::SeqCst)
            && now.saturating_sub(LAST_AUTO_RELOAD_MS.load(Ordering::SeqCst)) >= RELOAD_VERIFY_MS
        {
            if !RELOAD_GAVE_UP_LOGGED.swap(true, Ordering::SeqCst) {
                log::error!(
                    "[webview-guard] 自动重载后 {} 秒心跳仍未恢复，不再自动处理，也不会重建窗口或重启进程；需要时请手动重启程序",
                    RELOAD_VERIFY_MS / 1000
                );
            }
        }

        // 6) 心跳看门狗：只记录诊断，不自动刷新。真正的崩溃由上面的 ProcessFailed
        //    状态机处理；普通心跳超时可能是瞬时卡顿、系统节流或用户正在输入。
        let limit = if LAST_BEAT_VISIBLE.load(Ordering::Relaxed) == 1 {
            HEARTBEAT_TIMEOUT
        } else {
            HEARTBEAT_TIMEOUT_HIDDEN
        };
        let silent_for = now.saturating_sub(beat.max(GRACE_UNTIL_MS.load(Ordering::Relaxed)));
        let hung = silent_for >= limit;
        if hung {
            if !heartbeat_stall_logged {
                heartbeat_stall_logged = true;
                log::warn!(
                    "[webview-guard] 窗口可见且在前台，但已 {} 秒无心跳；仅记录诊断，不自动重载页面",
                    silent_for / 1000
                );
            }
        } else {
            heartbeat_stall_logged = false;
        }
    }
}

/// 唯一的自愈动作入口：最多重载一次页面，任何情况下都不会升级到重建窗口或重启进程。
///
/// 三道闸口，按序过：
///   1. 宽限期内没有确认恢复；
///   2. 这一次已经重载过 → 不再重载；
///   3. 距上一次自动重载不足 RELOAD_COOLDOWN_MS → 只留一条日志；
///   4. 都过了 → 重载一次。
fn try_reload(win: &tauri::WebviewWindow, reason: &str) {
    let now = now_ms();
    let recovered_beats =
        LAST_BEAT_SEQ.load(Ordering::SeqCst).saturating_sub(CRASH_BASE_BEAT_SEQ.load(Ordering::SeqCst));
    let elapsed_ms = now.saturating_sub(CRASH_DETECTED_AT_MS.load(Ordering::SeqCst));
    let since_last_recovery_beat_ms =
        (recovered_beats > 0).then(|| now.saturating_sub(LAST_BEAT_MS.load(Ordering::Acquire)));

    match crash_recovery_state(
        recovered_beats,
        elapsed_ms,
        since_last_recovery_beat_ms,
        CRASH_WAS_EDITING.load(Ordering::SeqCst),
    ) {
        CrashRecoveryState::Recovered => {
            clear_pending_crash();
            log::info!("[webview-guard] 重载前确认页面已自行恢复，取消重载");
            return;
        }
        CrashRecoveryState::Waiting => return,
        CrashRecoveryState::Unrecovered => {}
    }

    let last_reload = LAST_AUTO_RELOAD_MS.load(Ordering::SeqCst);
    let since_last = now.saturating_sub(last_reload);
    match reload_gate(
        RELOAD_USED.load(Ordering::SeqCst),
        last_reload != 0,
        since_last,
    ) {
        ReloadGate::AlreadyUsed => {
            clear_pending_crash();
            log::info!("[webview-guard] 本次异常已经重载过一次，忽略后续重载请求");
            return;
        }
        ReloadGate::Cooldown => {
            clear_pending_crash();
            if !RELOAD_COOLDOWN_LOGGED.swap(true, Ordering::SeqCst) {
                log::warn!(
                    "[webview-guard] {reason}，但距上一次自动重载只有 {} 秒（冷却 {} 秒），本次不重载",
                    since_last / 1000,
                    RELOAD_COOLDOWN_MS / 1000
                );
            }
            return;
        }
        ReloadGate::Allow => {}
    }

    RELOAD_COOLDOWN_LOGGED.store(false, Ordering::SeqCst);
    reload_page(win, reason);
}

/// 重载主窗口页面（一进程内受 try_reload 的闸口约束，不会循环）
fn reload_page(win: &tauri::WebviewWindow, reason: &str) {
    let now = now_ms();
    RELOAD_USED.store(true, Ordering::SeqCst);
    RELOAD_GAVE_UP_LOGGED.store(false, Ordering::SeqCst);
    RELOAD_BASE_BEAT_SEQ.store(LAST_BEAT_SEQ.load(Ordering::SeqCst), Ordering::SeqCst);
    LAST_AUTO_RELOAD_MS.store(now, Ordering::SeqCst);
    // 给页面 RELOAD_VERIFY_MS 把心跳发回来；之后仍没有心跳就由 try_reload 记一条日志收场
    GRACE_UNTIL_MS.store(now + RELOAD_VERIFY_MS, Ordering::SeqCst);
    clear_pending_crash();

    // 开机自启的「加载完隐藏到托盘」只在首帧做过一次；重载后前端会重新挂载，
    // 若还认自启标志，会把用户正在用的窗口重新藏回托盘。
    if crate::AUTOSTART_MODE.load(Ordering::SeqCst)
        && crate::AUTOSTART_FRONTEND_READY.load(Ordering::SeqCst)
    {
        crate::AUTOSTART_MODE.store(false, Ordering::SeqCst);
    }

    log::warn!(
        "[webview-guard] {reason} → 重载主窗口一次（{} 秒内等心跳，等不到也不再重载）",
        RELOAD_VERIFY_MS / 1000
    );
    let _ = win.with_webview(move |webview| {
        let controller = webview.controller();
        let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
            log::warn!("[webview-guard] 取不到 CoreWebView2，重载未发出（不再重试）");
            return;
        };
        if let Err(e) = unsafe { core.Reload() } {
            log::warn!("[webview-guard] Reload 失败: {e}（不再重试）");
        }
    });
}

/// 订阅 WebView2 的进程异常退出。
///
/// 只有主渲染进程（RENDER_PROCESS_EXITED）的异常退出才进入候选状态；GPU、帧渲染、
/// 工具、沙箱等子进程退出属于 Chromium 的正常重建生命周期，只记日志。即使主渲染
/// 进程退出，也要等宽限期并确认没有连续恢复心跳后才由看门狗决定是否重载一次。
fn watch_process_failures(app: &tauri::AppHandle) {
    #[cfg(windows)]
    {
        use tauri::Manager;
        use webview2_com::{
            Microsoft::Web::WebView2::Win32::{
                ICoreWebView2ProcessFailedEventArgs2, COREWEBVIEW2_PROCESS_FAILED_KIND,
                COREWEBVIEW2_PROCESS_FAILED_REASON,
            },
            ProcessFailedEventHandler,
        };
        use windows_core::Interface;

        let Some(win) = app.get_webview_window(MAIN_LABEL) else {
            return;
        };
        let registered = win.with_webview(move |webview| {
            let controller = webview.controller();
            let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
                log::warn!("[webview-guard] 取不到 CoreWebView2，未订阅进程异常");
                return;
            };
            let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                // 这版 webview2-com 的取值是 out 参数风格，不是返回值风格
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                if unsafe { args.ProcessFailedKind(&mut kind) }.is_err() {
                    return Ok(());
                }
                if kind.0 == KIND_BROWSER_PROCESS_EXITED {
                    log::error!(
                        "[webview-guard] WebView2 浏览器进程整进程退出 kind={kind:?}：页面无法自动恢复，不会重建窗口或重启进程，请手动重启程序"
                    );
                    return Ok(());
                }
                if kind.0 != KIND_RENDER_PROCESS_EXITED {
                    log::info!(
                        "[webview-guard] WebView2 子进程事件 kind={kind:?}（由运行时自行重建，不重载页面）"
                    );
                    return Ok(());
                }

                // 只对主渲染进程读取 Reason / ExitCode；旧版运行时取不到时保守忽略。
                let Ok(args2) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() else {
                    log::warn!(
                        "[webview-guard] 当前 WebView2 不支持读取失败原因 / 退出码，保守忽略本次渲染进程事件"
                    );
                    return Ok(());
                };
                let mut reason = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
                let mut exit_code = 0i32;
                if unsafe { args2.Reason(&mut reason) }.is_err()
                    || unsafe { args2.ExitCode(&mut exit_code) }.is_err()
                {
                    log::warn!(
                        "[webview-guard] 读取主渲染进程失败原因 / 退出码失败，保守忽略本次事件"
                    );
                    return Ok(());
                }

                match classify_process_failure(kind.0, reason.0, exit_code) {
                    ProcessFailureClass::BrowserGone => {
                        log::error!(
                            "[webview-guard] WebView2 浏览器进程整进程退出，不自动重载"
                        );
                    }
                    ProcessFailureClass::RuntimeManaged => {
                        log::info!(
                            "[webview-guard] 主渲染进程事件按正常生命周期处理（原因：{}，退出码：{}），不重载页面",
                            failure_reason_label(reason.0),
                            format_exit_code(exit_code)
                        );
                    }
                    ProcessFailureClass::RendererCrashCandidate { exit_code } => {
                        let now = now_ms();
                        if RELOAD_USED.load(Ordering::SeqCst) {
                            log::info!(
                                "[webview-guard] 本次异常已重载过，忽略新的渲染进程异常事件"
                            );
                            return Ok(());
                        }
                        let pending = PENDING_RENDERER_CRASH.load(Ordering::SeqCst);
                        let last_event = LAST_PROCESS_FAILURE_AT_MS.load(Ordering::SeqCst);
                        if !should_accept_process_failure(
                            now,
                            pending,
                            last_event,
                            PROCESS_FAILURE_DEBOUNCE_MS,
                        ) {
                            log::info!(
                                "[webview-guard] 忽略防抖窗口内 / 已等待恢复的重复渲染进程异常事件"
                            );
                            return Ok(());
                        }

                        LAST_PROCESS_FAILURE_AT_MS.store(now, Ordering::SeqCst);
                        CRASH_BASE_BEAT_SEQ
                            .store(LAST_BEAT_SEQ.load(Ordering::SeqCst), Ordering::SeqCst);
                        CRASH_DETECTED_AT_MS.store(now, Ordering::SeqCst);
                        CRASH_WAS_EDITING.store(
                            LAST_BEAT_EDITING.load(Ordering::Relaxed),
                            Ordering::SeqCst,
                        );
                        CRASH_REASON.store(reason.0, Ordering::SeqCst);
                        CRASH_EXIT_CODE.store(exit_code, Ordering::SeqCst);
                        PENDING_RENDERER_CRASH.store(true, Ordering::SeqCst);
                        log::warn!(
                            "[webview-guard] 主渲染进程异常退出（原因：{}，退出码：{}），先等待恢复确认，不立即重载",
                            failure_reason_label(reason.0),
                            format_exit_code(exit_code)
                        );
                    }
                }
                Ok(())
            }));
            let mut token = 0i64;
            match unsafe { core.add_ProcessFailed(&handler, &mut token) } {
                Ok(()) => log::info!("[webview-guard] 已订阅 WebView2 进程异常退出"),
                Err(e) => log::warn!("[webview-guard] 订阅 WebView2 进程异常失败: {e}"),
            }
        });
        if let Err(e) = registered {
            log::warn!("[webview-guard] with_webview 失败，未订阅进程异常: {e}");
        }
    }
    #[cfg(not(windows))]
    {
        let _ = app;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gpu_and_frame_process_exits_never_request_reload() {
        assert_eq!(
            classify_process_failure(6, 0, -1073741819),
            ProcessFailureClass::RuntimeManaged
        );
        assert_eq!(
            classify_process_failure(3, 3, -1073741819),
            ProcessFailureClass::RuntimeManaged
        );
        assert_eq!(
            classify_process_failure(4, 3, -1073741819),
            ProcessFailureClass::RuntimeManaged
        );
    }

    #[test]
    fn browser_process_exit_is_logged_but_never_reloaded() {
        assert_eq!(
            classify_process_failure(0, 0, -1073741819),
            ProcessFailureClass::BrowserGone
        );
    }

    #[test]
    fn normal_or_unresponsive_renderer_exit_is_not_a_crash_reload() {
        assert_eq!(
            classify_process_failure(1, REASON_TERMINATED, -1),
            ProcessFailureClass::RuntimeManaged
        );
        assert_eq!(
            classify_process_failure(1, 3, 0),
            ProcessFailureClass::RuntimeManaged
        );
        assert_eq!(
            classify_process_failure(1, 3, STATUS_CONTROL_C_EXIT),
            ProcessFailureClass::RuntimeManaged
        );
        assert_eq!(
            classify_process_failure(1, REASON_UNRESPONSIVE, -1073741819),
            ProcessFailureClass::RuntimeManaged
        );
        assert_eq!(
            classify_process_failure(1, REASON_PROFILE_DELETED, -1),
            ProcessFailureClass::RuntimeManaged
        );
    }

    #[test]
    fn main_renderer_crash_with_nonzero_exit_is_candidate() {
        assert_eq!(
            classify_process_failure(1, 3, -1073741819),
            ProcessFailureClass::RendererCrashCandidate {
                exit_code: -1073741819
            }
        );
        assert_eq!(
            classify_process_failure(1, 5, -1073741801),
            ProcessFailureClass::RendererCrashCandidate {
                exit_code: -1073741801
            }
        );
    }

    #[test]
    fn duplicate_failures_are_debounced_and_do_not_restart_grace() {
        assert!(should_accept_process_failure(10_000, false, 0, 1_500));
        assert!(!should_accept_process_failure(10_500, false, 10_000, 1_500));
        assert!(!should_accept_process_failure(11_499, false, 10_000, 1_500));
        assert!(should_accept_process_failure(11_500, false, 10_000, 1_500));
        assert!(should_accept_process_failure(12_000, false, 10_000, 1_500));
        assert!(!should_accept_process_failure(30_000, true, 10_000, 1_500));
    }

    #[test]
    fn recovery_needs_two_beats_or_a_full_grace_window() {
        assert_eq!(
            crash_recovery_state(2, 100, None, false),
            CrashRecoveryState::Recovered
        );
        assert_eq!(
            crash_recovery_state(0, CRASH_RECOVERY_GRACE_MS - 1, None, false),
            CrashRecoveryState::Waiting
        );
        assert_eq!(
            crash_recovery_state(0, CRASH_RECOVERY_GRACE_MS, None, false),
            CrashRecoveryState::Unrecovered
        );
        assert_eq!(
            crash_recovery_state(
                1,
                CRASH_RECOVERY_GRACE_MS + 30_000,
                Some(HEARTBEAT_INTERVAL_MS - 1),
                false
            ),
            CrashRecoveryState::Waiting
        );
        assert_eq!(
            crash_recovery_state(
                1,
                CRASH_RECOVERY_GRACE_MS + 30_000,
                Some(HEARTBEAT_INTERVAL_MS),
                false
            ),
            CrashRecoveryState::Unrecovered
        );
    }

    #[test]
    fn late_single_heartbeat_after_hidden_period_gets_one_interval_to_confirm() {
        assert_eq!(
            crash_recovery_state(1, 60_000, Some(0), false),
            CrashRecoveryState::Waiting
        );
        assert_eq!(
            crash_recovery_state(1, 60_000, Some(HEARTBEAT_INTERVAL_MS - 1), false),
            CrashRecoveryState::Waiting
        );
        assert_eq!(
            crash_recovery_state(1, 60_000, Some(HEARTBEAT_INTERVAL_MS), false),
            CrashRecoveryState::Unrecovered
        );
    }

    #[test]
    fn editing_at_crash_gets_longer_recovery_grace() {
        let after_normal_grace = CRASH_RECOVERY_GRACE_MS + 1;
        assert_eq!(
            crash_recovery_state(0, after_normal_grace, None, false),
            CrashRecoveryState::Unrecovered
        );
        assert_eq!(
            crash_recovery_state(0, after_normal_grace, None, true),
            CrashRecoveryState::Waiting
        );
        assert_eq!(
            crash_recovery_state(0, CRASH_RECOVERY_GRACE_EDITING_MS, None, true),
            CrashRecoveryState::Unrecovered
        );
    }

    #[test]
    fn reload_gate_is_single_use_and_respects_cooldown() {
        assert_eq!(reload_gate(false, false, 0), ReloadGate::Allow);
        assert_eq!(reload_gate(true, true, 0), ReloadGate::AlreadyUsed);
        assert_eq!(
            reload_gate(false, true, RELOAD_COOLDOWN_MS - 1),
            ReloadGate::Cooldown
        );
        assert_eq!(
            reload_gate(false, true, RELOAD_COOLDOWN_MS),
            ReloadGate::Allow
        );
    }
}
