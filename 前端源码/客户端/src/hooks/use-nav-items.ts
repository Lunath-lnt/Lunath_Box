import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { store } from "@/lib/store";
import {
  type NavItem,
  HIDEABLE_NAV_PATHS,
  NAV_ORDER_KEY,
  buildNavItems,
  filterVisibleNavItems,
  getNavStorageKey,
  readInitialNavVisibility,
  sortNavItems,
} from "@/config/nav-items";

async function loadNavOrder(): Promise<string[] | null> {
  try {
    const saved = await store.get<string>(NAV_ORDER_KEY);
    if (saved) return JSON.parse(saved) as string[];
    const ls = localStorage.getItem(NAV_ORDER_KEY);
    return ls ? (JSON.parse(ls) as string[]) : null;
  } catch {
    return null;
  }
}

async function loadNavVisibility(): Promise<Record<string, boolean>> {
  const initial: Record<string, boolean> = {};
  for (const path of HIDEABLE_NAV_PATHS) {
    const key = getNavStorageKey(path);
    let vis = await store.get<boolean>(key);
    if (vis === null || vis === undefined) {
      vis = path === "/custom" ? localStorage.getItem(key) === "true" : localStorage.getItem(key) !== "false";
    }
    initial[path] = vis;
  }
  return initial;
}

/**
 * 各界面风格外壳共用的导航数据：条目、用户自定义顺序与可见性。
 * 与侧栏读同一批 store 键，切换风格不会丢用户的导航排序/显隐设置。
 */
export function useNavItems(): NavItem[] {
  const { t } = useTranslation();
  const [navOrder, setNavOrder] = useState<string[] | null>(null);
  const [navVisibility, setNavVisibility] = useState<Record<string, boolean>>(readInitialNavVisibility);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [order, visibility] = await Promise.all([loadNavOrder(), loadNavVisibility()]);
      if (cancelled) return;
      setNavOrder(order);
      setNavVisibility(visibility);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onOrderChanged = async () => setNavOrder(await loadNavOrder());
    const onVisibilityChanged = (e: Event) => {
      const { path, visible } = ((e as CustomEvent).detail ?? {}) as { path?: string; visible?: boolean };
      if (path && typeof visible === "boolean") {
        setNavVisibility((prev) => ({ ...prev, [path]: visible }));
      }
    };
    window.addEventListener("nav-order-changed", onOrderChanged as EventListener);
    window.addEventListener("nav-visibility-changed", onVisibilityChanged as EventListener);
    return () => {
      window.removeEventListener("nav-order-changed", onOrderChanged as EventListener);
      window.removeEventListener("nav-visibility-changed", onVisibilityChanged as EventListener);
    };
  }, []);

  return useMemo(
    () => filterVisibleNavItems(sortNavItems(buildNavItems(t), navOrder), navVisibility),
    [t, navOrder, navVisibility],
  );
}
