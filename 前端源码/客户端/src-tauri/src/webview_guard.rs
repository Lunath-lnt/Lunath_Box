//! 主窗口 WebView 兜底守护（长时间运行后白屏的自愈）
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
//! 所以这里在 Rust 侧补三层兜底：
//!   - 每 2 秒读一次 OS 的真实可见性回灌 emit_main_visibility，让前端拿到正确状态；
//!   - 前端每 5 秒打一次心跳（webview_beat，附带页面自报可见性）；窗口可见却 30 秒
//!     没心跳（页面自报隐藏时放宽到 150 秒，因为那时定时器会被 Chromium 压到分钟级）
//!     → Reload()；
//!   - 订阅 WebView2 ProcessFailed，渲染 / GPU 进程退出时立即请求重载。
//!
//! 重载带节流：两次重载至少间隔 15 秒，连续 5 次都没救回来就只记日志不再重试，
//! 避免和崩溃循环互相喂养。

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// 心跳停摆多久判定页面卡死（前端 5 秒一跳，这里留 6 跳余量）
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
/// 最近一次心跳时页面自报的可见性（true = 页面说自己可见）
static LAST_BEAT_VISIBLE: AtomicU32 = AtomicU32::new(1);
/// 宽限截止时间：启动瞬间、以及窗口刚从托盘唤回时，心跳天然陈旧，不能当卡死算
static GRACE_UNTIL_MS: AtomicU64 = AtomicU64::new(0);
static LAST_RELOAD_MS: AtomicU64 = AtomicU64::new(0);
/// 连续重载次数，心跳恢复后清零
static RELOAD_STREAK: AtomicU32 = AtomicU32::new(0);
/// 子进程崩溃回调本身就跑在 UI 线程上，不能在里面直接调 WebView API，
/// 置个位交给看门狗下一拍执行。
static RELOAD_REQUESTED: AtomicU32 = AtomicU32::new(0);
/// 「放弃自愈」只说一次，别刷日志
static GAVE_UP_LOGGED: AtomicU32 = AtomicU32::new(0);
/// 主线程探针：主线程实际执行到第几轮（由投进消息循环的空任务写）
static STALL_PONG: AtomicU64 = AtomicU64::new(0);
/// 只报"第一次"发现的彻底卡死，恢复前不重复刷屏
static STALL_REPORTED: AtomicBool = AtomicBool::new(false);

// ============================== 分级自愈（白屏） ==============================
//
// 现场（真机 2026-11-12）：WebView2 浏览器进程整进程退出
// （COREWEBVIEW2_PROCESS_FAILED_KIND(0) = BROWSER_PROCESS_EXITED）后，Reload 必然失败
// （HRESULT 0x8007139F = ERROR_INVALID_STATE），而 wry 仍每秒重试一次消息投递，
// 结果就是白屏 + 每秒一条 ERROR + 常驻内存居高不下，永不恢复。
// 所以恢复必须分级，并且要有熔断：
//   1 级 Reload     —— 渲染/GPU 进程退出这种"WebView2 环境还在"的情况
//   2 级 重建主窗口 —— 浏览器进程没了，必须换一个全新的 WebView2 环境
//   3 级 进程自重启 —— 前两级都救不回来时的兜底（重启前做 checkpoint）
// 级与级之间指数退避；成功判据是"前端心跳重新出现"，而不是"API 没报错"
// （浏览器进程死掉时 Reload 只返回 0x8007139F，光看 API 什么都看不出来）。

/// Reload 连续失败多少次后升级到"重建主窗口"
const MAX_RELOAD_FAILURES: u32 = 2;
/// 发出恢复动作后，等前端心跳确认的时限
const RECOVERY_VERIFY_MS: u64 = 20_000;
/// 指数退避起点 / 上限
const RECOVERY_BACKOFF_START_MS: u64 = 3_000;
const RECOVERY_BACKOFF_MAX_MS: u64 = 60_000;
/// 整个进程生命周期最多自重启几次（熔断）
const MAX_RESTARTS: u32 = 1;
/// 两次自重启之间的最小间隔：短于此间隔再次失败就直接熔断，避免重启循环
const RESTART_MIN_INTERVAL_MS: u64 = 300_000;
/// 诊断用的失败事件分类：0=浏览器进程整进程退出 1=渲染/GPU 进程退出 2=其它子进程
const KIND_BROWSER_GONE: u32 = 0;
const KIND_RENDER_OR_GPU: u32 = 1;
const KIND_OTHER: u32 = 2;

/// 当前恢复级别：0=还没动过 1=用过 Reload 2=用过重建 3=已走自重启
static RECOVERY_LEVEL: AtomicU32 = AtomicU32::new(0);
/// 有恢复动作在飞、正在等心跳确认
static RECOVERY_INFLIGHT: AtomicU32 = AtomicU32::new(0);
/// 累计恢复失败次数
static RECOVERY_FAILURES: AtomicU32 = AtomicU32::new(0);
/// 累计恢复动作次数
static RECOVERY_ACTIONS: AtomicU32 = AtomicU32::new(0);
static RECOVERY_BACKOFF_MS: AtomicU64 = AtomicU64::new(RECOVERY_BACKOFF_START_MS);
static RECOVERY_NEXT_AT_MS: AtomicU64 = AtomicU64::new(0);
static RECOVERY_DEADLINE_MS: AtomicU64 = AtomicU64::new(0);
/// 进入当前动作时的心跳基准：之后只要出现更大的心跳就算成功
static RECOVERY_BASE_BEAT: AtomicU64 = AtomicU64::new(0);
/// 0=无 1=最近一次恢复成功 2=最近一次恢复失败
static RECOVERY_RESULT: AtomicU32 = AtomicU32::new(0);
/// WebView2 浏览器进程整进程退出过（Reload 不可能成功，直接走重建）
static RECOVERY_BROWSER_GONE: AtomicU32 = AtomicU32::new(0);
static RECOVERY_RESTARTS: AtomicU32 = AtomicU32::new(0);
/// 熔断：不再做任何自愈动作，只保留日志与诊断状态
static RECOVERY_FUSED: AtomicU32 = AtomicU32::new(0);
static RECOVERY_FUSE_LOGGED: AtomicU32 = AtomicU32::new(0);
/// 最近一次失败事件的分类（诊断用，见 KIND_* 常量）
static RECOVERY_LAST_KIND: AtomicU32 = AtomicU32::new(u32::MAX);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 前端心跳：App.tsx 每 5 秒调一次，附带页面自报的可见性。
/// 窗口可见却断了心跳 = 渲染进程没了或 JS 卡死。
///
/// 只认主窗口的心跳。`App.tsx` 在 `/tray-menu`、`/desktop-lyrics`、`/mood` 这些独立窗口路由上
/// 会在心跳 `useEffect` 之前就 early-return，所以现状是"只有主窗口会跳"；但这条靠的是前端路由
/// 结构，将来谁把那几个 effect 挪到 early-return 之前、或者新增一个复用 App 根的窗口，
/// `LAST_BEAT_MS`（进程级单值）就会被别人的心跳顶住，看门狗从此判不出主窗口卡死。
/// 所以在后端把门：非 `main` 的心跳一律不收。窗口标签由 Tauri 从 IPC 请求里带进来
/// （`CommandArg for WebviewWindow` 走 `command.message.webview()`），前端伪造不了。
/// `page_visible` 用 Option 接，前端漏传参数时不至于让命令反序列化失败。
#[tauri::command]
pub fn webview_beat(window: tauri::WebviewWindow, page_visible: Option<bool>) {
    if window.label() != MAIN_LABEL {
        return;
    }
    LAST_BEAT_MS.store(now_ms(), Ordering::Relaxed);
    LAST_BEAT_VISIBLE.store(
        if page_visible.unwrap_or(true) { 1 } else { 0 },
        Ordering::Relaxed,
    );
}

/// 启动守护线程并挂上 WebView2 进程异常订阅。在主窗口创建之后调用（setup 里）。
pub fn init(app: &tauri::AppHandle) {
    let now = now_ms();
    GRACE_UNTIL_MS.store(now + HEARTBEAT_TIMEOUT * 2, Ordering::Relaxed);
    LAST_RELOAD_MS.store(now, Ordering::Relaxed);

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
                     多半是一条同步命令占住了消息循环，请对照这个时间点看用户在开哪个页面",
                    STALL_DEAD.as_secs(),
                    visible
                );
            }
        } else {
            STALL_REPORTED.store(false, Ordering::SeqCst);
            log::warn!(
                "[stall] 主线程被占住 {}ms 未处理消息（窗口可见={}）",
                waited.as_millis(),
                visible
            );
        }
    }
}

fn watchdog(app: tauri::AppHandle) {
    use std::time::Instant;
    use tauri::Manager;

    let mut prev_visible = crate::MAIN_WINDOW_VISIBLE.load(Ordering::SeqCst);
    let mut last_tick = Instant::now();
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

        let win_opt = app.get_webview_window(MAIN_LABEL);
        let Some(win) = win_opt else {
            // 主窗口没了（重建中 / 被销毁）。但恢复流程不能停在这里：
            // 第 2 级"重建主窗口"就是先 destroy 再 build，destroy 之后到 build 成功
            // 之间窗口是不存在的，这段时间里如果直接 continue，第 3 级（进程自重启）
            // 永远不会被触发 —— 白屏就永久卡死，而且日志里只剩一行
            // "a webview with label main already exists"，用户侧就是窗口再也不出现。
            // 所以窗口缺失时也要把恢复流程推到底。
            if RECOVERY_INFLIGHT.load(Ordering::SeqCst) != 0
                || RECOVERY_NEXT_AT_MS.load(Ordering::SeqCst) <= now_ms()
            {
                drive_recovery_without_window(&app, "主窗口不存在");
            }
            continue;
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
        // 而窗口本身可能长时间不产生变化沿 —— 那样 EcoQoS 小绿叶和 WebView 内存 LOW 就永久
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

        let now = now_ms();
        let beat = LAST_BEAT_MS.load(Ordering::Relaxed);
        if RELOAD_STREAK.load(Ordering::Relaxed) > 0
            && beat > LAST_RELOAD_MS.load(Ordering::Relaxed)
        {
            RELOAD_STREAK.store(0, Ordering::Relaxed);
            GAVE_UP_LOGGED.store(0, Ordering::Relaxed);
            log::info!("[webview-guard] 页面心跳已恢复");
        }

        // 2) 心跳看门狗：只数「安静了多久」，取心跳和宽限线里较新的那个当基准。
        //    页面自报隐藏时（托盘/最小化，定时器被 Chromium 压到分钟级）放宽到 150 秒。
        let limit = if LAST_BEAT_VISIBLE.load(Ordering::Relaxed) == 1 {
            HEARTBEAT_TIMEOUT
        } else {
            HEARTBEAT_TIMEOUT_HIDDEN
        };
        let silent_for = now.saturating_sub(beat.max(GRACE_UNTIL_MS.load(Ordering::Relaxed)));
        let hung = visible && silent_for >= limit;
        // 3) 子进程异常退出（由 ProcessFailed 回调置位）：只要没真正重载成功就一直留着，下一拍重试
        let crashed = RELOAD_REQUESTED.load(Ordering::SeqCst) != 0;

        if hung {
            drive_recovery(
                &app,
                &win,
                &format!("窗口可见但 {} 秒无心跳", silent_for / 1000),
            );
        } else if crashed {
            drive_recovery(&app, &win, "WebView2 子进程异常退出");
        }
    }
}

/// 可诊断状态（供日志排查/诊断命令读取，原始细节不进界面）
#[derive(serde::Serialize)]
pub struct WebviewRecoveryStatus {
    /// 当前级别：0 未触发 1 已重载 2 已重建 3 已自重启
    pub level: u32,
    /// 累计恢复失败次数
    pub failures: u32,
    /// 累计恢复动作次数
    pub actions: u32,
    /// 已自重启次数
    pub restarts: u32,
    /// 是否已熔断（不再自愈）
    pub fused: bool,
    /// WebView2 浏览器进程是否整进程退出过
    pub browser_process_gone: bool,
    /// 最近一次恢复结果：0 无 1 成功 2 失败
    pub last_result: u32,
    /// 最近一次失败事件分类：-1 未知 0 浏览器进程退出 1 渲染/GPU 进程退出 2 其它
    pub last_failed_kind: i32,
    /// 当前退避间隔（毫秒）
    pub backoff_ms: u64,
    /// 连续重载次数（心跳恢复后清零）
    pub reload_streak: u32,
}

#[tauri::command]
pub fn webview_recovery_status() -> WebviewRecoveryStatus {
    let kind = RECOVERY_LAST_KIND.load(Ordering::SeqCst);
    WebviewRecoveryStatus {
        level: RECOVERY_LEVEL.load(Ordering::SeqCst),
        failures: RECOVERY_FAILURES.load(Ordering::SeqCst),
        actions: RECOVERY_ACTIONS.load(Ordering::SeqCst),
        restarts: RECOVERY_RESTARTS.load(Ordering::SeqCst),
        fused: RECOVERY_FUSED.load(Ordering::SeqCst) != 0,
        browser_process_gone: RECOVERY_BROWSER_GONE.load(Ordering::SeqCst) != 0,
        last_result: RECOVERY_RESULT.load(Ordering::SeqCst),
        last_failed_kind: if kind == u32::MAX { -1 } else { kind as i32 },
        backoff_ms: RECOVERY_BACKOFF_MS.load(Ordering::SeqCst),
        reload_streak: RELOAD_STREAK.load(Ordering::Relaxed),
    }
}

/// 自重启标记文件：跨进程判断"刚刚是不是已经重启过"，避免崩溃循环把机器拖死
fn restart_marker_path() -> std::path::PathBuf {
    crate::app_paths::safe_temp_dir().join("lunathbox_webview_restart.marker")
}

fn since_last_restart_ms() -> Option<u64> {
    let modified = std::fs::metadata(restart_marker_path())
        .ok()?
        .modified()
        .ok()?;
    SystemTime::now()
        .duration_since(modified)
        .ok()
        .map(|d| d.as_millis() as u64)
}

/// 恢复成功后的复位
fn mark_recovered(level: u32) {
    RECOVERY_RESULT.store(1, Ordering::SeqCst);
    RECOVERY_INFLIGHT.store(0, Ordering::SeqCst);
    RECOVERY_FAILURES.store(0, Ordering::SeqCst);
    RECOVERY_BACKOFF_MS.store(RECOVERY_BACKOFF_START_MS, Ordering::SeqCst);
    RECOVERY_NEXT_AT_MS.store(0, Ordering::SeqCst);
    RECOVERY_BROWSER_GONE.store(0, Ordering::SeqCst);
    RELOAD_STREAK.store(0, Ordering::Relaxed);
    GAVE_UP_LOGGED.store(0, Ordering::Relaxed);
    let _ = std::fs::remove_file(restart_marker_path());
    log::info!("[webview-guard] 自愈成功：第 {level} 级动作后前端心跳已恢复");
}

/// 分级自愈主循环：看门狗每拍调用一次；没有异常时立刻返回
fn drive_recovery(app: &tauri::AppHandle, win: &tauri::WebviewWindow, reason: &str) {
    if RECOVERY_FUSED.load(Ordering::SeqCst) != 0 {
        return; // 已熔断：不再空转烧 CPU/刷日志
    }
    let now = now_ms();

    // 1) 有动作在飞：先等心跳确认，超时才算失败
    if RECOVERY_INFLIGHT.load(Ordering::SeqCst) != 0 {
        if LAST_BEAT_MS.load(Ordering::Relaxed) > RECOVERY_BASE_BEAT.load(Ordering::SeqCst) {
            mark_recovered(RECOVERY_LEVEL.load(Ordering::SeqCst));
            return;
        }
        if now < RECOVERY_DEADLINE_MS.load(Ordering::SeqCst) {
            return;
        }
        RECOVERY_INFLIGHT.store(0, Ordering::SeqCst);
        let fails = RECOVERY_FAILURES.fetch_add(1, Ordering::SeqCst) + 1;
        RECOVERY_RESULT.store(2, Ordering::SeqCst);
        let backoff = (RECOVERY_BACKOFF_MS.load(Ordering::SeqCst) * 2).min(RECOVERY_BACKOFF_MAX_MS);
        RECOVERY_BACKOFF_MS.store(backoff, Ordering::SeqCst);
        RECOVERY_NEXT_AT_MS.store(now + backoff, Ordering::SeqCst);
        log::warn!(
            "[webview-guard] 第 {} 级恢复 {} 秒内没等到前端心跳（累计失败 {} 次），退避 {}ms 后再升级",
            RECOVERY_LEVEL.load(Ordering::SeqCst),
            RECOVERY_VERIFY_MS / 1000,
            fails,
            backoff
        );
        return;
    }

    if now < RECOVERY_NEXT_AT_MS.load(Ordering::SeqCst) {
        return; // 退避中
    }

    let level = RECOVERY_LEVEL.load(Ordering::SeqCst);
    let browser_gone = RECOVERY_BROWSER_GONE.load(Ordering::SeqCst) != 0;
    let fails = RECOVERY_FAILURES.load(Ordering::SeqCst);
    // 浏览器进程整进程退出时 Reload 必然 0x8007139F，没必要浪费一轮
    if level == 0 && !browser_gone && fails < MAX_RELOAD_FAILURES {
        start_reload(win, reason);
    } else if level < 2 {
        start_rebuild(app, reason);
    } else {
        start_restart(app, reason);
    }
}

/// 主窗口已不存在时的恢复推进。
///
/// 只有第 3 级（进程自重启）在这种状态下有意义：
/// 第 1 级需要 WebviewWindow，第 2 级需要先 destroy 旧窗（已经没有旧窗了），
/// 所以这里直接判定"该重建/该自重启"，由下一拍的 drive_recovery 接手，
/// 或者当场升级到进程自重启。
fn drive_recovery_without_window(app: &tauri::AppHandle, reason: &str) {
    if RECOVERY_FUSED.load(Ordering::SeqCst) != 0 {
        return;
    }
    let now = now_ms();

    // 有动作在飞：等心跳确认，超时就算这次动作失败，升级到下一级
    if RECOVERY_INFLIGHT.load(Ordering::SeqCst) != 0 {
        if LAST_BEAT_MS.load(Ordering::Relaxed) > RECOVERY_BASE_BEAT.load(Ordering::SeqCst) {
            mark_recovered(RECOVERY_LEVEL.load(Ordering::SeqCst));
            return;
        }
        if now < RECOVERY_DEADLINE_MS.load(Ordering::SeqCst) {
            return;
        }
        RECOVERY_INFLIGHT.store(0, Ordering::SeqCst);
        let fails = RECOVERY_FAILURES.fetch_add(1, Ordering::SeqCst) + 1;
        RECOVERY_RESULT.store(2, Ordering::SeqCst);
        let backoff = (RECOVERY_BACKOFF_MS.load(Ordering::SeqCst) * 2).min(RECOVERY_BACKOFF_MAX_MS);
        RECOVERY_BACKOFF_MS.store(backoff, Ordering::SeqCst);
        RECOVERY_NEXT_AT_MS.store(now + backoff, Ordering::SeqCst);
        log::warn!(
            "[webview-guard] {reason}，第 {} 级恢复 {} 秒内没等到前端心跳（累计失败 {} 次），退避 {}ms 后升级",
            RECOVERY_LEVEL.load(Ordering::SeqCst),
            RECOVERY_VERIFY_MS / 1000,
            fails,
            backoff
        );
        return;
    }

    if now < RECOVERY_NEXT_AT_MS.load(Ordering::SeqCst) {
        return;
    }

    // 没有窗口可重建了，直接进第 3 级自重启
    let level = RECOVERY_LEVEL.load(Ordering::SeqCst);
    if level >= 2 {
        start_restart(app, reason);
    } else {
        RECOVERY_LEVEL.store(2, Ordering::SeqCst);
        RECOVERY_FAILURES.fetch_add(1, Ordering::SeqCst);
        start_restart(app, reason);
    }
}

/// 第 1 级：Reload（WebView2 环境还在，重载通常能救回来）
fn start_reload(win: &tauri::WebviewWindow, reason: &str) {
    RECOVERY_LEVEL.store(1, Ordering::SeqCst);
    RECOVERY_INFLIGHT.store(1, Ordering::SeqCst);
    RECOVERY_ACTIONS.fetch_add(1, Ordering::SeqCst);
    let now = now_ms();
    RECOVERY_BASE_BEAT.store(LAST_BEAT_MS.load(Ordering::Relaxed), Ordering::SeqCst);
    RECOVERY_DEADLINE_MS.store(now + RECOVERY_VERIFY_MS, Ordering::SeqCst);
    LAST_RELOAD_MS.store(now, Ordering::Relaxed);
    GRACE_UNTIL_MS.store(now + HEARTBEAT_TIMEOUT * 2, Ordering::Relaxed);
    // 重载一并兜住子进程崩溃（真没救回来时 ProcessFailed 会再次置位）
    RELOAD_REQUESTED.store(0, Ordering::SeqCst);

    // 开机自启的「加载完隐藏到托盘」只在首帧做过一次；重载后前端会重新挂载，
    // 若还认自启标志，会把用户正在用的窗口重新藏回托盘。
    if crate::AUTOSTART_MODE.load(Ordering::SeqCst)
        && crate::AUTOSTART_FRONTEND_READY.load(Ordering::SeqCst)
    {
        crate::AUTOSTART_MODE.store(false, Ordering::SeqCst);
    }

    let streak = RELOAD_STREAK.fetch_add(1, Ordering::Relaxed) + 1;
    log::warn!(
        "[webview-guard] {reason} → 第 1 级：重载主窗口（第 {streak} 次），{} 秒内等心跳确认",
        RECOVERY_VERIFY_MS / 1000
    );
    let _ = win.with_webview(move |webview| {
        let controller = webview.controller();
        let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
            log::warn!(
                "[webview-guard] 取不到 CoreWebView2，重载未发出（等超时后升级为重建主窗口）"
            );
            return;
        };
        if let Err(e) = unsafe { core.Reload() } {
            log::warn!("[webview-guard] Reload 失败: {e}（等超时后升级为重建主窗口）");
        }
    });
}

/// 第 2 级：重建主窗口，换一个全新的 WebView2 环境。
/// 浏览器进程整进程退出后 Reload 救不回来，只有重建环境才行。
fn start_rebuild(app: &tauri::AppHandle, reason: &str) {
    use tauri::Manager;

    let Some(cfg) = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN_LABEL)
        .cloned()
    else {
        log::error!("[webview-guard] tauri.conf 里找不到 main 窗口配置，无法重建，直接走自重启");
        RECOVERY_LEVEL.store(2, Ordering::SeqCst);
        start_restart(app, reason);
        return;
    };

    RECOVERY_LEVEL.store(2, Ordering::SeqCst);
    RECOVERY_INFLIGHT.store(1, Ordering::SeqCst);
    RECOVERY_ACTIONS.fetch_add(1, Ordering::SeqCst);
    RECOVERY_BASE_BEAT.store(LAST_BEAT_MS.load(Ordering::Relaxed), Ordering::SeqCst);
    RECOVERY_DEADLINE_MS.store(now_ms() + RECOVERY_VERIFY_MS, Ordering::SeqCst);
    log::warn!("[webview-guard] {reason} → 第 2 级：重建主窗口（换新的 WebView2 环境）");

    let app_for_main = app.clone();
    // 先销毁旧窗，再重建。destroy() 是异步的：紧接着 build() 会撞上
    // "a webview with label `main` already exists" —— 旧窗还没真正注销，
    // 新窗建不出来。于是第 2 级永远失败、也永远轮不到第 3 级自重启，
    // 白屏就永久卡死。正确做法是：destroy 之后等旧窗从窗口表里消失，
    // 再 build；中间这一段由看门狗的 drive_recovery_without_window 兜底
    //（万一等太久，它会直接升级到进程自重启）。
    if let Err(e) = app.run_on_main_thread(move || {
        if let Some(old) = app_for_main.get_webview_window(MAIN_LABEL) {
            // 用 destroy 而不是 close：close 会走 CloseRequested，被"隐藏到托盘"的钩子拦下
            let _ = old.destroy();
        }
    }) {
        log::error!("[webview-guard] 派发主线程销毁旧窗失败: {e}（等超时后自重启）");
    }

    // 轮询等旧窗消失（最多 ~3 秒），消失后立刻重建
    let deadline = now_ms() + 3_000;
    while now_ms() < deadline {
        if app.get_webview_window(MAIN_LABEL).is_none() {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    if app.get_webview_window(MAIN_LABEL).is_some() {
        log::warn!("[webview-guard] 旧主窗 3 秒内没注销，强行再销毁一次");
        let app2 = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(old) = app2.get_webview_window(MAIN_LABEL) {
                let _ = old.destroy();
            }
        });
        std::thread::sleep(Duration::from_millis(500));
    }

    let app_for_build = app.clone();
    if let Err(e) = app.run_on_main_thread(move || {
        match tauri::WebviewWindowBuilder::from_config(&app_for_build, &cfg) {
            Ok(builder) => match builder.build() {
                Ok(_) => {
                    // 重建出来的窗口缺接线就麻烦了（点关闭会真退出），所以接线复用同一份
                    crate::main_window::wire_main_window(&app_for_build);
                    if crate::DOWNLOADER_ONLY_MODE.load(std::sync::atomic::Ordering::SeqCst) {
                        // 下载器小窗白屏自愈：恢复紧凑尺寸，不走主界面的位置/尺寸口径
                        if let Some(w) = app_for_build.get_webview_window(MAIN_LABEL) {
                            let _ = w.set_min_size(Some(tauri::LogicalSize::new(720.0, 480.0)));
                            let _ = w.set_size(tauri::LogicalSize::new(880.0, 560.0));
                            let _ = w.set_title("Lunath Box 下载器");
                            let _ = w.center();
                        }
                    } else {
                        crate::main_window::restore_position(&app_for_build);
                        crate::main_window::enforce_default_physical_size(&app_for_build);
                    }
                    if let Some(w) = app_for_build.get_webview_window(MAIN_LABEL) {
                        let _ = w.set_skip_taskbar(false);
                        let _ = w.show();
                    }
                    crate::emit_main_visibility(&app_for_build, true);
                    crate::main_window::ensure_embedded_frontend(&app_for_build);
                    watch_process_failures(&app_for_build); // 新环境要重新订阅
                    log::warn!("[webview-guard] 主窗口已重建，等前端心跳确认");
                }
                Err(e) => log::error!("[webview-guard] 重建主窗口失败: {e}（等超时后自重启）"),
            },
            Err(e) => log::error!("[webview-guard] 构造主窗口 builder 失败: {e}（等超时后自重启）"),
        }
    }) {
        log::error!("[webview-guard] 派发主线程重建失败: {e}（等超时后自重启）");
    }
}

/// 第 3 级：进程自重启（前两级都没救回来的兜底）。
/// checkpoint 先落盘位置与日志；熔断条件：本进程已重启过 MAX_RESTARTS 次，
/// 或距上次自重启不足 RESTART_MIN_INTERVAL_MS（防止"一启动就崩"变成重启循环）。
fn start_restart(app: &tauri::AppHandle, reason: &str) {
    RECOVERY_LEVEL.store(3, Ordering::SeqCst);
    RECOVERY_ACTIONS.fetch_add(1, Ordering::SeqCst);

    let restarts = RECOVERY_RESTARTS.load(Ordering::SeqCst);
    let recent = since_last_restart_ms();
    let too_soon = recent
        .map(|ms| ms < RESTART_MIN_INTERVAL_MS)
        .unwrap_or(false);
    if restarts >= MAX_RESTARTS || too_soon {
        RECOVERY_FUSED.store(1, Ordering::SeqCst);
        if RECOVERY_FUSE_LOGGED.swap(1, Ordering::SeqCst) == 0 {
            log::error!(
                "[webview-guard] 熔断：连续恢复失败且近期已自重启过（本进程重启 {} 次，上次 {} ms 前）。\
                 停止自愈以免陷入重启循环；请检查该机 WebView2 运行时/显卡驱动/内存压力（{reason}）",
                restarts,
                recent.unwrap_or(u64::MAX)
            );
        }
        return;
    }

    RECOVERY_RESTARTS.fetch_add(1, Ordering::SeqCst);
    // checkpoint：记住主窗位置（重启后用户回到原处），并把日志刷盘
    crate::main_window::save_current_position(app);
    let _ = std::fs::write(restart_marker_path(), now_ms().to_string());
    log::error!(
        "[webview-guard] 第 1/2 级都没唤回页面（累计失败 {} 次），第 3 级：进程自重启（{reason}）",
        RECOVERY_FAILURES.load(Ordering::SeqCst)
    );
    log::logger().flush();
    // 先停桥释放 5212 监听句柄（防新实例继承后端口被孤儿句柄钉死、桥起不来）
    crate::bridge_server::shutdown_for_restart();
    // 单实例插件在跑，必须用 tauri 的 restart（它先 cleanup_before_exit 释放互斥体再拉起新进程），
    // 自己 spawn 会被单实例逻辑判定为"第二个实例"而直接退出。此调用不返回。
    app.restart();
}

/// 订阅 WebView2 的进程异常退出。渲染进程 / GPU 进程挂了会让页面白屏或黑屏，
/// 且不会自己恢复，交给看门狗重载；其他子进程（工具进程、沙箱助手等）Chromium
/// 自己会重建，只记日志。浏览器进程退出意味着整个 WebView2 环境没了，
/// 重载救不回来，也只能记日志（此时用户看到的是窗口直接消失/无响应）。
fn watch_process_failures(app: &tauri::AppHandle) {
    #[cfg(windows)]
    {
        use tauri::Manager;
        use webview2_com::{
            Microsoft::Web::WebView2::Win32::{
                COREWEBVIEW2_PROCESS_FAILED_KIND,
                COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
                COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
            },
            ProcessFailedEventHandler,
        };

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
                let needs_reload = kind
                    == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                        || kind
                            == COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED
                        || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED;
                // kind 0 = BROWSER_PROCESS_EXITED：整个 WebView2 浏览器进程没了，
                // 此时 Reload 必然失败（0x8007139F ERROR_INVALID_STATE），
                // 必须走"重建主窗口"换一个新环境，光重载只会白屏到底。
                let kind_dbg = format!("{kind:?}");
                let browser_gone =
                    kind_dbg.contains("BROWSER_PROCESS_EXITED") || kind_dbg.contains("(0)");
                if browser_gone {
                    RECOVERY_BROWSER_GONE.store(1, Ordering::SeqCst);
                    RECOVERY_LAST_KIND.store(KIND_BROWSER_GONE, Ordering::SeqCst);
                    RELOAD_REQUESTED.store(1, Ordering::SeqCst);
                    log::warn!("[webview-guard] WebView2 浏览器进程整进程退出 kind={kind:?}，请求重建主窗口");
                } else if needs_reload {
                    RECOVERY_LAST_KIND.store(KIND_RENDER_OR_GPU, Ordering::SeqCst);
                    RELOAD_REQUESTED.store(1, Ordering::SeqCst);
                    log::warn!("[webview-guard] WebView2 进程异常退出 kind={kind:?}，请求重载主窗口");
                } else {
                    RECOVERY_LAST_KIND.store(KIND_OTHER, Ordering::SeqCst);
                    log::info!("[webview-guard] WebView2 子进程事件 kind={kind:?}（交由运行时自恢复）");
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
