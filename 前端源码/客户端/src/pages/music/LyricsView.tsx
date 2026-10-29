// 自 MusicPage.tsx 拆出：LRC 解析工具与歌词跑马灯组件
import { useEffect, useRef, useState } from "react";
import { Box } from "@chakra-ui/react";

// ═══════════════════════════════════════════════
// LRC 解析工具：将 [mm:ss.xx] 格式的歌词文本解析为行数组
// ═══════════════════════════════════════════════
export interface LyricLine {
  time: number; // 秒
  text: string;
  translation?: string;
}

export function parseLrc(lyric: string, translation?: string): LyricLine[] {
  if (!lyric) return [];
  const lines: LyricLine[] = [];
  const transMap = new Map<number, string>();

  // 解析翻译歌词
  if (translation) {
    const transLines = translation.split("\n");
    for (const line of transLines) {
      const match = line.match(/\[(\d+):(\d+(?:\.\d+)?)\]/);
      if (match) {
        const time = parseInt(match[1]) * 60 + parseFloat(match[2]);
        const text = line.replace(/\[\d+:\d+(?:\.\d+)?\]/, "").trim();
        if (text) transMap.set(time, text);
      }
    }
  }

  // 解析主歌词
  const mainLines = lyric.split("\n");
  for (const line of mainLines) {
    const matches = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (matches.length === 0) continue;
    const text = line.replace(/\[\d+:\d+(?:\.\d+)?\]/g, "").trim();
    if (!text) continue;
    for (const m of matches) {
      const time = parseInt(m[1]) * 60 + parseFloat(m[2]);
      lines.push({ time, text, translation: transMap.get(time) });
    }
  }

  lines.sort((a, b) => a.time - b.time);
  return lines;
}

// ═══════════════════════════════════════════════
// 歌词滚动组件：超长歌词轮播显示
// ═══════════════════════════════════════════════
export function LyricMarquee({ text, isActive, isTranslation, fontSize, activeColor, textColor, subTextColor }: {
  text: string; isActive: boolean; isTranslation?: boolean; fontSize: number;
  activeColor: string; textColor: string; subTextColor: string;
}) {
  const textRef = useRef<HTMLSpanElement>(null);
  const [overflows, setOverflows] = useState(false);

  useEffect(() => {
    if (textRef.current) {
      const parent = textRef.current.parentElement;
      if (parent) setOverflows(textRef.current.scrollWidth > parent.clientWidth);
    }
  }, [text]);

  return (
    <Box
      overflow="hidden"
      whiteSpace="nowrap"
      textAlign="center"
      w="100%"
    >
      {isActive && overflows ? (
        <Box
          as="span"
          display="inline-block"
          whiteSpace="nowrap"
          fontSize={`${fontSize}px`}
          fontWeight="bold"
          color={isTranslation ? subTextColor : activeColor}
          textAlign="center"
          sx={{
            animation: `lyricScroll ${Math.max(text.length * 0.08, 3)}s linear infinite`,
            "@keyframes lyricScroll": {
              "0%": { transform: "translateX(0)" },
              "100%": { transform: "translateX(-50%)" },
            },
          }}
        >
          {text}&nbsp;&nbsp;&nbsp;{text}
        </Box>
      ) : (
        <Box
          as="span"
          ref={textRef}
          display="inline-block"
          whiteSpace="nowrap"
          fontSize={`${isTranslation ? fontSize - 2 : fontSize}px`}
          fontWeight={isActive ? "bold" : "normal"}
          color={isTranslation ? subTextColor : (isActive ? activeColor : textColor)}
          sx={overflows ? { textOverflow: "ellipsis", overflow: "hidden", maxWidth: "100%" } : {}}
        >
          {text}
        </Box>
      )}
    </Box>
  );
}
