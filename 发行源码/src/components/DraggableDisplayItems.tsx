import { Box, HStack, Text, Switch, useColorModeValue, Icon, Button, IconButton, useDisclosure } from "@chakra-ui/react";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useTranslation } from "react-i18next";
import { hexToRgba } from "@/lib/color-utils";
import { GripVertical, Cpu, Thermometer, Activity, HardDrive, Key, Gauge, Fan, Zap, Clock, Download, Settings, CircuitBoard } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { PawnioInstallModal } from "./PawnioInstallModal";
import {
  OVERLAY_ITEM_CATEGORIES,
  type OverlayDisplayItem,
  type OverlayItemCategory,
} from "@/lib/overlay-items";

export type DisplayItem = OverlayDisplayItem;

interface DraggableDisplayItemsProps {
  items: DisplayItem[];
  onReorder: (items: DisplayItem[]) => void;
  onToggle: (id: string, enabled: boolean) => void;
  disabledItems?: string[];
  onDeltaPasswordSettings?: () => void;
}

const ITEM_ICONS: Record<string, React.FC<{ size?: number }>> = {
  time: Clock,
  cpu_usage: Cpu,
  cpu_temp: Thermometer,
  cpu_clock: Clock,
  cpu_voltage: Zap,
  cpu_power: Zap,
  cpu_fan_speed: Fan,
  motherboard_temp: CircuitBoard,
  gpu_temp: Thermometer,
  gpu_usage: Activity,
  gpu_fan_speed: Fan,
  gpu_power: Zap,
  gpu_clock: Clock,
  gpu_memory_clock: Clock,
  gpu_voltage: Zap,
  gpu_vram: HardDrive,
  gpu_vram_used: HardDrive,
  gpu_vram_total: HardDrive,
  memory_usage: HardDrive,
  ssd_temp: HardDrive,
  delta_password: Key,
  game_ping: Gauge,
  fps: Activity,
  fps_1low: Activity,
  fps_01low: Activity,
  net_time: Clock,
};

function SortableItem({
  item,
  onToggle,
  enabledCount,
  disabled,
  onSettingsClick,
  onInstallClick,
}: {
  item: DisplayItem;
  onToggle: (id: string, enabled: boolean) => void;
  enabledCount: number;
  disabled?: boolean;
  onSettingsClick?: () => void;
  onInstallClick?: () => void;
}) {
  const { t } = useTranslation();
  const textColor = useColorModeValue("gray.800", "#ffffff");
  const iconColor = useColorModeValue("gray.500", "#999999");
  const hoverBg = useColorModeValue("gray.50", "#1a1a1a");
  const dragBg = useColorModeValue("gray.100", "#222222");
  const toast = useDynamicIsland("layout");
  const { getActiveColor } = useThemeColor();

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.8 : 1,
    zIndex: isDragging ? 10 : 1,
  };

  const IconComponent = ITEM_ICONS[item.id] || Activity;

  const handleToggle = (checked: boolean) => {
    if (!checked && enabledCount <= 1) {
      toast({
        title: t("overlayPanel.minOneItem"),
        status: "warning",
        duration: 2000,
        isClosable: true,
      });
      return;
    }
    onToggle(item.id, checked);
  };

  return (
    <HStack
      ref={setNodeRef}
      style={style}
      py={2}
      px={3}
      borderRadius="lg"
      bg={isDragging ? dragBg : "transparent"}
      _hover={{ bg: hoverBg }}
      transition="background 0.15s"
      spacing={3}
    >
      <Box
        cursor="grab"
        color={iconColor}
        display="flex"
        alignItems="center"
        {...attributes}
        {...listeners}
      >
        <GripVertical size={16} />
      </Box>
      <Icon as={() => <IconComponent size={18} />} color={item.enabled ? getActiveColor() : "gray.400"} />
      <Text color={textColor} fontSize="sm" flex={1}>
        {t("overlay.sensor." + item.id, item.label)}
      </Text>
      {item.id === "delta_password" && onSettingsClick && (
        <IconButton
          aria-label={t("deltaForce.mapSettings")}
          icon={<Settings size={15} />}
          size="xs"
          variant="ghost"
          color={getActiveColor()}
          _hover={{ bg: hexToRgba(getActiveColor(), 0.1) }}
          onClick={(e) => {
            e.stopPropagation();
            onSettingsClick();
          }}
          mr={1}
        />
      )}
      {item.id === "cpu_temp" && (
        <Button
          size="xs"
          variant="outline"
          color={getActiveColor()}
          borderColor={getActiveColor()}
          _hover={{ bg: hexToRgba(getActiveColor(), 0.1) }}
          leftIcon={<Download size={12} />}
          onClick={onInstallClick}
          mr={1}
        >
          {t("pawnio.installDriver")}</Button>
      )}
      <Switch
        isChecked={item.enabled}
        onChange={(e) => handleToggle(e.target.checked)}
        size="sm"
        isDisabled={disabled}
        sx={{
          '& .chakra-switch__track[data-checked]': {
            bg: getActiveColor(),
          },
        }}
      />
    </HStack>
  );
}

export function DraggableDisplayItems({
  items,
  onReorder,
  onToggle,
  disabledItems = [],
  onDeltaPasswordSettings,
}: DraggableDisplayItemsProps) {
  const { t } = useTranslation();
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const { isOpen: isPawnioModalOpen, onOpen: onPawnioModalOpen, onClose: onPawnioModalClose } = useDisclosure();
  const { getActiveColor } = useThemeColor();
  const [activeCategory, setActiveCategory] = useState<"all" | OverlayItemCategory>("all");
  const enabledCount = items.filter((item) => item.enabled).length;
  const visibleItems =
    activeCategory === "all"
      ? items
      : items.filter((item) => item.category === activeCategory);

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;

    if (over && active.id !== over.id) {
      const oldVisibleIndex = visibleItems.findIndex((item) => item.id === active.id);
      const newVisibleIndex = visibleItems.findIndex((item) => item.id === over.id);
      if (oldVisibleIndex < 0 || newVisibleIndex < 0) return;

      if (activeCategory === "all") {
        onReorder(arrayMove(items, oldVisibleIndex, newVisibleIndex));
        return;
      }

      const reorderedVisible = arrayMove(visibleItems, oldVisibleIndex, newVisibleIndex);
      let cursor = 0;
      onReorder(
        items.map((item) =>
          item.category === activeCategory ? reorderedVisible[cursor++] : item,
        ),
      );
    }
  };

  return (
    <>
      <HStack spacing={1.5} wrap="wrap" mb={2}>
        <Button
          size="xs"
          variant="ghost"
          bg={activeCategory === "all" ? hexToRgba(getActiveColor(), 0.16) : "transparent"}
          color={activeCategory === "all" ? getActiveColor() : undefined}
          onClick={() => setActiveCategory("all")}
        >
          {t("overlayPanel.allDisplayItems")}
        </Button>
        {OVERLAY_ITEM_CATEGORIES.map((category) => (
          <Button
            key={category}
            size="xs"
            variant="ghost"
            bg={activeCategory === category ? hexToRgba(getActiveColor(), 0.16) : "transparent"}
            color={activeCategory === category ? getActiveColor() : undefined}
            onClick={() => setActiveCategory(category)}
          >
            {t(`overlayPanel.categories.${category}`)}
          </Button>
        ))}
      </HStack>

      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={handleDragEnd}
      >
        <SortableContext
          items={visibleItems.map((item) => item.id)}
          strategy={verticalListSortingStrategy}
        >
          <Box>
            {visibleItems.map((item) => (
              <SortableItem
                key={item.id}
                item={item}
                onToggle={onToggle}
                enabledCount={enabledCount}
                disabled={disabledItems.includes(item.id)}
                onSettingsClick={item.id === "delta_password" ? onDeltaPasswordSettings : undefined}
                onInstallClick={item.id === "cpu_temp" ? onPawnioModalOpen : undefined}
              />
            ))}
          </Box>
        </SortableContext>

        {/* PawnIO 安装对话框 */}
        <PawnioInstallModal
          isOpen={isPawnioModalOpen}
          onClose={onPawnioModalClose}
        />
      </DndContext>
    </>
  );
}
