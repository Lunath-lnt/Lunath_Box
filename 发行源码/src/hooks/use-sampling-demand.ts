import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

export type SamplingDemandScope = "hardware" | "monitor";

/** 页面挂载期间才要求后端进入高频采样，离开即恢复低频/告警档。 */
export function useSamplingDemand(scope: SamplingDemandScope, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    void invoke("set_sampling_demand", { scope, active: true }).catch(() => {});
    return () => {
      void invoke("set_sampling_demand", { scope, active: false }).catch(() => {});
    };
  }, [scope, enabled]);
}
