import { Box, Flex, Text } from "@chakra-ui/react";
import { GripVertical, Sparkles } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useNavItems } from "@/hooks/use-nav-items";
import { APP_VERSION_TAG } from "@/lib/app-version";
import {
  AURORA_DRAG,
  loupeStageOffset,
  nearestDragSlot,
  placeAuroraLoupe,
  type AuroraDragSlot,
} from "@/lib/aurora-drag";
import { findCurrentAuroraNavItem } from "@/lib/aurora-navigation";
import { UI_Z } from "@/lib/ui-layers";
import { ContentFrame, NavGlyph, StyleWash, useSurface } from "./shared";

interface AuroraDragState {
  source: string;
  target: string;
  pointerY: number;
  pointerId: number;
}

interface AuroraDragMeta {
  slots: AuroraDragSlot[];
  railRight: number;
  railTop: number;
}

/**
 * 极光指挥舱：Windows 桌面上的液态玻璃悬浮指挥轨。
 *
 * 侧轨本体是完整半透明玻璃；长按导航项后，旁边的紧凑胶囊作为拖动页，
 * 以放大镜视口显示目标附近的导航内容。胶囊随指针纵向移动，内部视图
 * 随最近目标滚动放大；松手才提交路由，普通点击与键盘行为不变。
 */
export function AuroraShell({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const items = useNavItems();
  const location = useLocation();
  const navigate = useNavigate();
  const s = useSurface();
  const current = findCurrentAuroraNavItem(items, location.pathname);
  const activeText = s.dark ? "#071017" : "#ffffff";
  const railRef = useRef<HTMLElement | null>(null);
  const itemElsRef = useRef(new Map<string, HTMLAnchorElement>());
  const pathsRef = useRef<string[]>([]);
  const [pressingPath, setPressingPath] = useState<string | null>(null);
  const [drag, setDrag] = useState<AuroraDragState | null>(null);
  const dragRef = useRef<AuroraDragState | null>(null);
  const dragMetaRef = useRef<AuroraDragMeta | null>(null);
  const pressRef = useRef<{
    path: string;
    pointerId: number;
    startX: number;
    startY: number;
    timer: number;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const lastDropRef = useRef(0);

  pathsRef.current = items.map((item) => item.path);

  const clearPress = useCallback(() => {
    const press = pressRef.current;
    if (!press) return;
    window.clearTimeout(press.timer);
    pressRef.current = null;
    setPressingPath(null);
  }, []);

  const beginDrag = useCallback((source: string, startY: number, pointerId: number) => {
    const rail = railRef.current;
    if (!rail || pathsRef.current.length < 2) return;
    const railRect = rail.getBoundingClientRect();
    const slots: AuroraDragSlot[] = [];
    for (const path of pathsRef.current) {
      const element = itemElsRef.current.get(path);
      if (!element) continue;
      const rect = element.getBoundingClientRect();
      const top = rect.top - railRect.top;
      slots.push({ path, top, height: rect.height, center: top + rect.height / 2 });
    }
    const target = nearestDragSlot(slots, startY - railRect.top);
    if (!target) return;
    dragMetaRef.current = { slots, railRight: railRect.right, railTop: railRect.top };
    const next: AuroraDragState = {
      source,
      target: target.path,
      pointerY: startY,
      pointerId,
    };
    suppressClickRef.current = true;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "grabbing";
    dragRef.current = next;
    setDrag(next);
  }, []);

  const beginDragRef = useRef(beginDrag);
  beginDragRef.current = beginDrag;

  const finishDragRef = useRef<() => void>(() => {});
  finishDragRef.current = () => {
    const activeDrag = dragRef.current;
    dragRef.current = null;
    dragMetaRef.current = null;
    setDrag(null);
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    lastDropRef.current = performance.now();
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 180);
    if (activeDrag && activeDrag.target !== location.pathname) {
      navigate(activeDrag.target);
    }
  };

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const press = pressRef.current;
      if (press && press.pointerId === event.pointerId) {
        const moved = Math.hypot(event.clientX - press.startX, event.clientY - press.startY);
        if (moved > AURORA_DRAG.moveCancelPx) {
          // 用户按住后直接拖动时，不要求先静止等满 280ms；移动阈值一到就接管为拖动。
          clearPress();
          beginDragRef.current(press.path, event.clientY, press.pointerId);
        }
      }
      const activeDrag = dragRef.current;
      const meta = dragMetaRef.current;
      if (!activeDrag || !meta || activeDrag.pointerId !== event.pointerId) return;
      const target = nearestDragSlot(meta.slots, event.clientY - meta.railTop);
      if (!target) return;
      if (
        target.path !== activeDrag.target ||
        Math.abs(event.clientY - activeDrag.pointerY) > 0.25
      ) {
        const next: AuroraDragState = {
          ...activeDrag,
          target: target.path,
          pointerY: event.clientY,
        };
        dragRef.current = next;
        setDrag(next);
      }
    };
    const onUp = (event: PointerEvent) => {
      const press = pressRef.current;
      if (press && press.pointerId === event.pointerId) clearPress();
      const activeDrag = dragRef.current;
      if (activeDrag && activeDrag.pointerId === event.pointerId) finishDragRef.current();
    };
    const onCancel = (event: PointerEvent) => {
      const press = pressRef.current;
      if (press && press.pointerId !== event.pointerId) return;
      clearPress();
      if (!dragRef.current || dragRef.current.pointerId === event.pointerId) finishDragRef.current();
    };
    const onBlur = () => {
      clearPress();
      if (dragRef.current) finishDragRef.current();
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onBlur);
    return () => {
      clearPress();
      dragRef.current = null;
      dragMetaRef.current = null;
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onBlur);
    };
  }, [clearPress]);

  const handlePointerDown = (path: string, event: React.PointerEvent) => {
    if (event.button !== 0 || event.isPrimary === false || dragRef.current || pressRef.current) return;
    const pointerId = event.pointerId;
    const startY = event.clientY;
    const startX = event.clientX;
    const timer = window.setTimeout(() => {
      const currentPress = pressRef.current;
      if (!currentPress || currentPress.pointerId !== pointerId) return;
      pressRef.current = null;
      setPressingPath(null);
      beginDragRef.current(path, currentPress.startY, pointerId);
    }, AURORA_DRAG.longPressMs);
    pressRef.current = { path, pointerId, startX, startY, timer };
    setPressingPath(path);
  };

  const blockDerivedClick = (event: React.MouseEvent) => {
    if (!suppressClickRef.current && performance.now() - lastDropRef.current >= 300) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const meta = drag ? dragMetaRef.current : null;
  const viewportWidth = typeof window === "undefined" ? 1280 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 800 : window.innerHeight;
  const loupePosition = drag && meta
    ? placeAuroraLoupe({
        railRight: meta.railRight,
        pointerY: drag.pointerY,
        viewportWidth,
        viewportHeight,
      })
    : null;
  const stageOffset = drag && meta
    ? loupeStageOffset(meta.slots, drag.target)
    : 0;

  const loupe = drag && meta && loupePosition && typeof document !== "undefined"
    ? createPortal(
        <Box
          aria-hidden="true"
          className="lunath-aurora-loupe"
          data-target={drag.target}
          style={{
            left: `${loupePosition.left}px`,
            top: `${loupePosition.top}px`,
            zIndex: UI_Z.dragPreview,
          }}
        >
          <Box className="lunath-aurora-loupe-viewport">
            <Box
              className="lunath-aurora-loupe-stage"
              style={{
                transform: `translate3d(0, ${stageOffset}px, 0) scale(${AURORA_DRAG.loupeScale})`,
              }}
            >
              {items.map((item) => {
                const slot = meta.slots.find((candidate) => candidate.path === item.path);
                if (!slot) return null;
                const target = item.path === drag.target;
                return (
                  <Flex
                    key={item.path}
                    className="lunath-aurora-loupe-row"
                    data-target={target ? "1" : "0"}
                    position="absolute"
                    top={`${slot.top}px`}
                    left="0"
                    w={`${AURORA_DRAG.loupeRowWidth}px`}
                    h={`${slot.height}px`}
                    align="center"
                    gap="0.625rem"
                    px="0.75rem"
                    style={{
                      "--aurora-active-fg": activeText,
                    } as CSSProperties}
                  >
                    <Box className="lunath-aurora-loupe-glyph">
                      <NavGlyph
                        item={item}
                        size={18}
                        active={target}
                        accent={s.accent}
                        onAccent={activeText}
                      />
                    </Box>
                    <Text as="span" className="lunath-aurora-loupe-label">
                      {item.shortLabel}
                    </Text>
                    {target && <GripVertical className="lunath-aurora-loupe-grip" size={15} aria-hidden="true" />}
                  </Flex>
                );
              })}
            </Box>
            <Box className="lunath-aurora-loupe-specular" />
          </Box>
        </Box>,
        document.body,
      )
    : null;

  return (
    <>
      <StyleWash kind="aurora" />
      <Box
        as="nav"
        ref={railRef as React.Ref<HTMLElement>}
        position="fixed"
        top="3.35rem"
        left="0.75rem"
        bottom="0.875rem"
        w="clamp(8.5rem, 11vw, 10rem)"
        px={2}
        pt={3}
        pb={4}
        display="flex"
        flexDirection="column"
        gap={2}
        overflowY="auto"
        overflowX="hidden"
        zIndex={UI_Z.nav}
        className="lunath-aurora-rail"
        data-liquid-glass="1"
        data-dragging={drag ? "1" : "0"}
        data-pressing={pressingPath ? "1" : "0"}
        aria-label={t("auroraShell.navLabel")}
        sx={{
          scrollbarWidth: "none",
          "&::-webkit-scrollbar": { width: 0, height: 0 },
        }}
      >
        <Flex className="lunath-aurora-brand" align="center" gap={2} px={2} mb={2}>
          <Flex
            w="28px"
            h="28px"
            borderRadius="10px"
            align="center"
            justify="center"
            bg={s.accentFill}
            color={activeText}
            boxShadow={`0 8px 22px ${s.accentFill}42`}
            flexShrink={0}
          >
            <Sparkles size={15} />
          </Flex>
          <Box minW={0} className="lunath-aurora-brand-copy">
            <Text fontSize="0.68rem" fontWeight="800" color={s.text} lineHeight="1">
              AURORA
            </Text>
            <Text fontSize="0.55rem" fontWeight="650" color={s.muted} lineHeight="1.2" mt={1}>
              14 · {APP_VERSION_TAG}
            </Text>
          </Box>
        </Flex>

        <Box h="1px" mx={2} mb={1} bg={s.border} className="lunath-aurora-rail-divider" />

        {items.map((item, index) => {
          const isActive = item.path === current?.path;
          const isDropTarget = drag?.target === item.path;
          return (
            <Link
              key={item.path}
              ref={(element) => {
                if (element) itemElsRef.current.set(item.path, element);
                else itemElsRef.current.delete(item.path);
              }}
              to={item.path}
              aria-label={item.ariaLabel}
              aria-current={isActive ? "page" : undefined}
              className="lunath-aurora-navitem"
              data-active={isActive ? "1" : "0"}
              data-drop={isDropTarget ? "1" : "0"}
              data-drag-source={drag?.source === item.path ? "1" : "0"}
              data-dragging={drag ? "1" : "0"}
              data-pressing={pressingPath === item.path ? "1" : "0"}
              draggable={false}
              onPointerDown={(event) => handlePointerDown(item.path, event)}
              onClick={blockDerivedClick}
              onDragStart={(event) => event.preventDefault()}
              style={{
                "--aurora-nav-index": index,
                "--aurora-active-fg": activeText,
              } as CSSProperties}
            >
              <Box className="lunath-aurora-nav-glyph">
                <NavGlyph
                  item={item}
                  size={18}
                  active={isActive || isDropTarget}
                  accent={s.accent}
                  onAccent={activeText}
                />
              </Box>
              <Text as="span" className="lunath-aurora-nav-label">
                {item.shortLabel}
              </Text>
              <Box className="lunath-aurora-nav-beacon" />
            </Link>
          );
        })}

        <Box flex={1} minH="0.75rem" />
        <Flex align="center" gap={1.5} px={2} className="lunath-aurora-rail-foot">
          <Box w="6px" h="6px" borderRadius="full" bg="#18c98f" boxShadow="0 0 0 4px rgba(24,201,143,0.12)" />
          <Text fontSize="0.55rem" fontWeight="700" color={s.muted} letterSpacing="0.08em">
            SYSTEM LIVE
          </Text>
        </Flex>
      </Box>

      {loupe}

      <ContentFrame
        paddingTop="4.4rem"
        paddingBottom="2.5rem"
        paddingLeft="calc(clamp(8.5rem, 11vw, 10rem) + 1.75rem)"
        paddingRight="2rem"
        maxWidth="min(100rem, 100%)"
      >
        <Box className="lunath-aurora-crumb" mb={4}>
          <Text as="span" className="lunath-aurora-crumb-brand">
            AURORA
          </Text>
          <Text as="span" className="lunath-aurora-crumb-sep">/</Text>
          <Text as="span">{current?.ariaLabel || t("auroraShell.home")}</Text>
        </Box>
        {children}
      </ContentFrame>
    </>
  );
}
