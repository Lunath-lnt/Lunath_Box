"use client";

import { Box, HStack, Text, useColorModeValue } from "@chakra-ui/react";
import { useTranslation } from "react-i18next";
import i18n from "@/lib/i18n";
import { useState, useCallback, useRef } from "react";
import { useThemeColor } from "@/contexts/theme-color-context";

export function keyToHotkeyFormat(key: string): string | null {
  if (key.startsWith("F") && key.length >= 2 && key.length <= 3) {
    const num = parseInt(key.slice(1));
    if (num >= 1 && num <= 24) return key;
  }
  if (key === "ArrowUp") return "Up";
  if (key === "ArrowDown") return "Down";
  if (key === "ArrowLeft") return "Left";
  if (key === "ArrowRight") return "Right";
  if (key === " ") return "Space";
  if (key === "Escape") return "Escape";
  if (key === "Tab") return "Tab";
  if (key === "Enter") return "Enter";
  if (key === "Backspace") return "Backspace";
  if (key === "Delete") return "Delete";
  if (key === "Home") return "Home";
  if (key === "End") return "End";
  if (key === "PageUp") return "PageUp";
  if (key === "PageDown") return "PageDown";
  if (key === "Insert") return "Insert";
  if (key === "Pause") return "Pause";
  if (key === "ScrollLock") return "ScrollLock";
  if (key === "CapsLock") return "CapsLock";
  if (key === "NumLock") return "NumLock";
  if (key === "PrintScreen") return "PrintScreen";
  if (/^[0-9]$/.test(key)) return key;
  if (/^[a-zA-Z]$/.test(key)) return key.toUpperCase();
  // 标点符号键：把物理键的基准/上档两种字符都映射为后端可识别的 token
  const symbol = SYMBOL_KEYS[key];
  if (symbol) return symbol;
  return null;
}

/// 标点符号 → 后端 global-hotkey 可识别的 KeyCode token（大小写不敏感）
/// 上档形式（如对 !@#$% 等）对应的仍是同一物理键，因此映射到基准键
const SYMBOL_KEYS: Record<string, string> = {
  "-": "Minus",
  "_": "Minus",
  "=": "Equal",
  "+": "Equal",
  "[": "[",
  "]": "]",
  "{": "[",
  "}": "]",
  "\\": "Backslash",
  "|": "Backslash",
  ";": "Semicolon",
  ":": "Semicolon",
  "'": "Quote",
  '"': "Quote",
  ",": "Comma",
  "<": "Comma",
  ".": "Period",
  ">": "Period",
  "/": "Slash",
  "?": "Slash",
  "`": "Backquote",
  "~": "Backquote",
  "!": "1",
  "@": "2",
  "#": "3",
  "$": "4",
  "%": "5",
  "^": "6",
  "&": "7",
  "*": "8",
  "(": "9",
  ")": "0",
};

/// 后端 KeyCode token → 界面显示用的友好符号
/// 与 SYMBOL_KEYS 互为逆映射（后者把界面按键映射为后端 token）
const TOKEN_DISPLAY: Record<string, string> = {
  Minus: "-",
  Equal: "=",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backquote: "`",
  Space: "空格",
  Escape: "Esc",
  Backspace: "退格",
  Delete: "Del",
  PageUp: "PgUp",
  PageDown: "PgDn",
  ScrollLock: "ScrLk",
  PrintScreen: "PrtSc",
  CapsLock: "Caps",
  NumLock: "NumLk",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
};

/// 把后端热键 token 格式化为用户可读的显示文本
/// - 组合键（Ctrl+Shift+A）逐段转换后用 + 连接
/// - 单键（Minus / Escape / F1）转换为符号或中文名
/// - 未收录的 token 原样返回
export function formatHotkeyDisplay(value: string): string {
  if (!value) return "";
  return value
    .split("+")
    .map((part) => i18n.t("hotkey.tokenName." + part, TOKEN_DISPLAY[part] ?? part))
    .join("+");
}

function buildComboFromEvent(e: React.KeyboardEvent): string[] {
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.shiftKey) parts.push("Shift");
  if (e.altKey) parts.push("Alt");
  if (e.metaKey) parts.push("Command");
  const nonModifier = e.key;
  if (!["Control", "Shift", "Alt", "Meta"].includes(nonModifier)) {
    const mapped = keyToHotkeyFormat(nonModifier);
    if (mapped) {
      parts.push(mapped);
    }
  }
  return parts;
}

const MODIFIER_LABELS = ["Ctrl", "Shift", "Alt", "Command"];

/// 组合键长度上限提示（录制时按键数超过 maxKeys 时显示）
export function maxKeysHint(maxKeys: number): string {
  return `最多 ${maxKeys} 个键（含修饰键）`;
}

/// 录制时按住 Esc 超过该毫秒数 = 绑定 Esc；短按（单击）= 取消本次录制，原热键保持不动
export const ESC_HOLD_MS = 500;
/// 录制中按住 Esc 时的即时提示
export const ESC_RECORD_HINT = i18n.t("hotkey.holdBindHint");

export function HotkeyRecorder({
  value,
  onChange,
  maxKeys,
  defaultValue = "",
  disabled = false,
}: {
  value: string;
  onChange: (val: string) => void;
  /// 组合键最多按键数（含修饰键）。不传则不限长度，保持既有调用方行为不变。
  maxKeys?: number;
  /// 该热键出厂默认值。右侧按钮写回的就是它：有默认值的写回默认（重启后仍是这个），
  /// 默认本就为空的才是真解绑。不传按"空 = 解绑"处理。
  defaultValue?: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [isRecording, setIsRecording] = useState(false);
  const [displayText, setDisplayText] = useState("");
  const pendingRef = useRef<string[]>([]);
  const escDownAtRef = useRef(0);
  const escPendingRef = useRef(false);
  const textColor = useColorModeValue("gray.800", "#ffffff");
  const subColor = useColorModeValue("gray.500", "#888888");
  const borderColor = useColorModeValue("gray.200", "#333333");
  const { getActiveColor, getHoverColor } = useThemeColor();
  const recordBg = getHoverColor();
  const recordBorder = getActiveColor();

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!isRecording || disabled) return;
      e.preventDefault();
      e.stopPropagation();
      // Esc 按下不立即结束录制：等待抬起时长判定「长按绑定 / 短按解绑」
      if (e.key === "Escape") {
        if (!e.repeat) {
          escDownAtRef.current = Date.now();
          escPendingRef.current = true;
          setDisplayText(ESC_RECORD_HINT);
        }
        return;
      }
      const parts = buildComboFromEvent(e);
      // 超出长度上限：不记入待提交组合，抬起修饰键时也不会误提交
      if (maxKeys && parts.length > maxKeys) {
        pendingRef.current = [];
        setDisplayText(maxKeysHint(maxKeys));
        return;
      }
      pendingRef.current = parts;
      setDisplayText(parts.join("+"));
    },
    [disabled, isRecording, maxKeys]
  );

  const handleKeyUp = useCallback(
    (e: React.KeyboardEvent) => {
      if (!isRecording || disabled) return;
      e.preventDefault();
      e.stopPropagation();

      if (e.key === "Escape") {
        if (!escPendingRef.current) return;
        escPendingRef.current = false;
        const heldMs = Date.now() - escDownAtRef.current;
        // 短按只表示"这次不录了"：旧实现在这里 onChange("")，
        // 于是想按 Esc 退出录制的人会把自己的热键直接抹掉，界面上看着就是"保存不上"。
        if (heldMs >= ESC_HOLD_MS) onChange("Escape");
        setIsRecording(false);
        setDisplayText("");
        pendingRef.current = [];
        return;
      }

      const combo = pendingRef.current;
      if (combo.length > 0) {
        const lastPart = combo[combo.length - 1];
        const hasMainKey = !MODIFIER_LABELS.includes(lastPart);
        if (hasMainKey) {
          onChange(combo.join("+"));
          setIsRecording(false);
          setDisplayText("");
          pendingRef.current = [];
          return;
        }
      }

      const remainingParts = buildComboFromEvent(e);
      pendingRef.current = remainingParts;
      setDisplayText(remainingParts.join("+"));
    },
    [disabled, isRecording, onChange]
  );

  const startRecording = useCallback(() => {
    if (disabled) return;
    setIsRecording(true);
    setDisplayText("");
    pendingRef.current = [];
    escDownAtRef.current = 0;
    escPendingRef.current = false;
  }, [disabled]);

  const stopRecording = useCallback(() => {
    if (isRecording) {
      setIsRecording(false);
      setDisplayText("");
      pendingRef.current = [];
      escPendingRef.current = false;
    }
  }, [isRecording]);

  return (
    <Box
      role="button"
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : 0}
      cursor={disabled ? "not-allowed" : "pointer"}
      onKeyDown={disabled ? undefined : handleKeyDown}
      onKeyUp={disabled ? undefined : handleKeyUp}
      onClick={disabled ? undefined : startRecording}
      onBlur={disabled ? undefined : stopRecording}
      px={3}
      py={2}
      position="relative"
      pr={!disabled && value && !isRecording ? (defaultValue ? 14 : 8) : 3}
      borderRadius="lg"
      border="2px solid"
      borderColor={isRecording ? recordBorder : borderColor}
      bg={isRecording ? recordBg : "transparent"}
      transition="border-color 0.2s ease, background-color 0.2s ease"
      _hover={disabled ? undefined : { borderColor: recordBorder }}
      outline="none"
      minW="min(11.25rem, 100%)"
      textAlign="center"
      userSelect="none"
      opacity={disabled ? 0.72 : 1}
    >
      {isRecording ? (
        <Text color={recordBorder} fontSize="sm" fontWeight="medium">
          {displayText ? formatHotkeyDisplay(displayText) : t("hotkey.pressShortcut")}
        </Text>
      ) : (
        <Text color={textColor} fontSize="sm" fontWeight="medium">
          {value ? formatHotkeyDisplay(value) : t("crosshair.holdKeyNone")}
        </Text>
      )}
      {!disabled && !isRecording && value && (
        <HStack
          position="absolute"
          right="7px"
          top="50%"
          transform="translateY(-50%)"
          spacing="4px"
        >
          {/* 有出厂默认值时，旧实现只给一个「恢复默认」，用户没有路径把热键清成空，
              于是"快捷键无法设置为未设置"。这里拆成两个动作：↺ 恢复默认、× 解绑。 */}
          {defaultValue && (
            <Box
              as="button"
              type="button"
              aria-label={`恢复默认 ${defaultValue}`}
              title={`恢复默认 ${defaultValue}`}
              w="1.0625rem"
              h="1.0625rem"
              display="flex"
              alignItems="center"
              justifyContent="center"
              borderRadius="full"
              border="1px solid"
              borderColor={borderColor}
              bg="transparent"
              color={subColor}
              fontSize="0.6875rem"
              lineHeight="1"
              onClick={(e: React.MouseEvent) => {
                e.stopPropagation();
                onChange(defaultValue);
              }}
              _hover={{ color: "#3182CE", borderColor: "#3182CE" }}
            >
              ↺
            </Box>
          )}
          <Box
            as="button"
            type="button"
            aria-label={t("hotkey.unbind")}
            title={t("hotkey.unbindHint")}
            w="1.0625rem"
            h="1.0625rem"
            display="flex"
            alignItems="center"
            justifyContent="center"
            borderRadius="full"
            border="1px solid"
            borderColor={borderColor}
            bg="transparent"
            color={subColor}
            fontSize="0.6875rem"
            lineHeight="1"
            onClick={(e: React.MouseEvent) => {
              e.stopPropagation();
              onChange("");
            }}
            _hover={{ color: "#E53E3E", borderColor: "#E53E3E" }}
          >
            ×
          </Box>
        </HStack>
      )}
    </Box>
  );
}
