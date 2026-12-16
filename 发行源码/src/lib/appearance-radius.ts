"use client";

/**
 * 界面圆角（v13.3.2：连续滑杆 0~100）
 *
 * 为什么做成设置项：圆角是"各花入各眼"里最典型的一个 —— 有人要直角利落，
 * 有人要胶囊柔软。此前圆角散落在 Chakra 的 radii 与 index.css 里写死，
 * 用户改不了。
 *
 * 做法：把 Chakra 的 radii 与 index.css 里对应的圆角全部指向 CSS 变量
 * --lb-radius-sm/base/md/lg/xl/2xl/3xl，这里只负责往 <html> 上写这组变量。
 * 于是全站 1000+ 处 borderRadius="md" 之类的写法自动跟着滑杆走，
 * 组件层一行都不用改。
 *
 * 语义（用户定的）：滑杆值 0~100，100 = 直角，0 = 最圆（胶囊化），默认 60。
 * 60 正好是 13.2.1 的圆角（2 / 4 / 6 / 8 / 12 / 16 / 24px）——老用户都用惯了那个样子，
 * 所以默认停在这里。数值越大越方，单调。改档位只影响这七个变量，不碰组件。
 */

/** 滑杆最小值：最圆 */
export const RADIUS_MIN = 0;
/** 滑杆最大值：直角 */
export const RADIUS_MAX = 100;
/** 默认值：60 = 13.2.1 的圆角。没调过的用户看到的就是老版本的样子 */
export const RADIUS_DEFAULT = 60;

/**
 * 存档键（localStorage 与 settings.json 共用）。
 * 键名沿用 v13.3.1，才能读到老用户的五档存档并迁移成数值。
 */
export const RADIUS_KEY = "lunathbox_radius_level";
/** 用户是否亲手拖过。没拖过时跟随界面风格默认值（当前八种风格统一 60） */
export const RADIUS_CUSTOM_KEY = "lunathbox_radius_custom";

/** 七个圆角变量名，顺序固定 */
export const RADIUS_VAR_KEYS = [
  "sm",
  "base",
  "md",
  "lg",
  "xl",
  "2xl",
  "3xl",
] as const;

export type RadiusVarKey = (typeof RADIUS_VAR_KEYS)[number];

/** 七个变量的像素表 */
export type RadiusScale = Record<RadiusVarKey, number>;

/**
 * v = 0（最圆）时 lg 档的像素，沿用改版前的最大值。
 * lg 最常用（卡片/按钮），16px 足够"胶囊感"；其余档由它按比例推。
 */
export const RADIUS_LG_MAX_PX = 16;

/** v = 60（默认）时 lg 档的像素 = 13.2.1 的 lg（0.5rem = 8px） */
const RADIUS_LG_DEFAULT_PX = 8;

/** 各档相对 lg 的比例，顺序固定 */
const RADIUS_RATIOS: RadiusScale = {
  sm: 0.25,
  base: 0.5,
  md: 0.75,
  lg: 1,
  xl: 1.5,
  "2xl": 2,
  "3xl": 3,
};

/**
 * 旧版五档 → 滑杆值。
 *
 * v13.3.1 存档里存的是档位字符串，改版后不能丢：老用户的设置要能直接生效，
 * 否则界面会跳回默认 60。
 * 按新刻度对应：standard 就是 13.2.1 的圆角（60），small 更方（80），
 * large 更圆（30），sharp 直角（100），xlarge 最圆（0）。
 */
export const LEGACY_RADIUS_MAP: Record<string, number> = {
  sharp: 100,
  small: 80,
  standard: 60,
  large: 30,
  xlarge: 0,
};

/**
 * 八种界面风格的默认值。
 *
 * 统一 60：13.2.1 的圆角就是用户要的默认样子，所以不按风格各自给默认值。
 * 留这张表是为了将来想按风格微调时有地方落笔，
 * 也保证 useUiStyle 那条路径的结构没变。
 */
export const STYLE_DEFAULT_RADIUS: Record<string, number> = {
  classic: RADIUS_DEFAULT,
  dock: RADIUS_DEFAULT,
  console: RADIUS_DEFAULT,
  mosaic: RADIUS_DEFAULT,
  paper: RADIUS_DEFAULT,
  glass: RADIUS_DEFAULT,
  prism: RADIUS_DEFAULT,
  nova: RADIUS_DEFAULT,
};

/** 风格未知时的兜底值 */
export const FALLBACK_RADIUS: number = RADIUS_DEFAULT;

/** 是否 0~100 的整数 */
export function isRadiusValue(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= RADIUS_MIN && v <= RADIUS_MAX;
}

/** 夹到 0~100 并对齐整数；NaN/Infinity 回默认值 */
export function clampRadiusValue(v: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return RADIUS_DEFAULT;
  return Math.min(RADIUS_MAX, Math.max(RADIUS_MIN, Math.round(v)));
}

/**
 * 存档值 → 滑杆值。
 *
 * 认三种写法：数字（settings.json）、数字字符串（localStorage）、旧版五档字符串。
 * 认不出来（空串、乱码、越界、小数）返回 null，交给调用方回落默认值 —— 不猜。
 */
export function parseRadiusValue(raw: unknown): number | null {
  if (typeof raw === "number") return isRadiusValue(raw) ? raw : null;
  if (typeof raw !== "string") return null;
  const s = raw.trim().replace(/^"|"$/g, "").trim();
  if (!s) return null;
  if (Object.prototype.hasOwnProperty.call(LEGACY_RADIUS_MAP, s)) return LEGACY_RADIUS_MAP[s];
  if (/^-?\d+$/.test(s)) {
    const n = Number(s);
    return isRadiusValue(n) ? n : null;
  }
  return null;
}

/** 当前界面风格：由 ui-style-context 写在 <html data-ui-style> 上 */
function currentStyle(): string | null {
  try {
    return document.documentElement.dataset.uiStyle ?? null;
  } catch {
    return null;
  }
}

/** 某界面风格对应的默认值（当前统一 60） */
export function defaultRadiusForStyle(style: string | null | undefined): number {
  if (!style) return FALLBACK_RADIUS;
  return STYLE_DEFAULT_RADIUS[style] ?? FALLBACK_RADIUS;
}

/**
 * 滑杆值 → lg 档像素（其余档由它按比例推）。分段线性，越大越方，中间不反弹：
 *   v ≥ 60：lg = round(8 × (100 − v) / 40)，60 → 8（13.2.1 的圆角），100 → 0（直角）；
 *   v < 60：lg = round(16 − 8 × v / 60)，0 → 16（最圆），接近 60 时平滑接到 8。
 */
export function radiusLgPx(value: number): number {
  const v = clampRadiusValue(value);
  return v >= RADIUS_DEFAULT
    ? Math.round((RADIUS_LG_DEFAULT_PX * (RADIUS_MAX - v)) / (RADIUS_MAX - RADIUS_DEFAULT))
    : Math.round(RADIUS_LG_MAX_PX - (RADIUS_LG_DEFAULT_PX * v) / RADIUS_DEFAULT);
}

/** 滑杆值 → 七个变量的像素表 */
export function radiusScale(value: number): RadiusScale {
  const lg = radiusLgPx(value);
  const out = {} as RadiusScale;
  for (const key of RADIUS_VAR_KEYS) out[key] = Math.round(lg * RADIUS_RATIOS[key]);
  return out;
}

/** 滑杆值 → CSS 变量表（值带 px） */
export function radiusVars(value: number): Record<string, string> {
  const scale = radiusScale(value);
  const out: Record<string, string> = {};
  for (const key of RADIUS_VAR_KEYS) out[`--lb-radius-${key}`] = `${scale[key]}px`;
  // 第 8 个变量：原本写死 9999px 的"真圆"（头像、开关、胶囊）。
  // 用户要求"适配全部 UI 的圆角和直角"，所以直角档下它也要变 0；
  // 其余档位保持 9999px —— 真圆在视觉上只有"圆"和"方"两种有意义的状态，
  // 中间值没有意义，强行插值反而会让头像在某一档突然变成圆角方块。
  out["--lb-radius-full"] = scale.lg > 0 ? "9999px" : "0px";
  return out;
}

export interface RadiusState {
  /** 实际生效的滑杆值 0~100 */
  value: number;
  /** 用户是否亲手拖过（true 时切换风格不再覆盖） */
  custom: boolean;
}

function readStored(raw: string | null): string | null {
  return raw && raw !== "null" && raw !== "undefined" ? raw.replace(/^"|"$/g, "") : null;
}

/**
 * 读存档。
 *
 * custom=1 且存了合法值 → 用用户的；否则按当前风格取默认值（60）。
 * 注意"用户把值拖成恰好等于默认值"也算亲手调过，靠 RADIUS_CUSTOM_KEY 区分，
 * 所以不能只比较数值。
 */
export function readRadiusState(): RadiusState {
  let custom = false;
  let stored: string | null = null;
  try {
    custom = readStored(localStorage.getItem(RADIUS_CUSTOM_KEY)) === "1";
    stored = readStored(localStorage.getItem(RADIUS_KEY));
  } catch {
    // localStorage 不可用：退回跟随风格默认值
  }
  const parsed = stored === null ? null : parseRadiusValue(stored);
  if (custom && parsed !== null) return { value: parsed, custom: true };
  return { value: defaultRadiusForStyle(currentStyle()), custom: false };
}

/** 把滑杆值写到 <html>：data-radius 给调试/选择器用，变量给全站圆角用 */
export function applyRadiusValue(value: number) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (!root) return;
  const safe = clampRadiusValue(value);
  root.dataset.radius = String(safe);
  const vars = radiusVars(safe);
  for (const [k, v] of Object.entries(vars)) {
    root.style?.setProperty?.(k, v);
  }
}

// 模块加载即写一次：React 挂载前首帧就是正确圆角，避免启动时先圆后方闪一下。
// 此时 <html data-ui-style> 可能还没写上（取决于模块加载顺序），
// 拿不到风格就落到默认 60 —— 与 index.css 里的 :root 默认值一致，不会跳。
if (typeof document !== "undefined") {
  try {
    applyRadiusValue(readRadiusState().value);
  } catch {
    // 首帧美化失败不影响功能，Provider 挂载后会再写一次
  }
}
