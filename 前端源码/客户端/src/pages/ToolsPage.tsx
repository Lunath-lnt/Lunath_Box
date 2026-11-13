import {
  Box,
  Flex,
  Select,
  Grid,
  Text,
  Heading,
  Icon,
  useColorModeValue,
  Badge,
  Button,
  VStack,
  HStack,
  Divider,
  IconButton,
  Tooltip,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalCloseButton,
  ModalBody,
  ModalFooter,
  Input,
  InputGroup,
  InputLeftElement,
  Textarea,
  FormControl,
  FormLabel,
  Switch,
  useDisclosure,
} from "@chakra-ui/react";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import { usePeripheralDrivers, usePeripheralDriverIcon, openDriverLink, type PeripheralDriver } from "@/hooks/use-peripheral-drivers";
import { LiquidGlassToolCard } from "@/components/special/liquid-glass-tool-card";
import { LiquidGlassMenuItem } from "@/components/special/liquid-glass-menu-item";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import {
  Cpu,
  Zap,
  Wrench,
  Network,
  TrendingUp,
  Play,
  Circle,
  Monitor,
  Bot,
  Volume2,
  Trash2,
  Plus,
  X,
  ExternalLink,
  Shield,
  HardDrive,
  Thermometer,
  Activity,
  Eraser,
  Scaling,
  Search,
  Settings2,
  Scissors,
  Boxes,
  PieChart,
  Archive,
  Rocket,
  Gauge,
  LineChart,
  Gamepad2,
  MousePointer,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useState, useEffect, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useAppStartup } from "@/contexts/app-startup-context";
import { Image } from "@chakra-ui/react";
import { store } from "@/lib/store";
import { IS_STORE_BUILD } from "@/lib/build-flags";
import { CommunityToolSection } from "@/components/community-tools/community-tool-section";
import { REC_CATS, REC_PAGE, recCatOf, recIconSrc, recMonogram } from "@/config/tool-recommendations";
import { remoteSource, sourceLine } from "@/lib/site";
import type { RemoteSourceState } from "@/lib/site";
const CUSTOM_TOOLS_KEY = "custom-added-tools";

interface OfficialRecommendation {
  name: string;
  desc: string;
  icon: string;
  url: string;
  cat?: string;
}

/// 内置默认官方推荐（离线/拉取失败时的兜底，与管理端 recommendations.json 初始内容一致）
const DEFAULT_OFFICIAL_RECOMMENDATIONS: OfficialRecommendation[] = [
  { name: "Watt Toolkit", desc: "Steam++ 全能网络加速工具，开源免费、支持 GitHub/Steam 等加速。", icon: "watt-toolkit", url: "https://steampp.net/", cat: "network" },
  { name: "Pyisland", desc: "Windows 灵动岛新时代 — 打造现代控制中心", icon: "pyisland", url: "https://pyisland.com/", cat: "look" },
  { name: "图吧工具箱-CE", desc: "WinUI 3 原生 · 完全免费 · 开源 PC 硬件检测利器", icon: "tuba", url: "https://tubawinui3.cn/", cat: "monitor" },
  { name: "MCTier", desc: "虚拟局域网通用组网工具", icon: "mctier", url: "https://mctier.pmhs.top/", cat: "network" },
  { name: "SJMCL", desc: "上海交通大学开发的第三方我的世界启动器", icon: "sjmcl", url: "https://mc.sjtu.cn/sjmcl/", cat: "game" },
  { name: "Axolotl Launcher", desc: "Tauri v2 · Rust · Vue 3 免费、开源、无广告的跨平台 Minecraft Java 版启动器", icon: "axolotl", url: "https://axlmc.org/", cat: "game" },
  { name: "东东电竞", desc: "@i18n:tools.ddegameDesc", icon: "ddegame", url: "https://www.ddegame.cn/", cat: "game" },
  { name: "火绒安全", desc: "@i18n:tools.huorongDesc", icon: "huorong", url: "https://www.huorong.cn/", cat: "security" },
  { name: "Steam", desc: "@i18n:tools.steamDesc", icon: "steam", url: "https://store.steampowered.com/", cat: "game" },
  { name: "Epic Games", desc: "@i18n:tools.epicGamesDesc", icon: "epic-games", url: "https://www.epicgames.com/", cat: "game" },
  { name: "NVIDIA APP", desc: "@i18n:tools.nvidiaAppDesc", icon: "nvidia-app", url: "https://www.nvidia.cn/software/nvidia-app/", cat: "sys" },
  { name: "PCL2", desc: "@i18n:tools.pcl2Desc", icon: "pcl2", url: "https://ifdian.net/a/LTcat", cat: "game" },
  { name: "OBS Studio", desc: "@i18n:tools.obsDesc", icon: "obs", url: "https://obsproject.com/download", cat: "capture" },
  { name: "Wallpaper Engine", desc: "在 Windows 桌面上使用精美绝伦的动态壁纸。", icon: "wallpaper", url: "https://www.wallpaperengine.io/zh-hans", cat: "look" },
  { name: "TieZ", desc: "开源美观剪切板工具", icon: "tiez", url: "https://tiez.name666.top/zh/", cat: "input" },
  { name: "Mineradio", desc: "随音乐律动的沉浸式可视化音乐播放器，把每一首歌，变成一场只属于你的私人视觉演出。", icon: "mr", url: "https://mineradio.cn/", cat: "audio" },
  { name: "DeepSeek Harness", desc: "@i18n:tools.deepseekHarnessDesc", icon: "deepseek", url: "https://www.deepseek.com/harness/", cat: "doc" },
  { name: "灵动标签", desc: "@i18n:tools.lingtabDesc", icon: "lingtab", url: "https://lingtab.nexbox.top/", cat: "input" },
  { name: "落雪音乐", desc: "@i18n:tools.lxmusicDesc", icon: "lx", url: "https://lxmusic.toside.cn/", cat: "audio" },
  { name: "游戏加加", desc: "@i18n:tools.gameppDesc", icon: "gamepp", url: "https://gamepp.com/", cat: "monitor" },
  { name: "鼠大侠", desc: "@i18n:tools.shudaxiaDesc", icon: "sdx", url: "https://www.shudaxia.com/", cat: "input" },
  { name: "鼠鼠格式", desc: "一款鼠鼠主题、可离线使用的 Windows 文件格式转换工具。", icon: "mouse-idle", url: "https://github.com/LaoFeng-mouse/flyingmouse-format", cat: "file" },
];


/// 描述支持 @i18n:命名空间.键 形式：命中翻译则用译文，否则回退为键名末段，避免界面直接暴露占位符
function resolveToolDesc(desc: string, t: (key: string) => string): string {
  if (!desc) return "";
  const raw = desc.trim();
  const m = /^@i18n:(.+)$/.exec(raw);
  if (!m) return desc;
  const key = m[1];
  const translated = t(key);
  if (translated && translated !== key) return translated;
  const tail = key.split(".").pop() || key;
  return tail;
}

/// 用户本地添加的官方推荐条目（与后台下发的列表合并显示，仅保存在本机）
const CUSTOM_RECOMMEND_KEY = "custom-official-recommendations";

interface CustomRecommendation extends OfficialRecommendation {
  recommended: boolean;
}
const toolIcons = import.meta.glob<{ default: string }>(
  "@/assets/tools/*.{png,jpg,jpeg,svg,webp}",
  { eager: true }
);

function getToolIconImage(toolId: string): string | null {
  const normalizedId = toolId.toLowerCase();
  for (const [path, module] of Object.entries(toolIcons)) {
    const fileName = path.split("/").pop()?.split(".")[0]?.toLowerCase();
    if (fileName === normalizedId) {
      return module.default;
    }
  }
  return null;
}

interface ThirdPartyTool {
  id: string;
  name: string;
  description: string;
  category: string;
  tool_type: string;
  download_url: string;
  file_name: string;
  website_url: string | null;
  check_executable: string | null;
}

const getCategoryLabels = (t: (key: string) => string): Record<string, string> => ({
  hardware: t("tools.hardware"),
  assistant: t("tools.assistant"),
  network: t("tools.network"),
  optimization: t("tools.optimization"),
});

const categoryColors: Record<string, string> = {
  hardware: "blue",
  assistant: "purple",
  network: "green",
  optimization: "orange",
};

function ThirdPartyToolCard({
  tool,
  initialInstalled,
  categoryLabels,
  customToolPath,
  onAddCustomTool,
  onRemoveCustomTool,
}: {
  tool: ThirdPartyTool;
  initialInstalled: boolean;
  categoryLabels: Record<string, string>;
  customToolPath?: string;
  onAddCustomTool?: (toolId: string, filePath: string) => void;
  onRemoveCustomTool?: (toolId: string) => void;
}) {
  const { t } = useTranslation();
  const [installed, setInstalled] = useState(initialInstalled);
  const [isAdding, setIsAdding] = useState(false);
  const toast = useDynamicIsland("wrench");

  const iconColor = useColorModeValue("gray.700", "#cccccc");
  const titleColor = useColorModeValue("gray.800", "#ffffff");
  const descColor = useColorModeValue("gray.500", "#ffffff");
  const { getActiveColor } = useThemeColor();

  const isCustomAdded = !!customToolPath;
  const isInstalled = installed || isCustomAdded;

  useEffect(() => {
    setInstalled(initialInstalled);
  }, [initialInstalled]);

  const getToolIcon = (toolId: string) => {
    switch (toolId) {
      case "memreduct":
        return Zap;
      case "optimizer":
        return TrendingUp;
      case "cpu-z":
        return Cpu;
      case "gpu-z":
        return Monitor;

      case "gamepp":
        return Bot;
      case "fxsound":
        return Volume2;
      case "msi-afterburner":
        return Monitor;
      case "geek":
        return Trash2;
      case "hwinfo":
        return Cpu;
      case "crystaldiskinfo":
        return HardDrive;
      case "core-temp":
        return Thermometer;
      case "aida64":
        return Activity;
      case "ddu":
        return Eraser;
      case "lossless-scaling":
        return Scaling;
      case "everything":
        return Search;
      case "dismpp":
        return Settings2;
      case "snipaste":
        return Scissors;
      case "powertoys":
        return Boxes;
      case "wiztree":
        return PieChart;
      case "7zip":
        return Archive;
      case "watt-toolkit":
        return Rocket;
      case "trafficmonitor":
        return Gauge;
      case "rtss":
        return LineChart;
      case "playnite":
        return Gamepad2;
      default:
        return Wrench;
    }
  };

  const toolIconImage = getToolIconImage(tool.id);
  const FallbackIcon = getToolIcon(tool.id);

  const handleRun = async () => {
    try {
      if (customToolPath) {
        await invoke("launch_game", { gamePath: customToolPath });
      } else {
        await invoke("run_tool", { toolId: tool.id });
      }
    } catch (error) {
      console.error("Failed to run tool:", error);
      toast({
        title: t("tools.messages.runFailed"),
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    }
  };

  const handleOpenWebsite = async () => {
    if (!tool.website_url) return;
    try {
      const { open } = await import("@tauri-apps/plugin-shell");
      await open(tool.website_url);
    } catch (error) {
      console.error("Failed to open website:", error);
    }
  };

  const handleClick = () => {
    if (isInstalled) {
      handleRun();
    } else {
      handleOpenWebsite();
    }
  };

  const handleCustomButtonClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isAdding) return;
    setIsAdding(true);
    try {
      const selectedPath = await invoke<string | null>("select_exe_file");
      if (selectedPath) {
        onAddCustomTool?.(tool.id, selectedPath);
        toast({
          title: t("tools.customAdded.addSuccess"),
          status: "success",
          duration: 2000,
          isClosable: true,
        });
      }
    } catch (error) {
      console.error("Failed to select file:", error);
      toast({
        title: t("tools.customAdded.addFailed"),
        status: "error",
        duration: 2000,
        isClosable: true,
      });
    } finally {
      setIsAdding(false);
    }
  };

  const handleRemoveCustom = (e: React.MouseEvent) => {
    e.stopPropagation();
    onRemoveCustomTool?.(tool.id);
    toast({
      title: t("tools.customAdded.removed"),
      status: "info",
      duration: 2000,
      isClosable: true,
    });
  };

  return (
    <LiquidGlassToolCard
      size="md"
      cursor="pointer"
      onClick={handleClick}
      position="relative"
    >
      {isInstalled && !isCustomAdded && (
        <Box position="absolute" top={3} right={3}>
          <Icon as={Circle} boxSize={3} fill="green.400" color="green.400" />
        </Box>
      )}

      {isCustomAdded && (
        <HStack position="absolute" top={2} right={2} spacing={1}>
          <Icon as={Circle} boxSize={3} fill="green.400" color="green.400" />
          <Tooltip label={t("tools.customAdded.remove")} placement="top">
            <IconButton
              aria-label={t("tools.customAdded.remove")}
              icon={<Icon as={X} boxSize={3} />}
              size="xs"
              variant="ghost"
              colorScheme="red"
              onClick={handleRemoveCustom}
            />
          </Tooltip>
        </HStack>
      )}

      <VStack align="start" spacing={3} h="full">
        <Flex
          h={12}
          w={12}
          align="center"
          justify="center"
          borderRadius="lg"
          bg={useColorModeValue("gray.100", "#222222")}
          overflow="hidden"
        >
          {toolIconImage ? (
            <Image
              src={toolIconImage}
              alt={tool.name}
              w="32px"
              h="32px"
              objectFit="contain"
              fallback={<Icon as={FallbackIcon} boxSize={6} color={iconColor} />}
            />
          ) : (
            <Icon as={FallbackIcon} boxSize={6} color={iconColor} />
          )}
        </Flex>
        <Box flex={1} w="full">
          <HStack justify="space-between" align="start" mb={1}>
            <Text fontSize="sm" fontWeight="semibold" color={titleColor}>
              {t(`tools.tools.${tool.id}`, tool.name)}
            </Text>
            <Badge
              colorScheme={categoryColors[tool.category] || "gray"}
              fontSize="xs"
              variant="subtle"
            >
              {categoryLabels[tool.category] || tool.category}
            </Badge>
          </HStack>
          <Text fontSize="xs" color={descColor} lineHeight="short" mb={2}>
            {t(`tools.descriptions.${tool.id}`, tool.description)}
          </Text>

          {!isInstalled && (
            <HStack spacing={1} color={getActiveColor()}>
              <Icon as={ExternalLink} boxSize={3} />
              <Text fontSize="xs">{t("tools.buttons.website")}</Text>
            </HStack>
          )}

          {isInstalled && (
            <HStack spacing={1} color="green.500">
              <Icon as={Play} boxSize={3} />
              <Text fontSize="xs">{t("tools.buttons.run")}</Text>
            </HStack>
          )}
        </Box>
      </VStack>

      {!isInstalled && (
        <Tooltip
          label={t("tools.customAdded.add")}
          placement="top"
        >
          <IconButton
            aria-label={t("tools.customAdded.add")}
            icon={<Icon as={Plus} boxSize={3} />}
            size="xs"
            position="absolute"
            bottom={3}
            right={3}
            borderRadius="full"
            variant="outline"
            colorScheme="gray"
            bg="transparent"
            isLoading={isAdding}
            isDisabled={isAdding}
            _hover={{
              bg: useColorModeValue("gray.100", "gray.700"),
            }}
            onClick={handleCustomButtonClick}
          />
        </Tooltip>
      )}
    </LiquidGlassToolCard>
  );
}

function OfficialToolSection({
  activeCategory,
}: {
  activeCategory: string;
}) {
  const { t } = useTranslation();
  const toast = useDynamicIsland("layers");
  const { getActiveColor, getContrastTextColor } = useThemeColor();
  const sectionTitleColor = useColorModeValue("gray.800", "#ffffff");
  const dividerColor = useColorModeValue("gray.200", "#333333");
  const iconColor = useColorModeValue("gray.700", "#cccccc");
  const titleColor = useColorModeValue("gray.800", "#ffffff");
  const descColor = useColorModeValue("gray.500", "#ffffff");
  const iconBg = useColorModeValue("gray.100", "#222222");

  // 官方推荐由管理端 recommendations.json 下发；拉取失败时回退内置默认列表
  const [items, setItems] = useState<OfficialRecommendation[]>(DEFAULT_OFFICIAL_RECOMMENDATIONS);
  // 本机自定义条目：添加后与后台列表合并展示，移除后仅影响本机
  const [customItems, setCustomItems] = useState<CustomRecommendation[]>([]);
  const { isOpen, onOpen, onClose } = useDisclosure();
  const [draft, setDraft] = useState({ name: "", desc: "", url: "", icon: "", cat: "other", recommended: true });
  // 一百多条一次性铺出来就是一堵墙：分类标签 + 板块内搜索 + 每 24 条展开一批
  const [recCat, setRecCat] = useState<string>("all");
  const [recQuery, setRecQuery] = useState("");
  const [recLimit, setRecLimit] = useState(REC_PAGE);
  // 这份列表到底来自线上还是内置兜底，界面必须讲清楚：以前拉不到就静默用兜底，
  // 管理端加完条目在客户端看不见，也分不清是没存上还是客户端没连上服务器。
  const [recFrom, setRecFrom] = useState<RemoteSourceState | null>(null);
  const [usingBuiltin, setUsingBuiltin] = useState(false);
  const [customSaveError, setCustomSaveError] = useState("");

  useEffect(() => {
    setRecLimit(REC_PAGE);
  }, [recCat, recQuery]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let onOnline = false;
      try {
        const list = await invoke<OfficialRecommendation[]>("get_recommendations");
        onOnline = Array.isArray(list) && list.length > 0;
        if (onOnline && !cancelled) setItems(list);
      } catch {
        onOnline = false;
      }
      if (cancelled) return;
      setUsingBuiltin(!onOnline);
      setRecFrom(await remoteSource("recommendations"));
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 读取本机自定义条目
  useEffect(() => {
    (async () => {
      try {
        const saved = await store.get<CustomRecommendation[]>(CUSTOM_RECOMMEND_KEY);
        if (Array.isArray(saved)) setCustomItems(saved.filter((x) => x && x.name && x.url));
      } catch {
        /* ignore */
      }
    })();
  }, []);

  const persistCustom = useCallback(async (next: CustomRecommendation[]) => {
    setCustomItems(next);
    try {
// 卡住不返回也要有个上限：不然弹窗永远关不掉，玩家只看到点了没反应
            await Promise.race([
              (async () => {
                await store.set(CUSTOM_RECOMMEND_KEY, next);
                await store.save();
              })(),
              new Promise((_, rej) => setTimeout(() => rej(new Error("写入本机设置超时")), 5000)),
            ]);

      setCustomSaveError("");
    } catch (e) {
      // 静默失败是这段最难查的地方：条目当场看得见，重启就没了
      setCustomSaveError(String((e as { message?: string })?.message || e));
    }
  }, []);

  const addCustom = useCallback(async () => {
    const name = draft.name.trim();
    const url = draft.url.trim();
    if (!name) {
      toast({ title: t("tools.customNameRequired") || "请填写名称", status: "warning", duration: 1600, isClosable: false });
      return;
    }
    if (!/^https?:\/\//i.test(url)) {
      toast({ title: t("tools.customUrlRequired") || "请填写以 http(s) 开头的链接", status: "warning", duration: 1800, isClosable: false });
      return;
    }
    const exists = (it: { url?: string }) => (it.url || "").replace(/\/+$/, "") === url.replace(/\/+$/, "");
    if (customItems.some(exists) || items.some(exists)) {
      toast({ title: t("tools.customDuplicated") || "这条链接已经在列表里了", status: "warning", duration: 1600, isClosable: false });
      return;
    }
    const next = [{ name, url, desc: draft.desc.trim(), icon: draft.icon.trim(), cat: draft.cat, recommended: draft.recommended }, ...customItems];
    await persistCustom(next);
    setDraft({ name: "", desc: "", url: "", icon: "", cat: "other", recommended: true });
    onClose();
  }, [draft, customItems, persistCustom, onClose, t, toast]);

  const removeCustom = useCallback(
    (url: string) => {
      void persistCustom(customItems.filter((x) => x.url !== url));
    },
    [customItems, persistCustom]
  );

  const openLink = (url: string) => {
    import("@tauri-apps/plugin-shell").then(({ open }) => {
      open(url);
    }).catch(() => {
      window.open(url, "_blank");
    });
  };

  // Official recommendation only shows when category is "all"
  if (activeCategory !== "all") return null;

  const kw = recQuery.trim().toLowerCase();
  const matchKw = (it: OfficialRecommendation) =>
    !kw || it.name.toLowerCase().includes(kw) || (it.desc || "").toLowerCase().includes(kw);
  // 本机条目不参与分类（用户没地方选分类），只跟着搜索词走
  const inCat = (it: { cat?: string }) => recCat === "all" || recCatOf(it.cat) === recCat;
  const merged: CustomRecommendation[] = [
    ...customItems.filter((it) => inCat(it) && matchKw(it)),
    ...items.filter((it) => inCat(it) && matchKw(it))
      .map((it) => ({ ...it, recommended: true })),
  ];
  const shown = merged.slice(0, recLimit);
  const rest = merged.length - shown.length;
  // 计数把本机条目一起算进去：只算线上那部分会让人以为"我加的那条不见了"
  const catCount = (c: string) => {
    const hit = (it: { cat?: string }) => (c === "all" ? true : recCatOf(it.cat) === c);
    return items.filter(hit).length + customItems.filter(hit).length;
  };

  return (
    <Box mb={8}>
      <HStack mb={3} spacing={3}>
        <Text fontSize={"lg"} fontWeight={"bold"} color={sectionTitleColor}>
          {t("tools.officialTools")}
        </Text>
        <Text fontSize={"2xs"} color={descColor} title={recFrom ? sourceLine({ ok: recFrom.ok, host: recFrom.host, last_ok_ms: recFrom.last_ok_ms, error: recFrom.error }) : ""}>
          {catCount("all")}
          {usingBuiltin
            ? t("tools.recSourceBuiltin") || "· 内置列表"
            : recFrom?.ok
              ? "· " + sourceLine({ ok: true, host: recFrom.host, last_ok_ms: recFrom.last_ok_ms })
              : ""}
        </Text>
        <Box flex={1} />
        <InputGroup size="sm" maxW={"240px"}>
          <InputLeftElement pointerEvents="none">
            <Icon as={Search} boxSize={3.5} color={iconColor} />
          </InputLeftElement>
          <Input
            pl={9}
            borderRadius="full"
            value={recQuery}
            onChange={(e) => setRecQuery(e.target.value)}
            placeholder={t("tools.recSearchPlaceholder")}
            aria-label={t("tools.recSearchPlaceholder")}
          />
        </InputGroup>
        <Tooltip label={t("tools.addCustomHint") || "添加自己的工具条目（仅保存在本机）"}>
          <Button
            size="xs"
            variant="ghost"
            color={getActiveColor()}
            onClick={onOpen}
            aria-label={t("tools.addCustomTool") || "添加工具"}
          >
            <Plus size={14} />
          </Button>
        </Tooltip>
      </HStack>
      {customSaveError && (
        <Text fontSize="2xs" color="tomato" mb={2}>
          {(t("tools.customSaveFailed") || "这条没能存到本机，重启后会丢：") + customSaveError}
        </Text>
      )}
      <Divider borderColor={dividerColor} mb={3}/>
      <HStack spacing={1.5} mb={4} flexWrap="wrap">
        {["all", ...REC_CATS].map((c) => {
          const n = catCount(c);
          if (c !== "all" && n === 0) return null;
          const on = recCat === c;
          return (
            <Button
              key={c}
              size="xs"
              variant="ghost"
              borderRadius="full"
              bg={on ? getActiveColor() : iconBg}
              color={on ? getContrastTextColor() : iconColor}
              onClick={() => setRecCat(c)}
            >
              {c === "all" ? t("tools.all") : t(`tools.recCat.${c}`)}
              <Text as="span" ml={1} fontSize={"2xs"} opacity={0.75}>
                {n}
              </Text>
            </Button>
          );
        })}
      </HStack>
      <Grid
        templateColumns="repeat(auto-fill, minmax(240px, 1fr))"
        gap={4}
        alignItems="stretch"
      >
        {shown.map((item) => {
          const iconSrc = recIconSrc(item.icon, getToolIconImage);
          const monogram = (
            <Text fontSize={"lg"} fontWeight={"bold"} color={iconColor} lineHeight={"1"}>
              {recMonogram(item.name)}
            </Text>
          );
          return (
          <LiquidGlassToolCard key={(customItems.some((c) => c.url === item.url) ? "本机:" : "线上:") + item.url} size={"md"} onClick={() => openLink(item.url)}>
            <VStack align={"start"} spacing={3} h="full">
              <Flex
                h={12}
                w={12}
                align={"center"}
                justify={"center"}
                borderRadius={"lg"}
                bg={iconBg}
                overflow={"hidden"}
              >
                {iconSrc ? (
                  <Image
                    src={iconSrc}
                    alt={item.name}
                    w={"32px"}
                    h={"32px"}
                    objectFit={"contain"}
                    fallback={monogram}
                  />
                ) : (
                  monogram
                )}
              </Flex>
              <Box flex={1} w={"full"}>
                <HStack justify={"space-between"} align={"start"} mb={1}>
                  <Text fontSize={"sm"} fontWeight={"semibold"} color={titleColor} noOfLines={1}>
                    {item.name}
                  </Text>
                  {item.recommended && (
                    <Badge fontSize={"xs"} variant={"subtle"} color={getActiveColor()} bg={`${getActiveColor()}20`}>
                      {t("tools.recommended")}
                    </Badge>
                  )}
                </HStack>
                <Text fontSize={"xs"} color={descColor} lineHeight={"short"}>
                  {resolveToolDesc(item.desc, t)}
                </Text>
              </Box>
              {customItems.some((c) => c.url === item.url) && (
                <HStack spacing={1} alignSelf={"flex-end"}>
                  <Tooltip label={t("tools.removeCustom") || "移除本机条目"}>
                    <IconButton
                      aria-label="remove"
                      size="xs"
                      variant="ghost"
                      icon={<X size={12} />}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeCustom(item.url);
                      }}
                    />
                  </Tooltip>
                </HStack>
              )}
            </VStack>
          </LiquidGlassToolCard>
          );
        })}
      </Grid>
      {!merged.length && (
        <Text fontSize={"sm"} color={descColor} mt={4}>
          {t("tools.recNoMatch")}
        </Text>
      )}
      {rest > 0 && (
        <Flex justify="center" mt={5}>
          <Button
            size="sm"
            variant="ghost"
            borderRadius="full"
            color={getActiveColor()}
            border="1px solid"
            borderColor={`${getActiveColor()}50`}
            onClick={() => setRecLimit((n) => n + REC_PAGE)}
          >
            {t("tools.recShowMore")} · {rest}
          </Button>
        </Flex>
      )}

      <Modal isOpen={isOpen} onClose={onClose} isCentered size="md">
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>{t("tools.addCustomTool") || "添加工具"}</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <VStack spacing={4} align="stretch">
              <FormControl isRequired>
                <FormLabel fontSize="sm">{t("tools.customName") || "程序名"}</FormLabel>
                <Input
                  size="sm"
                  value={draft.name}
                  onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                  placeholder={t("tools.customNamePlaceholder") || "例如 我的工具"}
                />
              </FormControl>
              <FormControl isRequired>
                <FormLabel fontSize="sm">{t("tools.customUrl") || "链接"}</FormLabel>
                <Input
                  size="sm"
                  value={draft.url}
                  onChange={(e) => setDraft((d) => ({ ...d, url: e.target.value }))}
                  placeholder="https://example.com/"
                />
              </FormControl>
              <FormControl>
                <FormLabel fontSize="sm">{t("tools.customCat") || "分类"}</FormLabel>
                <Select
                  size="sm"
                  value={draft.cat}
                  onChange={(e) => setDraft((d) => ({ ...d, cat: e.target.value }))}
                >
                  {REC_CATS.map((c) => (
                    <option key={c} value={c}>{t(`tools.recCat.${c}`)}</option>
                  ))}
                </Select>
              </FormControl>
              <FormControl>
                <FormLabel fontSize="sm">{t("tools.customDesc") || "简介"}</FormLabel>
                <Textarea
                  size="sm"
                  rows={2}
                  value={draft.desc}
                  onChange={(e) => setDraft((d) => ({ ...d, desc: e.target.value }))}
                  placeholder={t("tools.customDescPlaceholder") || "一句话说明用途"}
                />
              </FormControl>
              <FormControl>
                <FormLabel fontSize="sm">{t("tools.customIcon") || "图标"}</FormLabel>
                <Input
                  size="sm"
                  value={draft.icon}
                  onChange={(e) => setDraft((d) => ({ ...d, icon: e.target.value }))}
                  placeholder={t("tools.customIconPlaceholder") || "图片链接，或内置图标 id（可留空）"}
                />
              </FormControl>
              <FormControl display="flex" alignItems="center" justifyContent="space-between">
                <FormLabel fontSize="sm" mb={0}>
                  {t("tools.customRecommended") || "显示推荐标签"}
                </FormLabel>
                <Switch
                  isChecked={draft.recommended}
                  onChange={(e) => setDraft((d) => ({ ...d, recommended: e.target.checked }))}
                />
              </FormControl>
            </VStack>
          </ModalBody>
          <ModalFooter gap={2}>
            <Button size="sm" variant="ghost" onClick={onClose}>
              {t("common.cancel") || "取消"}
            </Button>
            <Button size="sm" colorScheme="blue" onClick={addCustom}>
              {t("common.confirm") || "确定"}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </Box>
  );
}
function ThirdPartyToolSection({
  title,
  activeCategory,
  categoryLabels,
}: {
  title: string;
  activeCategory: string;
  categoryLabels: Record<string, string>;
}) {
  const { tools, initTools } = useAppStartup();
  const [customToolPaths, setCustomToolPaths] = useState<Record<string, string>>({});

  const sectionTitleColor = useColorModeValue("gray.800", "#ffffff");
  const dividerColor = useColorModeValue("gray.200", "#333333");

  useEffect(() => {
    if (tools.length === 0) {
      initTools();
    }
  }, []);

  useEffect(() => {
    const loadCustomTools = async () => {
      try {
        const savedTools = await store.get<Record<string, string>>(CUSTOM_TOOLS_KEY);
        if (savedTools && typeof savedTools === "object") {
          setCustomToolPaths(savedTools);
        }
      } catch (error) {
        console.error("Failed to load custom tools:", error);
      }
    };
    loadCustomTools();
  }, []);

  const addCustomTool = useCallback(async (toolId: string, filePath: string) => {
    setCustomToolPaths((prev) => {
      const newPaths = { ...prev, [toolId]: filePath };
      store.set(CUSTOM_TOOLS_KEY, newPaths);
      store.save();
      return newPaths;
    });
  }, []);

  const removeCustomTool = useCallback(async (toolId: string) => {
    setCustomToolPaths((prev) => {
      const newPaths = { ...prev };
      delete newPaths[toolId];
      store.set(CUSTOM_TOOLS_KEY, newPaths);
      store.save();
      return newPaths;
    });
  }, []);

  const filteredTools =
    activeCategory === "all"
      ? tools
      : tools.filter((tool) => tool.category === activeCategory);

  const sortedTools = [...filteredTools].sort((a, b) => {
    const aInstalled = customToolPaths[a.id] ? 1 : 0;
    const bInstalled = customToolPaths[b.id] ? 1 : 0;
    return bInstalled - aInstalled;
  });

  if (filteredTools.length === 0) return null;

  return (
    <Box mb={8}>
      <HStack mb={4} spacing={3}>
        <Text fontSize="lg" fontWeight="bold" color={sectionTitleColor}>
          {title}
        </Text>
        <Badge fontSize="xs" colorScheme="gray">
          {filteredTools.length}
        </Badge>
      </HStack>
      <Divider borderColor={dividerColor} mb={4} />
      <Grid
        templateColumns="repeat(auto-fill, minmax(240px, 1fr))"
        gap={4}
        alignItems="stretch"
      >
        {sortedTools.map((tool) => (
          <ThirdPartyToolCard 
            key={tool.id} 
            tool={tool} 
            initialInstalled={!!customToolPaths[tool.id]} 
            categoryLabels={categoryLabels}
            customToolPath={customToolPaths[tool.id]}
            onAddCustomTool={addCustomTool}
            onRemoveCustomTool={removeCustomTool}
          />
        ))}
      </Grid>
    </Box>
  );
}

/* ============ 外设驱动：左侧独立栏目，点击品牌卡片用系统浏览器打开驱动页 ============ */

/** 品牌首字母兜底图标的色板（按 id 稳定取色） */
const DRIVER_COLOR_PALETTE = [
  "#4F6EF2",
  "#7C5CFC",
  "#0EA5E9",
  "#10B981",
  "#F59E0B",
  "#EF4444",
  "#EC4899",
  "#14B8A6",
];

function brandInitialColor(id: string) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return DRIVER_COLOR_PALETTE[h % DRIVER_COLOR_PALETTE.length];
}

function PeripheralDriverCard({ driver }: { driver: PeripheralDriver }) {
  const { t } = useTranslation();
  const { src } = usePeripheralDriverIcon(driver.icon);
  const iconBoxBg = useColorModeValue("gray.100", "#222222");
  const nameColor = useColorModeValue("gray.800", "#ffffff");
  const descColor = useColorModeValue("gray.500", "#999999");
  const kind = driver.kind === "download" ? "download" : "online";
  const fallbackBg = brandInitialColor(driver.id);

  return (
    <LiquidGlassToolCard size="md" onClick={() => openDriverLink(driver)}>
      <VStack align="start" spacing={3} h="full">
        <Flex h={12} w={12} align="center" justify="center" borderRadius="lg" bg={iconBoxBg} overflow="hidden">
          {src ? (
            <img loading="lazy" src={src} alt={driver.name} style={{ width: 28, height: 28, objectFit: "contain" }}  />
          ) : (
            <Box
              w={7}
              h={7}
              borderRadius="md"
              bg={fallbackBg}
              color="white"
              display="flex"
              alignItems="center"
              justifyContent="center"
              fontSize="sm"
              fontWeight="bold"
            >
              {driver.name.slice(0, 1)}
            </Box>
          )}
        </Flex>
        <Text fontWeight="bold" fontSize="sm" color={nameColor} noOfLines={1}>
          {driver.name}
        </Text>
        <Flex justify="space-between" align="center" w="full">
          <Badge fontSize="xs" colorScheme={kind === "online" ? "green" : "blue"}>
            {t(`tools.driverKind.${kind}`)}
          </Badge>
          <Icon as={ExternalLink} boxSize={3.5} color={descColor} />
        </Flex>
      </VStack>
    </LiquidGlassToolCard>
  );
}

function PeripheralDriverSection() {
  const { t } = useTranslation();
  const { drivers, loading } = usePeripheralDrivers();
  const sectionTitleColor = useColorModeValue("gray.800", "#ffffff");
  const dividerColor = useColorModeValue("gray.200", "#333333");
  const subTextColor = useColorModeValue("gray.500", "#999999");

  return (
    <Box>
      <HStack mb={2} spacing={3}>
        <Text fontSize="lg" fontWeight="bold" color={sectionTitleColor}>
          {t("tools.peripheralDrivers")}
        </Text>
        {drivers.length > 0 && (
          <Badge fontSize="xs" colorScheme="gray">
            {drivers.length}
          </Badge>
        )}
      </HStack>
      <Text fontSize="sm" color={subTextColor} mb={4}>
        {t("tools.peripheralDriversDesc")}
      </Text>
      <Divider borderColor={dividerColor} mb={4} />

      {loading && drivers.length === 0 ? (
        <Text fontSize="sm" color={subTextColor}>
          {t("tools.peripheralDriversLoading")}
        </Text>
      ) : (
        <Grid templateColumns="repeat(auto-fill, minmax(240px, 1fr))" gap={4} alignItems="stretch">
          {drivers.map((driver) => (
            <PeripheralDriverCard key={driver.id} driver={driver} />
          ))}
        </Grid>
      )}
    </Box>
  );
}

export default function ToolsPage() {
  const { t } = useTranslation();
  const headingColor = useColorModeValue("gray.900", "#ffffff");
  const adaptiveTitle = useAdaptiveTextColor();
  const { config } = useThemeColor();

  const categoryLabels = getCategoryLabels(t);


  const [activeSection, setActiveSection] = useState<"community" | "official" | "thirdparty" | "peripherals">("official");

  // 商店版隐藏工具箱的全部栏目：四个栏目均为第三方软件获取入口
  // （官方推荐外链下载站、社区工具 GitCode 下载、第三方工具安装包、外设驱动跳转）
  const menuItems = IS_STORE_BUILD
    ? []
    : [
        { key: "official" as const, label: t("tools.officialTools"), icon: Rocket },
        { key: "community" as const, label: t("tools.community.title"), icon: Boxes },
        { key: "thirdparty" as const, label: t("tools.thirdpartyTools"), icon: Wrench },
        { key: "peripherals" as const, label: t("tools.peripheralDrivers"), icon: MousePointer },
      ];

  return (
    <Flex gap={6} pt={8}>
      {!IS_STORE_BUILD && (
        <Box w="180px" flexShrink={0} position="sticky" top={8} alignSelf="flex-start">
          <VStack spacing={0.5} align="stretch">
            {menuItems.map((item) => (
              <LiquidGlassMenuItem
                key={item.key}
                isActive={activeSection === item.key}
                onClick={() => setActiveSection(item.key)}
                icon={item.icon}
              >
                {item.label}
              </LiquidGlassMenuItem>
            ))}
          </VStack>
        </Box>
      )}
      <Box
        flex={1}
        overflowY="auto"
        overflowX="hidden"
        sx={{
          "&::-webkit-scrollbar": {
            width: "6px",
          },
          "&::-webkit-scrollbar-track": {
            background: "transparent",
            margin: "10px 0",
          },
          "&::-webkit-scrollbar-thumb": {
            background: config.primaryColor,
            borderRadius: "3px",
            minHeight: "40px",
          },
          "&::-webkit-scrollbar-thumb:hover": {
            background: config.primaryColor,
            opacity: 0.8,
            filter: "brightness(0.9)",
          },
        }}
      >
        <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow} mb={6}>
          {t("tools.title")}
        </Heading>

        {/* 三个栏目常驻挂载，切换标签只隐藏不卸载，避免每次进入时工具列表/图标/社区数据重新加载 */}
        {!IS_STORE_BUILD && (
          <>
            <Box display={activeSection === "official" ? "block" : "none"}>
              <OfficialToolSection activeCategory="all" />
            </Box>

            <Box display={activeSection === "community" ? "block" : "none"}>
              <CommunityToolSection />
            </Box>

            <Box display={activeSection === "thirdparty" ? "block" : "none"}>
              <ThirdPartyToolSection
                title={t("tools.thirdpartyTools")}
                activeCategory="all"
                categoryLabels={categoryLabels}
              />
            </Box>

            <Box display={activeSection === "peripherals" ? "block" : "none"}>
              <PeripheralDriverSection />
            </Box>
          </>
        )}

      </Box>
    </Flex>
  );
}
