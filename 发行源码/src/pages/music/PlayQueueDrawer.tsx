// 自 MusicPage.tsx 拆出：播放队列右侧抽屉组件
import { memo, useCallback, useMemo, useState } from "react";
import { Box, Drawer, DrawerBody, DrawerContent, DrawerOverlay, HStack, IconButton, Switch, Text, Tooltip, VStack } from "@chakra-ui/react";
import { Disc3, GripVertical, ListMusic, LocateFixed, Trash2, X } from "lucide-react";
import { useMusicStore } from "@/stores/music-store";
import type { Song } from "@/types/music";
import { VirtualList } from "@/components/VirtualList";
import { DndContext, PointerSensor, closestCenter, type DragEndEvent, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { scrollbarSx } from "./shared";
import { PlayBtn } from "./PlayerIcons";
import { formatTime } from "./PlayerBar";
import { useTranslation } from "react-i18next";
import { resolveQueueLocateProps } from "@/lib/music-queue";

// ═══════════════════════════════════════════════
// PlayQueueDrawer — 播放队列右侧抽屉
// 拖拽排序（@dnd-kit）/ 单首删除 / 清空；全屏播放器与底部播放条共用
// ═══════════════════════════════════════════════
export const QUEUE_ROW_H = 56;

// memo 化：滚动/重渲染时 props 不变的行直接跳过，是滚动流畅的关键
export const SortableQueueRow = memo(function SortableQueueRow({
  song,
  index,
  isCurrent,
  isPlaying,
  activeColor,
  hoverBg,
  itemActiveBg,
  textColor,
  subTextColor,
  onPlay,
  onRemove,
}: {
  song: Song;
  index: number;
  isCurrent: boolean;
  isPlaying: boolean;
  activeColor: string;
  hoverBg: string;
  itemActiveBg: string;
  textColor: string;
  subTextColor: string;
  onPlay: (song: Song, index: number) => void;
  onRemove: (index: number) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useSortable({ id: `q-${index}` });
  // 不使用 transition：拖拽经过时其他行直接吸附到新位置，松手立即归位
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    zIndex: isDragging ? 10 : 1,
    opacity: isDragging ? 0.9 : 1,
  };
  return (
    <Box ref={setNodeRef} style={style} h="100%" px={2} display="flex" alignItems="center">
      <HStack
        spacing={2}
        w="100%"
        h="2.75rem"
        px={2}
        borderRadius="md"
        cursor="pointer"
        bg={isCurrent ? itemActiveBg : "transparent"}
        _hover={{ bg: hoverBg }}
        transition="background 0.15s"
        onClick={() => onPlay(song, index)}
      >
        {/* 拖拽把手：仅在把手上按下才触发拖拽，点击行为不受影响 */}
        <Box
          as="span"
          flexShrink={0}
          display="flex"
          alignItems="center"
          cursor="grab"
          color={subTextColor}
          _hover={{ color: activeColor }}
          _active={{ cursor: "grabbing" }}
          {...attributes}
          {...listeners}
          onClick={(e: React.MouseEvent) => e.stopPropagation()}
        >
          <GripVertical size={14} />
        </Box>
        {/* 序号固定宽度足够容纳四位数（队列上限 2000），nowrap 防止折行 */}
        <Text
          fontSize="0.625rem"
          color={isCurrent ? activeColor : subTextColor}
          w="1.75rem"
          flexShrink={0}
          textAlign="center"
          whiteSpace="nowrap"
        >
          {isCurrent ? (isPlaying ? <Disc3 size={12} /> : <PlayBtn size={12} />) : index + 1}
        </Text>
        <VStack spacing={0} flex={1} minW={0} align="start">
          <Text
            fontSize="sm"
            fontWeight={isCurrent ? "bold" : "normal"}
            color={isCurrent ? activeColor : textColor}
            w="100%"
            overflow="hidden"
            textOverflow="ellipsis"
            whiteSpace="nowrap"
          >
            {song.name}
          </Text>
          <Text
            fontSize="xs"
            color={subTextColor}
            w="100%"
            overflow="hidden"
            textOverflow="ellipsis"
            whiteSpace="nowrap"
          >
            {song.artist}
          </Text>
        </VStack>
        {song.duration > 0 && (
          <Text fontSize="0.625rem" color={subTextColor} flexShrink={0}>
            {formatTime(song.duration / 1000)}
          </Text>
        )}
        <IconButton
          aria-label="Remove from queue"
          icon={<X size={13} />}
          size="xs"
          variant="ghost"
          flexShrink={0}
          sx={{ color: subTextColor, _hover: { bg: hoverBg, color: "#e53e3e" } }}
          onClick={(e) => {
            e.stopPropagation();
            onRemove(index);
          }}
        />
      </HStack>
    </Box>
  );
});

export const PlayQueueDrawer = memo(function PlayQueueDrawer({
  activeColor,
  hoverBg,
  itemActiveBg,
  textColor,
  subTextColor,
  dropdownBg,
  borderColor,
  scrollbarSx,
}: {
  activeColor: string;
  hoverBg: string;
  itemActiveBg: string;
  textColor: string;
  subTextColor: string;
  dropdownBg: string;
  borderColor: string;
  scrollbarSx?: Record<string, unknown>;
}) {
  const { t } = useTranslation();
  const playQueue = useMusicStore((s) => s.playQueue);
  const currentIndex = useMusicStore((s) => s.currentIndex);
  const isOpen = useMusicStore((s) => s.queuePanelOpen);
  const isPlaying = useMusicStore((s) => s.isPlaying);
  const autoFollow = useMusicStore((s) => s.queueAutoFollow);
  const [locateNonce, setLocateNonce] = useState(0);
  const [manualTarget, setManualTarget] = useState<number | null>(null);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const close = useCallback(() => useMusicStore.getState().setQueuePanelOpen(false), []);
  const handlePlay = useCallback((song: Song) => {
    // 在当前队列中切换播放（不重建队列）
    const st = useMusicStore.getState();
    void st.playSong(song, st.playQueue);
  }, []);
  const handleRemove = useCallback((index: number) => {
    useMusicStore.getState().removeFromQueue(index);
  }, []);
  const handleClear = useCallback(() => {
    useMusicStore.getState().clearQueue();
  }, []);
  const handleLocate = useCallback(() => {
    if (currentIndex < 0) return;
    setLocateNonce((value) => value + 1);
    if (!autoFollow) setManualTarget(currentIndex);
  }, [autoFollow, currentIndex]);
  const handleAutoFollowChange = useCallback((enabled: boolean) => {
    setManualTarget(null);
    useMusicStore.getState().setQueueAutoFollow(enabled);
  }, []);
  const onDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const from = parseInt(String(active.id).slice(2), 10);
    const to = parseInt(String(over.id).slice(2), 10);
    if (Number.isNaN(from) || Number.isNaN(to)) return;
    useMusicStore.getState().reorderQueue(from, to);
  }, []);

  // 稳定引用：滚动时 VirtualList 内部重渲染不传染到 DndContext / SortableContext / 行组件
  const sortableIds = useMemo(() => playQueue.map((_, i) => `q-${i}`), [playQueue]);
  const locateProps = resolveQueueLocateProps({
    autoFollow,
    currentIndex,
    locateNonce,
    manualTarget,
  });
  const renderQueueRow = useCallback((song: Song, i: number) => (
    <SortableQueueRow
      key={`q-${i}`}
      song={song}
      index={i}
      isCurrent={i === currentIndex}
      isPlaying={isPlaying}
      activeColor={activeColor}
      hoverBg={hoverBg}
      itemActiveBg={itemActiveBg}
      textColor={textColor}
      subTextColor={subTextColor}
      onPlay={handlePlay}
      onRemove={handleRemove}
    />
  ), [currentIndex, isPlaying, activeColor, hoverBg, itemActiveBg, textColor, subTextColor, handlePlay, handleRemove]);

  return (
    <Drawer isOpen={isOpen} placement="right" onClose={close}>
      <DrawerOverlay />
      <DrawerContent
        bg={dropdownBg}
        borderLeft="1px solid"
        borderColor={borderColor}
        maxW="min(22.5rem, 100%)"
        w="min(22.5rem, 100%)"
        display="flex"
        flexDirection="column"
      >
        {/* 头部：标题 + 数量 + 清空 + 关闭 */}
        <HStack spacing={2} px={4} py={3} borderBottom="1px solid" borderColor={borderColor} flexShrink={0}>
          <ListMusic size={16} color={activeColor} />
          <Text fontSize="sm" fontWeight="bold" color={textColor}>{t("music.queue.title")}</Text>
          <Text fontSize="xs" color={subTextColor}>{t("music.count.tracksParenCompact", { n: playQueue.length })}</Text>
          <Box flex={1} />
          <Tooltip label={t("music.locateCurrent")}>
            <IconButton
              aria-label={t("music.locateCurrent")}
              icon={<LocateFixed size={14} />}
              size="xs"
              variant="ghost"
              isDisabled={currentIndex < 0}
              sx={{ color: activeColor, _hover: { bg: hoverBg } }}
              onClick={handleLocate}
            />
          </Tooltip>
          <Tooltip label={t("music.queue.clear")}>
            <IconButton
              aria-label="Clear queue"
              icon={<Trash2 size={14} />}
              size="xs"
              variant="ghost"
              isDisabled={playQueue.length === 0}
              sx={{ color: subTextColor, _hover: { bg: hoverBg, color: "#e53e3e" } }}
              onClick={handleClear}
            />
          </Tooltip>
          <Tooltip label={t("common.close")}>
            <IconButton
              aria-label="Close queue"
              icon={<X size={14} />}
              size="xs"
              variant="ghost"
              sx={{ color: subTextColor, _hover: { bg: hoverBg, color: textColor } }}
              onClick={close}
            />
          </Tooltip>
        </HStack>
        <HStack
          px={4}
          py={2}
          spacing={2}
          borderBottom="1px solid"
          borderColor={borderColor}
          justify="space-between"
          flexShrink={0}
        >
          <HStack spacing={2} minW={0}>
            <LocateFixed size={13} color={activeColor} />
            <Text fontSize="xs" color={subTextColor} noOfLines={1}>
              {t("music.queue.autoFollow")}
            </Text>
          </HStack>
          <Switch
            size="sm"
            isChecked={autoFollow}
            onChange={(event) => handleAutoFollowChange(event.target.checked)}
            aria-label={t("music.queue.autoFollow")}
            sx={{
              "& .chakra-switch__track[data-checked]": {
                bg: activeColor,
              },
            }}
          />
        </HStack>
        {/* 队列列表：拖拽排序 + 删除 */}
        <DrawerBody p={0} display="flex" flexDirection="column" minH={0}>
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={sortableIds} strategy={verticalListSortingStrategy}>
              <VirtualList
                items={playQueue}
                itemHeight={QUEUE_ROW_H}
                scrollToIndex={locateProps.scrollToIndex}
                locateRequest={locateProps.locateRequest}
                getKey={(_, i) => `q-${i}`}
                scrollbarSx={scrollbarSx}
                emptyText={t("music.queue.empty")}
                renderItem={renderQueueRow}
              />
            </SortableContext>
          </DndContext>
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
});
