"use client";

/**
 * 常驻轮询的「可见性节流」版 setInterval。
 *
 * 为什么需要它：面板里的轮询基本都写成 setInterval + invoke，
 * 窗口最小化到托盘或用户切到游戏之后，这些定时器照样每 N 秒拉一次后端命令。
 * 主线程空闲时看不出开销，但它们在后台和游戏抢 IPC / CPU，是"挂着不动也在耗"的一部分。
 *
 * 行为：
 * - 文档隐藏（document.hidden）或窗口失焦（document.hasFocus() === false）时暂停计时；
 * - 恢复到可见/聚焦时立即补一次，避免"切回来先看到过期数据"；
 * - 可见期间与 setInterval 完全一致；回调放进 ref，调用方不必为闭包重新建定时器。
 */

import { useEffect, useRef } from "react";

/** 页面是否处于"用户看得见且这个窗口是前台"的状态 */
function isActive(): boolean {
  if (typeof document === "undefined") return false;
  // 用 visibilityState 而不是 hidden：部分旧 WebView 只实现了前者
  const visible = document.visibilityState ? document.visibilityState !== "hidden" : !document.hidden;
  return visible && (typeof document.hasFocus === "function" ? document.hasFocus() : true);
}

export function useVisibleInterval(callback: () => void, delay: number | null) {
  const savedRef = useRef(callback);
  // 每次渲染同步最新闭包：定时器只建一次，回调永远读到最新 props/state
  savedRef.current = callback;

  useEffect(() => {
    if (delay == null) return;

    let timer: ReturnType<typeof setInterval> | null = null;
    // 是否处于"被暂停"状态：只有从暂停恢复才立即补一次，
    // 首次挂载不补（调用方自己在挂载时会加载一次，补一次就是重复请求）
    let paused = false;

    const stop = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const start = () => {
      if (timer !== null) return;
      timer = setInterval(() => savedRef.current(), delay);
    };

    const sync = () => {
      if (isActive()) {
        if (paused) {
          paused = false;
          // 恢复可见：立即补一次，不必等下一个周期
          savedRef.current();
        }
        start();
      } else {
        paused = true;
        stop();
      }
    };

    sync();
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("blur", sync);
    window.addEventListener("pageshow", sync);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", sync);
      window.removeEventListener("blur", sync);
      window.removeEventListener("pageshow", sync);
    };
  }, [delay]);
}
