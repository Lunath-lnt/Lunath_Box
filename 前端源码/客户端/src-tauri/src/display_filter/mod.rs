use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicPtr, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Window};

mod commands;
pub(crate) use commands::*;

mod session;
pub(crate) use session::*;

mod ramp;
pub(crate) use ramp::*;

mod preset;
pub(crate) use preset::*;

mod apply;
pub(crate) use apply::*;

mod icc;
pub(crate) use icc::*;

mod gamma;
pub(crate) use gamma::*;

mod filter;
pub(crate) use filter::*;

mod icc_tools;
pub(crate) use icc_tools::*;

mod auto;
pub(crate) use auto::*;

mod state;
pub(crate) use state::*;

mod monitor;
pub(crate) use monitor::*;

#[cfg(all(test, target_os = "windows"))]
mod delta_icc_tests {
    use super::*;

    /// 三角洲系列内置 ICC：每个预设都能找到文件、解析出非恒等 ramp，
    /// 且能派生出预览/数值面板所需的参数。
    #[test]
    fn delta_presets_parse_to_meaningful_ramps() {
        let ids = [
            "delta-super",
            "delta-a",
            "delta-b",
            "delta-c",
            "delta-d",
            "delta-e",
        ];
        for id in ids {
            let filename = preset_id_to_builtin_icc(id)
                .unwrap_or_else(|| panic!("{}: preset_id_to_builtin_icc 未映射", id));
            let path = get_builtin_icc_path(&filename)
                .unwrap_or_else(|e| panic!("{}: 找不到内置 ICC {}: {}", id, filename, e));
            let parsed = parse_icc_file(path.to_str().unwrap())
                .unwrap_or_else(|e| panic!("{}: 解析 {} 失败: {}", id, filename, e));

            let ramp = parsed.to_ramp_array();
            // 非恒等：至少一个通道在中间调偏离线性超过 2%
            let max_dev = (0..3)
                .map(|c| {
                    (32..224)
                        .map(|i| (ramp[c][i] as f64 / (i as u32 * 256) as f64 - 1.0).abs())
                        .fold(0.0f64, f64::max)
                })
                .fold(0.0f64, f64::max);
            assert!(
                max_dev > 0.02,
                "{}: ramp 看起来是恒等的 (max_dev={})",
                id,
                max_dev
            );

            // 预览/数值派生不 panic 且亮度数值落在 50–150 显示区间
            let (t, b, c, s, _g, _sc, _rb, _gb, _bb) = derive_params_from_icc_ramp(&ramp);
            assert!((50..=150).contains(&b), "{}: 派生亮度 {} 越界", id, b);
            assert!(
                (50..=150).contains(&c) && (50..=150).contains(&s),
                "{}: 派生对比/饱和越界",
                id
            );
            assert!((1000..=10000).contains(&t), "{}: 派生色温 {} 越界", id, t);
            let _ = compute_icc_preview(&ramp);
        }
    }
}

#[cfg(all(test, target_os = "windows"))]
mod coordination_tests {
    use super::*;
    use std::sync::mpsc::channel;
    use std::sync::Arc;
    use std::sync::Mutex as StdMutex;
    use std::thread;
    use std::time::Duration;

    /// 记录一次后端调用的操作类型。
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum Op {
        Capture,
        ApplyIcc,
        Write,
        Clear,
    }

    // 测试注入：置位后，假后端的 `clear` 模拟生产后端在系统关机/注销时的行为——
    // 跳过外部进程且**不报告清除成功**（返回 Err）。仅测试模块内可见。
    // 用 thread_local 而非进程级静态：cargo test 默认并行运行各测试线程，
    // 进程级标志会在测试间泄漏（一个测试置位会污染并行测试的 clear 语义）。
    thread_local! {
        static TEST_FORCE_SYSTEM_SHUTDOWN: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }

    /// 测试上下文：完全独立的协调层实例 + 假后端。不触碰全局静态状态、
    /// 不触碰真实 GDI / xcalib / 显示器。假后端：
    /// - `fail`: 指定某一步返回 Err；
    /// - `pause_on` / `pause_hit` / `release_rx`: 指定某一步在进入时阻塞，等待
    ///   `release_tx` 放行（用于制造可控时序；等待可超时，防止挂死）；
    /// - 记录调用顺序与最终模拟屏幕值，供断言“没有迟到写屏”。
    struct TestContext {
        ops: DisplayOps<'static>,
        order: Arc<StdMutex<Vec<Op>>>,
        screen: Arc<StdMutex<GammaRamp>>,
        fail: Arc<StdMutex<Option<Op>>>,
        pause_on: Arc<StdMutex<Option<Op>>>,
        pause_hit: Arc<StdMutex<Option<Op>>>,
        /// 后端阻塞等待的“放行”通道（backend 侧持有 receiver）。
        release_rx: Arc<StdMutex<Option<std::sync::mpsc::Receiver<()>>>>,
        /// 测试侧持有的“放行”发送端。
        release_tx: Option<std::sync::mpsc::Sender<()>>,
    }

    impl TestContext {
        fn new(count: usize) -> Self {
            let order: Arc<StdMutex<Vec<Op>>> = Arc::new(StdMutex::new(Vec::new()));
            let screen: Arc<StdMutex<GammaRamp>> = Arc::new(StdMutex::new([[0u16; 256]; 3]));
            let fail: Arc<StdMutex<Option<Op>>> = Arc::new(StdMutex::new(None));
            let pause_on: Arc<StdMutex<Option<Op>>> = Arc::new(StdMutex::new(None));
            let pause_hit: Arc<StdMutex<Option<Op>>> = Arc::new(StdMutex::new(None));
            let release_rx: Arc<StdMutex<Option<std::sync::mpsc::Receiver<()>>>> =
                Arc::new(StdMutex::new(None));
            let backend = FakeBackend {
                order: Arc::clone(&order),
                screen: Arc::clone(&screen),
                fail: Arc::clone(&fail),
                pause_on: Arc::clone(&pause_on),
                pause_hit: Arc::clone(&pause_hit),
                release_rx: Arc::clone(&release_rx),
            };
            let states: Mutex<Option<Vec<Mutex<DisplayState>>>> = Mutex::new(Some(
                (0..count)
                    .map(|_| Mutex::new(DisplayState::default()))
                    .collect(),
            ));
            let op_locks: Mutex<Vec<Arc<Mutex<()>>>> =
                Mutex::new((0..count).map(|_| Arc::new(Mutex::new(()))).collect());
            let ramps: Mutex<Vec<Mutex<Option<GammaRamp>>>> =
                Mutex::new((0..count).map(|_| Mutex::new(None)).collect());
            let shutting_down = AtomicBool::new(false);
            let _ops = DisplayOps {
                states: &states,
                op_locks: &op_locks,
                ramps: &ramps,
                shutting_down: &shutting_down,
                count,
                backend: &backend,
            };
            // 让 fake backend 与 DisplayOps 共享同一 release 通道
            let _ = backend;
            // 泄漏以避免借用在测试结束时失效 —— 但我们需要借用仅在测试体内有效：
            // 这里改用 Box::leak 以得到 'static 借用。
            let backend_leaked: &'static FakeBackend = Box::leak(Box::new(backend));
            let states_leaked: &'static Mutex<Option<Vec<Mutex<DisplayState>>>> =
                Box::leak(Box::new(states));
            let op_locks_leaked: &'static Mutex<Vec<Arc<Mutex<()>>>> =
                Box::leak(Box::new(op_locks));
            let ramps_leaked: &'static Mutex<Vec<Mutex<Option<GammaRamp>>>> =
                Box::leak(Box::new(ramps));
            let shutting_down_leaked: &'static AtomicBool = Box::leak(Box::new(shutting_down));
            let ops = DisplayOps {
                states: states_leaked,
                op_locks: op_locks_leaked,
                ramps: ramps_leaked,
                shutting_down: shutting_down_leaked,
                count,
                backend: backend_leaked,
            };
            TestContext {
                ops,
                order,
                screen,
                fail,
                pause_on,
                pause_hit,
                release_rx,
                release_tx: None,
            }
        }

        /// 让假后端在指定操作上暂停一次。测试持发送端，backend 持接收端。
        fn arm_pause(&mut self, op: Op) {
            let (tx, rx) = channel();
            *self.pause_on.lock().unwrap() = Some(op);
            *self.release_rx.lock().unwrap() = Some(rx);
            self.release_tx = Some(tx);
        }

        /// 放行暂停的后端调用。
        fn release_pause(&self) {
            self.release_tx.as_ref().unwrap().send(()).unwrap();
        }

        fn wait_paused(&self) {
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            loop {
                let hit = *self.pause_hit.lock().unwrap();
                if hit.is_some() {
                    return;
                }
                assert!(std::time::Instant::now() < deadline, "未等到暂停信号");
                thread::sleep(Duration::from_millis(2));
            }
        }

        fn log_order(&self) -> Vec<Op> {
            self.order.lock().unwrap().clone()
        }

        fn screen_value(&self) -> GammaRamp {
            *self.screen.lock().unwrap()
        }
    }

    /// 假后端：仅做物理 I/O 模拟，不参与版本/退出/待恢复协调逻辑（与真后端职责相同）。
    struct FakeBackend {
        order: Arc<StdMutex<Vec<Op>>>,
        screen: Arc<StdMutex<GammaRamp>>,
        fail: Arc<StdMutex<Option<Op>>>,
        pause_on: Arc<StdMutex<Option<Op>>>,
        pause_hit: Arc<StdMutex<Option<Op>>>,
        release_rx: Arc<StdMutex<Option<std::sync::mpsc::Receiver<()>>>>,
    }

    impl GammaBackend for FakeBackend {
        fn read(&self, _display: usize) -> Result<GammaRamp, String> {
            self.order.lock().unwrap().push(Op::Capture);
            self.maybe_pause(Op::Capture);
            if *self.fail.lock().unwrap() == Some(Op::Capture) {
                return Err("模拟捕获失败".to_string());
            }
            Ok([[1u16; 256]; 3])
        }
        fn write(&self, _display: usize, ramp: &GammaRamp) -> Result<(), String> {
            self.order.lock().unwrap().push(Op::Write);
            self.maybe_pause(Op::Write);
            if *self.fail.lock().unwrap() == Some(Op::Write) {
                return Err("模拟写回失败".to_string());
            }
            *self.screen.lock().unwrap() = *ramp;
            Ok(())
        }
        fn apply_icc(&self, _display: usize, _path: &Path) -> Result<(), String> {
            self.order.lock().unwrap().push(Op::ApplyIcc);
            self.maybe_pause(Op::ApplyIcc);
            if *self.fail.lock().unwrap() == Some(Op::ApplyIcc) {
                return Err("模拟应用 ICC 失败".to_string());
            }
            *self.screen.lock().unwrap() = [[2u16; 256]; 3];
            Ok(())
        }
        fn clear(&self, _display: usize) -> Result<(), String> {
            self.order.lock().unwrap().push(Op::Clear);
            self.maybe_pause(Op::Clear);
            if *self.fail.lock().unwrap() == Some(Op::Clear) {
                return Err("模拟线性清除失败".to_string());
            }
            // 模拟生产后端的关机语义：系统关机/注销时跳过外部清除进程，
            // 必须返回 Err（未执行清除），不得假装清除成功。
            if TEST_FORCE_SYSTEM_SHUTDOWN.with(|f| f.get()) {
                return Err("系统关机/注销中，已跳过 xcalib 清除，未执行清除".to_string());
            }
            *self.screen.lock().unwrap() = [[0u16; 256]; 3];
            Ok(())
        }
    }

    impl FakeBackend {
        fn maybe_pause(&self, op: Op) {
            let should_pause = *self.pause_on.lock().unwrap() == Some(op);
            if !should_pause {
                return;
            }
            *self.pause_hit.lock().unwrap() = Some(op);
            // 等待测试放行（可超时，防止挂死）。取走 receiver 只等一次。
            let rx = self.release_rx.lock().unwrap().take();
            if let Some(rx) = rx {
                let _ = rx.recv_timeout(Duration::from_secs(5));
            }
        }
    }

    // ─── 场景 1：首次捕获失败 → 不调用任何应用写屏 ───
    #[test]
    fn capture_failure_aborts_apply() {
        let ctx = TestContext::new(1);
        *ctx.fail.lock().unwrap() = Some(Op::Capture);
        let err = ctx.ops.apply(0, 1, "apply_filter");
        assert!(err.is_err(), "捕获失败必须中止应用");
        let order = ctx.log_order();
        assert_eq!(
            order,
            vec![Op::Capture],
            "捕获失败后不得有任何应用写屏: {:?}",
            order
        );
        assert_eq!(ctx.screen_value(), [[0u16; 256]; 3], "屏幕不得被修改");
    }

    // ─── 场景 2：直接 ICC 首次应用 → 先捕获，再应用 ───
    #[test]
    fn direct_icc_applies_capture_then_icc() {
        let ctx = TestContext::new(1);
        ctx.ops.with_state(0, |s| {
            s.icc_active = true;
            s.active_icc_id = Some("builtin_xxx".to_string());
        });
        // 内置 ICC 不存在时 apply 会走用户 ramp 分支；这里用捕获+恢复验证顺序：
        let err = ctx.ops.apply(0, 1, "apply_filter");
        // 若内置 ICC 不存在且无 icc_ramp，apply 返回 Ok(()) 但已捕获 —— 验证顺序以 order 为准
        let order = ctx.log_order();
        assert!(order.contains(&Op::Capture), "必须首先捕获: {:?}", order);
        let first = order.first().copied();
        assert_eq!(
            first,
            Some(Op::Capture),
            "捕获必须是第一次后端调用: {:?}",
            order
        );
        let _ = err;
    }

    // ─── 场景 3：精确恢复失败后重试 → 原始 Ramp 保留；第二次写回相同数据 ───
    #[test]
    fn exact_restore_failure_keeps_ramp_and_retries() {
        let ctx = TestContext::new(1);
        // 先捕获（后端 read 成功，写入 [[1;256];3] 到 ramps）
        ctx.ops.capture(0).unwrap();
        // 模拟一次恢复：先让写回失败
        *ctx.fail.lock().unwrap() = Some(Op::Write);
        let r1 = ctx.ops.restore(0);
        assert!(r1.is_err(), "写回失败必须返回 Err");
        assert!(ctx.ops.peek_ramp(0).is_some(), "失败后原始 ramp 必须保留");
        assert!(
            ctx.ops.with_state(0, |s| s.restore_pending).unwrap(),
            "失败后待恢复标记必须保留"
        );
        // 第二次恢复成功：必须写回相同数据
        *ctx.fail.lock().unwrap() = None;
        let r2 = ctx.ops.restore(0);
        assert!(
            matches!(r2, Ok(RestoreOutcome::Restored)),
            "第二次应精确恢复"
        );
        assert_eq!(
            ctx.screen_value(),
            [[1u16; 256]; 3],
            "写回数据必须是捕获的原始 ramp"
        );
        assert!(ctx.ops.peek_ramp(0).is_none(), "恢复成功后 ramp 应删除");
        assert!(
            !ctx.ops.with_state(0, |s| s.restore_pending).unwrap(),
            "恢复成功后待恢复标记应清除"
        );
    }

    // ─── 场景 4：已关闭但待恢复 → 再次关闭仍执行恢复 ───
    #[test]
    fn repeated_close_retries_restore() {
        let ctx = TestContext::new(1);
        // 应用已改屏：捕获原始 ramp（[[1;256];3]），pending=true。
        ctx.ops.capture(0).unwrap();
        ctx.ops.set_restore_pending(0, true);
        // 第一次关闭的恢复写回失败：
        *ctx.fail.lock().unwrap() = Some(Op::Write);
        let r1 = ctx.ops.restore(0);
        assert!(r1.is_err(), "写回失败必须返回 Err");
        assert!(
            ctx.ops.with_state(0, |s| s.restore_pending).unwrap(),
            "恢复失败后仍待恢复"
        );
        assert!(ctx.ops.peek_ramp(0).is_some(), "失败后原始 ramp 必须保留");
        // 再次关闭（重试）：写回成功，精确恢复。
        *ctx.fail.lock().unwrap() = None;
        let r = ctx.ops.restore(0);
        assert!(
            matches!(r, Ok(RestoreOutcome::Restored)),
            "再次关闭必须实际重试恢复"
        );
        assert_eq!(
            ctx.screen_value(),
            [[1u16; 256]; 3],
            "写回数据必须是捕获的原始 ramp"
        );
        assert!(
            !ctx.ops.with_state(0, |s| s.restore_pending).unwrap(),
            "恢复成功后待恢复标记应清除"
        );
    }

    // ─── 场景 5：从未修改过屏幕 → 关闭/退出不无故线性清除 ───
    #[test]
    fn never_modified_no_unnecessary_clear() {
        let ctx = TestContext::new(1);
        let r = ctx.ops.restore(0);
        assert!(
            matches!(r, Ok(RestoreOutcome::NothingToDo)),
            "未受影响不应执行任何写屏"
        );
        assert!(
            ctx.log_order().is_empty(),
            "不应有后端调用: {:?}",
            ctx.log_order()
        );
        // 退出清理同样不写屏
        ctx.ops.cleanup();
        assert!(
            ctx.log_order().is_empty(),
            "cleanup 不应写屏: {:?}",
            ctx.log_order()
        );
    }

    // ─── 场景 6：应用进行中退出 → 应用结束后恢复，退出等待恢复完成 ───
    #[test]
    fn exit_during_apply_waits_and_restores() {
        let mut ctx = TestContext::new(1);
        // 预捕获，避免 apply 在 capture 处暂停（我们用 ApplyIcc 暂停）。
        ctx.ops.capture(0).unwrap();
        // 用生成器产生一个操作版本（与生产一致：先提交意图再应用）。
        let gen = ctx
            .ops
            .submit(0, |s| {
                s.icc_active = true;
                s.active_icc_id = Some("builtin_xxx".to_string());
                s.icc_ramp = Some([[5u16; 256]; 3]);
                bump_operation_generation(s)
            })
            .unwrap();
        // 在 ApplyIcc 上设置暂停点，制造“写屏进行中”的时序。
        ctx.arm_pause(Op::ApplyIcc);
        // 应用线程通过**生产使用的版本化、持操作锁包装入口**执行
        //（run_if_current 内部持有该显示器操作锁——cleanup 会等待它）。
        let ops = ctx.ops;
        let apply_handle = thread::spawn(move || apply_filter_if_current_with(&ops, 0, gen));
        // 等待应用进入暂停点（写屏前，已持操作锁、已置 pending=true）。
        ctx.wait_paused();
        // 此时退出：cleanup 先置退出标志并使任务失效，然后等待操作锁
        //（被应用持有），应用完成后才拿到锁并恢复。
        let ops2 = ctx.ops;
        let cleanup_handle = thread::spawn(move || ops2.cleanup());
        // **同步证据**：等待 cleanup 已完成 begin_shutdown（置位退出标志），
        // 再放行应用——避免测试退化为"应用先完成、cleanup 后运行"。
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while !ctx.ops.is_shutting_down() {
            assert!(
                std::time::Instant::now() < deadline,
                "cleanup 未在超时内置位退出标志"
            );
            thread::sleep(Duration::from_millis(5));
        }
        // 放行应用（通过 release 通道恢复，而非等待超时）。
        ctx.release_pause();
        let summary = cleanup_handle.join().unwrap();
        let apply_result = apply_handle.join().unwrap();
        // 检查结果而不只是 join：cleanup 汇总恢复为 1，应用结果为 Executed（写屏完成）。
        assert_eq!(
            summary.restored, 1,
            "退出后必须完成一次精确恢复: {:?}",
            summary
        );
        match apply_result {
            Ok(RunResult::Executed(_)) => {}
            other => panic!("应用应完成 Executed（被阻塞后放行），实际 {:?}", other),
        }
        // 最终屏幕必须回到原始 ramp（[[1;256];3]）。
        assert_eq!(
            ctx.screen_value(),
            [[1u16; 256]; 3],
            "退出后不得残留应用滤镜"
        );
        // 调用顺序：应用写屏后跟一次恢复写回。
        let order = ctx.log_order();
        let apply_pos = order.iter().position(|o| *o == Op::ApplyIcc).unwrap();
        let write_pos = order.iter().position(|o| *o == Op::Write).unwrap();
        assert!(apply_pos < write_pos, "必须先应用后恢复: {:?}", order);
        assert!(
            !ctx.ops.with_state(0, |s| s.restore_pending).unwrap(),
            "恢复完成后标记应清除"
        );
    }

    // ─── 场景 7：退出后提交新应用 → 被拒绝，不发生物理写屏 ───
    #[test]
    fn submit_after_exit_is_rejected() {
        let ctx = TestContext::new(1);
        ctx.ops.begin_shutdown();
        let res = ctx.ops.submit(0, |s| {
            s.filter_active = true;
            bump_operation_generation(s)
        });
        assert!(res.is_none(), "退出后提交必须被拒绝");
        assert!(
            !ctx.ops.with_state(0, |s| s.filter_active).unwrap(),
            "状态不得被修改"
        );
        assert!(ctx.log_order().is_empty(), "不得发生任何后端调用");
    }

    // ─── 场景 8：关闭任务已过期 → 不关闭后续开启的滤镜，也不报告恢复完成 ───
    #[test]
    fn stale_close_does_not_restore_newer_filter() {
        let ctx = TestContext::new(1);
        // 捕获原始 ramp
        ctx.ops.capture(0).unwrap();
        // 第一次关闭意图：版本 g1
        let g1 = ctx
            .ops
            .with_state(0, |s| {
                s.filter_active = false;
                bump_operation_generation(s)
            })
            .unwrap();
        // 用户随后重新开启：版本 g2（更新的意图）
        let g2 = ctx
            .ops
            .with_state(0, |s| {
                s.filter_active = true;
                bump_operation_generation(s)
            })
            .unwrap();
        assert_ne!(g1, g2);
        // 旧的关闭任务 g1 被执行：必须跳过
        let r = ctx
            .ops
            .run_if_current(0, g1, "restore_filter", false, || ctx.ops.restore(0));
        match r {
            Ok(RunResult::SkippedStale) => {}
            Ok(RunResult::Executed(_)) => panic!("过期关闭任务不得执行恢复"),
            Err(e) => panic!("不应报错: {}", e),
        }
        // 状态仍保持开启
        assert!(
            ctx.ops.with_state(0, |s| s.filter_active).unwrap(),
            "后续开启的滤镜不得被关闭"
        );
        // 未报告恢复完成：没有 Write 写回
        assert_eq!(
            ctx.log_order(),
            vec![Op::Capture],
            "不得发生恢复写屏: {:?}",
            ctx.log_order()
        );
    }

    // ─── 场景 9：入口检查后发生退出 → 随后的锁内提交被拒绝 ───
    #[test]
    fn entry_check_then_exit_rejects_in_lock_submit() {
        let ctx = TestContext::new(1);
        // 入口快速检查通过（未退出）
        assert!(!ctx.ops.is_shutting_down());
        // 退出在状态锁内置位（模拟 cleanup 已经执行）
        ctx.ops.begin_shutdown();
        // 锁内提交必须拒绝
        let res = ctx.ops.submit(0, |s| {
            s.filter_active = true;
            bump_operation_generation(s)
        });
        assert!(res.is_none());
        assert!(!ctx.ops.with_state(0, |s| s.filter_active).unwrap());
    }

    // ─── 场景 10：恢复写回进行中连续关闭两次 → 不丢失最终恢复任务，最终屏幕恢复 ───
    #[test]
    fn close_twice_during_restore_still_restores() {
        let mut ctx = TestContext::new(1);
        // 应用已改屏：捕获了原始 ramp（[[1;256];3]），pending=true。
        ctx.ops.capture(0).unwrap();
        ctx.ops.set_restore_pending(0, true);
        // 在恢复的写回步骤上设置暂停点，制造“第一次关闭的恢复正在执行”的时序。
        ctx.arm_pause(Op::Write);
        let ops = ctx.ops;
        let restore_thread = thread::spawn(move || ops.restore(0));
        // 等待写回暂停命中（恢复已持有操作锁）
        ctx.wait_paused();
        // 关闭两次：都被接受（版本递增 + 各自派发版本化恢复）。由于第一次恢复
        // 持有操作锁，后续恢复任务会在锁上等待；锁内版本检查会让过期者跳过。
        let g1 = ctx
            .ops
            .with_state(0, |s| {
                s.filter_active = false;
                bump_operation_generation(s)
            })
            .unwrap();
        let g2 = ctx
            .ops
            .with_state(0, |s| {
                s.filter_active = false;
                bump_operation_generation(s)
            })
            .unwrap();
        let _ = (g1, g2);
        // 放行写回：第一次恢复完成（精确恢复，ramp 删除、pending 清除）。
        ctx.release_pause();
        let _ = restore_thread.join().unwrap();
        // 最终：pending 已清除，屏幕回到原始 ramp（没有丢失最终恢复任务）。
        assert!(
            !ctx.ops.with_state(0, |s| s.restore_pending).unwrap(),
            "最终恢复任务不得丢失"
        );
        assert_eq!(ctx.screen_value(), [[1u16; 256]; 3], "最终屏幕必须恢复");
    }

    // ─── 场景 11：捕获期间连续关闭两次 → 最终恢复任务不丢失 ───
    // 与场景 10（恢复写回暂停时再次关闭）不同：这里初始**没有原始 Ramp、没有
    // pending**——应用任务已获准执行但仍在捕获原始 ramp（后端 read 尚未返回）。
    // 该时序覆盖“应用尚未捕获、待恢复记录尚未建立”时的漏洞：
    // 第二次关闭不能因开关已关闭 / pending 未置位而放弃安排恢复。
    #[test]
    fn close_twice_during_capture_still_restores() {
        let mut ctx = TestContext::new(1);
        // 初始：无 ramp、无 pending（默认即为 None/false）。
        assert!(ctx.ops.peek_ramp(0).is_none(), "初始不应有原始 ramp");
        assert!(
            !ctx.ops.with_state(0, |s| s.restore_pending).unwrap(),
            "初始不应有待恢复标记"
        );

        // A：提交开启并进入应用执行器（先捕获再应用 ICC）。
        // 应用路径使用生产执行器 run_if_current + apply，捕获即 run 内的 capture 步骤。
        let gen_apply = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                s.icc_active = true;
                s.active_icc_id = Some("builtin_xxx".to_string());
                s.icc_ramp = Some([[9u16; 256]; 3]); // 用户 ICC ramp（apply 会用它写临时 ICC）
                bump_operation_generation(s)
            })
            .unwrap();
        // 在捕获（read）处暂停：应用已取得操作锁，后端 read 尚未返回。
        ctx.arm_pause(Op::Capture);
        let ops = ctx.ops;
        let apply_handle = thread::spawn(move || {
            ops.run_if_current(0, gen_apply, "apply_filter", false, || {
                ops.apply(0, gen_apply, "apply_filter")
            })
        });
        ctx.wait_paused(); // 应用已暂停在捕获

        // B：第一次关闭（在应用暂停期间提交，尚未取得操作锁）。
        let g1 = ctx.ops.submit(0, |s| {
            s.filter_active = false;
            bump_operation_generation(s)
        });
        assert!(g1.is_some(), "第一次关闭必须被接受");
        // C：第二次关闭（在应用暂停期间提交，成为最新版本）。
        let g2 = ctx.ops.submit(0, |s| {
            s.filter_active = false;
            bump_operation_generation(s)
        });
        assert!(g2.is_some(), "第二次关闭必须被接受");
        // B/C 提交必须发生在 A 暂停期间（此时应用尚未完成捕获）。
        assert_eq!(
            *ctx.pause_hit.lock().unwrap(),
            Some(Op::Capture),
            "提交应在捕获暂停期间发生"
        );

        // 放行捕获：应用继续。此时应用任务已过期（版本已被两次关闭推进）——
        // capture_if_current 在捕获完成后复查版本，把“未执行写屏”传播为 SkippedStale，
        // 而不是包装成 Executed——调用方不会把未应用的滤镜登记为成功。
        ctx.release_pause();
        let apply_result = apply_handle.join().unwrap();
        // run_if_current 外层包一层 Executed（本次初次检查通过），内层是 apply 的结果：
        // 捕获后版本复查发现过期必须为内层 SkippedStale——不得出现内层 Executed（那是“已写屏”）。
        match apply_result {
            Ok(RunResult::Executed(RunResult::SkippedStale)) => {}
            Ok(RunResult::Executed(RunResult::Executed(()))) => {
                panic!("捕获后版本已过期，应用必须报告 SkippedStale，不得报 Executed")
            }
            Ok(RunResult::SkippedStale) => panic!("初次锁内检查不应过期（版本在捕获后才被推进）"),
            Err(e) => panic!("应用任务不应失败: {}", e),
        }
        // 执行关闭恢复：用生产执行器逐次派发版本化恢复。
        // g1（过期）可跳过，但必须安排；g2（最新）承担最终恢复。
        let r1 = ctx
            .ops
            .run_if_current(0, g1.unwrap(), "restore_filter", false, || {
                ctx.ops.restore(0)
            });
        let r2 = ctx
            .ops
            .run_if_current(0, g2.unwrap(), "restore_filter", false, || {
                ctx.ops.restore(0)
            });
        match r1 {
            Ok(RunResult::SkippedStale) => {}
            other => panic!(
                "第一次关闭恢复应过期跳过（其版本已被第二次关闭推进），实际 {:?}",
                other.map(|_| ())
            ),
        }
        match r2 {
            Ok(RunResult::Executed(_)) => {}
            other => panic!("第二次关闭必须承担最终恢复，实际 {:?}", other.map(|_| ())),
        }
        // 核心：应用任务不得产生 ICC 写屏（捕获后版本复查生效）。
        assert!(
            !ctx.log_order().contains(&Op::ApplyIcc),
            "捕获后版本已过期，不得发生应用写屏: {:?}",
            ctx.log_order()
        );

        // 最终断言：
        // - 最后一次物理写屏是恢复（Write），之后没有迟到应用（ApplyIcc 不得在 Write 之后）。
        let order = ctx.log_order();
        let last_write = order.iter().rposition(|o| *o == Op::Write);
        assert!(last_write.is_some(), "必须发生恢复写屏: {:?}", order);
        let after_last_write = &order[last_write.unwrap() + 1..];
        assert!(
            !after_last_write.contains(&Op::ApplyIcc),
            "恢复之后不得有迟到应用: {:?}",
            order
        );
        // - 最终模拟屏幕等于原始 ramp（[[1;256];3]，捕获值）。
        assert_eq!(
            ctx.screen_value(),
            [[1u16; 256]; 3],
            "最终屏幕必须恢复为原始 ramp"
        );
        // - pending 清除；原始 ramp 按成功恢复规则释放。
        assert!(
            !ctx.ops.with_state(0, |s| s.restore_pending).unwrap(),
            "恢复完成后待恢复标记应清除"
        );
        assert!(ctx.ops.peek_ramp(0).is_none(), "恢复成功后原始 ramp 应释放");
    }

    // ─── 场景 12：无效显示器索引 → 明确拒绝，不触碰任何显示器后端 ───
    #[test]
    fn invalid_display_index_is_rejected() {
        let ctx = TestContext::new(1);
        // 空状态集合：with_state/submit/op_lock/restore 都必须拒绝。
        //（TestContext 构造 1 台；用 count=0 构造空集合验证空集合路径）
        // 这里用越界索引 5 验证：不得夹取到 0 号显示器。
        assert!(
            ctx.ops.with_state(5, |s| s.filter_active).is_none(),
            "越界索引不得夹取"
        );
        assert!(
            ctx.ops.submit(5, |s| s.filter_active).is_none(),
            "越界索引提交必须拒绝"
        );
        assert!(ctx.ops.op_lock(5).is_none(), "越界索引不得返回锁");
        assert!(ctx.ops.restore(5).is_err(), "越界索引恢复必须报错");
        assert!(
            ctx.ops.apply(5, 1, "apply_filter").is_err(),
            "越界索引应用必须报错"
        );
        assert!(
            ctx.ops
                .run_if_current(5, 1, "apply_filter", false, || Ok(()))
                .is_err(),
            "越界索引执行器必须拒绝"
        );
        // 未发生任何后端调用（未触碰任何显示器）。
        assert!(
            ctx.log_order().is_empty(),
            "越界索引不得触碰任何显示器后端: {:?}",
            ctx.log_order()
        );
        // 0 号显示器状态不受影响。
        assert!(!ctx.ops.with_state(0, |s| s.filter_active).unwrap());
    }

    // ─── 降级结果 1：无原始 Ramp、待恢复、清除成功 → 返回降级结果 ───
    #[test]
    fn degraded_clear_reports_degraded() {
        let ctx = TestContext::new(1);
        ctx.ops.set_restore_pending(0, true);
        let r = ctx.ops.restore(0);
        assert!(
            matches!(r, Ok(RestoreOutcome::DegradedCleared)),
            "应返回降级清除结果: {:?}",
            r
        );
        assert!(
            !ctx.ops.with_state(0, |s| s.restore_pending).unwrap(),
            "清除成功后标记清除"
        );
        assert_eq!(ctx.screen_value(), [[0u16; 256]; 3]);
        let order = ctx.log_order();
        assert_eq!(order, vec![Op::Clear], "仅执行线性清除: {:?}", order);
    }

    // ─── 降级结果 2：无原始 Ramp、待恢复、清除失败 → 返回错误，待恢复保留 ───
    #[test]
    fn degraded_clear_failure_keeps_pending() {
        let ctx = TestContext::new(1);
        ctx.ops.set_restore_pending(0, true);
        *ctx.fail.lock().unwrap() = Some(Op::Clear);
        let r = ctx.ops.restore(0);
        assert!(r.is_err(), "清除失败必须返回 Err");
        assert!(
            ctx.ops.with_state(0, |s| s.restore_pending).unwrap(),
            "失败后待恢复标记必须保留"
        );
        // 第二次恢复成功
        *ctx.fail.lock().unwrap() = None;
        let r2 = ctx.ops.restore(0);
        assert!(matches!(r2, Ok(RestoreOutcome::DegradedCleared)));
        assert!(!ctx.ops.with_state(0, |s| s.restore_pending).unwrap());
    }

    // ─── 关机跳过清除：未执行清除不得报告清除成功 ───
    // 系统关机/注销时 clear 因跳过外部进程而未执行；restore 必须报错、
    // 保留待恢复标记，cleanup 计入失败而不是 restored/degraded。
    // 通过测试注入开关模拟“系统关机”标志，不模拟真实 Windows 关机。
    #[test]
    fn system_shutdown_skipped_clear_is_not_success() {
        let ctx = TestContext::new(1);
        ctx.ops.set_restore_pending(0, true);
        TEST_FORCE_SYSTEM_SHUTDOWN.with(|f| f.set(true));
        let r = ctx.ops.restore(0);
        TEST_FORCE_SYSTEM_SHUTDOWN.with(|f| f.set(false));
        assert!(
            r.is_err(),
            "关机时跳过清除必须返回错误，不得报告 DegradedCleared: {:?}",
            r
        );
        // 未执行清除：待恢复标记保留，屏幕未被修改。
        assert!(
            ctx.ops.with_state(0, |s| s.restore_pending).unwrap(),
            "未执行清除，待恢复标记必须保留"
        );
        assert_eq!(ctx.screen_value(), [[0u16; 256]; 3], "屏幕不得被修改");
        let order = ctx.log_order();
        assert_eq!(order, vec![Op::Clear], "仅尝试过一次清除: {:?}", order);

        // cleanup 同样不能把它计入成功：pending 仍为 true（restored/degraded 路径都会清除标记）。
        // CleanupSummary 现在直接返回计数（failed/restored/degraded/idle），不再仅靠
        // "pending 保留" 间接推断失败计入。
        TEST_FORCE_SYSTEM_SHUTDOWN.with(|f| f.set(true));
        let summary = ctx.ops.cleanup();
        TEST_FORCE_SYSTEM_SHUTDOWN.with(|f| f.set(false));
        assert_eq!(
            summary.failed, 1,
            "关机跳过清除必须计入 failed: {:?}",
            summary
        );
        assert_eq!(
            summary.restored, 0,
            "未发生精确恢复，不得计入 restored: {:?}",
            summary
        );
        assert_eq!(
            summary.degraded, 0,
            "未发生降级清除，不得计入 degraded: {:?}",
            summary
        );
        assert_eq!(
            summary.idle, 0,
            "存在待恢复目标，cleanup 不得计入 idle: {:?}",
            summary
        );
        assert!(
            ctx.ops.with_state(0, |s| s.restore_pending).unwrap(),
            "cleanup 计入失败，待恢复标记保留"
        );
    }

    // ─── 捕获后跳过必须传播为 SkippedStale（单元级：apply 直接返回）───
    #[test]
    fn apply_reports_skipped_stale_when_version_changes_during_capture() {
        let mut ctx = TestContext::new(1);
        let gen = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                s.icc_active = true;
                s.active_icc_id = Some("builtin_xxx".to_string());
                s.icc_ramp = Some([[9u16; 256]; 3]);
                bump_operation_generation(s)
            })
            .unwrap();
        ctx.arm_pause(Op::Capture);
        let ops = ctx.ops;
        let handle = thread::spawn(move || {
            ops.run_if_current(0, gen, "apply_filter", false, || {
                ops.apply(0, gen, "apply_filter")
            })
        });
        ctx.wait_paused();
        // 捕获暂停期间推进版本（模拟一次更新的关闭意图）。
        let _ = ctx.ops.submit(0, |s| {
            s.filter_active = false;
            bump_operation_generation(s)
        });
        ctx.release_pause();
        // run_if_current 对 apply 闭包结果外层包一层 Executed；内层 SkippedStale
        // 必须保留——这就是“未执行”信号，不得丢失。
        match handle.join().unwrap() {
            Ok(RunResult::Executed(RunResult::SkippedStale)) => {}
            other => panic!(
                "捕获后版本过期必须返回 SkippedStale，实际 {:?}",
                other.map(|_| ())
            ),
        }
        assert!(
            !ctx.log_order().contains(&Op::ApplyIcc),
            "不得发生应用写屏: {:?}",
            ctx.log_order()
        );
    }

    // ─── 自动归属层测试 ───
    // 以下测试覆盖"自动开启/失败/退出/接管"场景下，归属记录的条件登记、条件弃权、
    // 拓扑失效检测等行为。归属锁与设备拓扑均通过测试注入的独立 slot/闭包控制，
    // 不触碰全局 static 状态。

    /// 构造一条归属记录（默认小工具，便于测试直接构造各种 state/版本组合）。
    fn make_record(session: u64, idx: usize, gen: u64, state: AutoSessionState) -> AutoOwnership {
        AutoOwnership {
            session,
            display_idx: idx,
            device_name: format!("DEV{}", idx),
            display_count: 1,
            operation_generation: gen,
            state,
            restore_generation: None,
        }
    }

    // ─── 场景 13：旧自动任务应用失败需要回滚，但新意图已提交 → 旧失败不得取消新任务 ───
    #[test]
    fn old_failed_apply_does_not_cancel_new_intent() {
        // 场景：旧自动会话 1 应用失败需要回滚（auto_rollback_failed_apply），
        // 但用户已经提交了新的开启意图（会话 2 已登记 Applying）。
        // 期望：旧任务的回滚因版本过期而条件关闭被拒绝，不得清除/改写会话 2 的记录，
        // 不得写屏，新意图保留。
        let ctx = TestContext::new(1);
        // 旧自动会话 1：开启意图，登记版本 g1。
        let g1 = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                bump_operation_generation(s)
            })
            .unwrap();
        let slot: AutoOwnershipSlot =
            StdMutex::new(Some(make_record(1, 0, g1, AutoSessionState::Applying)));
        // 新意图（会话 2）提交，版本推进到 g2，登记覆盖 slot。
        let g2 = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                bump_operation_generation(s)
            })
            .unwrap();
        *slot.lock().unwrap() = Some(make_record(2, 0, g2, AutoSessionState::Applying));
        // 旧会话 1 的回滚：版本 g1 已过期，conditional_close 返回 None → 不写屏、不动状态。
        let rolled = auto_rollback_failed_apply(&slot, 1, &ctx.ops);
        assert_eq!(
            rolled,
            RollbackOutcome::Superseded,
            "旧会话已过期，rollback 必须返回 Superseded"
        );
        // 旧会话的条件弃权：归属已属于会话 2，不得被会话 1 释放。
        assert!(
            !auto_release_if_owned(&slot, 1),
            "旧会话不得释放新会话的归属"
        );
        // slot 仍是会话 2 的 Applying 记录，版本为 g2。
        let rec = slot.lock().unwrap().clone().expect("slot 必须仍持有归属");
        assert_eq!(rec.session, 2);
        assert_eq!(rec.state, AutoSessionState::Applying);
        assert_eq!(rec.operation_generation, g2);
        // 新意图的 filter_active 保留。
        assert_eq!(ctx.ops.with_state(0, |s| s.filter_active), Some(true));
        // 未发生任何后端调用（无 Capture/ApplyIcc/Write/Clear）。
        assert!(
            ctx.log_order().is_empty(),
            "旧失败回滚不得写屏: {:?}",
            ctx.log_order()
        );
    }

    // ─── 场景 14：旧自动任务 SkippedStale → 条件弃权不得清除新会话归属 ───
    #[test]
    fn old_skipped_apply_does_not_clear_new_ownership() {
        // 场景：旧自动会话 1 的 apply 路径返回 SkippedStale，调用 auto_release_if_owned
        // 试图条件弃权；归属已被会话 2 接管，旧会话 1 不得清除新会话的记录。
        let ctx = TestContext::new(1);
        // slot 直接放置会话 2 的 Applying 记录（任意版本）。
        let g2 = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                bump_operation_generation(s)
            })
            .unwrap();
        let slot: AutoOwnershipSlot =
            StdMutex::new(Some(make_record(2, 0, g2, AutoSessionState::Applying)));
        // 旧会话 1 试图条件弃权：记录不属于 session 1，必须返回 false。
        assert!(
            !auto_release_if_owned(&slot, 1),
            "旧会话 1 不得释放会话 2 的归属"
        );
        // slot 仍为会话 2 的记录。
        let rec = slot.lock().unwrap().clone().expect("会话 2 归属必须保留");
        assert_eq!(rec.session, 2);
        assert_eq!(rec.state, AutoSessionState::Applying);
        // 同时验证：会话 2 自己可以正常条件弃权（确认归属状态合法）。
        assert!(auto_release_if_owned(&slot, 2), "会话 2 应能释放自己的归属");
        assert!(slot.lock().unwrap().is_none());
    }

    // ─── 场景 15：旧自动任务晚到成功 → 不得登记为当前自动会话 ───
    #[test]
    fn late_success_of_old_auto_task_not_registered() {
        // 场景：旧自动会话 1 的 apply 实际写屏完成（晚到），调用 auto_mark_applied
        // 试图登记为 Applied；归属已被会话 2 接管，旧会话 1 不得改写他人记录。
        let ctx = TestContext::new(1);
        let g2 = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                bump_operation_generation(s)
            })
            .unwrap();
        let slot: AutoOwnershipSlot =
            StdMutex::new(Some(make_record(2, 0, g2, AutoSessionState::Applying)));
        // 旧会话 1 试图登记 Applied：session 不匹配 → 必须返回 false。
        assert!(
            !auto_mark_applied(&slot, 1, &ctx.ops),
            "旧会话 1 不得登记覆盖会话 2 的记录"
        );
        // slot 仍为会话 2 的 Applying（未被改写）。
        let rec = slot.lock().unwrap().clone().expect("会话 2 归属必须保留");
        assert_eq!(rec.session, 2);
        assert_eq!(
            rec.state,
            AutoSessionState::Applying,
            "旧会话不得改写 state 为 Applied"
        );
    }

    // ─── 场景 16：自动恢复针对登记时的目标显示器，不查询 active index ───
    #[test]
    fn auto_restore_targets_original_display_not_active() {
        // 场景：自动开启目标是显示器 A（index 0），随后"界面切到显示器 B"。
        // 游戏结束触发自动恢复时，恢复决策必须用登记时的 display_idx=0，
        // 不得因界面切换到 B 而去恢复 B。拓扑闭包与登记一致 → Proceed。
        let ctx = TestContext::new(2);
        // 自动开启显示器 A：捕获原 ramp 并置 pending。
        let g1 = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                bump_operation_generation(s)
            })
            .unwrap();
        ctx.ops.capture(0).unwrap();
        ctx.ops.set_restore_pending(0, true);
        // 手工构造归属记录：display_idx=0, device_name="DEV0", display_count=2（与拓扑一致）。
        let slot: AutoOwnershipSlot = StdMutex::new(Some(AutoOwnership {
            session: 1,
            display_idx: 0,
            device_name: "DEV0".to_string(),
            display_count: 2,
            operation_generation: g1,
            state: AutoSessionState::Applied,
            restore_generation: None,
        }));
        // 决策：拓扑闭包返回 ("DEV0", 2) — 与登记匹配 → Proceed{display_idx:0, ..}。
        let decision =
            auto_restore_decision(&slot, 1, &ctx.ops, |idx| Some((format!("DEV{}", idx), 2)));
        let rgen = match decision {
            AutoRestoreDecision::Proceed {
                display_idx,
                restore_generation,
            } => {
                assert_eq!(
                    display_idx, 0,
                    "恢复必须针对登记时的显示器 A（index 0），不得切到 B"
                );
                restore_generation
            }
            other => panic!("拓扑一致时必须 Proceed，实际 {:?}", other),
        };
        // 执行版本化恢复。
        let r = restore_display_default_if_current_with(&ctx.ops, 0, rgen).unwrap();
        assert!(
            matches!(r, RunResult::Executed(RestoreOutcome::Restored)),
            "恢复必须执行成功: {:?}",
            r
        );
        // 收尾：从 Applied 转 Restoring 后由 finish_restore 移除。
        assert!(auto_finish_restore(&slot, 1));
        assert!(slot.lock().unwrap().is_none(), "恢复成功后 slot 必须清空");
        // 显示器 B 完全未被触碰。
        assert_eq!(
            ctx.ops
                .with_state(1, |s| (s.filter_active, s.restore_pending)),
            Some((false, false)),
            "显示器 B 不得被自动恢复触碰"
        );
        // 后端调用顺序：一次 Capture（开启时）+ 一次 Write（恢复）。
        assert_eq!(
            ctx.log_order(),
            vec![Op::Capture, Op::Write],
            "必须恰好一次捕获 + 一次恢复写屏: {:?}",
            ctx.log_order()
        );
    }

    // ─── 场景 17：用户接管（版本被推进）→ Superseded，不覆盖用户选择 ───
    #[test]
    fn user_takeover_during_game_stops_auto_restore() {
        // 场景：自动开启后用户在游戏过程中手动修改 → 游戏结束自动恢复时
        // 版本已被用户推进，决策必须返回 Superseded，不得写屏。
        let ctx = TestContext::new(1);
        let g1 = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                bump_operation_generation(s)
            })
            .unwrap();
        ctx.ops.capture(0).unwrap();
        ctx.ops.set_restore_pending(0, true);
        let slot: AutoOwnershipSlot =
            StdMutex::new(Some(make_record(1, 0, g1, AutoSessionState::Applied)));
        // 用户手动操作：关闭滤镜并推进版本（g2）。
        let _ = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = false;
                bump_operation_generation(s)
            })
            .unwrap();
        // 决策：conditional_close 因版本已过期返回 None → Superseded，slot 清空。
        let decision =
            auto_restore_decision(&slot, 1, &ctx.ops, |_idx| Some(("DEV0".to_string(), 1)));
        assert!(
            matches!(decision, AutoRestoreDecision::Superseded),
            "用户接管后必须 Superseded，实际 {:?}",
            decision
        );
        assert!(slot.lock().unwrap().is_none(), "Superseded 必须丢弃旧归属");
        // 未发生任何恢复写屏：log_order 仍只有开启时的 Capture。
        assert_eq!(
            ctx.log_order(),
            vec![Op::Capture],
            "自动恢复不得写屏: {:?}",
            ctx.log_order()
        );
        // 用户意图保留（filter_active=false）。
        assert_eq!(ctx.ops.with_state(0, |s| s.filter_active), Some(false));
    }

    // ─── 场景 18：恢复失败保留重试责任；用户接管停止旧重试 ───
    #[test]
    fn auto_restore_failure_keeps_retry_and_user_takeover_stops_it() {
        // 场景 6a：恢复失败 → slot 必须保留 Restoring 状态以承担重试。
        let ctx = TestContext::new(1);
        let g1 = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                bump_operation_generation(s)
            })
            .unwrap();
        ctx.ops.capture(0).unwrap();
        ctx.ops.set_restore_pending(0, true);
        let slot: AutoOwnershipSlot =
            StdMutex::new(Some(make_record(1, 0, g1, AutoSessionState::Applied)));
        let decision =
            auto_restore_decision(&slot, 1, &ctx.ops, |_idx| Some(("DEV0".to_string(), 1)));
        let rgen = match decision {
            AutoRestoreDecision::Proceed {
                restore_generation, ..
            } => restore_generation,
            other => panic!("拓扑一致必须 Proceed，实际 {:?}", other),
        };
        // 写回失败：restore 返回 Err。
        *ctx.fail.lock().unwrap() = Some(Op::Write);
        let r = restore_display_default_if_current_with(&ctx.ops, 0, rgen);
        assert!(r.is_err(), "写回失败必须返回 Err");
        // slot 仍存在，state==Restoring 且 restore_generation==Some(rgen)。
        let rec = slot
            .lock()
            .unwrap()
            .clone()
            .expect("失败后 slot 必须保留归属");
        assert_eq!(
            rec.state,
            AutoSessionState::Restoring,
            "恢复失败后状态必须为 Restoring 以保留重试责任"
        );
        assert_eq!(
            rec.restore_generation,
            Some(rgen),
            "恢复失败后 restore_generation 必须保留以重试"
        );

        // 场景 6b：重试成功 → 收尾清理。
        *ctx.fail.lock().unwrap() = None;
        let r = restore_display_default_if_current_with(&ctx.ops, 0, rgen).unwrap();
        assert!(
            matches!(r, RunResult::Executed(RestoreOutcome::Restored)),
            "重试必须恢复成功: {:?}",
            r
        );
        assert!(auto_finish_restore(&slot, 1));
        assert!(slot.lock().unwrap().is_none(), "成功后 slot 必须清空");
        assert_eq!(
            ctx.screen_value(),
            [[1u16; 256]; 3],
            "屏幕必须恢复为原始 ramp"
        );
        assert!(
            !ctx.ops.with_state(0, |s| s.restore_pending).unwrap(),
            "恢复成功后待恢复标记必须清除"
        );

        // 场景 6c：用户接管 → 重试必须跳过期、不得写屏、归属被会话 2 接管并最终释放。
        // 重新登记会话 2：开启 + 捕获 + pending + Applied 记录。
        let g3 = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                bump_operation_generation(s)
            })
            .unwrap();
        ctx.ops.capture(0).unwrap();
        ctx.ops.set_restore_pending(0, true);
        let slot: AutoOwnershipSlot =
            StdMutex::new(Some(make_record(2, 0, g3, AutoSessionState::Applied)));
        let decision =
            auto_restore_decision(&slot, 2, &ctx.ops, |_idx| Some(("DEV0".to_string(), 1)));
        let rgen2 = match decision {
            AutoRestoreDecision::Proceed {
                restore_generation, ..
            } => restore_generation,
            other => panic!("拓扑一致必须 Proceed，实际 {:?}", other),
        };
        // 写回失败：记录进入 Restoring。
        *ctx.fail.lock().unwrap() = Some(Op::Write);
        let r = restore_display_default_if_current_with(&ctx.ops, 0, rgen2);
        assert!(r.is_err(), "写回失败必须返回 Err");
        // 用户接管：推进版本（g4）。
        let _ = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                bump_operation_generation(s)
            })
            .unwrap();
        // 重试旧恢复 rgen2：版本已过期，必须 SkippedStale，不得写屏。
        let order_before = ctx.log_order().len();
        let r = restore_display_default_if_current_with(&ctx.ops, 0, rgen2).unwrap();
        assert!(
            matches!(r, RunResult::SkippedStale),
            "用户接管后旧重试必须 SkippedStale，实际 {:?}",
            r
        );
        assert_eq!(
            ctx.log_order().len(),
            order_before,
            "旧重试不得产生新写屏: {:?}",
            ctx.log_order()
        );
        // 会话 2 条件弃权：slot 必须清空。
        assert!(auto_release_if_owned(&slot, 2));
        assert!(slot.lock().unwrap().is_none());
    }

    // ─── 场景 19：拓扑变化（设备名/数量不符）→ TargetGone，不写任何显示器 ───

    // ─── 场景 20：生产应用包装层 apply_filter_if_current_with 必须返回单层 SkippedStale ───
    #[test]
    fn production_apply_wrapper_reports_single_layer_skipped_stale() {
        // 场景：apply_filter_if_current_with 是生产使用的应用包装层。捕获期间
        // 版本被推进时必须向调用方返回**单层** SkippedStale（不是被 run_if_current
        // 外层包成 Executed(SkippedStale) 的双层结构），同时不发生应用写屏。
        let mut ctx = TestContext::new(1);
        // 准备：登记意图（启用 filter + icc + 自定义 icc_ramp，模拟真实启用路径）。
        let gen = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                s.icc_active = true;
                s.active_icc_id = Some("builtin_xxx".to_string());
                s.icc_ramp = Some([[9u16; 256]; 3]);
                bump_operation_generation(s)
            })
            .unwrap();
        // 在 Capture 暂停点制造时序：apply 内部捕获期间被用户推进版本。
        ctx.arm_pause(Op::Capture);
        let ops = ctx.ops;
        let handle = thread::spawn(move || apply_filter_if_current_with(&ops, 0, gen));
        ctx.wait_paused();
        // 暂停期间推进版本（关闭意图）。
        let _ = ctx.ops.submit(0, |s| {
            s.filter_active = false;
            bump_operation_generation(s)
        });
        ctx.release_pause();
        // 结果必须精确为 Ok(RunResult::SkippedStale)——单层，不是 Ok(Executed(SkippedStale))。
        match handle.join().unwrap() {
            Ok(RunResult::SkippedStale) => {}
            Ok(RunResult::Executed(_)) => {
                panic!("生产包装层必须返回单层 SkippedStale，不得为 Executed(...)")
            }
            Err(e) => panic!("不应报错: {}", e),
        }
        // 未发生 ApplyIcc 写屏。
        assert!(
            !ctx.log_order().contains(&Op::ApplyIcc),
            "不得发生应用写屏: {:?}",
            ctx.log_order()
        );
    }

    // ─── 第 3A 收尾：资格竞争 / 在途关闭 / 晚到接管 ───

    // 场景 21：自动开启资格竞争（原子条件开启）
    // 自动逻辑预检查（读到关闭）后、条件开启提交前，用户先手动开启并推进版本；
    // 条件开启必须被拒绝（返回 None），不创建自动归属、不覆盖手动意图、不写屏。
    #[test]
    fn conditional_enable_rejected_when_user_opened_first() {
        let ctx = TestContext::new(1);
        // 模拟自动逻辑预检查：初始为关闭。
        assert_eq!(ctx.ops.with_state(0, |s| s.filter_active), Some(false));
        // 用户先手动开启（提交意图并推进版本到 g1）。
        let g1 = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                bump_operation_generation(s)
            })
            .unwrap();
        // 自动逻辑的条件开启：当前已开启 → 必须拒绝，不得覆盖、不得推进版本。
        let g2 = conditional_set_active_with(&ctx.ops, 0, true);
        assert!(g2.is_none(), "用户已手动开启，条件开启必须返回 None");
        // 版本未被自动逻辑推进。
        assert_eq!(ctx.ops.with_state(0, |s| s.operation_generation), Some(g1));
        // 无后端调用（无 Capture/Write/Clear）。
        assert!(
            ctx.log_order().is_empty(),
            "被拒绝的条件开启不得写屏: {:?}",
            ctx.log_order()
        );
        // 手动意图保留。
        assert_eq!(ctx.ops.with_state(0, |s| s.filter_active), Some(true));
    }

    // 场景 22：关闭自动功能时应用仍在途
    // 自动应用完成写屏（Executed）后、条件登记前，关闭自动功能（沿用旧版语义：
    // 效果保留、控制权移交用户）。关闭命令已将归属槽置为 None（abandon_auto_control
    // _on_disable 彻底释放 Applying），在途应用的条件登记因此被拒绝，不留残留。
    #[test]
    fn mark_applied_rejected_after_feature_disabled() {
        let ctx = TestContext::new(1);
        let _g1 = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                bump_operation_generation(s)
            })
            .unwrap();
        // 应用写屏已成功、版本仍当前（g1）。
        // 功能刚被关闭 → abandon_auto_control_on_disable 已把归属槽置 None。
        let slot: AutoOwnershipSlot = StdMutex::new(None);
        assert!(
            !auto_mark_applied(&slot, 1, &ctx.ops),
            "功能已关闭，不得登记 Applied"
        );
        assert!(slot.lock().unwrap().is_none(), "不留半截归属");
    }

    // 场景 23：同一会话的晚到成功 + 用户已推进版本 → 条件登记拒绝并弃权
    // 自动应用写屏完成后、条件登记前，用户手动操作推进了版本（仍是同一会话归属，
    // 但显示状态已不属于该任务）。auto_mark_applied 必须返回 false 并条件弃权，
    // 不得登记 Applied——防止游戏结束时误关用户刚手动改过的滤镜。
    #[test]
    fn late_success_same_session_rejected_when_user_took_over() {
        let ctx = TestContext::new(1);
        let g1 = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                bump_operation_generation(s)
            })
            .unwrap();
        let slot: AutoOwnershipSlot =
            StdMutex::new(Some(make_record(1, 0, g1, AutoSessionState::Applying)));
        // 用户手动操作推进版本到 g2（filter_active 仍 true）。
        let _g2 = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                bump_operation_generation(s)
            })
            .unwrap();
        // 同一会话 1 的晚到成功：版本已过期 → 必须返回 false。
        assert!(
            !auto_mark_applied(&slot, 1, &ctx.ops),
            "版本已被用户推进，不得登记 Applied"
        );
        // 条件弃权：不留半截归属。
        assert!(slot.lock().unwrap().is_none(), "归属必须被条件弃权清理");
    }

    // 场景 24：自动应用失败 → 回滚恢复也失败 → Restoring 保留供逐轮重试，
    // 调用方收尾不得再次释放保留的记录（审查第 2 点的核心）。
    #[test]
    fn auto_rollback_failure_keeps_restoring_and_caller_does_not_release() {
        let ctx = TestContext::new(1);
        // 自动开启提交版本 g1，登记 Applying 归属。
        let g1 = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                bump_operation_generation(s)
            })
            .unwrap();
        ctx.ops.capture(0).unwrap();
        ctx.ops.set_restore_pending(0, true);
        let slot: AutoOwnershipSlot =
            StdMutex::new(Some(make_record(1, 0, g1, AutoSessionState::Applying)));
        // 应用失败后触发回滚：条件关闭成功（版本仍当前 g1），转 Restoring 执行恢复；
        // 恢复写回失败 → 必须返回 RestoreFailed，不得伪装成成功。
        *ctx.fail.lock().unwrap() = Some(Op::Write);
        let outcome = auto_rollback_failed_apply(&slot, 1, &ctx.ops);
        match outcome {
            RollbackOutcome::RestoreFailed(_) => {}
            other => panic!("恢复失败必须报告 RestoreFailed，实际 {:?}", other),
        }
        // slot 必须保留 Restoring 记录 + restore_generation（重试责任未丢失）。
        let rec = slot
            .lock()
            .unwrap()
            .clone()
            .expect("回滚恢复失败后归属必须保留");
        assert_eq!(
            rec.state,
            AutoSessionState::Restoring,
            "失败后必须为 Restoring"
        );
        assert!(
            rec.restore_generation.is_some(),
            "restore_generation 必须保留以重试"
        );
        // 调用方收尾：生产路径（game_filter Err 分支）在 RestoreFailed 分支**不调用**
        // auto_release_if_owned，记录因此保留。这里直接验证记录未被清除。
        assert!(
            slot.lock().unwrap().is_some(),
            "调用方收尾不得清除保留的恢复记录"
        );
        // 重试实际执行：解除失败，restore_display_default_if_current 恢复成功 → 收尾清空。
        *ctx.fail.lock().unwrap() = None;
        let rgen = rec.restore_generation.expect("已有恢复版本");
        let r = restore_display_default_if_current_with(&ctx.ops, 0, rgen).unwrap();
        assert!(
            matches!(r, RunResult::Executed(RestoreOutcome::Restored)),
            "重试必须精确恢复"
        );
        assert!(auto_finish_restore(&slot, 1), "恢复成功后必须收尾清空归属");
        assert!(slot.lock().unwrap().is_none());
        // restore_pending 清除、屏幕恢复。
        assert_eq!(ctx.ops.with_state(0, |s| s.restore_pending), Some(false));
        assert_eq!(
            *ctx.screen.lock().unwrap(),
            [[1u16; 256]; 3],
            "屏幕必须恢复为原始 ramp"
        );
    }

    // 场景 25：自动回滚 Superseded（新意图接管）→ 不写屏、不修改新会话状态。
    #[test]
    fn auto_rollback_superseded_does_not_touch_new_intent() {
        let ctx = TestContext::new(1);
        let g1 = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                bump_operation_generation(s)
            })
            .unwrap();
        let slot: AutoOwnershipSlot =
            StdMutex::new(Some(make_record(1, 0, g1, AutoSessionState::Applying)));
        // 新意图提交，版本推进到 g2。
        let g2 = ctx
            .ops
            .submit(0, |s| {
                s.filter_active = true;
                bump_operation_generation(s)
            })
            .unwrap();
        *slot.lock().unwrap() = Some(make_record(2, 0, g2, AutoSessionState::Applying));
        // 旧会话 1 的回滚：版本已过期 → Superseded，不写屏。
        let outcome = auto_rollback_failed_apply(&slot, 1, &ctx.ops);
        assert_eq!(
            outcome,
            RollbackOutcome::Superseded,
            "旧会话回滚必须 Superseded"
        );
        // 新会话 2 的归属保留、状态未动。
        let rec = slot.lock().unwrap().clone().expect("会话 2 归属必须保留");
        assert_eq!(rec.session, 2);
        assert_eq!(rec.state, AutoSessionState::Applying);
        assert_eq!(ctx.ops.with_state(0, |s| s.filter_active), Some(true));
        assert!(
            ctx.log_order().is_empty(),
            "Superseded 回滚不得写屏: {:?}",
            ctx.log_order()
        );
    }

    // 场景 26：操作锁身份在显示器数量缩减再增加后保持不变
    // 执行器会克隆 Arc 锁句柄；若按数量截断再重建，同一槽位会出现两把锁，
    // 破坏同槽位串行保证。用**生产共用函数** grow_operation_locks 维护，
    // 覆盖会被截断的 2 号槽位：初始 3 → 缩减 1 → 再增长 3，2 号槽位必须仍是原 Arc。
    #[test]
    fn operation_lock_identity_survives_shrink_and_grow() {
        // 初始 3 台显示器（生产逻辑增长）。
        let mut locks: Vec<Arc<Mutex<()>>> = Vec::new();
        grow_operation_locks(&mut locks, 3);
        // 持有 2 号槽位旧锁句柄（任务 A 正在执行/等待）。
        let old_lock = locks[2].clone();
        // 模拟显示器数量缩减到 1：新实现只增长，不截断，2 号槽位保留。
        grow_operation_locks(&mut locks, 1);
        assert_eq!(locks.len(), 3, "只增长不截断：数量不得因请求 1 而缩小");
        // 再增长回 3。
        grow_operation_locks(&mut locks, 3);
        assert!(
            Arc::ptr_eq(&locks[2], &old_lock),
            "2 号槽位锁身份必须保持不变（旧实现 truncate(1) 会在这里重建新锁）"
        );
        // 串行保证：同一锁句柄下互斥仍成立。
        let _g = old_lock.lock().unwrap();
        let second = locks[2].clone();
        let try_second = second.try_lock();
        assert!(try_second.is_err(), "同槽位不得并行进入物理操作");
    }

    // ─── 控制状态同步边界：关闭与登记竞争 ───
    // 用独立 Mutex<AutoControlState> + 独立 slot 驱动与生产共用的
    // auto_register_owned_with / auto_update_control_state_with。

    // 测试 A：关闭先完成，旧登记随后到达 → 必须拒绝。
    // 旧任务持有 expected_generation=N；关闭流程已更新状态并处置归属；
    // 旧登记在锁内比较代次 → 拒绝，不推进版本、不写 Applying、不写屏。
    #[test]
    fn registration_rejected_after_disable_completes_first() {
        let ctx = TestContext::new(1);
        // 初始控制状态：enabled=true, generation=7（旧线程持 N=7）。
        let state: StdMutex<AutoControlState> = StdMutex::new(AutoControlState {
            enabled: true,
            generation: 7,
        });
        let slot: AutoOwnershipSlot = StdMutex::new(None);
        let session_counter = AtomicU64::new(0);
        // 旧线程持有代次 7（尚未取得控制锁）。
        let expected_generation = 7u64;
        // 关闭流程先完成：enabled=false, generation→8（代次推进使旧线程失效）。
        let update = {
            let guard = state.lock().unwrap();
            auto_update_control_state_with(guard, &slot, false).expect("状态变化必须返回更新")
        };
        assert!(!update.0, "无 Restoring 归属");
        assert_eq!(update.1, 8);
        // 旧登记随后到达：锁内读取 enabled=false → 拒绝。
        let guard = state.lock().unwrap();
        let result = auto_register_owned_with(
            guard,
            0,
            expected_generation,
            &session_counter,
            &slot,
            &ctx.ops,
            |i| Some((format!("DEV{}", i), 1)),
            None,
        );
        assert!(result.is_none(), "关闭后旧登记必须被拒绝");
        // 操作版本未因旧登记推进；无 Applying 记录；无写屏。
        assert_eq!(ctx.ops.with_state(0, |s| s.operation_generation), Some(0));
        assert!(slot.lock().unwrap().is_none(), "不得创建 Applying 记录");
        assert!(
            ctx.log_order().is_empty(),
            "不得写屏: {:?}",
            ctx.log_order()
        );
    }

    // 测试 B：关闭后重开，旧代次不能登记；当前代次可正常登记。
    #[test]
    fn stale_generation_rejected_after_reopen() {
        let ctx = TestContext::new(1);
        // 初始 enabled=true, generation=7（旧线程持 N=7）。
        let state: StdMutex<AutoControlState> = StdMutex::new(AutoControlState {
            enabled: true,
            generation: 7,
        });
        let slot: AutoOwnershipSlot = StdMutex::new(None);
        let session_counter = AtomicU64::new(0);
        let stale_generation = 7u64;
        // 关闭（generation→8）→ 重新开启（generation→9，enabled=true）。
        {
            let guard = state.lock().unwrap();
            auto_update_control_state_with(guard, &slot, false).unwrap();
        }
        let reopen = {
            let guard = state.lock().unwrap();
            auto_update_control_state_with(guard, &slot, true).unwrap()
        };
        assert!(!reopen.0, "无 Restoring 归属");
        let current_generation = reopen.1; // 9
                                           // 旧线程（N=7）尝试登记：即使当前 enabled=true，代次不匹配 → 拒绝。
        let guard = state.lock().unwrap();
        let stale = auto_register_owned_with(
            guard,
            0,
            stale_generation,
            &session_counter,
            &slot,
            &ctx.ops,
            |i| Some((format!("DEV{}", i), 1)),
            None,
        );
        assert!(stale.is_none(), "旧代次即使 enabled=true 也必须被拒绝");
        // 当前代次（9）的合法登记成功。
        let guard = state.lock().unwrap();
        let current = auto_register_owned_with(
            guard,
            0,
            current_generation,
            &session_counter,
            &slot,
            &ctx.ops,
            |i| Some((format!("DEV{}", i), 1)),
            None,
        )
        .expect("当前代次登记必须成功");
        assert_eq!(current.1, 1, "第一个会话 id=1");
        // 成功登记必须推进传入 ctx.ops 的版本，且归属记录版本与它一致。
        let state_version = ctx.ops.with_state(0, |s| s.operation_generation).unwrap();
        assert_eq!(
            state_version, current.2,
            "归属记录的操作版本必须与状态锁内版本一致"
        );
        // 旧任务不能覆盖当前会话归属。
        let guard = state.lock().unwrap();
        let stale_again = auto_register_owned_with(
            guard,
            0,
            stale_generation,
            &session_counter,
            &slot,
            &ctx.ops,
            |i| Some((format!("DEV{}", i), 1)),
            None,
        );
        assert!(stale_again.is_none(), "旧代次不得覆盖当前会话归属");
        let rec = slot.lock().unwrap().clone().expect("当前会话归属保留");
        assert_eq!(rec.session, 1);
        // 未发生写屏（登记本身不写屏；版本推进因条件开启发生一次）。
        assert!(
            ctx.log_order().is_empty(),
            "登记不得写屏: {:?}",
            ctx.log_order()
        );
    }

    // 测试 C：登记通过控制状态检查后、条件开启前暂停（仍持控制锁）→
    // 关闭线程被阻塞；放行登记完成后关闭才完成，无关闭后的重新登记。
    #[test]
    fn disable_blocked_until_registration_completes() {
        let ctx = TestContext::new(1);
        // 独立控制状态（enabled=true, generation=1）与独立归属槽。
        let state: StdMutex<AutoControlState> = StdMutex::new(AutoControlState {
            enabled: true,
            generation: 1,
        });
        let slot: AutoOwnershipSlot = StdMutex::new(None);
        let session_counter = AtomicU64::new(0);
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
        let (entered_tx, entered_rx) = std::sync::mpsc::channel::<()>();
        // 登记线程：持控制锁，在条件开启前停在钩子（锁未释放）。
        let state_c = std::sync::Arc::new(state);
        let slot_c = std::sync::Arc::new(slot);
        let session_c = std::sync::Arc::new(session_counter);
        let ctx_ops = ctx.ops;
        let register_handle = {
            let state = std::sync::Arc::clone(&state_c);
            let slot = std::sync::Arc::clone(&slot_c);
            let counter = std::sync::Arc::clone(&session_c);
            let entered_tx = entered_tx.clone();
            thread::spawn(move || {
                let guard = state.lock().unwrap();
                auto_register_owned_with(
                    guard,
                    0,
                    1,
                    &counter,
                    &slot,
                    &ctx_ops,
                    |i| Some((format!("DEV{}", i), 1)),
                    Some(Box::new(move || {
                        // 超时或通道断开不得自动放行登记——必须使测试失败。
                        entered_tx.send(()).expect("entered 信号发送失败");
                        release_rx
                            .recv_timeout(Duration::from_secs(10))
                            .expect("登记钩子等待放行超时或通道断开：测试失败");
                    })),
                )
            })
        };
        // 等登记线程进入钩子（条件开启前、仍持控制锁、版本未推进）。
        entered_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("登记线程必须进入钩子");
        assert_eq!(
            ctx.ops.with_state(0, |s| s.operation_generation),
            Some(0),
            "钩子在条件开启前，版本不得推进"
        );
        // 用 try_lock 证明登记线程确实持有控制锁（WouldBlock），而非依赖调度推测。
        assert!(
            matches!(state_c.try_lock(), Err(std::sync::TryLockError::WouldBlock)),
            "登记线程必须仍持有控制锁"
        );
        // 关闭线程：通过信号确认它已到达取锁前，再断言其被阻塞。
        let (close_started_tx, close_started_rx) = std::sync::mpsc::channel::<()>();
        let close_started_tx_c = close_started_tx.clone();
        let (close_done_tx, close_done_rx) = std::sync::mpsc::channel::<()>();
        let slot_for_close = std::sync::Arc::clone(&slot_c);
        let state_for_close = std::sync::Arc::clone(&state_c);
        let close_handle = thread::spawn(move || {
            close_started_tx_c
                .send(())
                .expect("close started 信号发送失败");
            let guard = state_for_close.lock().unwrap();
            auto_update_control_state_with(guard, &slot_for_close, false);
            close_done_tx.send(()).expect("close done 信号发送失败");
        });
        close_started_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("关闭线程必须到达取锁前");
        // 关闭线程已尝试取锁：登记仍持锁 → 关闭不得完成。
        assert!(
            matches!(
                close_done_rx.try_recv(),
                Err(std::sync::mpsc::TryRecvError::Empty)
            ),
            "关闭不得在登记完成前取得控制锁"
        );
        // 放行登记（send 必须成功）。
        release_tx.send(()).expect("release 信号发送失败");
        let registered = register_handle
            .join()
            .expect("登记线程不得 panic")
            .expect("登记必须成功（代次有效）");
        assert_eq!(registered.1, 1, "会话 id=1"); // 登记完成后，关闭线程取得控制锁并完成（close done 信号到达）。
        close_handle.join().unwrap();
        close_done_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("关闭必须在登记完成后完成");
        // 最终：开关状态已关闭（直接断言 enabled==false）、非 Restoring 归属已释放、
        // 无关闭完成后的重新登记。
        assert!(
            !state_c.lock().unwrap().enabled,
            "关闭后控制状态 enabled 必须为 false"
        );
        assert!(
            slot_c.lock().unwrap().is_none(),
            "关闭处置必须清除非 Restoring 归属"
        );
        // 登记推进了 ctx.ops 的版本（条件开启发生一次）；无写屏。
        assert_ne!(
            ctx.ops.with_state(0, |s| s.operation_generation),
            Some(0),
            "登记必须推进版本"
        );
        assert!(
            ctx.log_order().is_empty(),
            "登记与关闭都不得写屏: {:?}",
            ctx.log_order()
        );
    }

    // 场景：同型号同端口替换，系统身份依据无法区分（设备路径+目标 id 全同的
    // 两个槽位）→ 解析必须拒绝（Ambiguous），不写屏。

    // 场景：同型号但设备路径不同（身份可区分）→ 解析唯一成功。

    // 场景：索引重排后按身份解析到正确设备（不依赖索引）。

    // 场景：无关设备增减不影响原目标解析。

    // 场景：目标消失 → Gone；重现且身份匹配 → 解析成功。

    // 场景：身份依据不足（设备路径为空）→ 拒绝，不按型号/端口猜测。

    // 场景：共享显示源（同一 CCD source、不同 identity）→ Ambiguous 拒绝独立写屏。

    // 场景：用户接管（自动会话过期）不删除原始校色数据——恢复记录管理函数。

    // 场景：无原始 Ramp 的降级清除场景，身份仍保留（恢复管理函数）。

    // 场景：新目标进入不覆盖旧记录（调用登记函数）。

    // 场景：目标消失——保留原记录，不转交给替代设备（调用管理函数）。

    // 场景：新操作继续使用原目标——不覆盖最初捕获的原始 Ramp。

    // ─── 收尾 1：唯一匹配 vs 跨拓扑恢复授权 ───
    // 快照 1 只有 A（身份字段 X）；A 被移除；快照 2 只有替代设备 B（系统仍提供 X）。
    // 任何单一快照都没有两个 X——唯一匹配成功，但跨拓扑恢复**不得授权**（无连续性
    // 观察且无更强身份依据 → Unconfirmed，不写屏）。

    // ─── 收尾 2：快照版本接入捕获核验 + 空寻址拒绝 ───
    // 解析目标 → 开始捕获 → 拓扑变化 → 捕获返回：旧捕获结果不被接受为有效
    // 恢复记录，不执行后续应用（版本核验，不接真实写屏）。

    // 空 gdi_path：唯一身份匹配但无法寻址 → 拒绝返回可写目标。

    // ─── 收尾 4：ICC 离线格式样本（当前解析行为 vs 未来校准写屏策略）───
    // 构造最小 ICC 文件：128 字节头部 + tag 表 + 标签数据。
    // 当前 parse_icc_file 行为：vcgt 失败回退 TRC（有告警）。
    // 未来 GDI 校准写屏策略：未批准该回退，需要独立严格提取（本批不接入）。

    /// 构造最小 ICC：头部 + 1 个标签。
    fn make_min_icc(tag: &[u8; 4], tag_data: &[u8]) -> Vec<u8> {
        let data_off = 132u32 + 12; // tag 表从 132，数据紧随其后（144）。
                                    // 头部 128 字节：大小(0)、magic(36)、... 其余填充 0。
        let mut buf = vec![0u8; 128];
        buf[0..4].copy_from_slice(&(data_off + tag_data.len() as u32).to_be_bytes());
        buf[36..40].copy_from_slice(b"acsp");
        // 标签表（128 起）：tag_count=1（用 extend 追加，不做越界切片）。
        buf.extend_from_slice(&1u32.to_be_bytes());
        buf.extend_from_slice(tag);
        buf.extend_from_slice(&data_off.to_be_bytes()); // ← 数据偏移（不是 132）
        buf.extend_from_slice(&(tag_data.len() as u32).to_be_bytes());
        // 标签数据从 144 起。
        buf.extend_from_slice(tag_data);
        buf
    }

    /// vcgt 标签数据（formula_type=0, 3 通道, 256 项, u16BE）。
    fn make_vcgt_ramp(channel_val: u16) -> Vec<u8> {
        let mut v = Vec::new();
        v.extend_from_slice(b"vcgt");
        v.extend_from_slice(&0u32.to_be_bytes()); // reserved
        v.extend_from_slice(&0u32.to_be_bytes()); // formula_type=0
        v.extend_from_slice(&3u16.to_be_bytes()); // channels
        v.extend_from_slice(&256u16.to_be_bytes()); // entries
        v.extend_from_slice(&2u16.to_be_bytes()); // entry_size
        for _ in 0..3 * 256 {
            v.extend_from_slice(&channel_val.to_be_bytes());
        }
        v
    }

    /// curv 标签数据（count=1 gamma 表，作为 TRC）。
    fn make_curv_trc(gamma_fixed: u16) -> Vec<u8> {
        let mut v = Vec::new();
        v.extend_from_slice(b"curv");
        v.extend_from_slice(&0u32.to_be_bytes()); // reserved
        v.extend_from_slice(&1u32.to_be_bytes()); // count=1
        v.extend_from_slice(&gamma_fixed.to_be_bytes()); // gamma (16.16? 实际 u16/256)
        v
    }

    // 场景：合法 vcgt（formula=0, 3×256×u16）→ 解析成功，ramp 为 vcgt 值。
    #[test]
    fn icc_valid_vcgt_parses() {
        let dir = std::env::temp_dir().join("lunathbox_icc_test_valid");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("valid_vcgt.icc");
        let vcgt = make_vcgt_ramp(0x0102);
        std::fs::write(&path, make_min_icc(b"vcgt", &vcgt)).unwrap();
        let preset = parse_icc_file(path.to_str().unwrap()).expect("合法 vcgt 必须解析成功");
        assert_eq!(preset.ramp.len(), 3);
        assert_eq!(preset.ramp[0][0], 0x0102, "vcgt ramp 值正确");
        let _ = std::fs::remove_file(&path);
    }

    // 场景：非支持 vcgt（formula_type=1）+ 合法 TRC → 当前行为回退 TRC（有告警），
    // 不报错。这是**当前导入行为**；未来校准写屏是否允许该回退需独立策略（未批准）。
    #[test]
    fn icc_unsupported_vcgt_falls_back_to_trc() {
        let dir = std::env::temp_dir().join("lunathbox_icc_test_fb");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("fallback.icc");
        // 非支持 vcgt：formula_type=1。
        let mut vcgt_bad = Vec::new();
        vcgt_bad.extend_from_slice(b"vcgt");
        vcgt_bad.extend_from_slice(&0u32.to_be_bytes());
        vcgt_bad.extend_from_slice(&1u32.to_be_bytes()); // formula_type=1 不支持
        vcgt_bad.extend_from_slice(&3u16.to_be_bytes());
        vcgt_bad.extend_from_slice(&256u16.to_be_bytes());
        vcgt_bad.extend_from_slice(&2u16.to_be_bytes());
        // 两个标签：vcgt + rTRC（合法 curv）。
        let trc = make_curv_trc(0x0100); // gamma=1.0
                                         // 回退路径需要 rTRC/gTRC/bTRC 三个（parse_icc_file 读三个通道）。
        let tag_count = 4u32;
        let data_off = 132u32 + tag_count * 12; // 132 + 48 = 180
        let vcgt_off = data_off;
        let r_trc_off = data_off + vcgt_bad.len() as u32;
        let g_trc_off = r_trc_off + trc.len() as u32;
        let b_trc_off = g_trc_off + trc.len() as u32;
        let mut buf = vec![0u8; 128];
        buf[0..4].copy_from_slice(&(b_trc_off + trc.len() as u32).to_be_bytes());
        buf[36..40].copy_from_slice(b"acsp");
        buf.extend_from_slice(&tag_count.to_be_bytes());
        // 标签 1: vcgt
        buf.extend_from_slice(b"vcgt");
        buf.extend_from_slice(&vcgt_off.to_be_bytes());
        buf.extend_from_slice(&(vcgt_bad.len() as u32).to_be_bytes());
        // 标签 2-4: rTRC/gTRC/bTRC
        for (sig, off) in [
            (b"rTRC", r_trc_off),
            (b"gTRC", g_trc_off),
            (b"bTRC", b_trc_off),
        ] {
            buf.extend_from_slice(sig);
            buf.extend_from_slice(&off.to_be_bytes());
            buf.extend_from_slice(&(trc.len() as u32).to_be_bytes());
        }
        buf.extend_from_slice(&vcgt_bad);
        buf.extend_from_slice(&trc);
        buf.extend_from_slice(&trc);
        buf.extend_from_slice(&trc);
        std::fs::write(&path, &buf).unwrap();
        // 当前行为：vcgt formula=1 不支持 → 回退 rTRC（curv count=1 gamma=1.0）→ 成功。
        let preset =
            parse_icc_file(path.to_str().unwrap()).expect("当前行为回退 TRC 应成功（有告警）");
        // gamma=1.0 → ramp[i] = (i/255)^1.0 * 65535。
        assert_eq!(
            preset.ramp[0][255], 65535,
            "回退 TRC gamma=1.0 末端为 65535"
        );
        let _ = std::fs::remove_file(&path);
    }

    // 场景：缺失校准标签（无 vcgt 无 TRC）→ 报错，不静默生成效果。
    #[test]
    fn icc_missing_calibration_tags_errors() {
        let dir = std::env::temp_dir().join("lunathbox_icc_test_missing");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("missing.icc");
        // 仅一个无关标签（如 desc），无 vcgt/TRC。
        let mut buf = vec![0u8; 128];
        buf[36..40].copy_from_slice(b"acsp");
        // tag_count=1（extend 追加，不做越界切片）。
        buf.extend_from_slice(&1u32.to_be_bytes());
        buf.extend_from_slice(b"desc");
        buf.extend_from_slice(&144u32.to_be_bytes()); // 数据偏移 144
        buf.extend_from_slice(&4u32.to_be_bytes());
        buf.extend_from_slice(b"none");
        let total = 144 + 4;
        buf[0..4].copy_from_slice(&(total as u32).to_be_bytes());
        std::fs::write(&path, &buf).unwrap();
        let r = parse_icc_file(path.to_str().unwrap());
        assert!(r.is_err(), "缺失校准标签必须报错，不静默生成效果");
        let _ = std::fs::remove_file(&path);
    }

    // 场景：截断数据（vcgt 数据不足）→ 报错或回退，不 panic。
    #[test]
    fn icc_truncated_vcgt_no_panic() {
        let dir = std::env::temp_dir().join("lunathbox_icc_test_trunc");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("truncated.icc");
        // vcgt 声明 3×256×u16 但数据不足。
        let mut vcgt = Vec::new();
        vcgt.extend_from_slice(b"vcgt");
        vcgt.extend_from_slice(&0u32.to_be_bytes());
        vcgt.extend_from_slice(&0u32.to_be_bytes());
        vcgt.extend_from_slice(&3u16.to_be_bytes());
        vcgt.extend_from_slice(&256u16.to_be_bytes());
        vcgt.extend_from_slice(&2u16.to_be_bytes());
        vcgt.extend_from_slice(&[0u8; 10]); // 只给 10 字节，远不足
                                            // 截断到恰好缺尾巴
        std::fs::write(&path, make_min_icc(b"vcgt", &vcgt[..vcgt.len() - 5])).unwrap();
        // 不 panic：Err（vcgt 解析失败且无 TRC → 整体 Err）或 Ok 都接受，只断言不崩溃。
        let r = parse_icc_file(path.to_str().unwrap());
        assert!(r.is_ok() || r.is_err(), "截断数据不得 panic");
        let _ = std::fs::remove_file(&path);
    }

    // ─── 收尾 2：假后端驱动的捕获前后核验共用流程 ───
    // 用共用函数 capture_with_verify：解析目标 → 读取 Ramp → 再取当前拓扑核验。
    // 假后端读取期间切换快照（版本推进）→ 返回拒绝，不提交、不覆盖既有记录。

    // ─── 收尾 3：条件清理边界 ───
    // record_on_restore_success_if_current：旧记录的恢复结果不能清掉后来
    // 替换或重新绑定的记录。
}
