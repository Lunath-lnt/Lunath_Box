import { useCallback, useEffect, useRef, useState } from "react";
import {
  Box,
  SimpleGrid,
  HStack,
  VStack,
  Text,
  Icon,
  useColorModeValue,
} from "@chakra-ui/react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Grip } from "lucide-react";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
  type Modifier,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  useSortable,
  rectSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useCardFrost } from "@/components/ui/shells/shared";
import { LiquidGlassCard } from "./liquid-glass-card";
import { PressTilt } from "./press-tilt";
import { useBackground } from "@/contexts/background-context";
import { useThemeColor } from "@/contexts/theme-color-context";
import { hexToRgba } from "@/lib/color-utils";
import { readGridColumns, useRootFontSizePx } from "@/lib/appearance-quality";
import type { ViewItem } from "./view-types";

interface ViewGridProps {
  tools: ViewItem[];
  onReorder?: (tools: ViewItem[]) => void;
}

// #37 卡片密度（用户反馈"整个 UI 板块过大，不协调"）：
// 以前是"竖排：48px 图标底板 + lg 标题 + 说明"，卡片还强制 minH 200 + p 6，
// 结果优化页九张只有一行说明的卡各占 350×200，近一半是空白，三屏才刷得完。
// 现在横排（图标在左）+ 高度收到 104 + p 4，同一屏能看全九张；六种风格共用这一份常量，避免各页又长歪。
//
// v13.0.0：尺寸改为按列数取值。3 列时卡片宽了近一倍，再套 104 的高度就又扁又空，
// 所以 3 列整体放大一档（更高 / 内间距更大 / 图标与标题各升一级），4 列原样不动。
const CARD_MIN_H = { 3: "132px", 4: "104px" } as const;
const CARD_PAD = { 3: 5, 4: 4 } as const;
const CARD_ICON_BOX = { 3: 12, 4: 10 } as const; // 图标底板 +2
// v13.2.0：图标尺寸按根字号比例换算，跟随「外观-字号」设置一起缩放，
// 不再在放大字号后出现"图标不变、底板变大"的错位。
const CARD_ICON_RATIO = { 3: 1.375, 4: 1.25 } as const; // 相对根字号的倍数（标准 16px 下即 22 / 20）
const CARD_TITLE_FONT = { 3: "md", 4: "sm" } as const; // 标题升一级

/**
 * BETA 徽标（§3.10）：原来绝对定位在卡片右上角，窄卡片 + 长标题
 * （「Windows 隐藏功能」）会直接压在标题上。现在内联进标题行尾部：
 * 标题先按可用宽度省略，徽标 flexShrink=0 不参与压缩、也不换行，
 * 卡片高度与网格节奏都不变。10px 加粗 + 12%/22% 主题色底保证可读但不抢标题。
 */
function BetaTag({ color, isDark }: { color: string; isDark: boolean }) {
  return (
    <Box
      as="span"
      flexShrink={0}
      fontSize="0.625rem"
      fontWeight="700"
      lineHeight="1"
      letterSpacing="0.04em"
      color={color}
      bg={hexToRgba(color, isDark ? 0.22 : 0.12)}
      border="1px solid"
      borderColor={hexToRgba(color, isDark ? 0.34 : 0.2)}
      px="6px"
      py="2px"
      borderRadius="full"
      whiteSpace="nowrap"
      aria-label="BETA"
    >
      BETA
    </Box>
  );
}

function SortableGridCard({ tool, columns }: { tool: ViewItem; columns: 3 | 4 }) {
  const { t } = useTranslation();
  const { liquidGlassEnabled } = useBackground();
  const { config } = useThemeColor();
  const headingColor = useColorModeValue("gray.900", "#ffffff");
  const cardBg = useColorModeValue("white", "#111111");
  const cardBorder = useColorModeValue("gray.200", "#333333");
  const subTextColor = useColorModeValue("gray.500", "#ffffff");
  const IconComponent = tool.icon;
  const isDark = useColorModeValue(false, true);
  const hoverBg = useColorModeValue("gray.50", "#1a1a1a");
  // 次元玻璃壳下"液态玻璃"开关关掉时，LiquidGlassCard 会退回不透明白卡，而硬件页的卡走
  // useCardFrost 的半透明毛玻璃 —— 同一个壳下两种质感就是用户说的"不协调"。这里跟硬件页共用一个 hook。
  const frost = useCardFrost(cardBg);
  // 玻璃下悬停不能退回不透明灰，否则一悬停就把毛玻璃盖死
  const frostHoverBg = isDark ? "rgba(28,28,32,0.62)" : "rgba(255,255,255,0.78)";
  const dragHandleColor = useColorModeValue("gray.400", "#666666");
  const dragHandleBg = useColorModeValue("rgba(0,0,0,0.06)", "rgba(255,255,255,0.06)");
  const dragHandleHoverBg = useColorModeValue("rgba(0,0,0,0.12)", "rgba(255,255,255,0.12)");

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    isDragging,
  } = useSortable({ id: tool.id });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    // 拖动中的卡片快速跟随指针；其它卡片用弹性过冲曲线产生"被挤"果冻 + 回弹
    transition: isDragging
      ? "transform 0ms"
      : "transform 380ms cubic-bezier(0.34, 1.56, 0.64, 1)",
    opacity: 1,
    zIndex: isDragging ? 100 : 1,
    position: "relative",
  };

  // v13.2.0：图标底板从单色 12% 改为同色渐变 + 内高光，卡片更精致
  const rootFontPx = useRootFontSizePx();
  const iconPx = Math.round(rootFontPx * CARD_ICON_RATIO[columns]);
  const iconGradient = `linear-gradient(135deg, ${tool.color}33 0%, ${tool.color}0d 100%)`;
  const iconRing = `inset 0 0 0 1px ${tool.color}33`;

  const cardContent = (
    <>
      <HStack spacing={3} align="center" h="full">
        <Box
          w={CARD_ICON_BOX[columns]}
          h={CARD_ICON_BOX[columns]}
          flexShrink={0}
          borderRadius="lg"
          backgroundImage={iconGradient}
          boxShadow={iconRing}
          display="flex"
          alignItems="center"
          justifyContent="center"
          color={tool.color}
        >
          <IconComponent size={iconPx} />
        </Box>
        <VStack align="start" spacing={0.5} flex={1} minW={0}>
          <HStack spacing={1.5} align="center" w="full" minW={0}>
            <Text className="lunath-grid-card-title" color={headingColor} fontSize={CARD_TITLE_FONT[columns]} fontWeight="bold" noOfLines={1} flex={1} minW={0}>
              {t(tool.titleKey)}
            </Text>
            {tool.beta && <BetaTag color={config.primaryColor} isDark={isDark} />}
          </HStack>
          <Text color={subTextColor} fontSize="xs" noOfLines={2} lineHeight="1.35" w="full">
            {t(tool.descriptionKey)}
          </Text>
        </VStack>
      </HStack>
    </>
  );

  const innerCard = liquidGlassEnabled ? (
    <LiquidGlassCard
      className="lunath-grid-card"
      w="full"
      h="full"
      minH={CARD_MIN_H[columns]}
      p={CARD_PAD[columns]}
      pl={CARD_PAD[columns] + 3}
      position="relative"
      // v13.2.0：悬停加一抹主题色柔光，提升可点感（不动 transform，避免与拖拽冲突）
      _hover={{ borderColor: tool.color, boxShadow: `0 10px 24px -${tool.color}40` }}
      transition="border-color 0.2s ease-out, box-shadow 0.2s ease-out"
    >
      {cardContent}
    </LiquidGlassCard>
  ) : (
    <Box
      bg={frost.bg}
      className={`lunath-grid-card${frost.className ? ` ${frost.className}` : ""}`}
      borderRadius="xl"
      p={CARD_PAD[columns]}
      pl={CARD_PAD[columns] + 3}
      minH={CARD_MIN_H[columns]}
      border="1px solid"
      borderColor={cardBorder}
      transition="border-color 0.2s ease-out, background-color 0.2s ease-out"
      _hover={{
        borderColor: isDragging ? cardBorder : tool.color,
        bg: frost.className ? frostHoverBg : hoverBg,
      }}
      position="relative"
      overflow="hidden"
    >
      {cardContent}
    </Box>
  );

  return (
    <Box ref={setNodeRef} style={style} role="group">
      {/* Drag handle — square, top-left corner, visible on hover */}
      <Box
        position="absolute"
        top="6px"
        left="6px"
        zIndex={20}
        cursor={isDragging ? "grabbing" : "grab"}
        opacity={0}
        _groupHover={{ opacity: 1 }}
        transition="opacity 0.2s"
        display="flex"
        alignItems="center"
        justifyContent="center"
        w="1.375rem"
        h="1.375rem"
        bg={dragHandleBg}
        _hover={{ bg: dragHandleHoverBg }}
        borderRadius="5px"
        {...attributes}
        {...listeners}
      >
        <Icon as={Grip} boxSize="14px" color={dragHandleColor} />
      </Box>

      {/* Card: disable pointer events while dragging to prevent accidental navigation */}
      <Box
        as={Link}
        to={tool.path}
        display="block"
        style={{ pointerEvents: isDragging ? "none" : "auto" }}
        cursor={isDragging ? "grabbing" : "pointer"}
      >
        <PressTilt color={tool.color}>{innerCard}</PressTilt>
      </Box>
    </Box>
  );
}

function StaticGridCard({ tool, columns }: { tool: ViewItem; columns: 3 | 4 }) {
  const { t } = useTranslation();
  const { liquidGlassEnabled } = useBackground();
  const { config } = useThemeColor();
  const headingColor = useColorModeValue("gray.900", "#ffffff");
  const cardBg = useColorModeValue("white", "#111111");
  const cardBorder = useColorModeValue("gray.200", "#333333");
  const subTextColor = useColorModeValue("gray.500", "#ffffff");
  const IconComponent = tool.icon;
  const isDark = useColorModeValue(false, true);
  const hoverBg = useColorModeValue("gray.50", "#1a1a1a");
  // 次元玻璃壳下"液态玻璃"开关关掉时，LiquidGlassCard 会退回不透明白卡，而硬件页的卡走
  // useCardFrost 的半透明毛玻璃 —— 同一个壳下两种质感就是用户说的"不协调"。这里跟硬件页共用一个 hook。
  const frost = useCardFrost(cardBg);
  // 玻璃下悬停不能退回不透明灰，否则一悬停就把毛玻璃盖死
  const frostHoverBg = isDark ? "rgba(28,28,32,0.62)" : "rgba(255,255,255,0.78)";

  // v13.2.0：图标底板从单色 12% 改为同色渐变 + 内高光，卡片更精致
  const rootFontPx = useRootFontSizePx();
  const iconPx = Math.round(rootFontPx * CARD_ICON_RATIO[columns]);
  const iconGradient = `linear-gradient(135deg, ${tool.color}33 0%, ${tool.color}0d 100%)`;
  const iconRing = `inset 0 0 0 1px ${tool.color}33`;

  const cardContent = (
    <>
      <HStack spacing={3} align="center" h="full">
        <Box
          w={CARD_ICON_BOX[columns]}
          h={CARD_ICON_BOX[columns]}
          flexShrink={0}
          borderRadius="lg"
          backgroundImage={iconGradient}
          boxShadow={iconRing}
          display="flex"
          alignItems="center"
          justifyContent="center"
          color={tool.color}
        >
          <IconComponent size={iconPx} />
        </Box>
        <VStack align="start" spacing={0.5} flex={1} minW={0}>
          <HStack spacing={1.5} align="center" w="full" minW={0}>
            <Text className="lunath-grid-card-title" color={headingColor} fontSize={CARD_TITLE_FONT[columns]} fontWeight="bold" noOfLines={1} flex={1} minW={0}>
              {t(tool.titleKey)}
            </Text>
            {tool.beta && <BetaTag color={config.primaryColor} isDark={isDark} />}
          </HStack>
          <Text color={subTextColor} fontSize="xs" noOfLines={2} lineHeight="1.35" w="full">
            {t(tool.descriptionKey)}
          </Text>
        </VStack>
      </HStack>
    </>
  );

  if (liquidGlassEnabled) {
    return (
      <Link to={tool.path}>
        <PressTilt color={tool.color}>
          <LiquidGlassCard
            className="lunath-grid-card"
            w="full"
            h="full"
            minH={CARD_MIN_H[columns]}
            cursor="pointer"
            p={CARD_PAD[columns]}
            position="relative"
            _hover={{ borderColor: tool.color, boxShadow: `0 10px 24px -${tool.color}40` }}
            transition="border-color 0.2s ease-out, box-shadow 0.2s ease-out"
          >
            {cardContent}
          </LiquidGlassCard>
        </PressTilt>
      </Link>
    );
  }

  return (
    <Link to={tool.path}>
      <PressTilt color={tool.color}>
        <Box
          bg={frost.bg}
          className={`lunath-grid-card${frost.className ? ` ${frost.className}` : ""}`}
          borderRadius="xl"
          p={CARD_PAD[columns]}
          minH={CARD_MIN_H[columns]}
          cursor="pointer"
          border="1px solid"
          borderColor={cardBorder}
          transition="border-color 0.2s ease-out, background-color 0.2s ease-out"
          _hover={{
            borderColor: tool.color,
            bg: frost.className ? frostHoverBg : hoverBg,
          }}
          position="relative"
          overflow="hidden"
        >
          {cardContent}
        </Box>
      </PressTilt>
    </Link>
  );
}

export function ViewGrid({ tools, onReorder }: ViewGridProps) {
  const [columns, setColumns] = useState<3 | 4>(() => (readGridColumns() === "3" ? 3 : 4));
  useEffect(() => {
    const sync = () => setColumns(document.documentElement.dataset.gridColumns === "3" ? 3 : 4);
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-grid-columns"] });
    return () => obs.disconnect();
  }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 8 },
    })
  );

  const [activeId, setActiveId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Custom modifier: keep the dragged card inside the grid container
  const restrictToContainer = useCallback<Modifier>(
    ({ transform, draggingNodeRect }) => {
      if (!draggingNodeRect || !containerRef.current) return transform;
      const container = containerRef.current.getBoundingClientRect();

      return {
        ...transform,
        x: Math.min(
          Math.max(transform.x, container.left - draggingNodeRect.left),
          container.right - draggingNodeRect.right,
        ),
        y: Math.min(
          Math.max(transform.y, container.top - draggingNodeRect.top),
          container.bottom - draggingNodeRect.bottom,
        ),
      };
    },
    [],
  );

  const handleDragStart = useCallback((event: DragStartEvent) => {
    setActiveId(String(event.active.id));
  }, []);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      setActiveId(null);
      const { active, over } = event;
      if (over && active.id !== over.id && onReorder) {
        const oldIndex = tools.findIndex((t) => t.id === active.id);
        const newIndex = tools.findIndex((t) => t.id === over.id);
        if (oldIndex !== -1 && newIndex !== -1) {
          onReorder(arrayMove(tools, oldIndex, newIndex));
        }
      }
    },
    [tools, onReorder],
  );

  const handleDragCancel = useCallback(() => {
    setActiveId(null);
  }, []);

  // Without onReorder, render a simple static grid (no drag-and-drop overhead)
  if (!onReorder) {
    return (
      <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: columns, xl: columns }} spacing={4} w="full">
        {tools.map((tool) => (
          <StaticGridCard key={tool.id} tool={tool} columns={columns} />
        ))}
      </SimpleGrid>
    );
  }

  const toolIds = tools.map((t) => t.id);

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToContainer]}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <SortableContext items={toolIds} strategy={rectSortingStrategy}>
        <Box ref={containerRef} overflow="hidden" w="full">
          <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: columns, xl: columns }} spacing={4} w="full">
            {tools.map((tool) => (
              <SortableGridCard key={tool.id} tool={tool} columns={columns} />
            ))}
          </SimpleGrid>
        </Box>
      </SortableContext>
    </DndContext>
  );
}
