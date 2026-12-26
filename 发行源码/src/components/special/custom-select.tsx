import { Box, HStack, Text, Badge, useColorModeValue } from "@chakra-ui/react";
import { useTranslation } from "react-i18next";
import { LuChevronDown, LuCheck } from "react-icons/lu";
import { useState, useRef, useEffect, useCallback, useId } from "react";
import { createPortal } from "react-dom";
import { LiquidGlassCard } from "./liquid-glass-card";
import { useThemeColor } from "@/contexts/theme-color-context";
import {
  computeFloatingDropdownPosition,
  type FloatingDropdownPosition,
} from "@/lib/floating-dropdown";

interface SelectOption {
  value: string;
  label: string;
  badge?: string;
}

interface CustomSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  width?: string;
  size?: "xs" | "sm";
  placeholder?: string;
  direction?: "up" | "down" | "auto";
  disabled?: boolean;
  "aria-label"?: string;
}

/** 桌面端统一选择器：浮层使用同一套主题，支持键盘、滚动跟随和双向展开。 */
export function CustomSelect({
  value,
  onChange,
  options,
  width = "8.75rem",
  size = "sm",
  placeholder,
  direction = "auto",
  disabled = false,
  "aria-label": ariaLabel,
}: CustomSelectProps) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const activeIndexRef = useRef(-1);
  const [position, setPosition] = useState<FloatingDropdownPosition | null>(null);
  const selectRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listboxId = useId();

  const textColor = useColorModeValue("gray.700", "#ffffff");
  const iconColor = useColorModeValue("gray.500", "#a0a0a0");
  const itemBgActive = useColorModeValue("rgba(15,23,42,0.07)", "rgba(255,255,255,0.09)");
  const itemText = useColorModeValue("gray.600", "#d4d4d8");
  const { getActiveColor, getBorderColor } = useThemeColor();
  const itemTextActive = useColorModeValue("gray.900", "#ffffff");
  const selectedIndex = options.findIndex((option) => option.value === value);
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;
  const compact = size === "xs";

  const updatePosition = useCallback(() => {
    const trigger = selectRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    setPosition(
      computeFloatingDropdownPosition({
        trigger: rect,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        direction,
        itemCount: options.length,
        itemHeight: compact ? 32 : 40,
      }),
    );
  }, [direction, options.length, compact]);

  const close = useCallback((restoreFocus = false) => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    setClosing(false);
    setClosing(true);
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "off";
    closeTimer.current = setTimeout(() => {
      setIsOpen(false);
      setClosing(false);
      setPosition(null);
      if (restoreFocus) selectRef.current?.querySelector<HTMLElement>("[role=combobox]")?.focus();
    }, reduced ? 0 : 140);
  }, []);

  const open = useCallback(() => {
    if (disabled || options.length === 0) return;
    if (closeTimer.current) clearTimeout(closeTimer.current);
    setClosing(false);
    const nextActive = Math.max(0, selectedIndex);
    activeIndexRef.current = nextActive;
    setActiveIndex(nextActive);
    setClosing(false);
    setIsOpen(true);
  }, [disabled, options.length, selectedIndex]);

  useEffect(() => {
    if (!isOpen) return;
    updatePosition();
    let cancelled = false;
    let rafId = 0;
    const frame = requestAnimationFrame(() => {
      const item = dropdownRef.current?.querySelector<HTMLElement>('[aria-selected="true"]') ?? dropdownRef.current?.querySelector<HTMLElement>("[role=option]");
      item?.focus();
    });
    // 侧栏宽度等 CSS transition 会在 window resize 后继续改变触发框位置且不再派发 resize：
    // 用 rAF 追帧直到矩形连续稳定，杜绝展开菜单与触发框错位。
    let lastKey = "";
    const scheduleSync = () => {
      cancelAnimationFrame(rafId);
      let ticks = 0;
      const tick = () => {
        if (cancelled) return;
        updatePosition();
        const el = selectRef.current;
        if (!el) { rafId = requestAnimationFrame(tick); return; }
        const r = el.getBoundingClientRect();
        const key = `${Math.round(r.left)}|${Math.round(r.top)}|${Math.round(r.width)}|${Math.round(r.height)}`;
        ticks += 1;
        if (key !== lastKey && ticks < 90) {
          lastKey = key;
          rafId = requestAnimationFrame(tick);
        }
      };
      rafId = requestAnimationFrame(tick);
    };
    scheduleSync();
    window.addEventListener("resize", scheduleSync);
    window.addEventListener("scroll", scheduleSync, true);
    document.addEventListener("transitionend", scheduleSync, true);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", scheduleSync);
      window.removeEventListener("scroll", scheduleSync, true);
      document.removeEventListener("transitionend", scheduleSync, true);
    };
  }, [isOpen, updatePosition]);

  useEffect(() => {
    if (!isOpen) return;
    // 无论焦点在触发框、选项还是页面其它位置，Esc 都只关闭当前下拉，不触发全局 Esc 返回或外层弹窗关闭
    const onDocKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        close(true);
      } else if (event.key === "Tab") {
        close();
      }
    };
    document.addEventListener("keydown", onDocKeyDown, true);
    return () => document.removeEventListener("keydown", onDocKeyDown, true);
  }, [isOpen, close]);

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!selectRef.current?.contains(target) && !dropdownRef.current?.contains(target)) close();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [isOpen, close]);

  useEffect(() => () => { if (closeTimer.current) clearTimeout(closeTimer.current); }, []);
  useEffect(() => { if (disabled && isOpen) close(); }, [disabled, isOpen, close]);

  const choose = (index: number) => {
    const option = options[index];
    if (!option) return;
    onChange(option.value);
    close(true);
  };

  const onTriggerKeyDown = (event: React.KeyboardEvent) => {
    if (disabled) return;
    if (!["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) return;
    event.preventDefault();
    if (!isOpen) {
      open();
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      choose(activeIndexRef.current);
      return;
    }
    const next = event.key === "ArrowDown"
      ? (activeIndexRef.current + 1 + options.length) % options.length
      : (activeIndexRef.current - 1 + options.length) % options.length;
    activeIndexRef.current = next;
    setActiveIndex(next);
    dropdownRef.current?.querySelectorAll<HTMLElement>("[role=option]")[next]?.scrollIntoView({ block: "nearest" });
  };

  const onListKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    } else if (event.key === "Tab") {
      close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : (activeIndex + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
      activeIndexRef.current = next;
      setActiveIndex(next);
      const item = dropdownRef.current?.querySelectorAll<HTMLElement>("[role=option]")[next];
      item?.focus();
      item?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(activeIndexRef.current);
    }
  };

  return (
    <>
      <Box ref={selectRef} w={width} maxW="100%" className="lunathbox-select">
        <LiquidGlassCard
          as="button"
          type="button"
          role="combobox"
          aria-label={ariaLabel ?? placeholder ?? t("common.selectPlaceholder")}
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          aria-controls={isOpen ? listboxId : undefined}
          aria-disabled={disabled}
          disabled={disabled}
          w="100%"
          minH={compact ? "1.875rem" : "2.5rem"}
          px={compact ? 2.5 : 3}
          py={compact ? 1 : 2}
          textAlign="left"
          cursor={disabled ? "not-allowed" : "pointer"}
          opacity={disabled ? 0.55 : 1}
          onClick={() => isOpen ? close(true) : open()}
          onKeyDown={onTriggerKeyDown}
          className="lunathbox-select-trigger"
          _focusVisible={{ outline: "2px solid", outlineColor: getActiveColor(), outlineOffset: "2px" }}
        >
          <HStack justify="space-between" spacing={2}>
            <Text fontSize={compact ? "xs" : "sm"} color={textColor} noOfLines={1} minW={0}>{selectedOption?.label || placeholder || value}</Text>
            <LuChevronDown size={compact ? 14 : 16} color={iconColor} aria-hidden="true" style={{ transform: isOpen && !closing ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 0.18s ease-out", flexShrink: 0 }} />
          </HStack>
        </LiquidGlassCard>
      </Box>
      {isOpen && position && createPortal(
        <Box
          ref={dropdownRef}
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel ?? placeholder ?? t("common.selectOptions")}
          aria-activedescendant={activeIndex >= 0 ? `${listboxId}-${activeIndex}` : undefined}
          className={`lunathbox-pop lunathbox-select-menu${closing ? (position.opensUp ? " is-closing-up" : " is-closing") : ""}${position.opensUp ? " opens-up" : ""}`}
          data-side={position.opensUp ? "up" : "down"}
          position="fixed"
          top={position.opensUp ? "auto" : `${position.top}px`}
          bottom={position.opensUp ? `${position.bottom ?? 0}px` : "auto"}
          left={position.left}
          width={position.width}
          maxH={`${position.maxHeight}px`}
          zIndex="popover"
          onKeyDown={onListKeyDown}
        >
          <LiquidGlassCard
            w="100%"
            p={1}
            borderRadius="xl"
            borderColor={getBorderColor()}
            boxShadow="0 12px 36px rgba(0,0,0,0.2)"
            overflow="hidden"
          >
            <Box
              maxH={`${Math.max(1, position.maxHeight - 8)}px`}
              overflowY="auto"
              overscrollBehavior="contain"
              sx={{
                WebkitOverflowScrolling: "touch",
                // 不显示任何滚动条：仍可滚轮/键盘滚动，但视觉上只保留干净的玻璃面板
                scrollbarWidth: "none",
                msOverflowStyle: "none",
                "&::-webkit-scrollbar": { display: "none", width: 0, height: 0 },
              }}
            >
              {options.map((option, index) => {
                const selected = option.value === value;
                return (
                  <Box
                    as="button"
                    type="button"
                    role="option"
                    id={`${listboxId}-${index}`}
                    aria-selected={selected}
                    tabIndex={-1}
                    key={option.value}
                    w="100%"
                    h={compact ? "2rem" : "2.5rem"}
                    flexShrink={0}
                    display="flex"
                    alignItems="center"
                    px={compact ? 2.5 : 3}
                    borderRadius="lg"
                    cursor="pointer"
                    bg={selected || activeIndex === index ? itemBgActive : "transparent"}
                    color={selected ? itemTextActive : itemText}
                    _hover={{ bg: itemBgActive }}
                    _focusVisible={{ outline: "2px solid", outlineColor: getActiveColor(), outlineOffset: "-2px" }}
                    onPointerEnter={() => {
                      activeIndexRef.current = index;
                      setActiveIndex(index);
                    }}
                    onClick={() => choose(index)}
                    transition="background-color 0.14s ease-out, color 0.14s ease-out"
                  >
                    <HStack justify="space-between" spacing={2} w="100%" align="center">
                      <HStack spacing={2} align="center" minW={0} flex={1}>
                        <Text fontSize={compact ? "xs" : "sm"} minW={0} noOfLines={1} title={option.label} lineHeight="1.4">{option.label}</Text>
                        {option.badge && <Badge fontSize="xs" colorScheme="purple" variant="subtle" px={1.5} borderRadius="full" flexShrink={0}>{option.badge}</Badge>}
                      </HStack>
                      {selected && <LuCheck size={16} color={getActiveColor()} aria-hidden="true" style={{ flexShrink: 0 }} />}
                    </HStack>
                  </Box>
                );
              })}
            </Box>
          </LiquidGlassCard>
        </Box>, document.body
      )}
    </>
  );
}
