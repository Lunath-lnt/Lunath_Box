import {
  Box,
  Flex,
  Text,
  VStack,
  useColorModeValue,
  Card,
  CardBody,
} from "@chakra-ui/react";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { hexToRgba } from "@/lib/color-utils";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useAppStartup } from "@/contexts/app-startup-context";
import { store } from "@/lib/store";
import type {
  DisplayInfo,
  FilterPreset,
  FilterSettings,
  FilterToggleResult,
  GameEntry,
  GameFilterStatus,
  IccPresetInfo,
  UserFilterPresetInfo,
} from "./display-filter/types";
import {
  cachedDisplays,
  cachedGameFilterStatus,
  cachedIccPresets,
  cachedPresets,
  cachedUserPresets,
  ICC_TO_PRESET,
  setCachedDisplays,
  setCachedGameFilterStatus,
  setCachedIccPresets,
  setCachedPresets,
  setCachedUserPresets,
} from "./display-filter/constants";
import { useDisplayFilterStyles } from "./display-filter/styles";
import { HeaderBar } from "./display-filter/header-bar";
import { IccToolsBanner } from "./display-filter/icc-tools-banner";
import { ToolbarRow } from "./display-filter/toolbar-row";
import { BuiltinPresetsSection } from "./display-filter/builtin-presets-section";
import { UserPresetsSection } from "./display-filter/user-presets-section";
import { IccProfilesSection } from "./display-filter/icc-profiles-section";
import { PreviewComparer } from "./display-filter/preview-comparer";
import { CurrentSettingsPanel } from "./display-filter/current-settings-panel";
import { DisplayFilterDialogs } from "./display-filter/dialogs";
export default function DisplayFilterPage() {
  const { filterHotkey, saveFilterHotkey } = useAppStartup();
  const [settings, setSettings] = useState<FilterSettings>({
    temperature: 6500,
    brightness: 100,
    contrast: 100,
    saturation: 100,
    r_gamma: 1.0,
    g_gamma: 1.0,
    b_gamma: 1.0,
    s_curve: 0.0,
    r_boost: 1.0,
    g_boost: 1.0,
    b_boost: 1.0,
    mode: 0,
    is_active: false,
    icc_active: false,
    active_icc_id: null,
    preview_filter_icc: null,
    preview_tint_color_icc: null,
    preview_tint_opacity_icc: null,
    stacked: false,
    stack_preset_ids: [],
  });
  const [presets, setPresets] = useState<FilterPreset[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [autoApplyOnStartup, setAutoApplyOnStartup] = useState(false);
  // 滤镜工具包(icc-tools)状态:商店版不打包,缺失时引导下载
  const [iccToolsInstalled, setIccToolsInstalled] = useState(true);
  const [iccToolsBusy, setIccToolsBusy] = useState(false);
  const [iccToolsProgress, setIccToolsProgress] = useState<{ phase: string; progress: number; detail: string } | null>(null);

  useEffect(() => {
    (async () => {
      const v = await store.get<boolean>("lunathbox_auto_apply");
      if (v !== null && v !== undefined) {
        setAutoApplyOnStartup(v);
      } else {
        setAutoApplyOnStartup(localStorage.getItem("lunathbox_auto_apply") === "true");
      }
    })();
  }, []);

  // 检测滤镜工具包(icc-tools)是否存在,并监听下载进度
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void (async () => {
      try {
        const status: { installed: boolean; path: string | null } = await invoke("check_icc_tools");
        setIccToolsInstalled(status.installed);
      } catch {
        setIccToolsInstalled(false);
      }
      const handler = await listen<{ phase: string; progress: number; detail: string }>(
        "icc-tools-download-progress",
        (event) => setIccToolsProgress(event.payload),
      ).catch(() => undefined);
      unlisten = handler;
    })();
    return () => unlisten?.();
  }, []);

  // 恢复「使用多个滤镜」开关状态
  useEffect(() => {
    (async () => {
      const v = await store.get<boolean>("lunathbox_multi_filter");
      if (v !== null && v !== undefined) {
        setMultiFilterEnabled(v);
      } else {
        setMultiFilterEnabled(localStorage.getItem("lunathbox_multi_filter") === "true");
      }
    })();
  }, []);
  const [activePresetId, setActivePresetId] = useState<string>("");
  const [savedCustom, setSavedCustom] = useState<{
    temperature: number;
    brightness: number;
    contrast: number;
    saturation: number;
    r_gamma: number;
    g_gamma: number;
    b_gamma: number;
  } | null>(null);
  const [hasChanges, setHasChanges] = useState(false);
  const [inputVersion, setInputVersion] = useState(0);
  const [manualPresetChange, setManualPresetChange] = useState(false);
  const [iccPresets, setIccPresets] = useState<IccPresetInfo[]>([]);
  const [activeIccId, setActiveIccId] = useState<string | null>(null);
  const [deleteIccId, setDeleteIccId] = useState<string | null>(null);
  const [deleteUserPresetId, setDeleteUserPresetId] = useState<string | null>(null);
  const [showSavePresetDialog, setShowSavePresetDialog] = useState(false);
  const [presetNameInput, setPresetNameInput] = useState("");
  const [userPresets, setUserPresets] = useState<UserFilterPresetInfo[]>([]);
  // ICC 滤镜预览参数
  const [iccPreviewFilter, setIccPreviewFilter] = useState<string | null>(null);
  const [iccTintColor, setIccTintColor] = useState<string | null>(null);
  const [iccTintOpacity, setIccTintOpacity] = useState<number>(0);
  const cancelDeleteRef = useRef<HTMLButtonElement>(null);
  const [displays, setDisplays] = useState<DisplayInfo[]>([]);
  const [activeDisplayIndex, setActiveDisplayIndex] = useState<number>(0);
  // 是否选中"主显示器"入口（与列表中的主屏型号项互斥，对应准心菜单的 -1 语义）
  const [usePrimaryDisplay, setUsePrimaryDisplay] = useState(true);
  const activeDisplayIndexRef = useRef(0);
  // 游戏启动时自动应用滤镜
  const [gameFilterEnabled, setGameFilterEnabled] = useState(false);
  const [gameFilterGames, setGameFilterGames] = useState<GameEntry[]>([]);
  const [isGameFilterBusy, setIsGameFilterBusy] = useState(false);
  const [isGameFilterListOpen, setIsGameFilterListOpen] = useState(false);
  
  // 多滤镜叠加模式：开关（持久化）+ 选中列表（点选标记，需手动应用）
  const [multiFilterEnabled, setMultiFilterEnabled] = useState(false);
  const [selectedStackIds, setSelectedStackIds] = useState<string[]>([]);
  
  const editValuesRef = useRef({
    temperature: 6500,
    brightness: 100,
    contrast: 100,
    saturation: 100,
    r_gamma: 1.0,
    g_gamma: 1.0,
    b_gamma: 1.0,
  });
  
  const { t } = useTranslation();
  const toast = useDynamicIsland("filter");

  const {
    liquidGlassEnabled,
    effectiveBlur,
    primaryColor,
    contrastText,
    getHoverColor,
    headingColor,
    cardBg,
    cardBorder,
    textColor,
    subTextColor,
    sliderBg,
    infoBg,
    inputBg,
    miniGlassBg,
    miniGlassBorder,
    miniGlassGlow,
    hoverBg,
    menuListBg,
  } = useDisplayFilterStyles();

  const loadSettings = useCallback(async () => {
    try {
      const result: FilterSettings = await invoke("get_filter_settings", { displayIndex: activeDisplayIndexRef.current });
      setSettings(result);
      // 叠加模式：回填已应用的组合徽标（不覆盖用户进行中的点选）
      if (result.stacked && result.stack_preset_ids) {
        setSelectedStackIds(result.stack_preset_ids);
      }
      // 恢复 ICC 激活状态 — 映射 active_icc_id 回预设卡片
      if (result.icc_active && result.active_icc_id) {
        setActiveIccId(result.active_icc_id);
        const mappedId = ICC_TO_PRESET[result.active_icc_id];
        setActivePresetId(mappedId || "");
        setIccPreviewFilter(result.preview_filter_icc || null);
        setIccTintColor(result.preview_tint_color_icc || null);
        setIccTintOpacity(result.preview_tint_opacity_icc ?? 0);
        setManualPresetChange(true);
        setTimeout(() => setManualPresetChange(false), 100);
      } else {
        // 切换显示器或该显示器滤镜未启用时，清除上一个显示器的选中高亮，
        // 确保开关与预设/ICC 选择都反映当前显示器的真实状态。
        setActiveIccId(null);
        setActivePresetId("");
        setIccPreviewFilter(null);
        setIccTintColor(null);
        setIccTintOpacity(0);
      }
    } catch (error) {
      console.error("Failed to load filter settings:", error);
    }
  }, []);

  const loadPresets = useCallback(async () => {
    if (cachedPresets) setPresets(cachedPresets);
    try {
      const result: FilterPreset[] = await invoke("get_filter_presets");
      setCachedPresets(result);
      setPresets(result);
    } catch (error) {
      console.error("Failed to load presets:", error);
    }
  }, []);

  const loadCustomSettings = useCallback(async () => {
    try {
      const result = await invoke<{ temperature: number; brightness: number; contrast: number; saturation: number; r_gamma: number; g_gamma: number; b_gamma: number }>("get_custom_filter_settings", { displayIndex: activeDisplayIndexRef.current });
      editValuesRef.current = {
        temperature: result.temperature,
        brightness: result.brightness,
        contrast: result.contrast,
        saturation: result.saturation,
        r_gamma: result.r_gamma ?? 1.0,
        g_gamma: result.g_gamma ?? 1.0,
        b_gamma: result.b_gamma ?? 1.0,
      };
      setSavedCustom(result);
    } catch (error) {
      console.error("Failed to load custom settings:", error);
      const defaults = {
        temperature: 6500,
        brightness: 100,
        contrast: 100,
        saturation: 100,
        r_gamma: 1.0,
        g_gamma: 1.0,
        b_gamma: 1.0,
      };
      editValuesRef.current = defaults;
      setSavedCustom(defaults);
    }
  }, []);

  const loadIccPresets = useCallback(async () => {
    if (cachedIccPresets) setIccPresets(cachedIccPresets);
    try {
      const result: IccPresetInfo[] = await invoke("get_icc_presets");
      setCachedIccPresets(result);
      setIccPresets(result);
    } catch (error) {
      console.error("Failed to load ICC presets:", error);
    }
  }, []);

  const loadUserFilterPresets = useCallback(async () => {
    if (cachedUserPresets) setUserPresets(cachedUserPresets);
    try {
      const result: UserFilterPresetInfo[] = await invoke("get_user_filter_presets");
      setCachedUserPresets(result);
      setUserPresets(result);
    } catch (error) {
      console.error("Failed to load user filter presets:", error);
    }
  }, []);

  const loadDisplays = useCallback(async () => {
    // 先用缓存立即上屏（若有），再后台刷新
    if (cachedDisplays && cachedDisplays.length > 0) {
      setDisplays(cachedDisplays);
      const cachedIdx = cachedDisplays.find((d) => d.is_primary)?.index ?? cachedDisplays[0].index;
      setActiveDisplayIndex(cachedIdx);
      activeDisplayIndexRef.current = cachedIdx;
    }
    try {
      const result: DisplayInfo[] = await invoke("get_displays");
      if (result.length > 0) {
        setCachedDisplays(result);
        setDisplays(result);
        const idx = result.find((d) => d.is_primary)?.index ?? result[0].index;
        setActiveDisplayIndex(idx);
        activeDisplayIndexRef.current = idx;
        await invoke("set_active_display", { displayIndex: idx });
      } else {
        setCachedDisplays([{ index: 0, name: "DISPLAY1", device_name: "DISPLAY1", is_primary: true, width: 0, height: 0 }]);
        setDisplays(cachedDisplays);
      }
    } catch (error) {
      console.error("Failed to load displays:", error);
      setCachedDisplays([{ index: 0, name: "DISPLAY1", device_name: "DISPLAY1", is_primary: true, width: 0, height: 0 }]);
      setDisplays(cachedDisplays);
    }
  }, []);

  const loadGameFilterStatus = useCallback(async () => {
    if (cachedGameFilterStatus) {
      setGameFilterEnabled(cachedGameFilterStatus.enabled);
      setGameFilterGames(cachedGameFilterStatus.games);
    }
    try {
      const result: GameFilterStatus = await invoke("get_game_filter_status");
      setCachedGameFilterStatus(result);
      setGameFilterEnabled(result.enabled);
      setGameFilterGames(result.games);
    } catch (error) {
      console.error("Failed to load game filter status:", error);
    }
  }, []);

  const handleToggleGameFilter = useCallback(async (enabled: boolean) => {
    setIsGameFilterBusy(true);
    try {
      await invoke("set_game_filter_enabled", { enabled });
      setGameFilterEnabled(enabled);
    } catch (error) {
      console.error("Failed to set game filter enabled:", error);
      toast({
        title: t("displayFilter.gameFilterError"),
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      setIsGameFilterBusy(false);
    }
  }, [toast, t]);

  // 切换「使用多个滤镜」开关（持久化到本地 store）
  const handleToggleMultiFilter = useCallback((enabled: boolean) => {
    setMultiFilterEnabled(enabled);
    localStorage.setItem("lunathbox_multi_filter", enabled ? "true" : "false");
    store.set("lunathbox_multi_filter", enabled).then(() => store.save());
    if (enabled) {
      // 多选模式：把当前已生效的滤镜自动带入选中列表（否则已开启的滤镜无徽标且会丢失）
      let initial: string[] = [];
      if (settings.stacked && settings.stack_preset_ids.length > 0) {
        // 本就是叠加 → 沿用已应用的组合
        initial = settings.stack_preset_ids;
      } else if (settings.is_active) {
        if (activeIccId && activeIccId !== "") {
          // 内置预设 ICC（builtin_LunathBox_*）映射回预设卡 id；其它 ICC 直接用原 id
          initial = [ICC_TO_PRESET[activeIccId] || activeIccId];
        } else if (activePresetId && activePresetId !== "" && activePresetId !== "custom") {
          initial = [activePresetId];
        } else {
          // 兜底：按当前参数匹配预设卡（自定义/用户预设应用后 mode 归 0 的场景）
          const matched = presets.find(
            (p) =>
              p.mode === settings.mode &&
              p.temperature === settings.temperature &&
              p.brightness === settings.brightness &&
              p.contrast === settings.contrast &&
              p.saturation === settings.saturation,
          );
          if (matched) initial = [matched.id];
        }
      }
      setSelectedStackIds(initial);
      // 中止单选高亮，避免与徽标混淆
      setActivePresetId("");
      setActiveIccId(null);
    } else {
      // 关闭多选：清空进行中的点选，恢复单选行为
      setSelectedStackIds([]);
      if (!settings.stacked) {
        setActivePresetId("");
      }
    }
  }, [settings, activeIccId, activePresetId, presets]);

  // 将当前选中组合同步到后端（主开关开启时即时应用；空组合 = 清除叠加）
  const syncStackToBackend = useCallback(async (ids: string[]) => {
    try {
      const result = await invoke<{ success: boolean; settings: FilterSettings }>("apply_filter_stack", {
        displayIndex: activeDisplayIndexRef.current,
        presetIds: ids,
      });
      if (result.success) {
        setSettings(result.settings as FilterSettings);
        setActiveIccId(null);
        setActivePresetId("");
      }
    } catch (error) {
      toast({
        title: t("displayFilter.error"),
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    }
  }, [toast, t]);

  // 多选点选/取消：仅做标记；主开关已开启时改选组合即时重新生效
  const toggleStackSelection = useCallback((id: string) => {
    const next = selectedStackIds.includes(id)
      ? selectedStackIds.filter((x) => x !== id)
      : [...selectedStackIds, id];
    setSelectedStackIds(next);
    if (settings.is_active) {
      void syncStackToBackend(next);
    }
  }, [selectedStackIds, settings.is_active, syncStackToBackend]);

  useEffect(() => {
    activeDisplayIndexRef.current = activeDisplayIndex;
  }, [activeDisplayIndex]);

  useEffect(() => {
    // 有缓存时先同步应用，首帧即可显示已加载的数据；随后后台刷新
    if (cachedDisplays && cachedDisplays.length > 0) {
      const cachedIdx = cachedDisplays.find((d) => d.is_primary)?.index ?? cachedDisplays[0].index;
      activeDisplayIndexRef.current = cachedIdx;
    }
    loadSettings();
    loadPresets();
    loadCustomSettings();
    loadIccPresets();
    loadUserFilterPresets();
    loadGameFilterStatus();
    const timer = setTimeout(() => loadDisplays(), 0);
    return () => clearTimeout(timer);
  }, [loadDisplays, loadSettings, loadPresets, loadCustomSettings, loadIccPresets, loadUserFilterPresets, loadGameFilterStatus]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;

    listen<void>("filter-status-changed", () => {
      loadSettings();
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      if (unlisten) unlisten();
    };
  }, [loadSettings]);

  useEffect(() => {
    if (presets.length === 0 || savedCustom === null) return;
    if (manualPresetChange) return;
    if (settings.icc_active) return; // ICC 激活时跳过预设匹配
    if (activePresetId === "custom") return;
    if (activePresetId === "") return; // ICC 预设选中时跳过同步

    const exactPreset = presets.find(
      (p) =>
        p.mode === settings.mode &&
        p.temperature === settings.temperature &&
        p.brightness === settings.brightness &&
        p.contrast === settings.contrast &&
        p.saturation === settings.saturation
    );

    const matchesSavedCustom =
      settings.mode === 0 &&
      settings.temperature === savedCustom.temperature &&
      settings.brightness === savedCustom.brightness &&
      settings.contrast === savedCustom.contrast &&
      settings.saturation === savedCustom.saturation;

    let nextId: string;
    if (matchesSavedCustom) {
      nextId = "custom";
    } else if (exactPreset) {
      nextId = exactPreset.id;
    } else {
      const modePreset = presets.find((p) => p.mode === settings.mode);
      nextId = modePreset?.id ?? "";
    }

    setActivePresetId((prev) => (prev === nextId ? prev : nextId));
  }, [presets, settings, savedCustom, activePresetId, manualPresetChange]);

  const downloadIccTools = async () => {
    if (iccToolsBusy) return;
    setIccToolsBusy(true);
    setIccToolsProgress(null);
    try {
      await invoke("download_icc_tools");
      toast({
        title: t("displayFilter.iccToolsSuccess"),
        status: "success",
        duration: 3000,
      });
      const status: { installed: boolean; path: string | null } = await invoke("check_icc_tools");
      setIccToolsInstalled(status.installed);
    } catch (error) {
      toast({
        title: t("displayFilter.iccToolsFailed"),
        description: String(error),
        status: "error",
        duration: 7000,
      });
    } finally {
      setIccToolsBusy(false);
      setIccToolsProgress(null);
    }
  };

  const toggleFilter = async () => {
    setIsLoading(true);
    const willEnable = !settings.is_active;
    console.log("%c[FilterToggle] 开始操作", "color: #4CAF50; font-weight: bold", {
      willEnable,
      displayIndex: activeDisplayIndex,
      currentSettings: { ...settings },
    });

    try {
      // 启用前先检测 Gamma Ramp 支持情况
      if (willEnable) {
        console.log("%c[FilterToggle] 检测 Gamma Ramp 支持状态...", "color: #2196F3");
        try {
          const supportInfo = await invoke<{ supported: boolean; caps_value?: number; hdr_enabled?: boolean; reason?: string }>("check_gamma_support", {
            displayIndex: activeDisplayIndex,
          });
          console.log("%c[FilterToggle] Gamma Ramp 检测结果:", "color: #2196F3", {
            supported: supportInfo.supported,
            capsValue: supportInfo.caps_value,
            hdrEnabled: supportInfo.hdr_enabled,
            reason: supportInfo.reason,
          });

          if (!supportInfo.supported) {
            console.warn("%c[FilterToggle] ⚠ Gamma Ramp 可能不支持，但仍会尝试启用", "color: #FF9800; font-weight: bold", supportInfo.reason);
          }
        } catch (supportErr) {
          console.warn("%c[FilterToggle] check_gamma_support 调用失败，跳过检测", "color: #FF9800", String(supportErr));
        }
      }

      // 多选叠加模式开启：开启主开关 = 直接应用当前选中的组合
      const useStack = willEnable && multiFilterEnabled && selectedStackIds.length > 0;
      console.log("%c[FilterToggle] 调用", "color: #4CAF50", useStack ? "apply_filter_stack" : "toggle_filter", {
        displayIndex: activeDisplayIndex,
        presetIds: selectedStackIds,
      });
      const result = useStack
        ? await invoke<FilterToggleResult>("apply_filter_stack", {
            displayIndex: activeDisplayIndex,
            presetIds: selectedStackIds,
          })
        : await invoke<FilterToggleResult>("toggle_filter", { displayIndex: activeDisplayIndex });

      console.log("%c[FilterToggle] toggle_filter 返回:", "color: #4CAF50", {
        success: result.success,
        message: result.message,
        isActive: result.settings?.is_active,
        settings: result.settings,
      });

      if (result.success) {
        setSettings(result.settings as FilterSettings);
        const isActive = result.settings.is_active;
        // 先判断“跳过”：请求已处理，但操作被更新的操作取代、未执行。
        // 此时不得展示开启/关闭/清除成功的 toast（success=true 只代表请求正常处理）。
        if (result.skipped_stale) {
          toast({
            title: result.message || t("displayFilter.operationSuperseded"),
            status: "info",
            duration: 3000,
            isClosable: true,
          });
        } else if (!isActive && result.degraded) {
          // 降级清除：滤镜已移除，但未能恢复原有校色，必须如实提示而非“已禁用”。
          toast({
            title: t("displayFilter.filterDisabledDegraded"),
            status: "warning",
            duration: 5000,
            isClosable: true,
          });
        } else {
          toast({
            title: isActive
              ? t("displayFilter.filterEnabled")
              : t("displayFilter.filterDisabled"),
            status: "success",
            duration: 2000,
            isClosable: true,
          });
        }
      }
    } catch (error) {
      console.error("%c[FilterToggle] 操作失败!", "color: #f44336; font-weight: bold", {
        error: String(error),
        errorObj: error,
        willEnable,
        displayIndex: activeDisplayIndex,
      });
      toast({
        title: t("displayFilter.error"),
        description: String(error),
        status: "error",
        duration: 5000,
        isClosable: true,
      });
    } finally {
      setIsLoading(false);
    }
  };

  const applyPreset = async (preset: FilterPreset) => {
    setIsLoading(true);
    // 批量更新状态，减少重渲染
    setManualPresetChange(true);
    setActivePresetId(preset.id);
    // 注意：不要在这里清空 activeIccId / iccPreview* 。
    // 否则在 invoke 返回前，滤镜侧会短暂回退到参数化 filterStyle，造成预览“闪一下”。
    // 预览状态只在拿到后端返回后一次性更新。
    setHasChanges(false);
    setInputVersion(v => v + 1);
    
    try {
      const result = await invoke<{ success: boolean; settings?: FilterSettings; preview_filter?: string | null; preview_tint_color?: string | null; preview_tint_opacity?: number }>("apply_preset", {
        displayIndex: activeDisplayIndex,
        presetId: preset.id,
        isActive: settings.is_active,
      });
      if (result.success) {
        // Use the backend-computed values (icc_active, preview_*) — do NOT hardcode.
        const s = result.settings;
        setSettings({
          temperature: s?.temperature ?? preset.temperature,
          brightness: s?.brightness ?? preset.brightness,
          contrast: s?.contrast ?? preset.contrast,
          saturation: s?.saturation ?? preset.saturation,
          r_gamma: s?.r_gamma ?? 1.0,
          g_gamma: s?.g_gamma ?? 1.0,
          b_gamma: s?.b_gamma ?? 1.0,
          s_curve: s?.s_curve ?? 0.0,
          r_boost: s?.r_boost ?? 1.0,
          g_boost: s?.g_boost ?? 1.0,
          b_boost: s?.b_boost ?? 1.0,
          mode: s?.mode ?? preset.mode,
          is_active: s?.is_active ?? settings.is_active,
          icc_active: s?.icc_active ?? false,
          active_icc_id: s?.active_icc_id ?? null,
          preview_filter_icc: s?.preview_filter_icc ?? null,
          preview_tint_color_icc: s?.preview_tint_color_icc ?? null,
          preview_tint_opacity_icc: s?.preview_tint_opacity_icc ?? null,
          stacked: false,
          stack_preset_ids: [],
        });
        // ICC 内置预设：使用后端返回的 ICC 预览效果（分段预览的滤镜侧）
        const hasIccPreview = !!result.preview_filter || !!result.preview_tint_color;
        if (hasIccPreview) {
          setActiveIccId(s?.active_icc_id ?? (s?.icc_active ? preset.id : null));
          setIccPreviewFilter(result.preview_filter || null);
          setIccTintColor(result.preview_tint_color || null);
          setIccTintOpacity(result.preview_tint_opacity ?? 0);
        } else {
          setActiveIccId(null);
        }
        toast({
          title: `${t("displayFilter.presetAppliedPrefix")}${preset.name}${t("displayFilter.presetAppliedSuffix")}`,
          description: !settings.is_active ? t("displayFilter.paramsUpdatedHint") : undefined,
          status: "success",
          duration: 2500,
          isClosable: true,
        });
      }
    } catch (error) {
      // 失败时清理预览，避免残留上次滤镜的预览状态
      setActiveIccId(null);
      setIccPreviewFilter(null);
      setIccTintColor(null);
      setIccTintOpacity(0);
      toast({
        title: t("displayFilter.error"),
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      setIsLoading(false);
      // 延迟重置标志，让 useEffect 跳过一次自动同步
      setTimeout(() => setManualPresetChange(false), 100);
    }
  };

  const openCustom = async () => {
    setManualPresetChange(true);
    setActivePresetId("custom");
    setActiveIccId(null);
    setIccPreviewFilter(null);
    setIccTintColor(null);
    setIccTintOpacity(0);
    setIsLoading(true);
    // 不要用当前已应用的 settings 覆盖：切换其它预设后 settings 会变成该预设参数，
    // 会冲掉未保存的编辑或磁盘上的自定义档案。editValuesRef 由 loadCustomSettings / 保存 / 用户输入维护。
    setInputVersion((v) => v + 1);
    if (savedCustom) {
      const r = editValuesRef.current;
      setHasChanges(
        r.temperature !== savedCustom.temperature ||
          r.brightness !== savedCustom.brightness ||
          r.contrast !== savedCustom.contrast ||
          r.saturation !== savedCustom.saturation ||
          r.r_gamma !== savedCustom.r_gamma ||
          r.g_gamma !== savedCustom.g_gamma ||
          r.b_gamma !== savedCustom.b_gamma
      );
      
      // 应用已保存的自定义滤镜设置
      try {
        const result = await invoke<{ success: boolean }>("set_filter_settings", {
          displayIndex: activeDisplayIndex,
          temperature: savedCustom.temperature,
          brightness: savedCustom.brightness,
          contrast: savedCustom.contrast,
          saturation: savedCustom.saturation,
          mode: 0,
          isActive: settings.is_active,
          rGamma: savedCustom.r_gamma ?? 1.0,
          gGamma: savedCustom.g_gamma ?? 1.0,
          bGamma: savedCustom.b_gamma ?? 1.0,
        });
        if (result.success) {
          setSettings(prev => ({
            temperature: savedCustom.temperature,
            brightness: savedCustom.brightness,
            contrast: savedCustom.contrast,
            saturation: savedCustom.saturation,
            r_gamma: savedCustom.r_gamma ?? 1.0,
            g_gamma: savedCustom.g_gamma ?? 1.0,
            b_gamma: savedCustom.b_gamma ?? 1.0,
            s_curve: 0.0,
            r_boost: 1.0,
            g_boost: 1.0,
            b_boost: 1.0,
            mode: 0,
            is_active: prev.is_active,
            icc_active: false,
            active_icc_id: null,
            preview_filter_icc: null,
            preview_tint_color_icc: null,
            preview_tint_opacity_icc: null,
            stacked: false,
            stack_preset_ids: [],
          }));
        }
      } catch (error) {
        console.error("Failed to apply custom settings:", error);
      }
    } else {
      setHasChanges(false);
    }
    setIsLoading(false);
    setTimeout(() => setManualPresetChange(false), 100);
  };

  const handleExportCustom = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const result: string | null = await invoke("export_custom_filter", { displayIndex: activeDisplayIndex });
      if (result) {
        toast({
          title: t("displayFilter.exportIccSuccess"),
          status: "success",
          duration: 2000,
          isClosable: true,
        });
      }
    } catch (error) {
      toast({
        title: t("displayFilter.exportIccFailed"),
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    }
  };

  const resetCustomValues = () => {
    editValuesRef.current = {
      temperature: 6500,
      brightness: 100,
      contrast: 100,
      saturation: 100,
      r_gamma: 1.0,
      g_gamma: 1.0,
      b_gamma: 1.0,
    };
    setInputVersion((v) => v + 1);
    setHasChanges(true);
  };

  const saveAndApply = async () => {
    setIsLoading(true);
    setManualPresetChange(true);
    setActivePresetId("custom");
    
    const temp = Math.max(1000, Math.min(10000, editValuesRef.current.temperature));
    const brightness = Math.max(50, Math.min(150, editValuesRef.current.brightness));
    const contrast = Math.max(50, Math.min(150, editValuesRef.current.contrast));
    const saturation = Math.max(50, Math.min(150, editValuesRef.current.saturation));
    const r_gamma = Math.max(0.5, Math.min(2.0, editValuesRef.current.r_gamma));
    const g_gamma = Math.max(0.5, Math.min(2.0, editValuesRef.current.g_gamma));
    const b_gamma = Math.max(0.5, Math.min(2.0, editValuesRef.current.b_gamma));
    
    try {
      const result = await invoke<{ success: boolean }>("set_filter_settings", {
        displayIndex: activeDisplayIndex,
        temperature: temp,
        brightness: brightness,
        contrast: contrast,
        saturation: saturation,
        mode: 0,
        isActive: settings.is_active,
        rGamma: r_gamma,
        gGamma: g_gamma,
        bGamma: b_gamma,
      });
      if (result.success) {
        setSettings(prev => ({
          temperature: temp,
          brightness: brightness,
          contrast: contrast,
          saturation: saturation,
          r_gamma: r_gamma,
          g_gamma: g_gamma,
          b_gamma: b_gamma,
          s_curve: 0.0,
          r_boost: 1.0,
          g_boost: 1.0,
          b_boost: 1.0,
          mode: 0,
          is_active: prev.is_active,
          icc_active: false,
          active_icc_id: null,
          preview_filter_icc: null,
          preview_tint_color_icc: null,
          preview_tint_opacity_icc: null,
          stacked: false,
          stack_preset_ids: [],
        }));
        
        await invoke("save_custom_filter_settings", {
          displayIndex: activeDisplayIndex,
          temperature: temp,
          brightness: brightness,
          contrast: contrast,
          saturation: saturation,
          rGamma: r_gamma,
          gGamma: g_gamma,
          bGamma: b_gamma,
        });

        setSavedCustom({
          temperature: temp,
          brightness: brightness,
          contrast: contrast,
          saturation: saturation,
          r_gamma: r_gamma,
          g_gamma: g_gamma,
          b_gamma: b_gamma,
        });
        
        setHasChanges(false);
        setInputVersion(v => v + 1);
        
        toast({
          title: t("displayFilter.saveSuccess"),
          status: "success",
          duration: 2000,
          isClosable: true,
        });
      }
    } catch (error) {
      toast({
        title: t("displayFilter.error"),
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      setIsLoading(false);
      setTimeout(() => setManualPresetChange(false), 100);
    }
  };

  const saveCurrentAsPreset = async () => {
    const name = presetNameInput.trim();
    if (!name) return;

    const temp = Math.max(1000, Math.min(10000, editValuesRef.current.temperature));
    const brightness = Math.max(50, Math.min(150, editValuesRef.current.brightness));
    const contrast = Math.max(50, Math.min(150, editValuesRef.current.contrast));
    const saturation = Math.max(50, Math.min(150, editValuesRef.current.saturation));
    const r_gamma = Math.max(0.5, Math.min(2.0, editValuesRef.current.r_gamma));
    const g_gamma = Math.max(0.5, Math.min(2.0, editValuesRef.current.g_gamma));
    const b_gamma = Math.max(0.5, Math.min(2.0, editValuesRef.current.b_gamma));

    try {
      await invoke("save_user_filter_preset", {
        id: null,
        name,
        temperature: temp,
        brightness,
        contrast,
        saturation,
        rGamma: r_gamma,
        gGamma: g_gamma,
        bGamma: b_gamma,
      });
      setShowSavePresetDialog(false);
      setPresetNameInput("");
      loadUserFilterPresets();
      toast({
        title: t("displayFilter.savePresetSuccess"),
        status: "success",
        duration: 2000,
        isClosable: true,
      });
    } catch (error) {
      toast({
        title: t("displayFilter.error"),
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    }
  };

  const applyUserFilterPreset = async (preset: UserFilterPresetInfo) => {
    setIsLoading(true);
    setManualPresetChange(true);
    setActivePresetId("custom");
    setActiveIccId(null);
    setIccPreviewFilter(null);
    setIccTintColor(null);
    setIccTintOpacity(0);

    try {
      const result = await invoke<{ success: boolean }>("apply_user_filter_preset", {
        displayIndex: activeDisplayIndex,
        id: preset.id,
        isActive: settings.is_active,
      });
      if (result.success) {
        setSettings({
          temperature: preset.temperature,
          brightness: preset.brightness,
          contrast: preset.contrast,
          saturation: preset.saturation,
          r_gamma: preset.r_gamma,
          g_gamma: preset.g_gamma,
          b_gamma: preset.b_gamma,
          s_curve: 0.0,
          r_boost: 1.0,
          g_boost: 1.0,
          b_boost: 1.0,
          mode: 0,
          is_active: settings.is_active,
          icc_active: false,
          active_icc_id: null,
          preview_filter_icc: null,
          preview_tint_color_icc: null,
          preview_tint_opacity_icc: null,
          stacked: false,
          stack_preset_ids: [],
        });
        editValuesRef.current = {
          temperature: preset.temperature,
          brightness: preset.brightness,
          contrast: preset.contrast,
          saturation: preset.saturation,
          r_gamma: preset.r_gamma,
          g_gamma: preset.g_gamma,
          b_gamma: preset.b_gamma,
        };
        setInputVersion(v => v + 1);
        setHasChanges(false);
      }
    } catch (error) {
      toast({
        title: t("displayFilter.error"),
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      setIsLoading(false);
      setTimeout(() => setManualPresetChange(false), 100);
    }
  };

  const handleDeleteUserPreset = async () => {
    if (!deleteUserPresetId) return;
    setIsLoading(true);
    try {
      await invoke("delete_user_filter_preset", { id: deleteUserPresetId });
      setDeleteUserPresetId(null);
      loadUserFilterPresets();
      toast({
        title: t("displayFilter.deletePresetSuccess"),
        status: "success",
        duration: 2000,
        isClosable: true,
      });
    } catch (error) {
      toast({
        title: t("displayFilter.error"),
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      setIsLoading(false);
    }
  };

  const resetToDefault = async () => {
    setManualPresetChange(true);
    setActivePresetId("");
    setActiveIccId(null);
    try {
      // Apply the 去曝光Pro ICC as display baseline
      const result = await invoke<{ success: boolean; settings?: FilterSettings }>("apply_icc_preset", { displayIndex: activeDisplayIndex, id: "builtin_LunathBox_DeExposurePro", isActive: settings.is_active });
      if (result.success) {
        const rs = result.settings;
        setSettings(prev => ({
          temperature: rs?.temperature ?? 6500,
          brightness: rs?.brightness ?? 100,
          contrast: rs?.contrast ?? 100,
          saturation: rs?.saturation ?? 100,
          r_gamma: rs?.r_gamma ?? 1.0,
          g_gamma: rs?.g_gamma ?? 1.0,
          b_gamma: rs?.b_gamma ?? 1.0,
          s_curve: rs?.s_curve ?? 0.0,
          r_boost: rs?.r_boost ?? 1.0,
          g_boost: rs?.g_boost ?? 1.0,
          b_boost: rs?.b_boost ?? 1.0,
          mode: 0,
          is_active: prev.is_active,
          icc_active: rs?.icc_active ?? false,
          active_icc_id: rs?.active_icc_id ?? null,
          preview_filter_icc: rs?.preview_filter_icc ?? null,
          preview_tint_color_icc: rs?.preview_tint_color_icc ?? null,
          preview_tint_opacity_icc: rs?.preview_tint_opacity_icc ?? null,
          stacked: false,
          stack_preset_ids: [],
        }));
        const normal = {
          temperature: 6500,
          brightness: 100,
          contrast: 100,
          saturation: 100,
          r_gamma: 1.0,
          g_gamma: 1.0,
          b_gamma: 1.0,
        };
        editValuesRef.current = normal;
        if (savedCustom) {
          setHasChanges(
            normal.temperature !== savedCustom.temperature ||
              normal.brightness !== savedCustom.brightness ||
              normal.contrast !== savedCustom.contrast ||
              normal.saturation !== savedCustom.saturation ||
              normal.r_gamma !== savedCustom.r_gamma ||
              normal.g_gamma !== savedCustom.g_gamma ||
              normal.b_gamma !== savedCustom.b_gamma
          );
        } else {
          setHasChanges(false);
        }
        setInputVersion((v) => v + 1);
        toast({
          title: t("displayFilter.resetSuccess"),
          status: "success",
          duration: 2000,
          isClosable: true,
        });
      }
    } catch (error) {
      toast({
        title: t("displayFilter.error"),
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      setTimeout(() => setManualPresetChange(false), 100);
    }
  };

  const handleImportIcc = async () => {
    setIsLoading(true);
    try {
      const filePath: string | null = await invoke("select_icc_file");
      if (!filePath) {
        setIsLoading(false);
        return;
      }

      const result = await invoke<{ success: boolean; preset: IccPresetInfo }>("import_icc_profile", { path: filePath });
      if (result.success && result.preset) {
        setIccPresets(prev => [...prev, result.preset]);
        toast({
          title: t("displayFilter.importIccSuccess"),
          status: "success",
          duration: 2000,
          isClosable: true,
        });
      }
    } catch (error) {
      toast({
        title: t("displayFilter.importIccFailed"),
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleApplyIcc = async (id: string) => {
    setIsLoading(true);
    setActiveIccId(id);
    setActivePresetId(""); // 取消内置预设选中状态
    setManualPresetChange(true);
    try {
      const result = await invoke<{ success: boolean; settings?: FilterSettings; preview_filter?: string | null; preview_tint_color?: string | null; preview_tint_opacity?: number }>("apply_icc_preset", { displayIndex: activeDisplayIndex, id, isActive: settings.is_active });
      if (result.success) {
        // 存储 ICC 预览参数
        setIccPreviewFilter(result.preview_filter || null);
        setIccTintColor(result.preview_tint_color || null);
        setIccTintOpacity(result.preview_tint_opacity ?? 0);
        if (result.settings) {
          setSettings(result.settings as FilterSettings);
        }
        toast({
          title: t("displayFilter.iccApplied"),
          description: !settings.is_active ? t("displayFilter.paramsUpdatedHint") : undefined,
          status: "success",
          duration: 2500,
          isClosable: true,
        });
      }
    } catch (error) {
      setActiveIccId(null);
      toast({
        title: t("displayFilter.error"),
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      setIsLoading(false);
      setTimeout(() => setManualPresetChange(false), 100);
    }
  };

  const handleExportIcc = async (presetId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const result: string | null = await invoke("export_preset_as_icc", { presetId });
      if (result) {
        toast({
          title: t("displayFilter.exportIccSuccess"),
          status: "success",
          duration: 2000,
          isClosable: true,
        });
      }
    } catch (error) {
      toast({
        title: t("displayFilter.exportIccFailed"),
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    }
  };

  const handleDeleteIcc = async () => {
    if (!deleteIccId) return;
    setIsLoading(true);
    try {
      const result = await invoke<{ success: boolean }>("delete_icc_preset", { id: deleteIccId });
      if (result.success) {
        setIccPresets(prev => prev.filter(p => p.id !== deleteIccId));
        if (activeIccId === deleteIccId) {
          setActiveIccId(null);
        }
        toast({
          title: t("displayFilter.deleteIccSuccess"),
          status: "success",
          duration: 2000,
          isClosable: true,
        });
      }
    } catch (error) {
      toast({
        title: t("displayFilter.error"),
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      setDeleteIccId(null);
      setIsLoading(false);
    }
  };

  // getTemperatureColor 已拆至 display-filter/constants（纯函数，原样搬移）

  const handleInputChange = (key: keyof typeof editValuesRef.current, value: string) => {
    const isGamma = key === "r_gamma" || key === "g_gamma" || key === "b_gamma";
    const numValue = isGamma ? (parseFloat(value) || 1.0) : (parseInt(value) || 0);
    editValuesRef.current[key] = numValue;
    setHasChanges(true);
  };

  const handleDisplayChange = async (value: string) => {
    const idx = parseInt(value);
    setActiveDisplayIndex(idx);
    activeDisplayIndexRef.current = idx;
    await invoke("set_active_display", { displayIndex: idx });
    loadSettings();
    loadCustomSettings();
  };

  // 主显示器的实际 index（"主显示器"入口与列表中的主屏型号项共用该值）
  const primaryDisplayIndex = useMemo(
    () => displays.find((d) => d.is_primary)?.index ?? displays[0]?.index ?? 0,
    [displays]
  );

  const content = (
    <VStack align="start" spacing={6}>
      <HeaderBar
        isLoading={isLoading}
        settings={settings}
        toggleFilter={toggleFilter}
        resetToDefault={resetToDefault}
        filterHotkey={filterHotkey}
        saveFilterHotkey={saveFilterHotkey}
        toast={toast}
      />

      {!iccToolsInstalled && (
        <IccToolsBanner
          iccToolsBusy={iccToolsBusy}
          iccToolsProgress={iccToolsProgress}
          downloadIccTools={downloadIccTools}
        />
      )}

      <ToolbarRow
        displays={displays}
        activeDisplayIndex={activeDisplayIndex}
        usePrimaryDisplay={usePrimaryDisplay}
        setUsePrimaryDisplay={setUsePrimaryDisplay}
        handleDisplayChange={handleDisplayChange}
        primaryDisplayIndex={primaryDisplayIndex}
        multiFilterEnabled={multiFilterEnabled}
        handleToggleMultiFilter={handleToggleMultiFilter}
        isLoading={isLoading}
        gameFilterEnabled={gameFilterEnabled}
        gameFilterGames={gameFilterGames}
        setIsGameFilterListOpen={setIsGameFilterListOpen}
        handleToggleGameFilter={handleToggleGameFilter}
        isGameFilterBusy={isGameFilterBusy}
        autoApplyOnStartup={autoApplyOnStartup}
        setAutoApplyOnStartup={setAutoApplyOnStartup}
      />

      <BuiltinPresetsSection
        presets={presets}
        activePresetId={activePresetId}
        multiFilterEnabled={multiFilterEnabled}
        selectedStackIds={selectedStackIds}
        toggleStackSelection={toggleStackSelection}
        applyPreset={applyPreset}
        openCustom={openCustom}
        handleExportIcc={handleExportIcc}
        handleExportCustom={handleExportCustom}
      />

      {/* User Filter Presets Section */}
      <UserPresetsSection
        userPresets={userPresets}
        multiFilterEnabled={multiFilterEnabled}
        selectedStackIds={selectedStackIds}
        toggleStackSelection={toggleStackSelection}
        applyUserFilterPreset={applyUserFilterPreset}
        setDeleteUserPresetId={setDeleteUserPresetId}
      />

      {/* ICC Color Profiles Section */}
      <IccProfilesSection
        iccPresets={iccPresets}
        activeIccId={activeIccId}
        multiFilterEnabled={multiFilterEnabled}
        selectedStackIds={selectedStackIds}
        toggleStackSelection={toggleStackSelection}
        handleApplyIcc={handleApplyIcc}
        handleImportIcc={handleImportIcc}
        isLoading={isLoading}
        setDeleteIccId={setDeleteIccId}
      />

      {/* 滤镜预览 + 当前设置 (3:1) */}
      <Flex w="full" gap={4} align="stretch" direction={{ base: "column", lg: "row" }}>
        {/* 左侧 3/4：滤镜预览对比器 */}
        <PreviewComparer
          settings={settings}
          activeIccId={activeIccId}
          iccPreviewFilter={iccPreviewFilter}
          iccTintColor={iccTintColor}
          iccTintOpacity={iccTintOpacity}
        />

        {/* 右侧 1/4：当前设置 */}
        <CurrentSettingsPanel
          settings={settings}
          activePresetId={activePresetId}
          activeIccId={activeIccId}
          iccPresets={iccPresets}
          presets={presets}
          hasChanges={hasChanges}
          isLoading={isLoading}
          inputVersion={inputVersion}
          editValuesRef={editValuesRef}
          setHasChanges={setHasChanges}
          setPresetNameInput={setPresetNameInput}
          setShowSavePresetDialog={setShowSavePresetDialog}
          saveAndApply={saveAndApply}
          resetCustomValues={resetCustomValues}
        />
      </Flex>

      <Box 
        w="full" 
        p={4} 
        borderRadius="xl" 
        bg={useColorModeValue(hexToRgba(primaryColor, 0.1), hexToRgba(primaryColor, 0.1))}
        border="1px solid"
        borderColor={useColorModeValue(hexToRgba(primaryColor, 0.3), hexToRgba(primaryColor, 0.2))}
      >
        <Text color={subTextColor} fontSize="xs">
          {t("displayFilter.tip")}
        </Text>
      </Box>
    </VStack>
  );

  return (
    <Box pt={8}>
      <DisplayFilterDialogs
        isGameFilterListOpen={isGameFilterListOpen}
        setIsGameFilterListOpen={setIsGameFilterListOpen}
        gameFilterGames={gameFilterGames}
        showSavePresetDialog={showSavePresetDialog}
        setShowSavePresetDialog={setShowSavePresetDialog}
        presetNameInput={presetNameInput}
        setPresetNameInput={setPresetNameInput}
        saveCurrentAsPreset={saveCurrentAsPreset}
        cancelDeleteRef={cancelDeleteRef}
        deleteUserPresetId={deleteUserPresetId}
        setDeleteUserPresetId={setDeleteUserPresetId}
        handleDeleteUserPreset={handleDeleteUserPreset}
        isLoading={isLoading}
        deleteIccId={deleteIccId}
        setDeleteIccId={setDeleteIccId}
        handleDeleteIcc={handleDeleteIcc}
      />
      {liquidGlassEnabled ? (
        <LiquidGlassCard
          w="full"
          boxShadow="2xl"
          overflow="hidden"
          position="relative"
          p={6}
        >
          {content}
        </LiquidGlassCard>
      ) : (
        <Card
          bg={cardBg}
          borderColor={cardBorder}
          borderWidth="1px"
          w="full"
          boxShadow="2xl"
          overflow="hidden"
          position="relative"
        >
          <CardBody p={6}>
            {content}
          </CardBody>
        </Card>
      )}
    </Box>
  );
}
