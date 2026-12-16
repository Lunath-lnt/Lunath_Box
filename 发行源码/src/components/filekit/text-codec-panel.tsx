import { useState } from "react";
import { useTranslation } from "react-i18next";
import i18n from "@/lib/i18n";
import {
  Badge, Box, Button, ButtonGroup, HStack, Text, Textarea, useColorModeValue, useToast, VStack,
} from "@chakra-ui/react";
import { ArrowLeftRight, Copy, RotateCcw, Wand2 } from "lucide-react";
import { CustomSelect } from "@/components/special/custom-select";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useThemeColor } from "@/contexts/theme-color-context";

type Codec = "base64" | "base64url" | "url" | "html" | "hex" | "unicode" | "binary" | "rot13" | "caesar" | "morse" | "jwt";
type Direction = "decode" | "encode";

const CODECS: { value: Codec; label: string }[] = [
  { value: "base64", label: "Base64" },
  { value: "base64url", label: "Base64URL" },
  { value: "url", label: "URL / 百分号编码" },
  { value: "html", label: "HTML 实体" },
  { value: "hex", label: "十六进制 Hex" },
  { value: "unicode", label: "Unicode 转义" },
  { value: "binary", label: "二进制 01" },
  { value: "rot13", label: "ROT13" },
  { value: "caesar", label: "凯撒位移" },
  { value: "morse", label: "摩斯电码" },
  { value: "jwt", label: "JWT 载荷解析" },
];

const HTML_ESCAPE: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

const MORSE: Record<string, string> = {
  A: ".-", B: "-...", C: "-.-.", D: "-..", E: ".", F: "..-.", G: "--.", H: "....", I: "..", J: ".---",
  K: "-.-", L: ".-..", M: "--", N: "-.", O: "---", P: ".--.", Q: "--.-", R: ".-.", S: "...", T: "-",
  U: "..-", V: "...-", W: ".--", X: "-..-", Y: "-.--", Z: "--..", "0": "-----", "1": ".----",
  "2": "..---", "3": "...--", "4": "....-", "5": ".....", "6": "-....", "7": "--...", "8": "---..", "9": "----.",
};
const MORSE_REVERSE: Record<string, string> = Object.fromEntries(Object.entries(MORSE).map(([letter, code]) => [code, letter]));

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(input: string): Uint8Array {
  const binary = atob(input);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function caesar(input: string, shift: number): string {
  const offset = ((shift % 26) + 26) % 26;
  return input.replace(/[a-z]/gi, (char) => {
    const base = char >= "a" ? 97 : 65;
    return String.fromCharCode(((char.charCodeAt(0) - base + offset) % 26) + base);
  });
}

function transform(codec: Codec, direction: Direction, input: string, shift: number): string {
  if (!input) return "";
  switch (codec) {
    case "base64": {
      if (direction === "encode") return bytesToBase64(new TextEncoder().encode(input));
      try {
        return new TextDecoder().decode(base64ToBytes(input.replace(/\s+/g, "")));
      } catch {
        throw new Error(i18n.t("textCodec.err.base64Invalid"));
      }
    }
    case "base64url": {
      if (direction === "encode") return bytesToBase64(new TextEncoder().encode(input)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
      const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
      const padded = normalized.padEnd(normalized.length + ((4 - normalized.length % 4) % 4), "=");
      try {
        return new TextDecoder().decode(base64ToBytes(padded));
      } catch {
        throw new Error(i18n.t("textCodec.err.base64urlInvalid"));
      }
    }
    case "url":
      return direction === "encode" ? encodeURIComponent(input) : decodeURIComponent(input);
    case "html": {
      if (direction === "encode") return input.replace(/[&<>"']/g, (char) => HTML_ESCAPE[char] ?? char);
      const area = document.createElement("textarea");
      area.innerHTML = input;
      return area.value;
    }
    case "hex": {
      if (direction === "encode") return Array.from(new TextEncoder().encode(input), (byte) => byte.toString(16).padStart(2, "0")).join(" ");
      const clean = input.replace(/[^0-9a-f]/gi, "");
      if (!clean.length) throw new Error(i18n.t("textCodec.err.hexNone"));
      if (clean.length % 2) throw new Error(i18n.t("textCodec.err.hexOdd"));
      return new TextDecoder().decode(Uint8Array.from(clean.match(/.{2}/g)!.map((pair) => parseInt(pair, 16))));
    }
    case "unicode":
      if (direction === "encode") return input.replace(/[^\x00-\x7f]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
      return input.replace(/\\u\{([0-9a-f]+)\}|\\u([0-9a-f]{4})/gi, (_, braced, plain) => String.fromCodePoint(parseInt(braced || plain, 16)));
    case "binary": {
      if (direction === "encode") return Array.from(new TextEncoder().encode(input), (byte) => byte.toString(2).padStart(8, "0")).join(" ");
      const bits = input.replace(/[^01]/g, "");
      if (!bits.length) throw new Error(i18n.t("textCodec.err.binaryNone"));
      if (bits.length % 8) throw new Error(i18n.t("textCodec.err.binaryMultiple"));
      return new TextDecoder().decode(Uint8Array.from(bits.match(/.{8}/g)!.map((chunk) => parseInt(chunk, 2))));
    }
    case "rot13":
      return caesar(input, direction === "encode" ? 13 : -13);
    case "caesar":
      return caesar(input, direction === "encode" ? shift : -shift);
    case "morse":
      if (direction === "encode") return input.toUpperCase().split("").map((char) => MORSE[char] ?? (char === " " ? "/" : char)).join(" ");
      return input.trim().split(/\s+/).map((token) => token === "/" ? " " : (MORSE_REVERSE[token] ?? token)).join("");
    case "jwt": {
      if (direction === "encode") throw new Error(i18n.t("textCodec.err.jwtEncode"));
      const parts = input.trim().split(".");
      if (parts.length < 2) throw new Error(i18n.t("textCodec.err.jwtParts"));
      const decodePart = (part: string) => {
        const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
        const normalized = b64.padEnd(b64.length + ((4 - b64.length % 4) % 4), "=");
        try {
          return JSON.stringify(JSON.parse(new TextDecoder().decode(base64ToBytes(normalized))), null, 2);
        } catch {
          throw new Error(i18n.t("textCodec.err.jwtJson"));
        }
      };
      return `Header:\n${decodePart(parts[0])}\n\nPayload:\n${decodePart(parts[1])}`;
    }
    default:
      return input;
  }
}
export default function TextCodecPanel() {
  const { t } = useTranslation();
  const { getActiveColor } = useThemeColor();
  const active = getActiveColor();
  const toast = useToast();
  const [codec, setCodec] = useState<Codec>("base64");
  const [direction, setDirection] = useState<Direction>("decode");
  const [shift, setShift] = useState(3);
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [error, setError] = useState("");
  const main = useColorModeValue("gray.800", "#f5f5f5");
  const sub = useColorModeValue("gray.500", "#9ca3af");
  const bg = useColorModeValue("white", "#151515");
  const border = useColorModeValue("gray.200", "whiteAlpha.200");

  const run = () => {
    setError("");
    try {
      setOutput(transform(codec, direction, input, shift));
    } catch (err) {
      setOutput("");
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const swap = () => {
    if (!output) return;
    setInput(output);
    setOutput("");
    setDirection((value) => (value === "encode" ? "decode" : "encode"));
  };

  const copy = async () => {
    if (!output) return;
    try {
      await navigator.clipboard.writeText(output);
      toast({ title: t("textCodec.copied"), status: "success", duration: 1200, isClosable: true });
    } catch {
      toast({ title: t("textCodec.copyFailed"), status: "warning", duration: 2000, isClosable: true });
    }
  };

  return (
    <LiquidGlassCard p={5}>
      <VStack align="stretch" spacing={4}>
        <HStack justify="space-between" align="center" flexWrap="wrap" gap={2}>
          <HStack>
            <Wand2 size={17} color={active} />
            <Text fontWeight="bold" color={main}>{t("textCodec.title")}</Text>
            <Badge colorScheme="blue">{t("textCodec.badgeLocal")}</Badge>
          </HStack>
          <Text fontSize="xs" color={sub}>{t("textCodec.desc")}</Text>
        </HStack>

        <HStack spacing={2} flexWrap="wrap">
          <CustomSelect width="min(16rem, 100%)" value={codec} onChange={(value) => setCodec(value as Codec)} options={CODECS.map((c) => ({ value: c.value, label: t("textCodec.codec." + c.value, c.label) }))} aria-label={t("textCodec.codecLabel")} />
          <ButtonGroup size="sm" isAttached variant="outline">
            <Button onClick={() => setDirection("decode")} bg={direction === "decode" ? active : undefined} color={direction === "decode" ? "white" : undefined}>{t("textCodec.decode")}</Button>
            <Button onClick={() => setDirection("encode")} bg={direction === "encode" ? active : undefined} color={direction === "encode" ? "white" : undefined}>{t("textCodec.encode")}</Button>
          </ButtonGroup>
          {codec === "caesar" && (
            <HStack spacing={1}>
              <Text fontSize="xs" color={sub}>{t("textCodec.shift")}</Text>
              <input
                type="number"
                value={shift}
                min={-25}
                max={25}
                onChange={(e) => setShift(Number(e.target.value) || 0)}
                style={{ width: 64, height: 32, padding: "0 8px", color: main, background: bg, border: `1px solid ${border}`, borderRadius: 8 }}
                aria-label={t("textCodec.codec.caesar")}
              />
            </HStack>
          )}
          <Button size="sm" leftIcon={<ArrowLeftRight size={14} />} onClick={swap} isDisabled={!output}>{t("textCodec.resultToInput")}</Button>
          <Button size="sm" variant="ghost" leftIcon={<RotateCcw size={14} />} onClick={() => { setInput(""); setOutput(""); setError(""); }}>{t("guard.clear")}</Button>
        </HStack>

        <Box display="grid" gridTemplateColumns={{ base: "1fr", xl: "1fr 1fr" }} gap={3}>
          <VStack align="stretch" spacing={1}>
            <Text fontSize="xs" fontWeight="semibold" color={sub}>{t("textCodec.input")}</Text>
            <Textarea value={input} onChange={(e) => setInput(e.target.value)} minH="220px" bg={bg} borderColor={border} color={main} placeholder={t("textCodec.inputPlaceholder")} spellCheck={false} />
          </VStack>
          <VStack align="stretch" spacing={1}>
            <HStack justify="space-between">
              <Text fontSize="xs" fontWeight="semibold" color={sub}>{t("textCodec.output")}</Text>
              <Button size="xs" variant="ghost" leftIcon={<Copy size={12} />} onClick={copy} isDisabled={!output}>{t("deltaForce.copy")}</Button>
            </HStack>
            <Textarea value={output} readOnly minH="220px" bg={bg} borderColor={error ? "red.400" : border} color={main} placeholder={t("textCodec.outputPlaceholder")} spellCheck={false} />
          </VStack>
        </Box>

        {error && <Text fontSize="sm" color="red.400" whiteSpace="pre-wrap">{error}</Text>}
        <HStack justify="flex-end">
          <Button colorScheme="blue" leftIcon={<Wand2 size={15} />} onClick={run}>{t("textCodec.convert")}</Button>
        </HStack>
      </VStack>
    </LiquidGlassCard>
  );
}