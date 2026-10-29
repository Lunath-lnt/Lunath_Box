// 自 music-store.ts 拆出：评论系统切片
import { invoke } from "@tauri-apps/api/core";
import type { CommentPage } from "@/types/music";
import { MusicState, MusicStoreSet, MusicStoreGet } from "./state";


export const createCommentsSlice = (set: MusicStoreSet, get: MusicStoreGet) => ({
  // 评论系统
  currentComments: null,
  loadingComments: false,
  sendingComment: false,
  commentError: "",
  loadComments: async (songId, page = 1) => {
    set({ loadingComments: true, commentError: "" });
    try {
      const result = await invoke<CommentPage>("music_song_comments", { id: songId, page, pageSize: 20 });
      // 分页时追加到已有列表（跳过已加载的 id），第一页直接替换
      set((state) => {
        if (page === 1 || !state.currentComments) {
          return { currentComments: result, loadingComments: false };
        }
        const seen = new Set(state.currentComments.comments.map((c) => c.comment_id));
        const merged = [...state.currentComments.comments, ...result.comments.filter((c) => !seen.has(c.comment_id))];
        return {
          currentComments: { ...result, comments: merged, hot_comments: state.currentComments.hot_comments },
          loadingComments: false,
        };
      });
    } catch (e) {
      console.error("[Music] loadComments failed:", e);
      set({ loadingComments: false, commentError: String(e) || "加载评论失败" });
    }
  },

  sendComment: async (songId, content) => {
    const trimmed = content.trim();
    if (!trimmed) return false;
    set({ sendingComment: true });
    try {
      await invoke("music_send_comment", { id: songId, content: trimmed });
      // 发送成功后刷新第一页，让新评论出现在列表
      await get().loadComments(songId, 1);
      return true;
    } catch (e) {
      console.error("[Music] sendComment failed:", e);
      return false;
    } finally {
      set({ sendingComment: false });
    }
  },

  clearComments: () => {
    set({ currentComments: null });
  },
} satisfies Partial<MusicState>);
