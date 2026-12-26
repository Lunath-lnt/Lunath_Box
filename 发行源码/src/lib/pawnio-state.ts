export type PawnIoStateCode =
  | "not_installed"
  | "installed_stopped"
  | "running"
  | "files_missing"
  | "unknown";

/** 与后端 pawnio_driver.rs 的 PawnIoStatus 对齐（Rust 字段为 snake_case，未做 rename_all）。 */
export interface PawnIoStatusSnapshot {
  installed: boolean;
  version?: string | null;
  install_path?: string | null;
  state: string;
  service_exists?: boolean;
  driver_file_present?: boolean;
}

const VALID_STATES: ReadonlySet<string> = new Set([
  "not_installed",
  "installed_stopped",
  "running",
  "files_missing",
  "unknown",
]);

export function normalizePawnIoState(input?: Partial<PawnIoStatusSnapshot> | string | null): PawnIoStateCode {
  const raw = typeof input === "string" ? input : input?.state;
  if (typeof raw === "string" && VALID_STATES.has(raw)) return raw as PawnIoStateCode;
  if (typeof input === "object" && input !== null && input.installed === false) return "not_installed";
  return "unknown";
}

/** 只有四态中的 running 才算真正可用；注册表残留 installed=true 但服务停止/文件丢失都不算运行。 */
export function isPawnIoRunning(input?: Partial<PawnIoStatusSnapshot> | string | null): boolean {
  return normalizePawnIoState(input) === "running";
}

export interface PawnIoActionPlan {
  mode: "install" | "repair" | "start";
  hwButtonKey: string;
  modalTitleKey: string;
  modalDescKey: string;
  modalBtnKey: string;
  invokeCmd: "install_pawnio_driver" | "start_pawnio_service";
}

export function planPawnIoAction(input?: Partial<PawnIoStatusSnapshot> | string | null): PawnIoActionPlan {
  const state = normalizePawnIoState(input);
  if (state === "installed_stopped") {
    return {
      mode: "start",
      hwButtonKey: "hardware.driverStart",
      modalTitleKey: "pawnio.startServiceTitle",
      modalDescKey: "pawnio.stoppedDesc",
      modalBtnKey: "pawnio.startServiceBtn",
      invokeCmd: "start_pawnio_service",
    };
  }
  if (state === "files_missing") {
    return {
      mode: "repair",
      hwButtonKey: "hardware.driverRepair",
      modalTitleKey: "pawnio.repairTitle",
      modalDescKey: "pawnio.missingDesc",
      modalBtnKey: "pawnio.repairBtn",
      invokeCmd: "install_pawnio_driver",
    };
  }
  return {
    mode: "install",
    hwButtonKey: "hardware.driverInstall",
    modalTitleKey: "pawnio.installTitle",
    modalDescKey: "pawnio.installDesc",
    modalBtnKey: "pawnio.installConfirmBtn",
    invokeCmd: "install_pawnio_driver",
  };
}

/** install_pawnio_driver 返回串分类：already_installed 仅代表安装器未重装，不能直接视为服务已激活。 */
export function classifyPawnIoCommandResult(raw: string | null | undefined): "ok" | "already_installed" | "error" {
  if (raw === "success") return "ok";
  if (raw === "already_installed") return "already_installed";
  return "error";
}
