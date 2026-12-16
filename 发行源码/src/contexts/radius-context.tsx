"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { store } from "@/lib/store";
import { useUiStyle } from "@/contexts/ui-style-context";
import {
  RADIUS_CUSTOM_KEY,
  RADIUS_DEFAULT,
  RADIUS_KEY,
  applyRadiusValue,
  clampRadiusValue,
  defaultRadiusForStyle,
  parseRadiusValue,
  readRadiusState,
} from "@/lib/appearance-radius";

/**
 * 界面圆角的运行时状态（v13.3.2：0~100 连续滑杆）。
 *
 * 规则只有一条：用户亲手拖过（custom=true）就以用户值为准，
 * 否则跟着当前界面风格的默认值（当前八种风格统一 60 = 13.2.1 的圆角）。
 * 这样"默认 60"与"拖过不被覆盖"两个要求同时成立，也不需要监听风格变化事件 ——
 * 生效值是从 (style, custom, value) 直接算出来的。
 */

interface RadiusContextValue {
  /** 当前实际生效的滑杆值 0~100 */
  value: number;
  /** 是否用户亲手拖过 */
  custom: boolean;
  /** 设置滑杆值（同时标记为亲手拖过），越界/非数字自动夹住 */
  setValue: (value: number) => void;
  /** 回到默认 60（放弃用户值） */
  reset: () => void;
}

const RadiusContext = createContext<RadiusContextValue>({
  value: RADIUS_DEFAULT,
  custom: false,
  setValue: () => {},
  reset: () => {},
});

export function useRadius() {
  return useContext(RadiusContext);
}

export function RadiusProvider({ children }: { children: ReactNode }) {
  const { style } = useUiStyle();
  const initial = readRadiusState();
  const [value, setValueState] = useState<number>(initial.value);
  const [custom, setCustom] = useState<boolean>(initial.custom);
  const [loaded, setLoaded] = useState(false);

  // 生效值：没亲手拖过就取风格默认值（60）
  const effective: number = custom ? value : defaultRadiusForStyle(style);

  // 从 settings.json 恢复（localStorage 可能被清过，store 是主存档）；
  // 老版本存的是五档字符串，parseRadiusValue 会迁移成数值。
  useEffect(() => {
    (async () => {
      try {
        const savedValue = await store.get<unknown>(RADIUS_KEY);
        const savedCustom = await store.get<boolean>(RADIUS_CUSTOM_KEY);
        const parsed = parseRadiusValue(savedValue);
        if (savedCustom === true && parsed !== null) {
          setValueState(parsed);
          setCustom(true);
        }
      } catch {
        // store 不可用时沿用 localStorage / 风格默认值
      } finally {
        setLoaded(true);
      }
    })();
  }, []);

  // 写到 <html>：data-radius + 七个 CSS 变量
  useEffect(() => {
    applyRadiusValue(effective);
  }, [effective]);

  // 回写存档（首次加载完才写，避免把默认值当成用户选择存下去）
  useEffect(() => {
    if (!loaded) return;
    try {
      localStorage.setItem(RADIUS_CUSTOM_KEY, custom ? "1" : "0");
      localStorage.setItem(RADIUS_KEY, String(effective));
    } catch {
      // 忽略 localStorage 不可用
    }
    (async () => {
      try {
        await store.set(RADIUS_CUSTOM_KEY, custom);
        await store.set(RADIUS_KEY, effective);
        await store.save();
      } catch (e) {
        console.error("保存界面圆角失败:", e);
      }
    })();
  }, [custom, effective, loaded]);

  const setValue = useCallback((next: number) => {
    if (typeof next !== "number" || !Number.isFinite(next)) return;
    setValueState(clampRadiusValue(next));
    setCustom(true);
  }, []);

  const reset = useCallback(() => {
    setValueState(RADIUS_DEFAULT);
    setCustom(false);
  }, []);

  const ctx = useMemo(
    () => ({ value: effective, custom, setValue, reset }),
    [effective, custom, setValue, reset]
  );

  return <RadiusContext.Provider value={ctx}>{children}</RadiusContext.Provider>;
}
