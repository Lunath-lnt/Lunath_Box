// 自 MusicPage.tsx 拆出：评论面板组件（网易云）
import { memo, useEffect, useState } from "react";
import { Box, Button, HStack, Image as ChakraImage, Input, Spinner, Text, VStack } from "@chakra-ui/react";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import { Heart, MessageCircle, Send, User } from "lucide-react";
import { coverProxyUrl, useMusicStore } from "@/stores/music-store";
import type { MusicComment, Song } from "@/types/music";
import { scrollbarSx } from "./shared";

// ═══════════════════════════════════════════════
// CommentPanel — 评论面板（网易云）
// ═══════════════════════════════════════════════
export const formatCommentTime = (ts: number): string => {
  if (!ts) return "";
  const d = new Date(ts);
  const now = Date.now();
  const diff = (now - ts) / 1000;
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)} 天前`;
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
  scrollbarSx: any;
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
        <Text color={subTextColor} fontSize="sm">当前平台暂不支持评论</Text>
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
      toast({ title: "评论成功", status: "success", duration: 2000, isClosable: true });
    } else {
      toast({ title: "评论失败", status: "error", duration: 3000, isClosable: true });
    }
  };

  const renderCommentRow = (c: MusicComment) => (
    <VStack key={c.comment_id} spacing={1} align="stretch" p={3} borderRadius="md" _hover={{ bg: hoverBg }} transition="background 0.15s">
      <HStack spacing={2}>
        <Box w="28px" h="28px" borderRadius="full" overflow="hidden" flexShrink={0} bg="gray.600">
          <ChakraImage
            src={coverProxyUrl(c.avatar, proxyPort)}
            alt=""
            w="28px"
            h="28px"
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
      <Text color={textColor} fontSize="sm" whiteSpace="pre-wrap" wordBreak="break-word">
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
              placeholder={`向 ${song.name} 发个评论吧...`}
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
              发送
            </Button>
          </HStack>
        ) : (
          <Text color={subTextColor} fontSize="xs" textAlign="center" py={2}>
            登录后可参与评论
          </Text>
        )}
      </Box>

      {loadingComments && !comments ? (
        <VStack py={8}><Spinner size="sm" sx={{ color: activeColor }} /></VStack>
      ) : commentError ? (
        <VStack flex={1} align="center" justify="center" spacing={2}>
          <MessageCircle size={28} color={subTextColor} opacity={0.4} />
          <Text color="red.400" fontSize="sm">评论加载失败</Text>
          <Text color={subTextColor} fontSize="xs" textAlign="center" px={4} wordBreak="break-all">
            {commentError}
          </Text>
          <Button size="xs" variant="ghost" color={activeColor} onClick={() => useMusicStore.getState().loadComments(song.id, 1)}>
            重试
          </Button>
        </VStack>
      ) : comments && comments.total > 0 ? (
        <Box flex={1} overflowY="auto" sx={scrollbarSx}>
          {/* 热门评论 */}
          {comments.hot_comments.length > 0 && (
            <>
              <Text fontSize="xs" fontWeight="bold" color={activeColor} mb={1} mt={2}>热门评论</Text>
              <VStack spacing={1} align="stretch">
                {comments.hot_comments.map(renderCommentRow)}
              </VStack>
            </>
          )}
          <Text fontSize="xs" fontWeight="bold" color={activeColor} mb={1} mt={3}>
            最新评论 ({comments.total})
          </Text>
          <VStack spacing={1} align="stretch">
            {comments.comments.map(renderCommentRow)}
          </VStack>
          {comments.has_more && (
            <Button
              size="xs"
              variant="ghost"
              w="100%"
              mt={2}
              color={activeColor}
              isLoading={loadingComments}
              onClick={() => {
                const next = page + 1;
                setPage(next);
                useMusicStore.getState().loadComments(song.id, next);
              }}
            >
              加载更多评论
            </Button>
          )}
        </Box>
      ) : (
        <VStack flex={1} align="center" justify="center" spacing={2}>
          <MessageCircle size={28} color={subTextColor} opacity={0.4} />
          <Text color={subTextColor} fontSize="sm">暂无评论，来抢沙发吧~</Text>
        </VStack>
      )}
    </VStack>
  );
});
