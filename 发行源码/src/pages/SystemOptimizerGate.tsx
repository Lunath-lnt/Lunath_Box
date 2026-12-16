import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Box, HStack, useColorModeValue } from "@chakra-ui/react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { store } from "@/lib/store";
import { useThemeColor } from "@/contexts/theme-color-context";
import SystemOptimizerPage from "./SystemOptimizerPage";
import SystemOptimizerV2Page from "./SystemOptimizerV2Page";

/** 系统优化器的入口路由：显示经典版还是 2.0，由用户在标题右侧的切换里选 */
export const OPTIMIZER_ENTRY_PATH = "/optimize/system-optimizer";

/** 存档键（settings.json 是主存档，localStorage 留一份镜像给首帧同步读） */
export const OPTIMIZER_VERSION_KEY = "lunathbox_optimizer_version";

export type OptimizerVersion = "v1" | "v2";

function isOptimizerVersion(v: unknown): v is OptimizerVersion {
  return v === "v1" || v === "v2";
}

/** 首帧用：同步读 localStorage 镜像。读不到或脏值一律当经典版（用户用惯的那个） */
function readLocalVersion(): OptimizerVersion {
  try {
    const raw = localStorage.getItem(OPTIMIZER_VERSION_KEY);
    return isOptimizerVersion(raw) ? raw : "v1";
  } catch {
    return "v1";
  }
}

function writeVersion(version: OptimizerVersion): void {
  try {
    localStorage.setItem(OPTIMIZER_VERSION_KEY, version);
  } catch {
    // localStorage 不可用时只靠 settings.json
  }
  (async () => {
    try {
      await store.set(OPTIMIZER_VERSION_KEY, version);
      await store.save();
    } catch (e) {
      console.error("保存系统优化器版本选择失败:", e);
    }
  })();
}

/**
 * 「经典 | 2.0」分段切换：放在页面标题右侧，选中项用主题色实底。
 *
 * 只在标题行放得下时才显示。放不下就保持 13.2.1 原样、不显示控件：
 * 绝不能为了它把右侧按钮挤到第二行、让标题折行或把按钮组推走。
 * 英文版在默认窗口（1160 宽）下就属于后者 —— 13.2.1 的标题行本来就排满了。
 */
function OptimizerVersionSwitch({
  value,
  onSelect,
}: {
  value: OptimizerVersion;
  onSelect: (next: OptimizerVersion) => void;
}) {
  const { t, i18n } = useTranslation();
  const { getActiveColor, getHoverColor, getContrastTextColor } = useThemeColor();
  const activeColor = getActiveColor();
  const contrastText = getContrastTextColor();
  const hoverBg = getHoverColor(false);
  // 与两页卡片同一套配色：轨道取卡片底色与描边，未选项取次要文字色
  const trackBg = useColorModeValue("white", "#111111");
  const trackBorder = useColorModeValue("gray.200", "#333333");
  const idleColor = useColorModeValue("gray.500", "#9ca3af");
  const idleHoverColor = useColorModeValue("gray.800", "#ffffff");
  const hint = t("systemOptimizer.versionHint");
  const options: Array<{ value: OptimizerVersion; label: string }> = [
    { value: "v1", label: t("systemOptimizer.versionClassic") },
    { value: "v2", label: t("systemOptimizer.versionV2") },
  ];

  const ref = useRef<HTMLDivElement>(null);
  // false = 还没量过或放不下：控件脱离行内排版并隐藏，标题行保持没有它时的样子
  const [fits, setFits] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let alive = true;
    let raf = 0;
    const findRow = () => {
      let row: HTMLElement | null = el.parentElement;
      while (row && getComputedStyle(row).justifyContent !== "space-between") row = row.parentElement;
      return row;
    };
    const measure = () => {
      raf = 0;
      if (!alive || !el.isConnected) return;
      const inlinePosition = el.style.position;
      const inlineVisibility = el.style.visibility;
      // 临时脱离行内排版：此刻量到的标题行就是「没有这个控件」时的样子
      el.style.position = "absolute";
      el.style.visibility = "hidden";
      const width = el.getBoundingClientRect().width;
      const row = findRow();
      const heading = el.previousElementSibling;
      let ok = false;
      if (row && heading) {
        const left = row.firstElementChild as HTMLElement | null;
        const right = row.lastElementChild as HTMLElement | null;
        if (left && right && left !== right) {
          const rowGap = parseFloat(getComputedStyle(row).columnGap) || 0;
          const ownGap = parseFloat(getComputedStyle(el).marginLeft) || 0;
          const leftRight = left.getBoundingClientRect().right;
          // 放进去后左侧分组会变宽多少（2.0 页的标题行本来就比副标题窄时不变宽）
          const growth = Math.max(0, heading.getBoundingClientRect().right + ownGap + width - leftRight);
          // 左侧分组与右侧按钮组之间还剩多少空位；只要不变宽的量不超过空位，右侧按钮就不会动
          const free = right.getBoundingClientRect().left - rowGap - leftRight;
          ok = growth <= free;
        }
      }
      el.style.position = inlinePosition;
      el.style.visibility = inlineVisibility;
      setFits(ok);
    };
    // 尺寸变化时放到下一帧再量：一次事件里布局可能变好几回，量到的必须是稳定后的
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    measure();
    // 标题行、左分组、右按钮组任一尺寸变化都要重量（窗口缩放、按钮文案变化、页面进场动画）
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(schedule);
      const row = findRow();
      for (const node of [row, row?.firstElementChild, row?.lastElementChild]) {
        if (node) ro.observe(node);
      }
    }
    window.addEventListener("resize", schedule);
    // 挂载后的布局还会动（页面进场动画、字体就绪）：过一会儿再量一次
    const timer = window.setTimeout(measure, 600);
    document.fonts?.ready?.then(schedule);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      window.removeEventListener("resize", schedule);
      ro?.disconnect();
    };
  }, [i18n.language]);

  return (
    <HStack
      ref={ref}
      role="radiogroup"
      aria-label={hint}
      aria-hidden={!fits}
      title={hint}
      spacing={0}
      h="28px"
      p="2px"
      flexShrink={0}
      bg={trackBg}
      border="1px solid"
      borderColor={trackBorder}
      borderRadius="md"
      position={fits ? undefined : "absolute"}
      visibility={fits ? undefined : "hidden"}
      pointerEvents={fits ? undefined : "none"}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <Box
            key={opt.value}
            as="button"
            type="button"
            role="radio"
            aria-checked={active}
            h="100%"
            px={1.5}
            borderRadius="base"
            fontSize="xs"
            fontWeight={active ? "semibold" : "medium"}
            lineHeight="1"
            whiteSpace="nowrap"
            cursor="pointer"
            bg={active ? activeColor : "transparent"}
            color={active ? contrastText : idleColor}
            _hover={active ? undefined : { bg: hoverBg, color: idleHoverColor }}
            _focusVisible={{ outline: "2px solid", outlineColor: activeColor, outlineOffset: "1px" }}
            onClick={() => onSelect(opt.value)}
            transition="background-color 0.14s ease-out, color 0.14s ease-out"
          >
            {opt.label}
          </Box>
        );
      })}
    </HStack>
  );
}

/**
 * 系统优化器入口：按持久化的选择渲染经典版或 2.0，两版标题右侧都带「经典 | 2.0」切换
 * （标题行放得下时才显示，见 OptimizerVersionSwitch）。
 *
 * - 入口路由 <SystemOptimizerGate />：显示用户上次选的版本，没选过默认经典版。
 * - 旧链接 /optimize/system-optimizer-v2 传 forceVersion="v2"：始终显示 2.0，
 *   点「经典」时把选择存为经典版并跳回入口路由。
 */
export default function SystemOptimizerGate({ forceVersion }: { forceVersion?: OptimizerVersion }) {
  const navigate = useNavigate();
  const [stored, setStored] = useState<OptimizerVersion>(readLocalVersion);
  // 用户在存档读回来之前就点过切换：读回来的旧值不能再把它盖掉
  const touchedRef = useRef(false);

  // settings.json 是主存档（localStorage 可能被清过）
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const saved = await store.get<unknown>(OPTIMIZER_VERSION_KEY);
        if (!alive || touchedRef.current || !isOptimizerVersion(saved)) return;
        setStored(saved);
        try {
          if (localStorage.getItem(OPTIMIZER_VERSION_KEY) !== saved) {
            localStorage.setItem(OPTIMIZER_VERSION_KEY, saved);
          }
        } catch {
          // 镜像写不进去不影响功能
        }
      } catch {
        // store 不可用时沿用 localStorage 镜像 / 默认值
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const shown: OptimizerVersion = forceVersion ?? stored;

  const choose = useCallback(
    (next: OptimizerVersion) => {
      if (next === shown) return;
      touchedRef.current = true;
      setStored(next);
      writeVersion(next);
      // 在旧链接（强制 2.0）上点「经典」：存成经典版并回到入口路由
      if (forceVersion && next !== forceVersion) navigate(OPTIMIZER_ENTRY_PATH);
    },
    [shown, forceVersion, navigate],
  );

  const headerExtra = <OptimizerVersionSwitch value={shown} onSelect={choose} />;

  return shown === "v2" ? (
    <SystemOptimizerV2Page headerExtra={headerExtra} />
  ) : (
    <SystemOptimizerPage headerExtra={headerExtra} />
  );
}
