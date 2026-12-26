// 自 SettingsPage.tsx 拆出：通用设置分组（含导航栏排序拖拽的 SortableNavItem 与竖直方向限制）
import { Box, HStack, Text, Badge, VStack, Divider, useColorModeValue, Button, Input, Tooltip, SimpleGrid } from "@chakra-ui/react";
import { asset } from "@/lib/asset-path";
import { SPLASH_STYLE_KEY, SPLASH_STYLE_OPTIONS, isSplashStyle, type SplashStyle } from "@/components/SplashScreen";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import { LuX, LuRotateCcw } from "react-icons/lu";
import { useState, useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useBackground } from "@/contexts/background-context";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useAccentText } from "./accent-text";
import { IS_STORE_BUILD, IS_DEMO_BUILD } from "@/lib/build-flags";
import { hexToRgba } from "@/lib/color-utils";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { ThemeSwitch } from "@/components/special/theme-switch";
import { CustomSelect } from "@/components/special/custom-select";
import { invoke } from "@tauri-apps/api/core";
import { useUpdate } from "@/contexts/update-context";
import { DndContext, closestCenter, PointerSensor, KeyboardSensor, useSensor, useSensors, DragEndEvent, type Modifier, } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy, } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical } from "lucide-react";
import { store } from "@/lib/store";
import { SYSTEM_LANG, systemLang } from "@/lib/i18n";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";

/** 限制导航栏拖拽只能沿竖直方向移动，禁止左右（向右）拖动 */
const restrictToVerticalAxis: Modifier = ({ transform }) => ({
  ...transform,
  x: 0,
});


function SortableNavItem({
  id,
  label,
  visible,
  onToggle,
  dragHandleColor,
  labelColor,
  dragBg,
}: {
  id: string;
  label: string;
  visible: boolean;
  onToggle: () => void;
  dragHandleColor: string;
  labelColor: string;
  dragBg: string;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.8 : 1,
    zIndex: isDragging ? 10 : 1,
    background: isDragging ? dragBg : undefined,
    borderRadius: isDragging ? "md" : undefined,
  };

  return (
    <Box ref={setNodeRef} style={style}>
      <Divider />
      <HStack justify="space-between" py={2} pl={1}>
        <HStack spacing={2} flex={1}>
          <Box
            cursor="grab"
            color={dragHandleColor}
            _hover={{ color: labelColor }}
            _active={{ cursor: "grabbing" }}
            {...attributes}
            {...listeners}
            display="flex"
            alignItems="center"
          >
            <GripVertical size={16} />
          </Box>
          <Text fontSize="sm" color={labelColor} fontWeight="medium">
            {label}
          </Text>
        </HStack>
        <ThemeSwitch
          size="md"
          isChecked={visible}
          onChange={onToggle}
        />
      </HStack>
    </Box>
  );
}

function GeneralSettings() {
  const { t, i18n } = useTranslation();
  const toast = useDynamicIsland("settings");
  const { config, getContrastTextColor, getActiveColor } = useThemeColor();
  const { liquidGlassEnabled, liquidGlassBlur } = useBackground();
  // 模糊立即生效
  const effectiveBlur = liquidGlassEnabled ? liquidGlassBlur : 0;

  const [language, setLanguage] = useState(
    () => localStorage.getItem("i18nextLng") || "system"
  );
  const [todayPopularityEnabled, setTodayPopularityEnabled] = useState(true);
  const [announcementEnabled, setAnnouncementEnabled] = useState(true);
  const [randomQuoteEnabled, setRandomQuoteEnabled] = useState(true);
  const [gameLauncherEnabled, setGameLauncherEnabled] = useState(true);
  const [homeHardwareModelEnabled, setHomeHardwareModelEnabled] = useState(true);
  const [gameWinKeyCardEnabled, setGameWinKeyCardEnabled] = useState(true);
  const [gameModeEnabled, setGameModeEnabled] = useState(true);
  const [searchBarEnabled, setSearchBarEnabled] = useState(true);
  const [feedbackEnabled, setFeedbackEnabled] = useState(true);
  const [qqGroupCardEnabled, setQqGroupCardEnabled] = useState(true);
  const [docsCardEnabled, setDocsCardEnabled] = useState(true);
  const [randomImageEnabled, setRandomImageEnabled] = useState(true);
  const [moodCardEnabled, setMoodCardEnabled] = useState(true);
  const [homeUsername, setHomeUsername] = useState("");
  const [splashLogo, setSplashLogo] = useState<string | null>(null);
  // 启动页加载动画样式（v13.2.0 新增多种，默认极光）
  const [splashStyle, setSplashStyle] = useState<SplashStyle>("aurora");
  const [closeBehavior, setCloseBehavior] = useState<string>(() => {
    return localStorage.getItem("lunathbox_close_behavior") || "ask";
  });
  const [sidebarShowLabel, setSidebarShowLabel] = useState(false);
  const [navVisibility, setNavVisibility] = useState<Record<string, boolean>>({});
  const [navPosition, setNavPosition] = useState<"left" | "top">("left");
  const NAV_ORDER_KEY = "lunathbox_nav_order";
  const defaultNavOrder = ["/notice", "/hardware", "/tools", "/builtin-tools", "/optimization", "/music", "/wallpaper-engine", "/steam", "/epic-free", "/custom"];
  const [navOrder, setNavOrder] = useState<string[]>(defaultNavOrder);
  const navSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const dragHandleColor = useColorModeValue("gray.500", "gray.400");
  const sortableDragBg = useColorModeValue("blue.50", "rgba(59,130,246,0.1)");
  const [autoStart, setAutoStart] = useState(false);
  const [autoStartLoading, setAutoStartLoading] = useState(true);
  const [minimizedStart, setMinimizedStart] = useState(false);
  // 开机启动内容："full" = 完整版主程序；"downloader" = 仅分体式下载器小窗
  // v13：新增「仅在线音乐」——开机只拉起独立音乐窗口，主界面不显示
  const [autoStartMode, setAutoStartMode] = useState<"full" | "downloader" | "music">("full");

  // 社区工具下载位置：原版（NexBox）会往「下载」里建 nxbox / NexBox 文件夹，
  // 二改版统一放到 LunathBox\社区工具，并且这里提供"改路径 / 恢复默认 / 干脆不建子文件夹"三条出口。
  const [communityDir, setCommunityDir] = useState<string>("");
  const [communityNoFolder, setCommunityNoFolder] = useState(false);
  // 老版本遗留在「下载」里的 nxbox / NexBox 目录：只在用户点击按钮时手动整理，不在启动时自动搬移
  const [legacyDirs, setLegacyDirs] = useState<string[]>([]);
  const [legacyBusy, setLegacyBusy] = useState(false);
  const legacyWarnColor = useColorModeValue("orange.700", "amber.400");
  useEffect(() => {
    (async () => {
      try {
        const [dir, noFolder, legacy] = await Promise.all([
          invoke<string>("get_community_download_dir"),
          invoke<boolean>("get_community_download_no_folder"),
          invoke<string[]>("get_legacy_download_dirs").catch(() => [] as string[]),
        ]);
        setCommunityDir(dir || "");
        setCommunityNoFolder(!!noFolder);
        setLegacyDirs(Array.isArray(legacy) ? legacy : []);
      } catch {
        /* 拿不到就不显示路径，不影响其它设置项 */
      }
    })();
  }, []);
  const handleMergeLegacyDirs = async () => {
    setLegacyBusy(true);
    try {
      const rep = await invoke<{
        merged: string[];
        removed_empty: string[];
        failed: string[];
        moved_items: number;
        target: string;
      }>("merge_legacy_download_dirs");
      const stillThere = await invoke<string[]>("get_legacy_download_dirs").catch(() => [] as string[]);
      setLegacyDirs(Array.isArray(stillThere) ? stillThere : []);
      const dir = await invoke<string>("get_community_download_dir");
      setCommunityDir(dir || "");
      const desc = t(
        "settings.generalSettings.legacyDirResult",
        "改名合并 {merged} 个，删掉空目录 {empty} 个，搬移 {items} 项，未处理 {failed} 个"
      )
        .replace("{{merged}}", String(rep.merged?.length || 0))
        .replace("{{empty}}", String(rep.removed_empty?.length || 0))
        .replace("{{items}}", String(rep.moved_items || 0))
        .replace("{{failed}}", String(rep.failed?.length || 0));
      toast({
        title: t("settings.generalSettings.legacyDirDone", "旧下载目录已整理"),
        description: (rep.failed?.length ? rep.failed.join(t("common.semicolon")) : desc) + (rep.target ? `\n${rep.target}` : ""),
        status: rep.failed?.length ? "warning" : "success",
        duration: 3500,
        isClosable: true,
      });
    } catch (e) {
      toast({
        title: t("settings.generalSettings.legacyDirFailed", "整理旧目录失败"),
        description: String(e),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      setLegacyBusy(false);
    }
  };
  const handlePickCommunityDir = async () => {
    try {
      const dir = await invoke<string | null>("pick_community_download_dir");
      if (!dir) return;
      await invoke<string>("set_community_download_dir", { dir });
      setCommunityDir(dir);
      setCommunityNoFolder(false);
      toast({ title: t("settings.generalSettings.communityDirChanged", "社区工具下载位置已更改"), description: dir, status: "success", duration: 2000, isClosable: true });
    } catch (e) {
      toast({ title: t("settings.generalSettings.communityDirFailed", "更改下载位置失败"), description: String(e), status: "error", duration: 3000, isClosable: true });
    }
  };
  const handleResetCommunityDir = async () => {
    try {
      const dir = await invoke<string>("reset_community_download_dir");
      setCommunityDir(dir || "");
      toast({ title: t("settings.generalSettings.communityDirReset", "已恢复默认下载位置"), description: dir, status: "info", duration: 2000, isClosable: true });
    } catch (e) {
      toast({ title: t("settings.generalSettings.communityDirFailed", "更改下载位置失败"), description: String(e), status: "error", duration: 3000, isClosable: true });
    }
  };
  const handleCommunityNoFolderToggle = async (on: boolean) => {
    try {
      const dir = await invoke<string>("set_community_download_no_folder", { enabled: on });
      setCommunityNoFolder(on);
      setCommunityDir(dir || "");
    } catch (e) {
      toast({ title: t("settings.generalSettings.communityDirFailed", "更改下载位置失败"), description: String(e), status: "error", duration: 3000, isClosable: true });
    }
  };
  const { autoUpdateEnabled, setAutoUpdateEnabled } = useUpdate();
  const adaptiveTitle = useAdaptiveTextColor();
  const labelColor = useColorModeValue("gray.800", "white");
  const subLabelColor = useColorModeValue("gray.600", "gray.300");
  const themeActiveColor = getActiveColor();
  const accentText = useAccentText();
  const segmentBg = useColorModeValue("gray.100", "#26282f");
  const cardBorder = useColorModeValue("gray.200", "#333333");
  const inputBg = useColorModeValue("white", "#1a1a1a");
  const inputBorder = useColorModeValue("gray.200", "#333333");
  const splashLogoHoverBorder = useColorModeValue("blue.400", "blue.300");
  const segmentedControlBg = useColorModeValue(
    liquidGlassEnabled ? "rgba(255,255,255,0.24)" : "rgba(255,255,255,0.78)",
    liquidGlassEnabled ? "rgba(18,18,18,0.34)" : "rgba(18,18,18,0.58)"
  );
  const segmentedControlBorder = useColorModeValue(
    liquidGlassEnabled ? "rgba(255,255,255,0.34)" : "rgba(255,255,255,0.72)",
    liquidGlassEnabled ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.08)"
  );
  const segmentedControlHoverBg = useColorModeValue(
    liquidGlassEnabled ? "rgba(255,255,255,0.18)" : "rgba(255,255,255,0.96)",
    liquidGlassEnabled ? "rgba(255,255,255,0.08)" : "rgba(255,255,255,0.08)"
  );
  const segmentedControlShadow = useColorModeValue(
    liquidGlassEnabled ? "0 16px 34px rgba(15, 23, 42, 0.14)" : "0 10px 30px rgba(15, 23, 42, 0.08)",
    liquidGlassEnabled ? "0 18px 38px rgba(0, 0, 0, 0.28)" : "0 12px 30px rgba(0, 0, 0, 0.24)"
  );
  const segmentedActiveBg = useColorModeValue(
    `linear-gradient(135deg, ${hexToRgba(config.primaryColor, liquidGlassEnabled ? 0.26 : 0.2)} 0%, ${hexToRgba(config.primaryColor, liquidGlassEnabled ? 0.42 : 0.34)} 100%)`,
    `linear-gradient(135deg, ${hexToRgba(config.primaryColor, liquidGlassEnabled ? 0.38 : 0.32)} 0%, ${hexToRgba(config.primaryColor, liquidGlassEnabled ? 0.24 : 0.18)} 100%)`
  );
  const segmentedActiveBorder = useColorModeValue(
    hexToRgba(config.primaryColor, liquidGlassEnabled ? 0.34 : 0.28),
    hexToRgba(config.primaryColor, liquidGlassEnabled ? 0.5 : 0.42)
  );
  const segmentedActiveShadow = useColorModeValue(
    `0 10px 24px ${hexToRgba(config.primaryColor, liquidGlassEnabled ? 0.22 : 0.18)}`,
    `0 12px 28px ${hexToRgba(config.primaryColor, liquidGlassEnabled ? 0.3 : 0.24)}`
  );
  const segmentedActiveOverlayGradient = useColorModeValue(
    liquidGlassEnabled
      ? "linear(to-b, rgba(255,255,255,0.5), rgba(255,255,255,0.12))"
      : "linear(to-b, rgba(255,255,255,0.42), rgba(255,255,255,0.08))",
    liquidGlassEnabled
      ? "linear(to-b, rgba(255,255,255,0.22), rgba(255,255,255,0.03))"
      : "linear(to-b, rgba(255,255,255,0.16), rgba(255,255,255,0.02))"
  );
  const segmentedContainerGlow = useColorModeValue(
    hexToRgba(config.primaryColor, liquidGlassEnabled ? 0.14 : 0.08),
    hexToRgba(config.primaryColor, liquidGlassEnabled ? 0.18 : 0.1)
  );
  const segmentedGlassSheen = useColorModeValue(
    "linear-gradient(135deg, rgba(255,255,255,0.58) 0%, rgba(255,255,255,0.08) 52%, rgba(255,255,255,0.02) 100%)",
    "linear-gradient(135deg, rgba(255,255,255,0.12) 0%, rgba(255,255,255,0.04) 52%, rgba(255,255,255,0.01) 100%)"
  );
  const segmentedActiveText = getContrastTextColor();

  useEffect(() => {
    const savedLang = localStorage.getItem("i18nextLng") || "system";
    setLanguage(savedLang);

    (async () => {
      // 今日人气
      let v = await store.get<boolean>("lunathbox_today_popularity_enabled");
      if (v !== null && v !== undefined) {
        setTodayPopularityEnabled(v);
      } else {
        const ls = localStorage.getItem("lunathbox_today_popularity_enabled");
        if (ls !== null) setTodayPopularityEnabled(ls === "true");
      }

      // 公告
      v = await store.get<boolean>("lunathbox_announcement_enabled");
      if (v !== null && v !== undefined) {
        setAnnouncementEnabled(v);
      } else {
        const ls = localStorage.getItem("lunathbox_announcement_enabled");
        if (ls !== null) setAnnouncementEnabled(ls === "true");
      }

      // 随机引用
      v = await store.get<boolean>("lunathbox_random_quote_enabled");
      if (v !== null && v !== undefined) {
        setRandomQuoteEnabled(v);
      } else {
        const ls = localStorage.getItem("lunathbox_random_quote_enabled");
        if (ls !== null) setRandomQuoteEnabled(ls === "true");
      }

      // 搜索栏
      v = await store.get<boolean>("lunathbox_search_bar_enabled");
      if (v !== null && v !== undefined) {
        setSearchBarEnabled(v);
      } else {
        const ls = localStorage.getItem("lunathbox_search_bar_enabled");
        if (ls !== null) setSearchBarEnabled(ls === "true");
      }

      // 游戏启动器
      v = await store.get<boolean>("lunathbox_game_launcher_enabled");
      if (v !== null && v !== undefined) {
        setGameLauncherEnabled(v);
      } else {
        const ls = localStorage.getItem("lunathbox_game_launcher_enabled");
        if (ls !== null) setGameLauncherEnabled(ls === "true");
      }

      // 硬件模型
      v = await store.get<boolean>("lunathbox_home_hardware_model_enabled");
      if (v !== null && v !== undefined) {
        setHomeHardwareModelEnabled(v);
      } else {
        const ls = localStorage.getItem("lunathbox_home_hardware_model_enabled");
        if (ls !== null) setHomeHardwareModelEnabled(ls === "true");
      }

      // 游戏时禁用 Win 键卡片显示（store 持久化，默认显示）
      v = await store.get<boolean>("lunathbox_game_win_key_card_enabled");
      if (v !== null && v !== undefined) {
        setGameWinKeyCardEnabled(v);
      } else {
        const ls = localStorage.getItem("lunathbox_game_win_key_card_enabled");
        if (ls !== null) setGameWinKeyCardEnabled(ls === "true");
      }

      // 游戏模式（顶栏切换条）显示开关（store 持久化，默认显示）
      v = await store.get<boolean>("lunathbox_game_mode_enabled");
      if (v !== null && v !== undefined) {
        setGameModeEnabled(v);
      } else {
        const ls = localStorage.getItem("lunathbox_game_mode_enabled");
        if (ls !== null) setGameModeEnabled(ls === "true");
      }

      // 反馈
      v = await store.get<boolean>("lunathbox_feedback_enabled");
      if (v !== null && v !== undefined) {
        setFeedbackEnabled(v);
      } else {
        const ls = localStorage.getItem("lunathbox_feedback_enabled");
        if (ls !== null) setFeedbackEnabled(ls === "true");
      }

      // 官方QQ群卡片
      v = await store.get<boolean>("lunathbox_qq_group_card_enabled");
      if (v !== null && v !== undefined) {
        setQqGroupCardEnabled(v);
      } else {
        const ls = localStorage.getItem("lunathbox_qq_group_card_enabled");
        if (ls !== null) setQqGroupCardEnabled(ls === "true");
      }

      // 使用文档卡片
      v = await store.get<boolean>("lunathbox_docs_card_enabled");
      if (v !== null && v !== undefined) {
        setDocsCardEnabled(v);
      } else {
        const ls = localStorage.getItem("lunathbox_docs_card_enabled");
        if (ls !== null) setDocsCardEnabled(ls === "true");
      }

      // 主页随机图片卡片显示（store 持久化，默认开启）
      v = await store.get<boolean>("lunathbox_random_image_enabled");
      if (v !== null && v !== undefined) {
        setRandomImageEnabled(v);
      } else {
        const ls = localStorage.getItem("lunathbox_random_image_enabled");
        if (ls !== null) setRandomImageEnabled(ls === "true");
      }

      // 主页心境卡片显示（store 持久化，默认开启）
      v = await store.get<boolean>("lunathbox_mood_card_enabled");
      if (v !== null && v !== undefined) {
        setMoodCardEnabled(v);
      } else {
        const ls = localStorage.getItem("lunathbox_mood_card_enabled");
        if (ls !== null) setMoodCardEnabled(ls === "true");
      }

      // 标题用户名（空 = 使用系统用户名）
      const uname = await store.get<string>("lunathbox_home_username");
      if (uname !== null && uname !== undefined) {
        setHomeUsername(uname);
      } else {
        const ls = localStorage.getItem("lunathbox_home_username");
        if (ls !== null) setHomeUsername(ls);
      }

      // 侧边栏标签
      v = await store.get<boolean>("lunathbox_sidebar_show_label");
      if (v !== null && v !== undefined) {
        setSidebarShowLabel(v);
      } else {
        const ls = localStorage.getItem("lunathbox_sidebar_show_label");
        if (ls !== null) setSidebarShowLabel(ls === "true");
      }

      // 导航位置
      const nv = await store.get<string>("lunathbox_nav_position");
      if (nv === "top" || nv === "left") {
        setNavPosition(nv);
      } else {
        const ls = localStorage.getItem("lunathbox_nav_position");
        if (ls === "top") setNavPosition("top");
      }

      // 关闭行为
      const cb = await store.get<string>("lunathbox_close_behavior");
      if (cb) {
        setCloseBehavior(cb);
      } else {
        const ls = localStorage.getItem("lunathbox_close_behavior");
        if (ls) setCloseBehavior(ls);
      }

      // 启动 Logo
      const logo = await store.get<string>("lunathbox_splash_logo");
      if (logo) {
        setSplashLogo(logo);
      } else {
        const ls = localStorage.getItem("lunathbox_splash_logo");
        if (ls) setSplashLogo(ls);
      }

      // 启动页加载动画样式：优先 store，其次 localStorage
      const style = await store.get<string>(SPLASH_STYLE_KEY);
      if (isSplashStyle(style)) {
        setSplashStyle(style);
      } else {
        const ls = localStorage.getItem(SPLASH_STYLE_KEY);
        if (isSplashStyle(ls)) setSplashStyle(ls);
      }

      // 导航可见性
      const visibilityMap: Record<string, boolean> = {};
      for (const p of ["/notice", "/hardware", "/tools", "/builtin-tools", "/optimization", "/music", "/wallpaper-engine", "/steam", "/epic-free", "/custom"]) {
        const key = `lunathbox_nav_visible_${p.replace(/\//g, "").replace(/-/g, "_")}`;
        let vis = await store.get<boolean>(key);
        if (vis === null || vis === undefined) {
          if (p === "/custom") {
            vis = localStorage.getItem(key) === "true";
          } else {
            vis = localStorage.getItem(key) !== "false";
          }
        }
        visibilityMap[p] = vis;
      }
      setNavVisibility(visibilityMap);

      // 导航栏排序
      const orderStr = await store.get<string>("lunathbox_nav_order");
      if (orderStr) {
        try {
          const parsed = JSON.parse(orderStr) as string[];
          let changed = false;
          for (const p of defaultNavOrder) {
            if (!parsed.includes(p)) { parsed.push(p); changed = true; }
          }
          if (changed) {
            parsed.sort((a, b) => defaultNavOrder.indexOf(a) - defaultNavOrder.indexOf(b));
            await store.set("lunathbox_nav_order", JSON.stringify(parsed));
            await store.save();
          }
          setNavOrder(parsed);
        } catch {}
      } else {
        const ls = localStorage.getItem(NAV_ORDER_KEY);
        if (ls) {
          try {
            const parsed = JSON.parse(ls) as string[];
            let changed = false;
            for (const p of defaultNavOrder) {
              if (!parsed.includes(p)) { parsed.push(p); changed = true; }
            }
            if (changed) {
              parsed.sort((a, b) => defaultNavOrder.indexOf(a) - defaultNavOrder.indexOf(b));
              localStorage.setItem(NAV_ORDER_KEY, JSON.stringify(parsed));
            }
            setNavOrder(parsed);
          } catch {}
        }
      }
    })();

    invoke<boolean>("check_lunathbox_auto_start")
      .then((enabled) => setAutoStart(enabled))
      .catch(() => {})
      .finally(() => setAutoStartLoading(false));

    // 读取自启任务的启动内容；自启未开启时读持久化的预选，避免用户先选好"仅下载器"再开自启时被静默丢回完整版
    invoke<string>("get_lunathbox_auto_start_mode")
      .then(async (mode) => {
        if (mode === "downloader" || mode === "full" || mode === "music") {
          setAutoStartMode(mode);
        } else {
          const saved = await store.get<"full" | "downloader" | "music">("lunathbox_auto_start_mode").catch(() => null);
          if (saved === "downloader" || saved === "full" || saved === "music") setAutoStartMode(saved);
        }
      })
      .catch(async () => {
        const saved = await store.get<"full" | "downloader" | "music">("lunathbox_auto_start_mode").catch(() => null);
        if (saved === "downloader" || saved === "full" || saved === "music") setAutoStartMode(saved);
      });

    // 读取"开机最小化启动"设置
    store
      .get<boolean>("lunathbox_minimized_start")
      .then((v) => {
        if (typeof v === "boolean") setMinimizedStart(v);
      })
      .catch(() => {});

    // 监听主页卡片显示变化，保持同步
    const handleWinKeyCardSync = (e: CustomEvent) => {
      setGameWinKeyCardEnabled(e.detail);
    };
    window.addEventListener("game-win-key-card-setting-changed", handleWinKeyCardSync as EventListener);

    const handleRandomImageSync = (e: CustomEvent) => {
      setRandomImageEnabled(e.detail);
    };
    window.addEventListener("random-image-setting-changed", handleRandomImageSync as EventListener);

    const handleMoodCardSync = (e: CustomEvent) => {
      setMoodCardEnabled(e.detail);
    };
    window.addEventListener("mood-card-setting-changed", handleMoodCardSync as EventListener);

    return () => {
      window.removeEventListener("game-win-key-card-setting-changed", handleWinKeyCardSync as EventListener);
      window.removeEventListener("random-image-setting-changed", handleRandomImageSync as EventListener);
      window.removeEventListener("mood-card-setting-changed", handleMoodCardSync as EventListener);
    };
  }, []);

  const handleLanguageChange = (newLang: string) => {
    setLanguage(newLang);
    localStorage.setItem("i18nextLng", newLang);
    // 「跟随系统」先解析成四种内置语言之一再切换；解析失败回退中文。
    const target = newLang === SYSTEM_LANG ? systemLang() : Promise.resolve(newLang);
    Promise.resolve(target)
      .then((lang) => i18n.changeLanguage(lang))
      .catch(() => i18n.changeLanguage("zh"));
  };

  const handleTodayPopularityToggle = () => {
    const newValue = !todayPopularityEnabled;
    setTodayPopularityEnabled(newValue);
    store.set("lunathbox_today_popularity_enabled", newValue).then(() => store.save());
    window.dispatchEvent(new CustomEvent("today-popularity-setting-changed", { detail: newValue }));
  };

  const handleAnnouncementToggle = () => {
    const newValue = !announcementEnabled;
    setAnnouncementEnabled(newValue);
    store.set("lunathbox_announcement_enabled", newValue).then(() => store.save());
    localStorage.setItem("lunathbox_announcement_enabled", String(newValue));
    window.dispatchEvent(new CustomEvent("announcement-setting-changed", { detail: newValue }));
  };

  const handleRandomQuoteToggle = () => {
    const newValue = !randomQuoteEnabled;
    setRandomQuoteEnabled(newValue);
    store.set("lunathbox_random_quote_enabled", newValue).then(() => store.save());
    localStorage.setItem("lunathbox_random_quote_enabled", String(newValue));
    window.dispatchEvent(new CustomEvent("random-quote-setting-changed", { detail: newValue }));
  };

  const handleGameLauncherToggle = () => {
    const newValue = !gameLauncherEnabled;
    setGameLauncherEnabled(newValue);
    store.set("lunathbox_game_launcher_enabled", newValue).then(() => store.save());
    window.dispatchEvent(new CustomEvent("game-launcher-setting-changed", { detail: newValue }));
  };

  const handleHomeHardwareModelToggle = () => {
    const newValue = !homeHardwareModelEnabled;
    setHomeHardwareModelEnabled(newValue);
    store.set("lunathbox_home_hardware_model_enabled", newValue).then(() => store.save());
    localStorage.setItem("lunathbox_home_hardware_model_enabled", String(newValue));
    window.dispatchEvent(new CustomEvent("home-hardware-model-setting-changed", { detail: newValue }));
  };

  const handleGameWinKeyCardToggle = async () => {
    const newValue = !gameWinKeyCardEnabled;
    setGameWinKeyCardEnabled(newValue);
    store.set("lunathbox_game_win_key_card_enabled", newValue).then(() => store.save());
    localStorage.setItem("lunathbox_game_win_key_card_enabled", String(newValue));
    window.dispatchEvent(new CustomEvent("game-win-key-card-setting-changed", { detail: newValue }));
    // 卡片隐藏时功能同步关闭，保持显示与功能一致
    if (!newValue) {
      try {
        await invoke("set_game_win_key_enabled", { enabled: false });
      } catch {
        // ignore
      }
    }
  };

  const handleGameModeToggle = () => {
    const newValue = !gameModeEnabled;
    setGameModeEnabled(newValue);
    store.set("lunathbox_game_mode_enabled", newValue).then(() => store.save());
    localStorage.setItem("lunathbox_game_mode_enabled", String(newValue));
    window.dispatchEvent(new CustomEvent("game-mode-setting-changed", { detail: newValue }));
    // 关闭时停用当前生效的游戏模式压制（切回默认档并释放进程），与隐藏保持一致
    if (!newValue) {
      invoke("game_mode_set_preset", { preset: "default" }).catch((e) => {
        console.error("停用游戏模式失败:", e);
      });
    }
  };

  const handleMoodCardToggle = () => {
    const newValue = !moodCardEnabled;
    setMoodCardEnabled(newValue);
    store.set("lunathbox_mood_card_enabled", newValue).then(() => store.save());
    localStorage.setItem("lunathbox_mood_card_enabled", String(newValue));
    window.dispatchEvent(new CustomEvent("mood-card-setting-changed", { detail: newValue }));
  };

  const handleSearchBarToggle = () => {
    const newValue = !searchBarEnabled;
    setSearchBarEnabled(newValue);
    store.set("lunathbox_search_bar_enabled", newValue).then(() => store.save());
    localStorage.setItem("lunathbox_search_bar_enabled", String(newValue));
    window.dispatchEvent(new CustomEvent("search-bar-setting-changed", { detail: newValue }));
  };

  const handleFeedbackToggle = () => {
    const newValue = !feedbackEnabled;
    setFeedbackEnabled(newValue);
    store.set("lunathbox_feedback_enabled", newValue).then(() => store.save());
    localStorage.setItem("lunathbox_feedback_enabled", String(newValue));
    window.dispatchEvent(new CustomEvent("feedback-setting-changed", { detail: newValue }));
  };

  const handleQqGroupCardToggle = () => {
    const newValue = !qqGroupCardEnabled;
    setQqGroupCardEnabled(newValue);
    store.set("lunathbox_qq_group_card_enabled", newValue).then(() => store.save());
    localStorage.setItem("lunathbox_qq_group_card_enabled", String(newValue));
    window.dispatchEvent(new CustomEvent("qq-group-card-setting-changed", { detail: newValue }));
  };

  const handleDocsCardToggle = () => {
    const newValue = !docsCardEnabled;
    setDocsCardEnabled(newValue);
    store.set("lunathbox_docs_card_enabled", newValue).then(() => store.save());
    localStorage.setItem("lunathbox_docs_card_enabled", String(newValue));
    window.dispatchEvent(new CustomEvent("docs-card-setting-changed", { detail: newValue }));
  };

  const handleRandomImageToggle = () => {
    const newValue = !randomImageEnabled;
    setRandomImageEnabled(newValue);
    store.set("lunathbox_random_image_enabled", newValue).then(() => store.save());
    localStorage.setItem("lunathbox_random_image_enabled", String(newValue));
    window.dispatchEvent(new CustomEvent("random-image-setting-changed", { detail: newValue }));
  };

  // 标题用户名：留空时使用系统用户名
  const handleHomeUsernameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newValue = e.target.value;
    setHomeUsername(newValue);
    store.set("lunathbox_home_username", newValue).then(() => store.save());
    localStorage.setItem("lunathbox_home_username", newValue);
    window.dispatchEvent(new CustomEvent("home-username-setting-changed", { detail: newValue }));
  };

  const handleHomeUsernameReset = () => {
    setHomeUsername("");
    store.delete("lunathbox_home_username").then(() => store.save());
    localStorage.removeItem("lunathbox_home_username");
    window.dispatchEvent(new CustomEvent("home-username-setting-changed", { detail: "" }));
  };

  const handleSplashLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = reader.result as string;
        setSplashLogo(result);
        localStorage.setItem("lunathbox_splash_logo", result);
        store.set("lunathbox_splash_logo", result).then(() => store.save());
      };
      reader.readAsDataURL(file);
    }
    e.target.value = "";
  };

  const handleSplashLogoReset = () => {
    setSplashLogo(null);
    localStorage.removeItem("lunathbox_splash_logo");
    store.delete("lunathbox_splash_logo").then(() => store.save());
  };

  const handleSplashStyleChange = (value: string) => {
    if (!isSplashStyle(value)) return;
    setSplashStyle(value);
    localStorage.setItem(SPLASH_STYLE_KEY, value);
    store.set(SPLASH_STYLE_KEY, value).then(() => store.save());
  };

  const handleCloseBehaviorChange = (value: string) => {
    setCloseBehavior(value);
    localStorage.setItem("lunathbox_close_behavior", value);
    store.set("lunathbox_close_behavior", value).then(() => store.save());
    window.dispatchEvent(new CustomEvent("close-behavior-changed"));
  };

  const handleSidebarShowLabelChange = (value: string) => {
    const newValue = value === "true";
    setSidebarShowLabel(newValue);
    localStorage.setItem("lunathbox_sidebar_show_label", String(newValue));
    store.set("lunathbox_sidebar_show_label", newValue).then(() => store.save());
    window.dispatchEvent(new CustomEvent("sidebar-show-label-changed", { detail: newValue }));
  };

  const handleNavItemToggle = (path: string) => {
    const key = `lunathbox_nav_visible_${path.replace(/\//g, "").replace(/-/g, "_")}`;
    const newValue = !navVisibility[path];
    setNavVisibility(prev => ({ ...prev, [path]: newValue }));
    localStorage.setItem(key, String(newValue));
    store.set(key, newValue).then(() => store.save());
    window.dispatchEvent(new CustomEvent("nav-visibility-changed", { detail: { path, visible: newValue } }));
  };

  const handleNavDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = navOrder.indexOf(active.id as string);
    const newIndex = navOrder.indexOf(over.id as string);
    if (oldIndex === -1 || newIndex === -1) return;
    const newOrder = arrayMove(navOrder, oldIndex, newIndex);
    setNavOrder(newOrder);
    const str = JSON.stringify(newOrder);
    localStorage.setItem(NAV_ORDER_KEY, str);
    store.set("lunathbox_nav_order", str).then(() => store.save());
    window.dispatchEvent(new CustomEvent("nav-order-changed"));
  }, [navOrder]);

  const handleNavPositionChange = (value: string) => {
    const newValue = value as "left" | "top";
    setNavPosition(newValue);
    localStorage.setItem("lunathbox_nav_position", newValue);
    store.set("lunathbox_nav_position", newValue).then(() => store.save());
    window.dispatchEvent(new CustomEvent("nav-position-changed", { detail: newValue }));
  };

  const handleAutoStartToggle = () => {
    if (autoStartLoading) return;
    const newValue = !autoStart;
    setAutoStartLoading(true);

    // 关闭开机自启时，同步关闭"开机最小化启动"（最小化启动依赖自启）
    if (!newValue && minimizedStart) {
      setMinimizedStart(false);
      store
        .set("lunathbox_minimized_start", false)
        .then(() => store.save())
        .catch(() => {});
    }

    invoke("set_lunathbox_auto_start", { enable: newValue, minimizedStart: newValue ? minimizedStart : false })
      .then(() => {
        setAutoStart(newValue);
        toast({
          title: newValue ? t("settings.generalSettings.autoStartEnabled", "开机自启已开启") : t("settings.generalSettings.autoStartDisabled", "开机自启已关闭"),
          status: "success",
          duration: 2000,
          isClosable: true,
        });
      })
      .catch((err) => {
        // Tauri v2 错误可能是 string 或 object
        const errMsg = typeof err === "string"
          ? err
          : (err && typeof err === "object" && "message" in err)
            ? String((err as { message: unknown }).message)
            : String(err);
        toast({
          title: t("settings.generalSettings.autoStartError", "开机自启设置失败"),
          description: errMsg || t("settings.generalSettings.autoStartErrorHint", "请尝试以管理员身份运行后再试"),
          status: "error",
          duration: 6000,
          isClosable: true,
        });
      })
      .finally(() => {
        setAutoStartLoading(false);
      });
  };

  // 切换自启内容（完整版 / 仅下载器）：自启开启时立即重写计划任务；
  // 未开启自启时也要持久化预选，之后开启自启才不会把选择静默丢回完整版
  const handleAutoStartModeChange = (mode: "full" | "downloader" | "music") => {
    if (autoStartLoading) return;
    const prev = autoStartMode;
    setAutoStartMode(mode);
    store
      .set("lunathbox_auto_start_mode", mode)
      .then(() => store.save())
      .catch(() => {});
    if (!autoStart) return;
    invoke("set_lunathbox_auto_start", {
      enable: true,
      minimizedStart: mode === "full" ? minimizedStart : false,
      startMode: mode,
    })
      .catch((err) => {
        setAutoStartMode(prev);
        const errMsg = typeof err === "string" ? err : String(err);
        toast({
          title: t("settings.generalSettings.autoStartError", "开机自启设置失败"),
          description: errMsg,
          status: "error",
          duration: 4000,
          isClosable: true,
        });
      });
  };

  // 切换"开机最小化启动"：保存设置；若自启已开启，则重写 Run 键以应用/移除 --autostart
  const handleMinimizedStartToggle = () => {
    const newValue = !minimizedStart;
    setMinimizedStart(newValue);
    store
      .set("lunathbox_minimized_start", newValue)
      .then(() => store.save())
      .catch(() => {});

    if (autoStart) {
      invoke("set_lunathbox_auto_start", { enable: true, minimizedStart: newValue })
        .catch((err) => {
          const errMsg = typeof err === "string"
            ? err
            : (err && typeof err === "object" && "message" in err)
              ? String((err as { message: unknown }).message)
              : String(err);
          toast({
            title: t("settings.generalSettings.autoStartError", "开机自启设置失败"),
            description: errMsg,
            status: "error",
            duration: 4000,
            isClosable: true,
          });
        });
    }

    toast({
      title: newValue
        ? t("settings.generalSettings.minimizedStartEnabled", "开机最小化启动已开启")
        : t("settings.generalSettings.minimizedStartDisabled", "开机最小化启动已关闭"),
      status: "success",
      duration: 2000,
      isClosable: true,
    });
  };

  return (
    <Box>
      <Text fontSize="lg" fontWeight="bold" mb={6} color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
        {t("settings.generalSettings.title")}
      </Text>

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}
          mb={3}
          textTransform="uppercase"
          letterSpacing="0.05em"
        >
          {t("settings.generalSettings.startup")}
        </Text>
        <LiquidGlassCard px={4} py={3} boxShadow="sm">
          <HStack justify="space-between" py={2}>
            <Box flex={1}>
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("settings.generalSettings.autoStartLabel")}
              </Text>
            </Box>
            <ThemeSwitch
              size="md"
              isChecked={autoStart}
              onChange={handleAutoStartToggle}
              isDisabled={autoStartLoading}
            />
          </HStack>
          {autoStart && (
            <HStack justify="space-between" py={2}>
              <Box flex={1}>
                <Text fontSize="sm" color={labelColor} fontWeight="medium">
                  {t("settings.generalSettings.autoStartModeLabel", "开机启动内容")}
                </Text>
                <Text fontSize="xs" color={subLabelColor} mt={1}>
                  {t("settings.generalSettings.autoStartModeDesc", "完整版加载全部功能；仅下载器只开分体式下载窗口（NDM 式）；仅在线音乐只开独立音乐窗口")}
                </Text>
              </Box>
              <HStack spacing={1} bg={segmentBg} borderRadius="8px" p={1} flexShrink={0}>
                {(["full", "downloader", "music"] as const).map((m) => {
                  const selected = autoStartMode === m;
                  const label = m === "full"
                    ? t("settings.generalSettings.autoStartModeFull", "完整版")
                    : m === "downloader"
                      ? t("settings.generalSettings.autoStartModeDownloader", "仅下载器")
                      : t("settings.generalSettings.autoStartModeMusic", "仅在线音乐");
                  return (
                    <Box
                      key={m}
                      as="button"
                      px={3}
                      py={1.5}
                      borderRadius="6px"
                      fontSize="xs"
                      fontWeight="medium"
                      color={selected ? "#ffffff" : subLabelColor}
                      bg={selected ? themeActiveColor : "transparent"}
                      transition="all 150ms ease-out"
                      _hover={{ opacity: selected ? 0.85 : 1 }}
                      onClick={() => handleAutoStartModeChange(m)}
                    >
                      {label}
                    </Box>
                  );
                })}
              </HStack>
            </HStack>
          )}
          <HStack justify="space-between" py={2}>
            <Box flex={1}>
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("settings.generalSettings.minimizedStartLabel", "开机最小化启动")}
              </Text>
              <Text fontSize="xs" color={subLabelColor} mt={1}>
                {t(
                  autoStartMode === "downloader" || autoStartMode === "music"
                    ? "settings.generalSettings.minimizedStartDisabledHint"
                    : "settings.generalSettings.minimizedStartDesc",
                  "开机时不显示主窗口，仅后台运行并保留托盘"
                )}
              </Text>
            </Box>
            <ThemeSwitch
              size="md"
              isChecked={minimizedStart}
              onChange={handleMinimizedStartToggle}
              isDisabled={autoStartLoading || !autoStart || autoStartMode === "downloader" || autoStartMode === "music"}
            />
          </HStack>
          {/* 商店版不提供应用内更新开关（版本由微软商店更新） */}
          {!IS_STORE_BUILD && (
            <HStack justify="space-between" py={2}>
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("settings.generalSettings.autoUpdate")}
              </Text>
              <ThemeSwitch
                size="md"
                isChecked={autoUpdateEnabled}
                onChange={(e) => setAutoUpdateEnabled(e.target.checked)}
              />
            </HStack>
          )}
        </LiquidGlassCard>
      </Box>

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}
          mb={3}
          textTransform="uppercase"
          letterSpacing="0.05em"
        >
          {t("settings.generalSettings.language")}
        </Text>
        <LiquidGlassCard px={4} py={3} boxShadow="sm">
          <HStack justify="space-between">
            <Text fontSize="sm" color={labelColor}>
              {t("settings.generalSettings.languageLabel")}
            </Text>
            <CustomSelect
              value={language}
              onChange={handleLanguageChange}
              options={[
                { value: SYSTEM_LANG, label: t("settings.generalSettings.languageSystem") },
                { value: "zh", label: t("settings.generalSettings.languages.zh") },
                { value: "zh-TW", label: t("settings.generalSettings.languages.zh-TW") },
                { value: "ja", label: t("settings.generalSettings.languages.ja") },
                { value: "en", label: "English" },
                { value: "de", label: "Deutsch" },
                { value: "fr", label: "Français" },
              ]}
              width="min(11.25rem, 100%)"
            />
          </HStack>
        </LiquidGlassCard>
      </Box>

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}
          mb={3}
          textTransform="uppercase"
          letterSpacing="0.05em"
        >
          {t("settings.generalSettings.homepage")}
        </Text>
        <LiquidGlassCard px={4} py={3} boxShadow="sm">
          <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
            {/* 左上角：问候语与顶部信息卡片 */}
            <Box>
              <Text fontSize="xs" fontWeight="semibold" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow} mb={2} textTransform="uppercase" letterSpacing="0.05em">
                {t("settings.generalSettings.cornerTopLeft")}
              </Text>
              <VStack spacing={0} align="stretch">
                <HStack justify="space-between" flexWrap="wrap" rowGap={1} py={2} minH="3.125rem" align="center">
                  <Box flex="0 1 auto" pr={2.5}>
                    <Text fontSize="sm" color={labelColor} fontWeight="medium">
                      {t("settings.generalSettings.homeUsernameLabel")}
                    </Text>
                  </Box>
                  <HStack spacing={1.5} minW={0} ml="auto">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={handleHomeUsernameReset}
                      leftIcon={<LuRotateCcw size={13} />}
                      color={subLabelColor}
                      _hover={{ color: "red.400" }}
                      isDisabled={!homeUsername}
                      flexShrink={0}
                      whiteSpace="nowrap"
                    >
                      {t("settings.generalSettings.homeUsernameReset")}
                    </Button>
                    <Input
                      value={homeUsername}
                      onChange={handleHomeUsernameChange}
                      placeholder={t("settings.generalSettings.homeUsernamePlaceholder")}
                      size="sm"
                      pl={3}
                      pr={3}
                      h="2.125rem"
                      width="min(10rem, 100%)"
                      flexShrink={1}
                      minW={0}
                      borderRadius="lg"
                      bg={inputBg}
                      border="1px solid"
                      borderColor={hexToRgba(config.primaryColor, 0.4)}
                      _hover={{ borderColor: hexToRgba(config.primaryColor, 0.7) }}
                      _focus={{
                        borderColor: config.primaryColor,
                        boxShadow: `0 0 0 3px ${hexToRgba(config.primaryColor, 0.22)}`,
                      }}
                      transition="all 0.2s"
                    />
                  </HStack>
                </HStack>
                <Divider />
                <HStack justify="space-between" py={2} minH="3.125rem" align="center">
                  <Box flex={1}>
                    <Text fontSize="sm" color={labelColor} fontWeight="medium">
                      {t("settings.generalSettings.todayPopularityLabel")}
                    </Text>
                  </Box>
                  <ThemeSwitch
                    size="md"
                    isChecked={todayPopularityEnabled}
                    onChange={handleTodayPopularityToggle}
                  />
                </HStack>
                <Divider />
                <HStack justify="space-between" py={2} minH="3.125rem" align="center">
                  <Box flex={1}>
                    <Text fontSize="sm" color={labelColor} fontWeight="medium">
                      {t("settings.generalSettings.announcementLabel")}
                    </Text>
                  </Box>
                  <ThemeSwitch
                    size="md"
                    isChecked={announcementEnabled}
                    onChange={handleAnnouncementToggle}
                  />
                </HStack>
                <Divider />
                <HStack justify="space-between" py={2} minH="3.125rem" align="center">
                  <Box flex={1}>
                    <Text fontSize="sm" color={labelColor} fontWeight="medium">
                      {t("settings.generalSettings.randomQuoteLabel")}
                    </Text>
                  </Box>
                  <ThemeSwitch
                    size="md"
                    isChecked={randomQuoteEnabled}
                    onChange={handleRandomQuoteToggle}
                  />
                </HStack>
                <Divider />
                <HStack justify="space-between" py={2} minH="3.125rem" align="center">
                  <Box flex={1}>
                    <Text fontSize="sm" color={labelColor} fontWeight="medium">
                      {t("settings.generalSettings.searchBarLabel")}
                    </Text>
                  </Box>
                  <ThemeSwitch
                    size="md"
                    isChecked={searchBarEnabled}
                    onChange={handleSearchBarToggle}
                  />
                </HStack>
              </VStack>
            </Box>
            {/* 左下角：底部左侧快捷卡片 */}
            <Box>
              <Text fontSize="xs" fontWeight="semibold" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow} mb={2} textTransform="uppercase" letterSpacing="0.05em">
                {t("settings.generalSettings.cornerBottomLeft")}
              </Text>
              <VStack spacing={0} align="stretch">
                <HStack justify="space-between" py={2} minH="3.125rem" align="center">
                  <Box flex={1}>
                    <Text fontSize="sm" color={labelColor} fontWeight="medium">
                      {t("settings.generalSettings.randomImageLabel")}
                    </Text>
                  </Box>
                  <ThemeSwitch
                    size="md"
                    isChecked={randomImageEnabled}
                    onChange={handleRandomImageToggle}
                  />
                </HStack>
                {!IS_DEMO_BUILD && (<>
                <Divider />
                <HStack justify="space-between" py={2} minH="3.125rem" align="center">
                  <Box flex={1}>
                    <Text fontSize="sm" color={labelColor} fontWeight="medium">
                      {t("settings.generalSettings.moodCardLabel")}
                    </Text>
                  </Box>
                  <ThemeSwitch
                    size="md"
                    isChecked={moodCardEnabled}
                    onChange={handleMoodCardToggle}
                  />
                </HStack>
                </>)}
                <Divider />
                <HStack justify="space-between" py={2} minH="3.125rem" align="center">
                  <Box flex={1}>
                    <Text fontSize="sm" color={labelColor} fontWeight="medium">
                      {t("settings.generalSettings.gameWinKeyLabel")}
                    </Text>
                  </Box>
                  <ThemeSwitch
                    size="md"
                    isChecked={gameWinKeyCardEnabled}
                    onChange={handleGameWinKeyCardToggle}
                  />
                </HStack>
                <Divider />
                <HStack justify="space-between" py={2} minH="3.125rem" align="center">
                  <Box flex={1}>
                    <Text fontSize="sm" color={labelColor} fontWeight="medium">
                      {t("settings.generalSettings.homeHardwareModelLabel")}
                    </Text>
                  </Box>
                  <ThemeSwitch
                    size="md"
                    isChecked={homeHardwareModelEnabled}
                    onChange={handleHomeHardwareModelToggle}
                  />
                </HStack>
              </VStack>
            </Box>
            {/* 右上角：右侧信息卡片 */}
            <Box>
              <Text fontSize="xs" fontWeight="semibold" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow} mb={2} textTransform="uppercase" letterSpacing="0.05em">
                {t("settings.generalSettings.cornerTopRight")}
              </Text>
              <VStack spacing={0} align="stretch">
                <HStack justify="space-between" py={2} minH="3.125rem" align="center">
                  <Box flex={1}>
                    <Text fontSize="sm" color={labelColor} fontWeight="medium">
                      {t("settings.generalSettings.gameModeLabel")}
                    </Text>
                  </Box>
                  <ThemeSwitch
                    size="md"
                    isChecked={gameModeEnabled}
                    onChange={handleGameModeToggle}
                  />
                </HStack>
                <Divider />
                <HStack justify="space-between" py={2} minH="3.125rem" align="center">
                  <Box flex={1}>
                    <Text fontSize="sm" color={labelColor} fontWeight="medium">
                      {t("settings.generalSettings.feedbackLabel")}
                    </Text>
                  </Box>
                  <ThemeSwitch
                    size="md"
                    isChecked={feedbackEnabled}
                    onChange={handleFeedbackToggle}
                  />
                </HStack>
                <Divider />
                <HStack justify="space-between" py={2} minH="3.125rem" align="center">
                  <Box flex={1}>
                    <Text fontSize="sm" color={labelColor} fontWeight="medium">
                      {t("settings.generalSettings.qqGroupCardLabel")}
                    </Text>
                  </Box>
                  <ThemeSwitch
                    size="md"
                    isChecked={qqGroupCardEnabled}
                    onChange={handleQqGroupCardToggle}
                  />
                </HStack>
                <Divider />
                <HStack justify="space-between" py={2} minH="3.125rem" align="center">
                  <Box flex={1}>
                    <Text fontSize="sm" color={labelColor} fontWeight="medium">
                      {t("settings.generalSettings.docsCardLabel")}
                    </Text>
                  </Box>
                  <ThemeSwitch
                    size="md"
                    isChecked={docsCardEnabled}
                    onChange={handleDocsCardToggle}
                  />
                </HStack>
              </VStack>
            </Box>
            {/* 右下角：底部右侧快捷启动 */}
            <Box>
              <Text fontSize="xs" fontWeight="semibold" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow} mb={2} textTransform="uppercase" letterSpacing="0.05em">
                {t("settings.generalSettings.cornerBottomRight")}
              </Text>
              <VStack spacing={0} align="stretch">
                <HStack justify="space-between" py={2} minH="3.125rem" align="center">
                  <Box flex={1}>
                    <Text fontSize="sm" color={labelColor} fontWeight="medium">
                      {t("settings.generalSettings.gameLauncherLabel")}
                    </Text>
                  </Box>
                  <ThemeSwitch
                    size="md"
                    isChecked={gameLauncherEnabled}
                    onChange={handleGameLauncherToggle}
                  />
                </HStack>
              </VStack>
            </Box>
          </SimpleGrid>
        </LiquidGlassCard>
      </Box>

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}
          mb={3}
          textTransform="uppercase"
          letterSpacing="0.05em"
        >
          {t("settings.generalSettings.splash")}
        </Text>
        <LiquidGlassCard px={4} py={3} boxShadow="sm">
          <VStack spacing={0} align="stretch">
            <HStack justify="space-between" align="center" py={2}>
              <Box flex={1}>
                <Text fontSize="sm" color={labelColor} fontWeight="medium">
                  {t("settings.generalSettings.splashLogoLabel")}
                </Text>
                <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                  {t("settings.generalSettings.splashLogoDesc")}
                </Text>
                {splashLogo && (
                  <Button
                    size="xs"
                    variant="ghost"
                    mt={1.5}
                    onClick={handleSplashLogoReset}
                    leftIcon={<LuX size={12} />}
                    color={subLabelColor}
                    _hover={{ color: "red.400" }}
                  >
                    {t("settings.generalSettings.splashLogoReset")}
                  </Button>
                )}
              </Box>
              <Box
                w="3rem"
                h="3rem"
                borderRadius="md"
                overflow="hidden"
                border="1px solid"
                borderColor={cardBorder}
                cursor="pointer"
                onClick={() => {
                  const input = document.getElementById("splash-logo-upload") as HTMLInputElement;
                  input?.click();
                }}
                _hover={{ borderColor: splashLogoHoverBorder }}
                transition="all 0.2s"
                flexShrink={0}
              >
                <img
                  loading="lazy"
                  src={splashLogo || asset("/logo/LunathBoxB.png")}
                  alt="Splash Logo"
                  style={{ width: "100%", height: "100%", objectFit: "contain" }}
                />
              </Box>
            </HStack>
            <HStack justify="space-between" align="center" py={2}>
              <Box flex={1}>
                <Text fontSize="sm" color={labelColor} fontWeight="medium">
                  {t("settings.generalSettings.splashStyleLabel")}
                </Text>
                <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                  {t("settings.generalSettings.splashStyleDesc")}
                </Text>
              </Box>
              <CustomSelect
                value={splashStyle}
                onChange={handleSplashStyleChange}
                options={SPLASH_STYLE_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
                width="min(11.25rem, 100%)"
              />
            </HStack>
            <Divider />
          </VStack>
          <input
            id="splash-logo-upload"
            type="file"
            accept="image/*"
            style={{ display: "none" }}
            onChange={handleSplashLogoUpload}
          />
        </LiquidGlassCard>
      </Box>

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}
          mb={3}
          textTransform="uppercase"
          letterSpacing="0.05em"
        >
          {t("settings.generalSettings.closeBehavior")}
        </Text>
        <LiquidGlassCard px={4} py={3} boxShadow="sm">
          <HStack justify="space-between" py={2}>
            <Box flex={1}>
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("settings.generalSettings.closeBehaviorLabel")}
              </Text>
              <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                {t("settings.generalSettings.closeBehaviorDesc")}
              </Text>
            </Box>
            <CustomSelect
              value={closeBehavior}
              onChange={handleCloseBehaviorChange}
              options={[
                { value: "ask", label: t("settings.generalSettings.askEveryTime") },
                { value: "close", label: t("settings.generalSettings.closeDirectly") },
                { value: "minimize", label: t("settings.generalSettings.minimizeToTray") },
              ]}
              width="min(8.75rem, 100%)"
            />
          </HStack>
        </LiquidGlassCard>
      </Box>

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}
          mb={3}
          textTransform="uppercase"
          letterSpacing="0.05em"
        >
          {t("settings.navigation")}
        </Text>
        <LiquidGlassCard px={4} py={3} boxShadow="sm">
          <VStack spacing={0} align="stretch">
            <HStack justify="space-between" py={2}>
              <Box flex={1}>
                <Text fontSize="sm" color={labelColor} fontWeight="medium">
                  {t("settings.generalSettings.navPositionLabel")}
                  <Badge
                    ml={1.5}
                    fontSize="0.6rem"
                    variant="subtle"
                    px={1.5}
                    py={0.5}
                    borderRadius="full"
                    color={accentText}
                    bg={hexToRgba(config.primaryColor, 0.15)}
                  >
                    BETA
                  </Badge>
                </Text>
                <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                  {t("settings.generalSettings.navPositionDesc")}
                </Text>
              </Box>
              <CustomSelect
                value={navPosition}
                onChange={handleNavPositionChange}
                options={[
                  { value: "left", label: t("settings.generalSettings.navPositionLeft") },
                  { value: "top", label: t("settings.generalSettings.navPositionTop") },
                ]}
                width="min(6.25rem, 100%)"
              />
            </HStack>
            <Divider />
            <HStack justify="space-between" py={2}>
              <Box flex={1}>
                <Text fontSize="sm" color={labelColor} fontWeight="medium">
                  {t("settings.generalSettings.sidebarShowLabel")}
                </Text>
                <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                  {t("settings.generalSettings.sidebarShowLabelDesc")}
                </Text>
              </Box>
              <CustomSelect
                value={String(sidebarShowLabel)}
                onChange={handleSidebarShowLabelChange}
                options={[
                  { value: "false", label: t("settings.generalSettings.sidebarShowLabelNoText") },
                  { value: "true", label: t("settings.generalSettings.sidebarShowLabelWithText") },
                ]}
                width="min(6.25rem, 100%)"
              />
            </HStack>
            <Divider />
            <DndContext sensors={navSensors} collisionDetection={closestCenter} onDragEnd={handleNavDragEnd} modifiers={[restrictToVerticalAxis]}>
              <SortableContext items={navOrder} strategy={verticalListSortingStrategy}>
                {navOrder.map((path) => {
                  const labelMap: Record<string, string> = {
                    "/notice": t("sidebar.notice"),
                    "/hardware": t("sidebar.hardware"),
                    "/tools": t("sidebar.tools"),
                    "/builtin-tools": t("sidebar.builtinTools"),
                    "/optimization": t("sidebar.optimization"),
                    "/music": t("sidebar.music"),
                    "/wallpaper-engine": t("sidebar.wallpaperEngine"),
                    "/steam": t("sidebar.steam"),
                    "/epic-free": t("sidebar.epicFree"),
                    "/custom": t("sidebar.custom"),
                  };
                  return (
                    <SortableNavItem
                      key={path}
                      id={path}
                      label={labelMap[path] || path}
                      visible={navVisibility[path] !== false}
                      onToggle={() => handleNavItemToggle(path)}
                      dragHandleColor={dragHandleColor}
                      labelColor={labelColor}
                      dragBg={sortableDragBg}
                    />
                  );
                })}
              </SortableContext>
            </DndContext>
          </VStack>
        </LiquidGlassCard>
      </Box>

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}
          mb={3}
          textTransform="uppercase"
          letterSpacing="0.05em"
        >
          {t("settings.generalSettings.communityDownload", "社区工具下载")}
        </Text>
        <LiquidGlassCard p={4}>
          <VStack align="stretch" spacing={3}>
            <Text fontSize="xs" color={subLabelColor} lineHeight="1.7">
              {t(
                "settings.generalSettings.communityDownloadDesc",
                "这里管的是「社区工具」页下载的文件放在哪儿。原版 NexBox 会往「下载」里建 nxbox（有的版本写成 NexBox）文件夹，本版本统一放在「下载\\LunathBox\\社区工具」，两者互不读写；那个文件夹只是落地位置，删掉不影响软件运行，下次下载会自动重建。不想让它建文件夹就打开下面的开关。"
              )}
            </Text>
            <HStack spacing={2} align="flex-end">
              <Box flex="1" minW={0}>
                <Text fontSize="xs" color={subLabelColor} mb={1}>
                  {t("settings.generalSettings.communityDirLabel", "当前下载位置")}
                </Text>
                <Tooltip label={communityDir || "-"}>
                  <Text fontSize="sm" color={labelColor} fontWeight="medium" isTruncated>
                    {communityDir || "-"}
                  </Text>
                </Tooltip>
              </Box>
              <Button size="xs" variant="outline" whiteSpace="nowrap" onClick={handlePickCommunityDir}>
                {t("settings.generalSettings.communityDirPick", "更改…")}
              </Button>
              <Button size="xs" variant="ghost" whiteSpace="nowrap" onClick={handleResetCommunityDir}>
                {t("settings.generalSettings.communityDirResetBtn", "恢复默认")}
              </Button>
            </HStack>
            <HStack justify="space-between">
              <Box minW={0}>
                <Text fontSize="sm" color={labelColor} fontWeight="medium">
                  {t("settings.generalSettings.communityNoFolderLabel", "不创建 LunathBox 文件夹")}
                </Text>
                <Text fontSize="xs" color={subLabelColor}>
                  {t("settings.generalSettings.communityNoFolderDesc", "打开后下载文件直接放进「下载」根目录，不再新建子文件夹")}
                </Text>
              </Box>
              <ThemeSwitch size="md" isChecked={communityNoFolder} onChange={(e) => handleCommunityNoFolderToggle(e.target.checked)} />
            </HStack>
            <Box
              borderWidth="1px"
              borderColor={cardBorder}
              borderRadius="10px"
              px={3}
              py={2}
              borderLeftWidth="3px"
              borderLeftColor={legacyDirs.length ? legacyWarnColor : cardBorder}
            >
              <HStack justify="space-between" align="flex-start" spacing={3}>
                <Box minW={0}>
                  <Text fontSize="sm" color={labelColor} fontWeight="medium">
                    {t("settings.generalSettings.legacyDirLabel", "旧版遗留文件夹")}
                  </Text>
                  <Text fontSize="xs" color={legacyDirs.length ? legacyWarnColor : subLabelColor} wordBreak="break-all" lineHeight="1.7">
                    {legacyDirs.length
                      ? t(
                          "settings.generalSettings.legacyDirFound",
                          "「下载」里还有 {count} 个旧文件夹：{names}。点右侧按钮把里面的文件搬到当前下载位置，只搬不删，搬空后旧文件夹自动去掉。"
                        )
                          .replace("{{count}}", String(legacyDirs.length))
                          .replace("{{names}}", legacyDirs.map((p) => p.replace(/^.*[\\/]/, "")).join(t("common.dunhao")))
                      : t("settings.generalSettings.legacyDirNone", "没有发现 nxbox / NexBox 这类旧文件夹，无需整理。")}
                  </Text>
                </Box>
                <Button
                  size="xs"
                  variant="outline"
                  isDisabled={legacyDirs.length === 0}
                  isLoading={legacyBusy}
                  onClick={handleMergeLegacyDirs}
                  flexShrink={0}
                >
                  {t("settings.generalSettings.legacyDirMerge", "立即整理")}
                </Button>
              </HStack>
              <Text fontSize="xs" color={subLabelColor} mt={1} lineHeight="1.7">
                {t(
                  "settings.generalSettings.legacyDirDesc",
                  "不会在启动时自动搬移；需要整理时请点击右侧按钮手动执行。更新安装包与你手动下载的文件一律直接放在「下载」根目录，不受这里影响。"
                )}
              </Text>
            </Box>
          </VStack>
        </LiquidGlassCard>
      </Box>
    </Box>
  );
}

export default GeneralSettings;
