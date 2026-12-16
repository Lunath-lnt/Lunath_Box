import { extendTheme, type ThemeConfig } from "@chakra-ui/react";

const MOTION_EASE = "var(--lb-motion-ease, cubic-bezier(0.2, 0, 0, 1))";
const MOTION_FAST = "var(--lb-motion-fast, 160ms)";
const MOTION_BASE = "var(--lb-motion-base, 240ms)";
const MOTION_OVERLAY = "var(--lb-motion-overlay, 280ms)";

function motionTransition(properties: string[], duration = MOTION_FAST): string {
  return properties.map((property) => `${property} ${duration} ${MOTION_EASE}`).join(", ");
}

export const LS_THEME_MODE = "lunathbox-theme-mode";
export type ThemeMode = "light" | "dark" | "system";

/** 判断任意值是否为合法的主题模式 */
export function isThemeMode(v: unknown): v is ThemeMode {
  return v === "light" || v === "dark" || v === "system";
}

/** 同步读取持久化的主题模式：light/dark/system，无记录时默认跟随系统 */
export function readInitialThemeMode(): ThemeMode {
  // 官网演示框会带 ?theme=light|dark 加载：首帧就与官网同色，
  // 否则系统深色时预挂载层是浅色、应用启动页却是深色，看起来像两段加载。
  try {
    const q = new URLSearchParams(window.location.search).get("theme");
    if (isThemeMode(q)) return q;
  } catch {
    /* 忽略 URL 解析失败 */
  }
  try {
    const m = localStorage.getItem(LS_THEME_MODE);
    if (isThemeMode(m)) return m;

    // 迁移：老版本只有 chakra-ui-color-mode，尊重既有显式选择。
    // 注意：新版本每次应用主题都会写 chakra-ui-color-mode（托盘菜单跨窗口同步依赖该键），
    // 因此仅凭该键无法区分"用户选了浅色"与"跟随系统时系统恰好是浅色"。
    // 若直接迁移会把 system 误判成 light/dark 并固化，故此后不再据此推断；
    // 真实模式由 ThemeModeProvider 从 settings.json 恢复。
  } catch {
    // localStorage 不可用时返回默认跟随系统
  }
  return "system";
}

/** 系统是否偏好深色 */
export function systemPrefersDark(): boolean {
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

/** 把主题模式解析为具体的浅/深方案 */
export function resolveScheme(mode: ThemeMode): "light" | "dark" {
  if (mode === "light") return "light";
  if (mode === "dark") return "dark";
  return systemPrefersDark() ? "dark" : "light";
}

/** 根据持久化主题模式的解析浅/深，用作首帧初始 colorMode、避免闪烁 */
function readInitialScheme(): "light" | "dark" {
  return resolveScheme(readInitialThemeMode());
}

const config: ThemeConfig = {
  initialColorMode: readInitialScheme(),
  useSystemColorMode: false,
};

const theme = extendTheme({
  config,
  // 统一层级尺度（数值与 Chakra v2 默认语义一致）：dropdown < sticky < banner <
  // overlay < modal < popover < skipLink < toast < tooltip。
  // 本批只提供语义令牌；各页面现存的硬编码数字不在本次替换范围内（列为 P2 待办）。
  zIndices: {
    hide: -1,
    auto: "auto",
    base: 0,
    docked: 10,
    dropdown: 1000,
    sticky: 1100,
    banner: 1200,
    overlay: 1300,
    modal: 1400,
    popover: 1500,
    skipLink: 1600,
    toast: 1700,
    tooltip: 1800,
  },
  fonts: {
    heading: 'var(--app-font-family, system-ui), "Segoe UI", "Microsoft YaHei", sans-serif',
    body: 'var(--app-font-family, system-ui), "Segoe UI", "Microsoft YaHei", sans-serif',
  },
  // 圆角改由 CSS 变量驱动（v13.3.2「界面圆角」0~100 连续滑杆）。
  // 全站 800+ 处 borderRadius="md/lg/xl" 走的就是这张表，所以只要这里指向变量，
  // 用户拖滑杆时全站自动跟着变，组件层不用改一行。
  // 各变量的默认值写在 index.css 的 :root 里（= 滑杆默认 60 = 13.2.1 的圆角 2/4/6/8/12/16/24），
  // 所以 JS 还没跑起来的第一帧就是 13.2.1 的样子；
  // 运行时由 lib/appearance-radius.ts 按滑杆值覆盖：60 → 13.2.1 圆角，100 → 全 0 直角，0 → 最圆。
  radii: {
    none: "0",
    sm: "var(--lb-radius-sm)",
    base: "var(--lb-radius-base)",
    md: "var(--lb-radius-md)",
    lg: "var(--lb-radius-lg)",
    xl: "var(--lb-radius-xl)",
    "2xl": "var(--lb-radius-2xl)",
    "3xl": "var(--lb-radius-3xl)",
    // 真圆也接变量：直角档（100）下头像/开关/胶囊一并变方，见 appearance-radius.ts
    full: "var(--lb-radius-full)",
  },
  colors: {
    brand: {
      50: "#eef2ff",
      100: "#e0e7ff",
      200: "#c7d2fe",
      300: "#a5b4fc",
      400: "#818cf8",
      500: "#6366f1",
      600: "#4f46e5",
      700: "#4338ca",
      800: "#3730a3",
      900: "#312e81",
    },
  },
  styles: {
    global: (props: { colorMode: "light" | "dark" }) => ({
      body: {
        // 深色底与 main-layout 的兜底色保持同一值：原来一处 #000000 一处 #0a0a0a，
        // 无壁纸时两段深色接缝会看出色差（"一处黑一处不黑"）
        bg: props.colorMode === "dark" ? "#0a0a0a" : "#fafafa",
        color: props.colorMode === "dark" ? "#e0e0e0" : "#1a202c",
      },
    }),
  },
  components: {
    Button: {
      baseStyle: {
        borderRadius: "lg",
        fontWeight: "medium",
        // v13.2.1：多语言防护。英语/日语文案普遍比中文长 1.5~2 倍，
        //  按钮放在固定宽度的行里会被文字撑破，表现为「切到英文后排版错位」。
        //  允许收缩 + 文本折行，宁可按钮高一点，也不要顶破整行。
        minWidth: 0,
        whiteSpace: "normal",
        transition: motionTransition([
          "transform",
          "background-color",
          "color",
          "border-color",
          "box-shadow",
          "opacity",
        ]),
        _hover: { transform: "translateY(-1px)" },
        _active: { transform: "scale(0.97)" },
        _disabled: {
          opacity: 0.52,
          cursor: "not-allowed",
          transform: "none",
          filter: "saturate(0.72)",
        },
      },
    },
    // 弹层类：Chakra 自带 motionPreset 负责进场，这里补齐"关闭后残留元素"的观感，
    // 并给内部结构一层柔和底色过渡
    Modal: {
      baseStyle: {
        overlay: { transition: `opacity ${MOTION_OVERLAY} ${MOTION_EASE}` },
        dialog: {
          // 位移/缩放由 Chakra 的 Framer Motion 负责，这里只过渡非空间属性，避免双重动画。
          transition: motionTransition(["background-color", "border-color", "box-shadow"], MOTION_BASE),
        },
      },
      defaultProps: { motionPreset: "scale" },
    },
    Drawer: {
      baseStyle: {
        overlay: { transition: `opacity ${MOTION_OVERLAY} ${MOTION_EASE}` },
        dialog: {
          transition: motionTransition(["background-color", "border-color", "box-shadow"], MOTION_BASE),
        },
      },
    },
    Menu: {
      baseStyle: {
        list: {
          transition: motionTransition(["background-color", "border-color", "box-shadow"], MOTION_BASE),
        },
        item: { transition: motionTransition(["background-color", "color", "opacity"]) },
      },
    },
    Popover: {
      baseStyle: {
        content: {
          transition: motionTransition(["background-color", "border-color", "box-shadow"], MOTION_BASE),
        },
      },
    },
    Tabs: {
      baseStyle: {
        tab: {
          transition: `${motionTransition(["color", "transform", "opacity"])}, ${motionTransition(
            ["background-color", "border-color", "box-shadow"],
            MOTION_BASE,
          )}`,
        },
      },
    },
    Accordion: {
      baseStyle: {
        button: {
          transition: `${motionTransition(["color", "box-shadow", "opacity"])}, ${motionTransition(
            ["background-color", "border-color"],
            MOTION_BASE,
          )}`,
        },
      },
    },
    Switch: {
      baseStyle: {
        track: {
          transition: `${motionTransition(["background-color", "opacity"], MOTION_BASE)}`,
        },
        thumb: {
          // 只过渡位移与颜色，不给 width 加过渡，避免状态切换触发布局重排。
          transition: motionTransition(["transform", "background-color", "opacity"]),
        },
      },
    },
    Input: {
      baseStyle: {
        field: {
          transition: motionTransition(["border-color", "box-shadow", "background-color", "color"]),
        },
      },
    },
    Card: {
      baseStyle: {
        container: {
          borderRadius: "xl",
          bg: undefined,
          borderColor: undefined,
          borderWidth: undefined,
        },
      },
    },
    Tooltip: {
      baseStyle: {
        // 由 BackgroundProvider 通过 CSS 变量驱动：跟随液态玻璃开关与深浅主题
        bg: "var(--lunathbox-tooltip-bg, #ffffff)",
        color: "var(--lunathbox-tooltip-fg, #1a1a1a)",
        // 覆盖默认 css var，使箭头颜色与胶囊背景一致
        "--tooltip-bg": "var(--lunathbox-tooltip-bg, #ffffff)",
        "--tooltip-fg": "var(--lunathbox-tooltip-fg, #1a1a1a)",
        "--popper-arrow-bg": "var(--lunathbox-tooltip-bg, #ffffff)",
        px: "8px",
        py: "2px",
        borderRadius: "full", // 胶囊全圆角
        fontWeight: "medium",
        fontSize: "xs",
        backdropFilter: "var(--lunathbox-tooltip-blur, none)",
        WebkitBackdropFilter: "var(--lunathbox-tooltip-blur, none)",
        border: "1px solid",
        borderColor: "var(--lunathbox-tooltip-border, rgba(0,0,0,0.10))",
        boxShadow: "0 8px 24px -10px rgba(0,0,0,0.28), 0 2px 6px rgba(0,0,0,0.12)",
        maxW: "xs",
        zIndex: "tooltip",
      },
      // 全局兜底：点一下提示框即关闭、关闭零延迟，避免部分情况下悬浮提示常驻不消失
      defaultProps: {
        closeOnMouseDown: true,
        closeDelay: 0,
        openDelay: 150,
      },
    },
  },
});

export default theme;
