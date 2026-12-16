export type StandaloneWindowKind =
  | "tray-menu"
  | "desktop-lyrics"
  | "vertical-overlay"
  | "dl-popup"
  | "accel-float"
  | "wallpaper-engine-window"
  | "sensor-monitor"
  | "mood";

const STANDALONE_PATHS: Record<string, StandaloneWindowKind> = {
  "/tray-menu": "tray-menu",
  "/desktop-lyrics": "desktop-lyrics",
  "/vertical-overlay": "vertical-overlay",
  "/dl-popup": "dl-popup",
  "/accel-float": "accel-float",
  "/wallpaper-engine-window": "wallpaper-engine-window",
  "/sensor-monitor": "sensor-monitor",
  "/mood": "mood",
};

/** 把演示站 basename 与尾斜杠归一掉，返回独立窗口类型；主窗口返回 null。 */
export function getStandaloneWindowKind(pathname: string): StandaloneWindowKind | null {
  const withoutBase = pathname.replace(/^\/demo(?=\/|$)/, "");
  const normalized = withoutBase.replace(/\/+$/, "") || "/";
  return STANDALONE_PATHS[normalized] ?? null;
}

export function standaloneNeedsThemeColor(kind: StandaloneWindowKind): boolean {
  return kind === "desktop-lyrics" || kind === "dl-popup" || kind === "accel-float";
}

export function standaloneNeedsThemeMode(kind: StandaloneWindowKind): boolean {
  return kind === "tray-menu";
}
