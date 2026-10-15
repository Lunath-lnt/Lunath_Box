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
/// 两次重载的最小间隔，防止重载风暴
const RELOAD_MIN_INTERVAL: u64 = 15_000;
/// 连续重载上限：超过就认为不是「拉一把」能解决的问题
const MAX_RELOAD_STREAK: u32 = 5;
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

        let Some(win) = app.get_webview_window(MAIN_LABEL) else {
            continue; // 主窗口已销毁，没得守
        };

        // 1) OS 的真实可见性。最小化时 Win32 的 IsWindowVisible 依旧返回 true，
        //    必须两个都看；这是任务栏/Alt+Tab/退全屏唤回窗口的唯一可靠信号。
        let visible =
            win.is_visible().unwrap_or(true) && !win.is_minimized().unwrap_or(false);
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
        if RELOAD_STREAK.load(Ordering::Relaxed) > 0 && beat > LAST_RELOAD_MS.load(Ordering::Relaxed)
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
            request_reload(
                &win,
                &format!("窗口可见但 {} 秒无心跳", silent_for / 1000),
            );
        } else if crashed {
            request_reload(&win, "WebView2 子进程异常退出");
        }
    }
}

fn request_reload(win: &tauri::WebviewWindow, reason: &str) {
    let now = now_ms();
    if now.saturating_sub(LAST_RELOAD_MS.load(Ordering::Relaxed)) < RELOAD_MIN_INTERVAL {
        return; // 太密了，等下一拍
    }
    let streak = RELOAD_STREAK.load(Ordering::Relaxed);
    if streak >= MAX_RELOAD_STREAK {
        if GAVE_UP_LOGGED.swap(1, Ordering::Relaxed) == 0 {
            log::error!(
                "[webview-guard] 连续 {streak} 次重载都未能唤回页面，停止自愈以免重载风暴；\
                 请检查该机 WebView2 运行时版本与显卡驱动（{reason}）"
            );
        }
        return;
    }
    RELOAD_STREAK.store(streak + 1, Ordering::Relaxed);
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

    log::warn!("[webview-guard] {reason} → 重载主窗口（第 {} 次）", streak + 1);
    let _ = win.with_webview(move |webview| {
        let controller = webview.controller();
        let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
            log::warn!("[webview-guard] 取不到 CoreWebView2，跳过重载");
            return;
        };
        if let Err(e) = unsafe { core.Reload() } {
            log::warn!("[webview-guard] Reload 失败: {e}");
        }
    });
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
                if needs_reload {
                    RELOAD_REQUESTED.store(1, Ordering::SeqCst);
                    log::warn!("[webview-guard] WebView2 进程异常退出 kind={kind:?}，请求重载主窗口");
                } else {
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
