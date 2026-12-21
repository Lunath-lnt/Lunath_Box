export const MUSIC_SEEK_STEP_SECONDS = 5;

export type MusicShortcutAction =
  | { type: "toggle-play" }
  | { type: "toggle-mute" }
  | { type: "prev" }
  | { type: "next" }
  | { type: "seek"; deltaSeconds: number };

export interface MusicShortcutInput {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
  editableTarget?: boolean;
  interactiveTarget?: boolean;
  overlayOpen?: boolean;
  hasSong?: boolean;
  mediaPlaying?: boolean;
}

/** 判断焦点是否位于需要保留原生键盘行为的输入控件 */
export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
  };
  const tag = String(element.tagName || "").toUpperCase();
  return (
    element.isContentEditable === true ||
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT"
  );
}

/** 判断焦点是否位于按钮/链接等原生交互控件 */
export function isInteractiveShortcutTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as { tagName?: unknown; closest?: unknown };
  const tag = String(element.tagName || "").toUpperCase();
  if (tag === "BUTTON" || tag === "A" || tag === "SUMMARY") return true;
  if (typeof element.closest === "function") {
    try {
      return Boolean(
        (element.closest as (selector: string) => unknown)(
          '[role="button"], [role="menuitem"], [role="slider"]',
        ),
      );
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * 把键盘事件解析为音乐播放器动作。
 *
 * - Space：播放/暂停
 * - ← / →：后退/前进 5 秒
 * - Ctrl/⌘ + ← / →：上一首/下一首
 * - M：静音/恢复
 */
export function resolveMusicShortcut(input: MusicShortcutInput): MusicShortcutAction | null {
  if (
    input.defaultPrevented ||
    input.isComposing ||
    input.editableTarget ||
    input.overlayOpen ||
    input.hasSong === false ||
    input.mediaPlaying
  ) {
    return null;
  }

  const primaryModifier = Boolean(input.ctrlKey || input.metaKey);
  if (input.altKey) return null;

  if (primaryModifier) {
    if (input.key === "ArrowLeft") return { type: "prev" };
    if (input.key === "ArrowRight") return { type: "next" };
    return null;
  }

  // 聚焦按钮/链接时保留 Space 的原生激活语义，其余无修饰动作也交给控件本身。
  if (input.interactiveTarget) return null;
  if (input.shiftKey) return null;

  let action: MusicShortcutAction | null = null;
  if (input.key === " " || input.key === "Spacebar") {
    action = { type: "toggle-play" };
  } else if (input.key === "ArrowLeft") {
    action = { type: "seek", deltaSeconds: -MUSIC_SEEK_STEP_SECONDS };
  } else if (input.key === "ArrowRight") {
    action = { type: "seek", deltaSeconds: MUSIC_SEEK_STEP_SECONDS };
  } else if (input.key.toLowerCase() === "m") {
    action = { type: "toggle-mute" };
  }

  // 长按只允许连续快进/快退；播放暂停、静音和切歌必须松开后再按，避免连续抖动。
  if (input.repeat && action?.type !== "seek") return null;
  return action;
}
