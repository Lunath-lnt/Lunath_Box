// 自 display_filter.rs 拆出：自动（游戏）滤镜归属与条件回滚

use super::*;

// ─── 自动（游戏）滤镜归属与条件回滚（Task D + Task F）───
//
// 归属模型替换原先的单个 AUTO_FILTER_ON 布尔：谁开启的（会话）、在哪台显示器、
// 对应哪个操作版本、处于什么状态。核心规则：
// 1. 应用完成的登记是**条件更新**：只有归属仍属于本会话且仍处 Applying 才置 Applied；
// 2. 过期/失败只能改变任务**自己拥有**的记录，不得清除新会话的归属；
// 3. 自动恢复永远针对登记时的目标显示器，不得重新解析 active index；
// 4. 归属核对与提交恢复意图在**同一次归属锁持有**内完成（归属锁 → 状态锁，
//    单一状态锁边界内核对版本并提交关闭，不允许先查版本、放锁、再无条件关闭）；
// 5. 用户手动操作会推进 operation_generation：版本不一致即视为用户接管，
//    自动任务弃权（丢弃自己的归属，不改新意图的状态、不写屏）；
// 6. 恢复失败保留可重试责任（Restoring 记录 + restore_pending），重试前仍检查接管。
//
// **统一锁顺序**：归属锁 → { 设备拓扑锁(DISPLAY_DEVICES) / 显示器状态锁 } → 操作锁。
// 归属锁只在本模块以下函数中获取，display_filter 的状态/操作锁路径从不回调归属锁，
// 不存在反向取锁。

/// 游戏自动滤镜的归属记录。
#[derive(Debug, Clone)]
pub(crate) struct AutoOwnership {
    /// 自动会话标识：每次自动开启尝试生成新值，用于条件登记/条件弃权。
    pub session: u64,
    /// 目标显示器索引：登记时确定，恢复时**不得**用 get_active_index() 替代。
    pub display_idx: usize,
    /// 登记时的设备名快照（拓扑失效检测：防止恢复到重排后的另一台显示器）。
    pub device_name: String,
    /// 登记时的显示器总数快照。
    pub display_count: usize,
    /// 自动应用对应的操作版本（应用意图提交时的版本）。
    pub operation_generation: u64,
    /// 归属状态。
    pub state: AutoSessionState,
    /// 恢复意图的版本（Restoring 阶段供重试使用）。
    pub restore_generation: Option<u64>,
}

/// 归属状态：Applying（应用进行中）→ Applied（游戏退出时负责恢复）→ Restoring（恢复中/待重试）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AutoSessionState {
    Applying,
    Applied,
    Restoring,
}

/// 归属槽位（game_filter 持有全局实例；测试可构造独立实例）。
pub(crate) type AutoOwnershipSlot = Mutex<Option<AutoOwnership>>;

/// 自动恢复决策结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AutoRestoreDecision {
    /// 已原子提交关闭意图：按返回的目标显示器与版本执行版本化恢复。
    Proceed {
        display_idx: usize,
        restore_generation: u64,
    },
    /// 版本已被用户操作接管：丢弃归属，不写屏。
    Superseded,
    /// 目标显示器拓扑已变化（数量/设备名不符）：明确退出，不写**任何**显示器。
    TargetGone,
    /// 归属不存在或不属于该会话（已被新自动会话接管）。
    NotOwned,
}

/// 条件登记：仅当槽位仍属于本会话、处于 Applying，**且操作版本仍未被推进**时置为
/// Applied。返回 false 表示归属已被新会话接管，或用户已手动操作推进了版本——
/// 同一会话并不代表它仍拥有当前显示状态，晚到任务不得登记成有效自动归属。
pub(crate) fn auto_mark_applied(slot: &AutoOwnershipSlot, session: u64, ops: &DisplayOps) -> bool {
    let mut guard = slot.lock().unwrap();
    match guard.as_mut() {
        Some(rec) if rec.session == session && rec.state == AutoSessionState::Applying => {
            let still_current = ops.with_state(rec.display_idx, |st| st.operation_generation)
                == Some(rec.operation_generation);
            if still_current {
                rec.state = AutoSessionState::Applied;
                true
            } else {
                // 用户已手动推进版本：本会话不拥有当前显示状态，条件弃权。
                *guard = None;
                false
            }
        }
        _ => false,
    }
}

/// 条件弃权：仅当槽位属于本会话时移除。过期/失败路径不得清除新会话的归属。
pub(crate) fn auto_release_if_owned(slot: &AutoOwnershipSlot, session: u64) -> bool {
    let mut guard = slot.lock().unwrap();
    match guard.as_ref() {
        Some(rec) if rec.session == session => {
            *guard = None;
            true
        }
        _ => false,
    }
}

/// 条件完成恢复：仅当槽位属于本会话且处于 Restoring 时移除（恢复成功收尾）。
pub(crate) fn auto_finish_restore(slot: &AutoOwnershipSlot, session: u64) -> bool {
    let mut guard = slot.lock().unwrap();
    match guard.as_ref() {
        Some(rec) if rec.session == session && rec.state == AutoSessionState::Restoring => {
            *guard = None;
            true
        }
        _ => false,
    }
}

/// 读取当前显示器拓扑（目标设备名 + 总数），供归属失效检测。
pub(crate) fn display_topology(idx: usize) -> Option<(String, usize)> {
    let lock = DISPLAY_DEVICES.lock().unwrap();
    let devs = lock.as_ref()?;
    let name = devs.get(idx)?.clone();
    Some((name, devs.len()))
}

impl<'a> DisplayOps<'a> {
    /// 条件关闭：在**单一状态锁边界**内核验版本，仍当前才置关并递增版本。
    /// 返回 `Some(新版本)`：本任务仍是最新意图，关闭已原子提交，可据此派发版本化恢复；
    /// 返回 `None`：版本已被更新意图接管（或应用正在退出），不修改任何状态。
    pub(crate) fn conditional_close(&self, idx: usize, expected_generation: u64) -> Option<u64> {
        self.submit(idx, |s| {
            if s.operation_generation != expected_generation {
                return None;
            }
            s.filter_active = false;
            Some(bump_operation_generation(s))
        })
        .flatten()
    }
}

/// 自动恢复决策：在**同一次归属锁持有**内完成「核对归属 → 拓扑失效检测 →
/// 原子条件关闭」。`topology(idx) -> Option<(设备名, 总数)>` 由调用方注入
/// （生产读全局设备表，测试注入独立拓扑）。
pub(crate) fn auto_restore_decision<F>(
    slot: &AutoOwnershipSlot,
    session: u64,
    ops: &DisplayOps,
    topology: F,
) -> AutoRestoreDecision
where
    F: FnOnce(usize) -> Option<(String, usize)>,
{
    let mut guard = slot.lock().unwrap();
    // 1. 归属核对：只处理自己拥有的 Applied 记录。
    let (idx, expected_gen, device_name, display_count) = {
        let Some(rec) = guard.as_ref() else {
            return AutoRestoreDecision::NotOwned;
        };
        if rec.session != session || rec.state != AutoSessionState::Applied {
            return AutoRestoreDecision::NotOwned;
        }
        (
            rec.display_idx,
            rec.operation_generation,
            rec.device_name.clone(),
            rec.display_count,
        )
    };
    // 2. 拓扑失效检测：设备名或数量变化 → 明确退出，不写任何显示器。
    match topology(idx) {
        Some((name, count)) if name == device_name && count == display_count => {}
        _ => {
            *guard = None;
            return AutoRestoreDecision::TargetGone;
        }
    }
    // 3. 原子条件关闭：单一状态锁边界内核对版本并提交（不允许先查版本、放锁、再关闭）。
    match ops.conditional_close(idx, expected_gen) {
        Some(restore_generation) => {
            let rec = guard.as_mut().expect("归属记录存在性已在步骤 1 核对");
            rec.state = AutoSessionState::Restoring;
            rec.restore_generation = Some(restore_generation);
            AutoRestoreDecision::Proceed {
                display_idx: idx,
                restore_generation,
            }
        }
        // 用户已接管（版本被推进）：丢弃旧归属，不覆盖用户选择。
        None => {
            *guard = None;
            AutoRestoreDecision::Superseded
        }
    }
}

/// 自动应用失败的统一条件回滚：在归属锁内核对本会话仍拥有 Applying 记录后，
/// 条件关闭（状态锁内原子核验版本），关闭成功则在**同一归属锁内**转为 Restoring
/// 并保存恢复版本，随后释放锁执行版本化恢复。恢复失败保留 Restoring 记录 +
/// restore_pending 供逐轮重试（统一规则 6：不得在恢复前删除唯一归属记录）。
/// 已过期则只记录失败，不修改新意图。
/// 返回回滚恢复的实际结果（调用方须按结果条件收尾，不能无条件清除归属）。
pub(crate) fn auto_rollback_failed_apply(
    slot: &AutoOwnershipSlot,
    session: u64,
    ops: &DisplayOps,
) -> RollbackOutcome {
    let mut guard = slot.lock().unwrap();
    let Some(rec) = guard.as_ref() else {
        return RollbackOutcome::Superseded;
    };
    if rec.session != session || rec.state != AutoSessionState::Applying {
        return RollbackOutcome::Superseded;
    }
    let (idx, gen) = (rec.display_idx, rec.operation_generation);
    match ops.conditional_close(idx, gen) {
        Some(restore_generation) => {
            // 同一归属锁内转为 Restoring：恢复前不删除归属，失败保留重试责任。
            let rec = guard.as_mut().expect("归属记录存在性已在上面核对");
            rec.state = AutoSessionState::Restoring;
            rec.restore_generation = Some(restore_generation);
            drop(guard);
            // 同一版本化、串行写屏流程恢复；失败保留 Restoring + restore_pending。
            match restore_display_default_if_current_with(ops, idx, restore_generation) {
                Ok(RunResult::Executed(RestoreOutcome::Restored)) => RollbackOutcome::Restored,
                Ok(RunResult::Executed(RestoreOutcome::DegradedCleared)) => {
                    RollbackOutcome::DegradedCleared
                }
                Ok(RunResult::Executed(RestoreOutcome::NothingToDo)) => {
                    RollbackOutcome::NoRestoreNeeded
                }
                Ok(RunResult::SkippedStale) => RollbackOutcome::Superseded,
                Err(e) => RollbackOutcome::RestoreFailed(e),
            }
        }
        // 已过期：新意图接管，不改新意图、不写屏；记录由调用方条件释放。
        None => RollbackOutcome::Superseded,
    }
}

/// 应用失败的统一条件回滚（非自动路径：快捷键/命令层）：
/// 在状态锁内原子核验版本，仍当前则关闭并走版本化串行恢复；已过期只记录失败，
/// 不修改新意图、不写屏。可能已部分写屏时由 restore/restore_pending 保留责任。
pub(crate) fn rollback_failed_apply(idx: usize, failed_generation: u64) -> RollbackOutcome {
    let ops = global_ops();
    match ops.conditional_close(idx, failed_generation) {
        Some(restore_generation) => {
            match restore_display_default_if_current_with(&ops, idx, restore_generation) {
                Ok(RunResult::Executed(RestoreOutcome::Restored)) => RollbackOutcome::Restored,
                Ok(RunResult::Executed(RestoreOutcome::DegradedCleared)) => {
                    RollbackOutcome::DegradedCleared
                }
                Ok(RunResult::Executed(RestoreOutcome::NothingToDo)) => {
                    RollbackOutcome::NoRestoreNeeded
                }
                Ok(RunResult::SkippedStale) => RollbackOutcome::Superseded,
                Err(e) => RollbackOutcome::RestoreFailed(e),
            }
        }
        None => RollbackOutcome::Superseded,
    }
}

/// 生产便捷封装：使用全局协调层实例 + 全局设备拓扑。
pub(crate) fn auto_rollback_failed_apply_global(
    slot: &AutoOwnershipSlot,
    session: u64,
) -> RollbackOutcome {
    auto_rollback_failed_apply(slot, session, &global_ops())
}

/// 生产便捷封装：使用全局协调层实例 + 全局设备拓扑。
pub(crate) fn auto_restore_decision_global(
    slot: &AutoOwnershipSlot,
    session: u64,
) -> AutoRestoreDecision {
    auto_restore_decision(slot, session, &global_ops(), display_topology)
}

pub(crate) fn resolve_display_index(display_index: Option<usize>) -> usize {
    display_index.unwrap_or_else(get_active_index)
}
