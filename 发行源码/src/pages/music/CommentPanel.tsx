// 自 MusicPage.tsx 拆出：评论面板组件（网易云）
import { memo, useEffect, useState } from "react";
import { Box, Button, HStack, Image as ChakraImage, Input, Spinner, Text, VStack } from "@chakra-ui/react";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import { Heart, MessageCircle, Send, User } from "lucide-react";
import { coverProxyUrl, useMusicStore } from "@/stores/music-store";
import i18n from "@/lib/i18n";
import { useTranslation } from "react-i18next";
import type { MusicComment, Song } from "@/types/music";
import { VirtualList } from "@/components/VirtualList";
import { scrollbarSx } from "./shared";

// 评论行固定高度：VirtualList 靠固定行高换算可视区间，无法对每条评论逐行测量。
// 104px ≈ 头像行(28)+间距+3 行正文，足以容纳绝大多数评论；超长评论在行内截断并保留 title 全文。
const COMMENT_ROW_HEIGHT = 104;

// ═══════════════════════════════════════════════
// CommentPanel — 评论面板（网易云）
// ═══════════════════════════════════════════════
export const formatCommentTime = (ts: number): string => {
  if (!ts) return "";
  const d = new Date(ts);
  const now = Date.now();
  const diff = (now - ts) / 1000;
  if (diff < 60) return i18n.t("steam.justNow");
  if (diff < 3600) return i18n.t("common.minutesAgo", { n: Math.floor(diff / 60) });
  if (diff < 86400) return i18n.t("common.hoursAgo", { n: Math.floor(diff / 3600) });
  if (diff < 86400 * 30) return i18n.t("common.daysAgo", { n: Math.floor(diff / 86400) });
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export interface CommentPanelProps {
  song: Song;
  proxyPort: number;
  activeColor: string;
  subTextColor: string;
  textColor: string;
  hoverBg: string;
  loginInfo: { logged_in: boolean; nickname?: string; avatar?: string } | null;
  scrollbarSx: ReturnType<typeof scrollbarSx>;
}

export const CommentPanel = memo(function CommentPanel({
  song,
  proxyPort,
  activeColor,
  subTextColor,
  textColor,
  hoverBg,
  loginInfo,
  scrollbarSx,
}: CommentPanelProps) {
  const { t } = useTranslation();
  const comments = useMusicStore((s) => s.currentComments);
  const loadingComments = useMusicStore((s) => s.loadingComments);
  const sendingComment = useMusicStore((s) => s.sendingComment);
  const commentError = useMusicStore((s) => s.commentError);
  const [commentInput, setCommentInput] = useState("");
  const toast = useDynamicIsland("music");
  const [page, setPage] = useState(1);
  const [lastLoadedSong, setLastLoadedSong] = useState("");

  // 切换歌曲时重置并加载评论
  useEffect(() => {
    if (song.id !== lastLoadedSong) {
      setPage(1);
      setCommentInput("");
      useMusicStore.getState().clearComments();
      useMusicStore.getState().loadComments(song.id, 1);
      setLastLoadedSong(song.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song.id]);

  if (song.provider !== "netease") {
    return (
      <VStack h="100%" align="center" justify="center" spacing={2}>
        <MessageCircle size={32} color={subTextColor} opacity={0.4} />
        <Text color={subTextColor} fontSize="sm">{t("music.comments.unsupported")}</Text>
      </VStack>
    );
  }

  const handleSend = async () => {
    const content = commentInput.trim();
    if (!content || !loginInfo?.logged_in) return;
    const ok = await useMusicStore.getState().sendComment(song.id, content);
    if (ok) {
      setCommentInput("");
      setPage(1);
      toast({ title: t("music.comments.postSuccess"), status: "success", duration: 2000, isClosable: true });
    } else {
      toast({ title: t("music.comments.postFailed"), status: "error", duration: 3000, isClosable: true });
    }
  };

  const renderCommentRow = (c: MusicComment) => (
    // maxH="100%"：在虚拟列表里被固定行高容器约束（超出裁掉）；普通流式父容器下等价于不限制
    <VStack key={c.comment_id} spacing={1} align="stretch" p={3} borderRadius="md" maxH="100%" overflow="hidden" _hover={{ bg: hoverBg }} transition="background 0.15s">
      <HStack spacing={2}>
        <Box w="1.75rem" h="1.75rem" borderRadius="full" overflow="hidden" flexShrink={0} bg="gray.600">
          <ChakraImage
            src={coverProxyUrl(c.avatar, proxyPort)}
            alt=""
            w="1.75rem"
            h="1.75rem"
            objectFit="cover"
            fallback={<User size={16} color={subTextColor} />}
          />
        </Box>
        <Text color={textColor} fontSize="sm" fontWeight="bold" flexShrink={0} maxW="50%" noOfLines={1}>
          {c.nickname}
        </Text>
        <Text color={subTextColor} fontSize="xs" flexShrink={0}>{formatCommentTime(c.time)}</Text>
        <Box flex={1} />
        <HStack spacing={1} flexShrink={0}>
          <Heart size={13} color={subTextColor} />
          <Text fontSize="xs" color={subTextColor}>{c.liked_count}</Text>
        </HStack>
      </HStack>
      {/* 固定行高下只显示前 3 行，全文放 title，鼠标悬停仍可读；否则超长评论会溢出到下一行 */}
      <Text color={textColor} fontSize="sm" whiteSpace="pre-wrap" wordBreak="break-word" noOfLines={3} title={c.content}>
        {c.content}
      </Text>
    </VStack>
  );

  return (
    <VStack flex={1} align="stretch" minH={0} spacing={3}>
      {/* 评论输入框 */}
      <Box flexShrink={0}>
        {loginInfo?.logged_in ? (
          <HStack spacing={2}>
            <Input
              value={commentInput}
              onChange={(e) => setCommentInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSend(); } }}
              placeholder={t("music.comments.placeholder", { name: song.name })}
              size="sm"
              variant="filled"
              bg={hoverBg}
              border="1px solid"
              borderColor="transparent"
              borderRadius="lg"
              _placeholder={{ color: subTextColor, opacity: 0.7 }}
              color={textColor}
              flex={1}
              isDisabled={sendingComment}
              _focus={{ borderColor: activeColor, boxShadow: `0 0 0 2px ${activeColor}33, 0 0 0 1px ${activeColor}`, bg: hoverBg }}
              _hover={{ borderColor: `${activeColor}66` }}
            />
            <Button
              size="sm"
              onClick={handleSend}
              isLoading={sendingComment}
              isDisabled={!commentInput.trim()}
              leftIcon={<Send size={14} />}
              sx={{ bg: activeColor, color: "white", _hover: { opacity: 0.85 } }}
              borderRadius="lg"
            >
              {t("opsCenter.pushSend")}
            </Button>
          </HStack>
        ) : (
          <Text color={subTextColor} fontSize="xs" textAlign="center" py={2}>
            {t("music.comments.loginRequired")}
          </Text>
        )}
      </Box>

      {loadingComments && !comments ? (
        <VStack py={8}><Spinner size="sm" sx={{ color: activeColor }} /></VStack>
      ) : commentError ? (
        <VStack flex={1} align="center" justify="center" spacing={2}>
          <MessageCircle size={28} color={subTextColor} opacity={0.4} />
          <Text color="red.400" fontSize="sm">{t("music.comments.loadFailed")}</Text>
          <Text color={subTextColor} fontSize="xs" textAlign="center" px={4} wordBreak="break-all">
            {commentError}
          </Text>
          <Button size="xs" variant="ghost" color={activeColor} onClick={() => useMusicStore.getState().loadComments(song.id, 1)}>
            {t("diskHealth.retry")}
          </Button>
        </VStack>
      ) : comments && comments.total > 0 ? (
        // 外层不再整体滚动：改成 flex 列，热门评论固定在上、最新评论交给 VirtualList 自己滚，
        // 否则 VirtualList 拿不到确定高度（flex:1 需要有确定高度的父容器）
        <Box flex={1} minH={0} display="flex" flexDirection="column">
          {/* 热门评论：条数少（通常个位数），保持普通渲染；限高兜底，防止极端情况把最新评论挤没 */}
          {comments.hot_comments.length > 0 && (
            <Box maxH="min(15rem, 50vh)" overflowY="auto" flexShrink={0} sx={scrollbarSx}>
              <Text fontSize="xs" fontWeight="bold" color={activeColor} mb={1} mt={2}>{t("music.comments.hot")}</Text>
              <VStack spacing={1} align="stretch">
                {comments.hot_comments.map(renderCommentRow)}
              </VStack>
            </Box>
          )}
          <Text fontSize="xs" fontWeight="bold" color={activeColor} mb={1} mt={3} flexShrink={0}>
            {t("music.comments.latestCount", { n: comments.total })}
          </Text>
          {/* 最新评论可无限「加载更多」，可能累积上千条：改走 VirtualList 只渲染可视区。
              resetKey 只跟歌曲走——翻页是追加，不能因为 page 变化把滚动位置弹回顶部 */}
          <VirtualList
            items={comments.comments}
            itemHeight={COMMENT_ROW_HEIGHT}
            renderItem={renderCommentRow}
            getKey={(c) => c.comment_id}
            emptyText={t("music.comments.empty")}
            resetKey={song.id}
            scrollbarSx={scrollbarSx}
          />
          {comments.has_more && (
            <Button
              size="xs"
              variant="ghost"
              w="100%"
              mt={2}
              flexShrink={0}
              color={activeColor}
              isLoading={loadingComments}
              onClick={() => {
                const next = page + 1;
                setPage(next);
                useMusicStore.getState().loadComments(song.id, next);
              }}
            >
              {t("music.comments.loadMore")}
            </Button>
          )}
        </Box>
      ) : (
        <VStack flex={1} align="center" justify="center" spacing={2}>
          <MessageCircle size={28} color={subTextColor} opacity={0.4} />
          <Text color={subTextColor} fontSize="sm">{t("music.comments.empty")}</Text>
        </VStack>
      )}
    </VStack>
  );
});
