import { useState, useCallback } from "react";
import {
  Box,
  Heading,
  VStack,
  Flex,
  useColorModeValue,
} from "@chakra-ui/react";
import {
  Palette,
  Crosshair,
  Layout,
  Cpu,
  Zap,
  Monitor,
  HardDrive,
  Volume2,
  MousePointerClick,
  MousePointer2,
  Gauge,
  Braces,
  ShieldCheck,
  FlaskConical,
  DownloadCloud,
  Cloud,
  Video,
  Boxes,
  Clock,
  ScanLine,
  ScrollText,
  Keyboard,
  Eye,
  Pipette,
  Mouse,
  Activity,
  Camera,
  ListChecks,
  Pin,
  ClipboardList,
  Wand2,
  Stethoscope,
  Thermometer,
  Radar,
  ScanText,
  Network,
} from "lucide-react";
import nvidiaLogoImg from "@/assets/nvidia.png";
import csLogoImg from "@/assets/cs-logo.png";
import { useTranslation } from "react-i18next";

// NVIDIA Logo 图片组件
function NvidiaLogo({ size = 24 }: { size?: number; color?: string }) {
  return <img src={nvidiaLogoImg} width={size} height={size} style={{ objectFit: 'contain' }} alt="NVIDIA" />;
}

// CS:GO Logo 图片组件
function CsLogo({ size = 24 }: { size?: number; color?: string }) {
  return <img src={csLogoImg} width={size} height={size} style={{ objectFit: 'contain' }} alt="CS:GO" />;
}

import { ViewGrid } from "@/components/special/view-grid";
import { ViewList } from "@/components/special/view-list";
import { LayoutToggle, type LayoutMode } from "@/components/special/layout-toggle";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { store } from "@/lib/store";
import type { ViewItem } from "@/components/special/view-types";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";

const STORE_KEY = "lunathbox_builtin_tools_order";
const LS_KEY = "lunathbox_builtin_tools_order";

const defaultTools: ViewItem[] = [
  {
    id: "display-filter",
    path: "/display-filter",
    icon: Palette,
    titleKey: "sidebar.displayFilter",
    descriptionKey: "builtinTools.displayFilterDesc",
    color: "#3B82F6",
  },
  {
    id: "crosshair",
    path: "/crosshair",
    icon: Crosshair,
    titleKey: "sidebar.crosshair",
    descriptionKey: "builtinTools.crosshairDesc",
    color: "#FF6B9D",
  },
  {
    id: "overlay-panel",
    path: "/overlay-panel",
    icon: Layout,
    titleKey: "sidebar.overlayPanel",
    descriptionKey: "builtinTools.overlayPanelDesc",
    color: "#9B59B6",
  },
  {
    id: "gpu-rename",
    path: "/gpu-rename",
    icon: Cpu,
    titleKey: "sidebar.gpuRename",
    descriptionKey: "builtinTools.gpuRenameDesc",
    color: "#F39C12",
  },
  {
    id: "resolution-converter",
    path: "/resolution-converter",
    icon: Monitor,
    titleKey: "sidebar.resolutionConverter",
    descriptionKey: "builtinTools.resolutionConverterDesc",
    color: "#4A90E2",
  },
  {
    id: "dlss-preset",
    path: "/dlss-preset",
    icon: Zap,
    titleKey: "sidebar.dlssPreset",
    descriptionKey: "builtinTools.dlssPresetDesc",
    color: "#76B900",
  },
  {
    id: "disk-health",
    path: "/disk-health",
    icon: HardDrive,
    titleKey: "sidebar.diskHealth",
    descriptionKey: "builtinTools.diskHealthDesc",
    color: "#00B4D8",
  },
  {
    id: "nvidia-driver",
    path: "/nvidia-driver",
    icon: NvidiaLogo,
    titleKey: "sidebar.nvidiaDriver",
    descriptionKey: "builtinTools.nvidiaDriverDesc",
    color: "#76B900",
  },
  {
    id: "audio-eq",
    path: "/audio-eq",
    icon: Volume2,
    titleKey: "sidebar.audioEq",
    descriptionKey: "builtinTools.audioEqDesc",
    color: "#E74C3C",
  },
  {
    id: "nvidia-driver-download",
    path: "/nvidia-driver-download",
    icon: NvidiaLogo,
    titleKey: "sidebar.nvidiaDriverDownload",
    descriptionKey: "builtinTools.nvidiaDriverDownloadDesc",
    color: "#76B900",
  },
  {
    id: "macro",
    path: "/macro",
    icon: MousePointerClick,
    titleKey: "sidebar.macro",
    descriptionKey: "builtinTools.macroDesc",
    color: "#7C5CFF",
  },
  {
    id: "ocr",
    path: "/ocr",
    icon: ScanText,
    titleKey: "sidebar.ocr",
    descriptionKey: "builtinTools.ocrDesc",
    color: "#0EA5E9",
  },
  {
    id: "keyboard-test",
    path: "/keyboard-test",
    icon: Keyboard,
    titleKey: "sidebar.keyboardTest",
    descriptionKey: "builtinTools.keyboardTestDesc",
    color: "#0EA5E9",
  },
  {
    id: "eye-rest",
    path: "/eye-rest",
    icon: Eye,
    titleKey: "sidebar.eyeRest",
    descriptionKey: "builtinTools.eyeRestDesc",
    color: "#10B981",
  },
  {
    id: "speedtest",
    path: "/speedtest",
    icon: Gauge,
    titleKey: "sidebar.speedtest",
    descriptionKey: "builtinTools.speedtestDesc",
    color: "#00B4D8",
  },
  {
    id: "lan-transfer",
    path: "/builtin-tools/lan-transfer",
    icon: Network,
    titleKey: "lanTransfer.trigger",
    descriptionKey: "lanTransfer.toolDesc",
    color: "#0EA5E9",
  },
  {
    id: "delta-force",
    path: "/delta-force",
    icon: Crosshair,
    titleKey: "deltaForce.title",
    descriptionKey: "deltaForce.toolDesc",
    color: "#D97706",
  },
  {
    id: "runtime-repair",
    path: "/runtime-repair",
    icon: Braces,
    titleKey: "sidebar.runtimeRepair",
    descriptionKey: "builtinTools.runtimeRepairDesc",
    color: "#4A90E2",
  },
  {
    id: "vtx-virtualization",
    path: "/vtx-virtualization",
    icon: ShieldCheck,
    titleKey: "sidebar.vtxVirtualization",
    descriptionKey: "builtinTools.vtxVirtualizationDesc",
    color: "#38A169",
  },
  {
    id: "hidden-features",
    path: "/hidden-features",
    icon: FlaskConical,
    titleKey: "sidebar.hiddenFeatures",
    descriptionKey: "builtinTools.hiddenFeaturesDesc",
    color: "#E67E22",
    beta: true,
  },
  {
    id: "context-menu",
    path: "/context-menu",
    icon: MousePointer2,
    titleKey: "sidebar.contextMenu",
    descriptionKey: "builtinTools.contextMenuDesc",
    color: "#3B82F6",
  },
  {
    id: "download-accelerator",
    path: "/download-accelerator",
    icon: DownloadCloud,
    titleKey: "sidebar.downloadAccelerator",
    descriptionKey: "builtinTools.downloadAcceleratorDesc",
    color: "#00C896",
  },
  {
    id: "nvidia-recording",
    path: "/nvidia-recording",
    icon: Video,
    titleKey: "sidebar.nvidiaRecording",
    descriptionKey: "builtinTools.nvidiaRecordingDesc",
    color: "#76B900",
  },
  {
    id: "vac-repair",
    path: "/vac-repair",
    icon: CsLogo,
    titleKey: "sidebar.vacRepair",
    descriptionKey: "builtinTools.vacRepairDesc",
    color: "#66C0F4",
  },
  {
    id: "app-manager",
    path: "/app-manager",
    icon: Boxes,
    titleKey: "sidebar.appManager",
    descriptionKey: "builtinTools.appManagerDesc",
    color: "#4A90E2",
  },
  {
    id: "time-sync",
    path: "/time-sync",
    icon: Clock,
    titleKey: "sidebar.timeSync",
    descriptionKey: "builtinTools.timeSyncDesc",
    color: "#00B4D8",
  },
  {
    id: "screen-test",
    path: "/screen-test",
    icon: ScanLine,
    titleKey: "sidebar.screenTest",
    descriptionKey: "builtinTools.screenTestDesc",
    color: "#38B2AC",
  },
  {
    id: "bsod-log",
    path: "/bsod-log",
    icon: ScrollText,
    titleKey: "sidebar.bsodLog",
    descriptionKey: "builtinTools.bsodLogDesc",
    color: "#EF4444",
    beta: true,
  },
    {
    id: "ai-image",
    path: "/ai-image",
    icon: Wand2,
    titleKey: "sidebar.aiImage",
    descriptionKey: "builtinTools.aiImageDesc",
    color: "#8B5CF6",
  },
{
    id: "color-picker",
    path: "/color-picker",
    icon: Pipette,
    titleKey: "sidebar.colorPicker",
    descriptionKey: "builtinTools.colorPickerDesc",
    color: "#EC4899",
  },
  {
    id: "mouse-polling",
    path: "/mouse-polling",
    icon: Mouse,
    titleKey: "sidebar.mousePolling",
    descriptionKey: "builtinTools.mousePollingDesc",
    color: "#9F7AEA",
  },
  {
    id: "disk-benchmark",
    path: "/disk-benchmark",
    icon: Activity,
    titleKey: "sidebar.diskBenchmark",
    descriptionKey: "builtinTools.diskBenchmarkDesc",
    color: "#3182CE",
  },
  {
    id: "dns-probe",
    path: "/dns-probe",
    icon: Radar,
    titleKey: "dnsProbe.title",
    descriptionKey: "builtinTools.dnsProbeDesc",
    color: "#0EA5E9",
  },
  {
    id: "sysCheck",
    path: "/sys-check",
    icon: Stethoscope,
    titleKey: "sidebar.sysCheck",
    descriptionKey: "builtinTools.sysCheckDesc",
    color: "#22C55E",
  },
  {
    id: "checkup",
    path: "/checkup",
    icon: Stethoscope,
    titleKey: "checkup.title",
    descriptionKey: "checkup.description",
    color: "#38B2AC",
  },
  {
    id: "custom-optimize",
    path: "/custom-optimize",
    icon: Wand2,
    titleKey: "sidebar.customOptimize",
    descriptionKey: "builtinTools.customOptimizeDesc",
    color: "#8B5CF6",
  },
  {
    id: "fileKit",
    path: "/file-kit",
    icon: Boxes,
    titleKey: "sidebar.fileKit",
    descriptionKey: "builtinTools.fileKitDesc",
    color: "#0EA5E9",
  },
  {
    id: "guardKit",
    path: "/guard-kit",
    icon: Thermometer,
    titleKey: "sidebar.guardKit",
    descriptionKey: "builtinTools.guardKitDesc",
    color: "#F97316",
  },
  {
    id: "monitorCenter",
    path: "/monitor-center",
    icon: Activity,
    titleKey: "sidebar.monitorCenter",
    descriptionKey: "builtinTools.monitorCenterDesc",
    color: "#0EA5E9",
  },
  {
    id: "opsCenter",
    path: "/ops-center",
    icon: ListChecks,
    titleKey: "sidebar.opsCenter",
    descriptionKey: "builtinTools.opsCenterDesc",
    color: "#8B5CF6",
  },
  {
    id: "boostCenter",
    path: "/boost-center",
    icon: Zap,
    titleKey: "sidebar.boostCenter",
    descriptionKey: "builtinTools.boostCenterDesc",
    color: "#14B8A6",
  },
  {
    id: "securityCenter",
    path: "/security-center",
    icon: ShieldCheck,
    titleKey: "sidebar.securityCenter",
    descriptionKey: "builtinTools.securityCenterDesc",
    color: "#EF4444",
  },
  {
    id: "screenshot",
    path: "/screenshot",
    icon: Camera,
    titleKey: "sidebar.screenshot",
    descriptionKey: "builtinTools.screenshotDesc",
    color: "#F59E0B",
  },
  {
    id: "pin-window",
    path: "/pin-window",
    icon: Pin,
    titleKey: "sidebar.pinWindow",
    descriptionKey: "builtinTools.pinWindowDesc",
    color: "#805AD5",
  },
  {
    id: "clipboard-history",
    path: "/clipboard-history",
    icon: ClipboardList,
    titleKey: "sidebar.clipboardHistory",
    descriptionKey: "builtinTools.clipboardHistoryDesc",
    color: "#2F855A",
  },
  // 11：把「无优化动作的监测类」工具挂进内置工具（路由仍指向优化面板的子页）
  {
    id: "restore-center-entry",
    path: "/optimize/rollback",
    icon: ListChecks,
    titleKey: "sidebar.restoreCenter",
    descriptionKey: "builtinTools.restoreCenterDesc",
    color: "#E67E22",
  },
  {
    id: "screen-off-entry",
    path: "/optimize/screen-off",
    icon: Monitor,
    titleKey: "sidebar.screenOff",
    descriptionKey: "builtinTools.screenOffDesc",
    color: "#4A90E2",
  },
  {
    id: "memory-rank-entry",
    path: "/optimize/memory-rank",
    icon: Gauge,
    titleKey: "sidebar.memoryRank",
    descriptionKey: "builtinTools.memoryRankDesc",
    color: "#8B5CF6",
  },
  {
    id: "ping-monitor-entry",
    path: "/optimize/ping-monitor",
    icon: Radar,
    titleKey: "sidebar.pingMonitor",
    descriptionKey: "builtinTools.pingMonitorDesc",
    color: "#0EA5E9",
  },
  {
    id: "cloud-drive",
    path: "/builtin-tools/cloud-drive",
    icon: Cloud,
    titleKey: "sidebar.cloudDrive",
    descriptionKey: "builtinTools.cloudDriveDesc",
    color: "#00A3FF",
    beta: true,
  },
];

function loadOrder(): string[] | null {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const ids: string[] = JSON.parse(raw);
      if (Array.isArray(ids) && ids.length > 0) return ids;
    }
  } catch { /* ignore */ }
  return null;
}

function saveOrder(ids: string[]) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(ids));
    store.set(STORE_KEY, ids).then(() => store.save());
  } catch { /* ignore */ }
}

function applyOrder(allTools: ViewItem[], orderIds: string[]): ViewItem[] {
  const map = new Map(allTools.map((t) => [t.id, t]));
  const ordered: ViewItem[] = [];
  for (const id of orderIds) {
    const tool = map.get(id);
    if (tool) {
      ordered.push(tool);
      map.delete(id);
    }
  }
  // Append any new tools not in the saved order
  for (const tool of map.values()) {
    ordered.push(tool);
  }
  return ordered;
}

export default function BuiltinToolsPage() {
  const { t } = useTranslation();
  const [layoutMode, setLayoutMode] = useState<LayoutMode>("grid");

  const [tools, setTools] = useState<ViewItem[]>(() => {
    const saved = loadOrder();
    if (saved) return applyOrder(defaultTools, saved);
    return defaultTools;
  });

  const handleReorder = useCallback((newTools: ViewItem[]) => {
    setTools(newTools);
    saveOrder(newTools.map((t) => t.id));
  }, []);

  const headingColor = useColorModeValue("gray.900", "#ffffff");
  const adaptiveTitle = useAdaptiveTextColor();

  const content = (
    <VStack align="start" spacing={6}>
      <Flex w="full" justify="space-between" align="center">
        <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
          {t("builtinTools.title")}
        </Heading>
        <LiquidGlassCard display="inline-flex" p={1} boxShadow="sm">
          <LayoutToggle mode={layoutMode} onChange={setLayoutMode} />
        </LiquidGlassCard>
      </Flex>
      {layoutMode === "grid" ? (
        <ViewGrid tools={tools} onReorder={handleReorder} />
      ) : (
        <ViewList tools={tools} onReorder={handleReorder} />
      )}
    </VStack>
  );

  return (
    <Box pt={8}>
      {content}
    </Box>
  );
}
