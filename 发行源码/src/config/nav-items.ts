import { Home, Wrench, Settings, Cpu, TrendingUp, Package, Music, LayoutGrid, Monitor, Megaphone } from "lucide-react";
import type { ComponentType } from "react";
import { IS_STORE_BUILD } from "@/lib/build-flags";
import epicGamesIcon from "@/assets/epic-games.webp";
import steamIconLight from "@/assets/tools/Steam-light.webp";
import steamIconDark from "@/assets/tools/Steam-dark.webp";

export interface NavItem {
  path: string;
  icon: ComponentType<{ size?: number; strokeWidth?: number }> | null;
  customIcon?: string;
  customIconDark?: string;
  customIconSize?: string;
  ariaLabel: string;
  /** 风格化导航用的短名（经 i18n 翻译，控制台/磁贴布局按字面渲染） */
  shortLabel: string;
  /** 控制台布局的分组归属 */
  group: "系统" | "优化" | "娱乐" | "其他";
  beta?: boolean;
  alwaysShowLabel?: boolean;
}

export const HIDEABLE_NAV_PATHS = [
  "/notice",
  "/hardware",
  "/tools",
  "/builtin-tools",
  "/optimization",
  "/music",
  "/wallpaper-engine",
  "/steam",
  "/epic-free",
  "/custom",
];

export const NAV_ORDER_KEY = "lunathbox_nav_order";

export const getNavStorageKey = (path: string) =>
  `lunathbox_nav_visible_${path.replace(/\//g, "").replace(/-/g, "_")}`;

/** 同步从 localStorage 预填充导航可见性，避免首帧把已隐藏的入口闪出来 */
export function readInitialNavVisibility(): Record<string, boolean> {
  const initial: Record<string, boolean> = {};
  for (const path of HIDEABLE_NAV_PATHS) {
    const raw = localStorage.getItem(getNavStorageKey(path));
    // /custom 默认隐藏（仅显式 "true" 才显示），其余默认显示（仅显式 "false" 才隐藏）
    initial[path] = path === "/custom" ? raw === "true" : raw !== "false";
  }
  return initial;
}

type TFunc = (key: string) => string;

/** 侧栏与各界面风格外壳共用的导航条目唯一来源 */
export function buildNavItems(t: TFunc): NavItem[] {
  return [
    { path: "/", icon: Home, ariaLabel: t("sidebar.home"), shortLabel: t("sidebar.short.home"), group: "系统" },
    { path: "/notice", icon: Megaphone, ariaLabel: t("sidebar.notice"), shortLabel: t("sidebar.short.notice"), group: "系统" },
    { path: "/hardware", icon: Cpu, ariaLabel: t("sidebar.hardware"), shortLabel: t("sidebar.short.hardware"), group: "系统" },
    ...(IS_STORE_BUILD
      ? []
      : [{ path: "/tools", icon: Wrench, ariaLabel: t("sidebar.tools"), shortLabel: t("sidebar.short.tools"), group: "其他" } as NavItem]),
    { path: "/builtin-tools", icon: Package, ariaLabel: t("sidebar.builtinTools"), shortLabel: t("sidebar.short.builtinTools"), group: "其他" },
    { path: "/optimization", icon: TrendingUp, ariaLabel: t("sidebar.optimization"), shortLabel: t("sidebar.short.optimization"), group: "优化" },
    { path: "/music", icon: Music, ariaLabel: t("sidebar.music"), shortLabel: t("sidebar.short.music"), group: "娱乐" },
    {
      // v13：三角洲板块下线，这个入口让给桌面动态壁纸
      path: "/wallpaper-engine",
      icon: Monitor,
      ariaLabel: t("sidebar.wallpaperEngine"),
      shortLabel: t("sidebar.short.wallpaperEngine"),
      group: "娱乐",
    },
    {
      path: "/steam",
      icon: null,
      customIcon: steamIconLight,
      customIconDark: steamIconDark,
      customIconSize: "26px",
      ariaLabel: t("sidebar.steam"),
      shortLabel: "Steam",
      group: "娱乐",
      alwaysShowLabel: true,
    },
    {
      path: "/epic-free",
      icon: null,
      customIcon: epicGamesIcon,
      ariaLabel: t("sidebar.epicFree"),
      shortLabel: t("sidebar.short.epicFree"),
      group: "娱乐",
    },
    { path: "/custom", icon: LayoutGrid, ariaLabel: t("sidebar.custom"), shortLabel: t("sidebar.short.custom"), group: "其他" },
    { path: "/settings", icon: Settings, ariaLabel: t("sidebar.settings"), shortLabel: t("sidebar.short.settings"), group: "系统" },
  ];
}

/** 首页与设置固定在首尾，中间项按用户拖拽顺序排列 */
export function sortNavItems(items: NavItem[], navOrder: string[] | null): NavItem[] {
  if (!navOrder) return items;
  const map = new Map(items.map((i) => [i.path, i]));
  const ordered: NavItem[] = [];
  const home = map.get("/");
  if (home) ordered.push(home);
  for (const p of navOrder) {
    if (p === "/" || p === "/settings") continue;
    const item = map.get(p);
    if (item) ordered.push(item);
  }
  // 追加未在 order 中的新项：「公告」默认紧跟首页第二位，其余追加到中间末尾
  items.forEach((item) => {
    if (item.path === "/" || item.path === "/settings") return;
    if (!ordered.find((i) => i.path === item.path)) {
      if (item.path === "/notice") ordered.splice(1, 0, item);
      else ordered.push(item);
    }
  });
  const settings = map.get("/settings");
  if (settings) ordered.push(settings);
  return ordered;
}

export function filterVisibleNavItems(items: NavItem[], visibility: Record<string, boolean>): NavItem[] {
  return items.filter((item) => {
    if (item.path === "/" || item.path === "/settings") return true;
    return visibility[item.path] !== false;
  });
}
