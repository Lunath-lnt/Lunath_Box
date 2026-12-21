/**
 * 虚拟化歌曲列表 — 真·窗口化（windowing）
 *
 * 旧实现只做"渐进式加载"：items.slice(0, visibleCount)，而 visibleCount 只增不减，
 * 滚到底之后 DOM 里就是整份列表，节点数随曲目数线性累积 —— 那不是虚拟滚动。
 * 现在按固定行高把 scrollTop 换算成可视区间，DOM 中始终只保留「可视区 ± overscan」
 * 十几个节点（与同目录 VirtualList.tsx 同一套换算思路，几千首也不掉帧）。
 *
 * 说明：窗口化要求每行等高，行间距已经折进行高常量，故 spacing 不再生效。
 */

import { useEffect, useLayoutEffect, useRef, useState, memo, useCallback, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import i18n from "@/lib/i18n";
import { Box, VStack, Spinner, Text } from "@chakra-ui/react";
import { useDragScroll } from "@/hooks/use-drag-scroll";

interface VirtualizedSongListProps<T> {
  items: T[];
  renderItem: (item: T, index: number) => ReactNode;
  batchSize?: number;
  /** 滚动到距底部多少 px 时触发加载下一批 */
  triggerDistance?: number;
  /** key 前缀，用于切歌时重置 */
  resetKey?: string | number;
  /** 空状态文案 */
  emptyText?: string;
  /** loading 状态（外部加载中） */
  loading?: boolean;
  /** 外部 loading 时的文案 */
  loadingText?: string;
  /** 自定义滚动容器 sx */
  sx?: Record<string, unknown>;
  /** spacing between items */
  spacing?: string | number;
  /** 自定义滚动容器样式 */
  scrollbarSx?: Record<string, unknown>;
  /** 当接近列表末尾时触发的回调（用于从后端加载更多） */
  onLoadMore?: () => void;
  /** 外部判断是否还有更多数据（后端未加载完） */
  hasMoreServer?: boolean;
}

const DEFAULT_BATCH = 50;
const DEFAULT_TRIGGER = 300;

// 统一行高（px）：窗口化必须等高才能用 scrollTop 直接换算区间。
// 64 = 行内容 52 + 行间距 12，覆盖 SongRow 的单行高度，与 VirtualList 的用法一致。
const ROW_HEIGHT = 64;
// 可视区上下各多渲染的项数：缓冲快速滚动时的空白，同时把 setState 抖动吸收掉
const OVERSCAN = 6;

function VirtualizedSongListInner<T>({
  items,
  renderItem,
  batchSize = DEFAULT_BATCH,
  triggerDistance = DEFAULT_TRIGGER,
  resetKey,
  emptyText = i18n.t("music.noTracks"),
  loading = false,
  loadingText = i18n.t("home.loading"),
  sx,
  spacing = 1,
  scrollbarSx,
  onLoadMore,
  hasMoreServer = false,
}: VirtualizedSongListProps<T>) {
  const { t } = useTranslation();
  const scrollRef = useDragScroll<HTMLDivElement>();
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const rafRef = useRef<number | null>(null);
  // 上一次触发 onLoadMore 时的 items 长度：只有 items 真的增长了才允许再触发，
  // 否则滚到底后每一帧都会重复请求同一页
  const lastLoadLenRef = useRef(0);
  const hasList = !loading && items.length > 0;

  // 视口高度：容器高度变化（窗口缩放 / 侧栏折叠）时必须重算，否则可视区间算错
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setViewportHeight(el.clientHeight);
    const ro = new ResizeObserver((entries) => {
      const h = entries[0]?.contentRect.height;
      if (h != null) setViewportHeight(h);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasList]);

  // resetKey 变化（切歌单/切搜索结果）：滚回顶部并复位触底标记
  useEffect(() => {
    lastLoadLenRef.current = 0;
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    setScrollTop(0);
  }, [resetKey]);

  // 滚动：rAF 节流 + 仅在跨越行边界时才 setState（行内滚动由 overscan 吸收）。
  // 播放时主线程本来就忙，少一次无效重渲染就是少一次掉帧。
  const handleScroll = useCallback(() => {
    if (rafRef.current != null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const el = scrollRef.current;
      if (!el) return;
      const st = el.scrollTop;
      setScrollTop((prev) =>
        Math.floor(prev / ROW_HEIGHT) === Math.floor(st / ROW_HEIGHT) ? prev : st
      );
      // 接近底部时向后端再要一页（本地窗口化 + 后端分页两段式）
      if (
        onLoadMore &&
        hasMoreServer &&
        st + el.clientHeight >= el.scrollHeight - triggerDistance &&
        lastLoadLenRef.current !== items.length
      ) {
        lastLoadLenRef.current = items.length;
        onLoadMore();
      }
    });
  }, [onLoadMore, hasMoreServer, triggerDistance, items.length]);

  // 卸载时取消挂起的 rAF：否则回调会打在已经卸载的节点上
  useEffect(() => () => {
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
  }, []);

  const total = items.length;
  const totalHeight = total * ROW_HEIGHT;
  // 可视区上下各留 OVERSCAN 行；viewportHeight 尚未测量到时先渲染一个最小窗口
  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const endIndex = Math.min(total, Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN);
  const visibleItems =
    viewportHeight > 0 ? items.slice(startIndex, endIndex) : items.slice(0, OVERSCAN * 2 + 8);

  return (
    <Box
      ref={scrollRef}
      flex={1}
      minHeight={0}
      overflowY="auto"
      overflowX="hidden"
      position="relative"
      onScroll={handleScroll}
      sx={{
        ...scrollbarSx,
        ...sx,
        // 外层是带 backdrop-filter 的玻璃卡片：contain 把布局/绘制影响限制在容器内，
        // 否则每次滚动重绘都会连带重跑背景模糊，表现为滚动掉帧
        contain: "layout paint",
      }}
    >
      {loading ? (
        <VStack py={6} spacing={2}>
          <Spinner size="sm" />
          <Text fontSize="xs" color="gray.500">{loadingText}</Text>
        </VStack>
      ) : total === 0 ? (
        <Text fontSize="xs" color="gray.500" py={4} textAlign="center">
          {emptyText}
        </Text>
      ) : (
        <>
          {/* 撑高占位盒：滚动条比例与总行数一致，窗口外的行一个节点都不建 */}
          <Box height={`${totalHeight}px`} position="relative">
            {visibleItems.map((item, i) => {
              const index = startIndex + i;
              return (
                <Box
                  key={index}
                  position="absolute"
                  top={`${index * ROW_HEIGHT}px`}
                  left={0}
                  right={0}
                  height={`${ROW_HEIGHT}px`}
                  display="flex"
                  alignItems="center"
                >
                  {renderItem(item, index)}
                </Box>
              );
            })}
          </Box>

          {/* 后端还有更多数据：滚到底时由 handleScroll 触发下一批 */}
          {hasMoreServer && (
            <Box py={3} textAlign="center">
              <Spinner size="xs" />
              <Text fontSize="xs" color="gray.500" mt={1}>{t("common.loadMore")}</Text>
            </Box>
          )}

          {/* 全部加载完成时显示总数 */}
          {!hasMoreServer && total > batchSize && (
            <Text fontSize="xs" color="gray.500" py={2} textAlign="center" opacity={0.6}>
              {t("music.count.total", { n: total })}
            </Text>
          )}
        </>
      )}
    </Box>
  );
}

export const VirtualizedSongList = memo(VirtualizedSongListInner) as <T>(
  props: VirtualizedSongListProps<T>
) => React.JSX.Element;
