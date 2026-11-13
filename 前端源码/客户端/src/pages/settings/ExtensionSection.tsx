"use client";

// 设置页「浏览器扩展」分区
//
// 三块内容：
// 1. 连接状态：桥接是否与桌面端连通（已连接 / 桌面端未运行 / 端口不对）
// 2. 安装情况：本机是否装了扩展、装的是哪个版本
// 3. 云端版本：服务器上的最新扩展包，可一键下载到下载目录
//
// 文案全部是中文短句，原始异常 / URL / DNS 报错只进 console，不上界面。

import {
  Box,
  HStack,
  Text,
  VStack,
  useColorModeValue,
  Badge,
  Spinner,
} from "@chakra-ui/react";
import {
  LuDownload,
  LuRefreshCw,
  LuFolderOpen,
  LuCheck,
  LuPuzzle,
  LuTriangleAlert,
} from "react-icons/lu";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { LiquidGlassButton } from "@/components/special/liquid-glass-button";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import {
  BRIDGE_PORT,
  EXTENSION_FALLBACK_URL,
  downloadExtensionPackage,
  fetchBridgeExtensionInfo,
  fetchExtensionPackage,
  formatBytes,
  isNewerVersion,
  probeBridge,
  revealExtensionPackage,
  type BridgeState,
  type ExtensionPackage,
} from "@/lib/extension";
import { APP_VERSION } from "@/lib/app-version";

/** 状态徽章配色：好 / 提醒 / 异常 */
function statusColors(state: BridgeState) {
  switch (state) {
    case "connected":
      return { fg: "#38a169", bg: "rgba(56,161,105,0.14)" };
    case "app_not_running":
      return { fg: "#d69e2e", bg: "rgba(214,158,46,0.14)" };
    case "port_mismatch":
      return { fg: "#d69e2e", bg: "rgba(214,158,46,0.14)" };
    case "unknown":
      return { fg: "#a0aec0", bg: "rgba(160,174,192,0.14)" };
    default:
      return { fg: "#e53e3e", bg: "rgba(229,62,62,0.12)" };
  }
}

/** 一行「标签 - 值」 */
function InfoRow({
  label,
  value,
  valueColor,
  children,
}: {
  label: string;
  value?: string;
  valueColor?: string;
  children?: React.ReactNode;
}) {
  const labelColor = useColorModeValue("gray.600", "#b0b3bd");
  const valueTextColor = useColorModeValue("gray.800", "#f2f4f8");
  return (
    <HStack justify="space-between" align="center" spacing={4}>
      <Text fontSize="sm" color={labelColor} flexShrink={0}>
        {label}
      </Text>
      {children ?? (
        <Text
          fontSize="sm"
          fontWeight="medium"
          color={valueColor || valueTextColor}
          textAlign="right"
          wordBreak="break-all"
        >
          {value || "-"}
        </Text>
      )}
    </HStack>
  );
}

function ExtensionSettings() {
  const { t } = useTranslation();
  const toast = useDynamicIsland("settings");
  const titleColor = useColorModeValue("gray.800", "#ffffff");
  const labelColor = useColorModeValue("gray.700", "#ffffff");
  const subLabelColor = useColorModeValue("gray.500", "#b0b3bd");
  const hairline = useColorModeValue("gray.100", "#262626");

  const [bridgeState, setBridgeState] = useState<BridgeState>("unknown");
  const [desktopVersion, setDesktopVersion] = useState("");
  const [bridgePort, setBridgePort] = useState(BRIDGE_PORT);

  const [installed, setInstalled] = useState(false);
  const [installedVersion, setInstalledVersion] = useState("");

  const [cloudPackage, setCloudPackage] = useState<ExtensionPackage | null>(null);
  const [cloudLoading, setCloudLoading] = useState(true);
  const [cloudFailed, setCloudFailed] = useState(false);

  const [refreshing, setRefreshing] = useState(false);
  const [downloading, setDownloading] = useState(false);

  /** 当前已安装版本（装了才是权威版本；没装就看云端） */
  const localVersion = installedVersion || "";
  /** 云端有版本且比本地新 */
  const hasUpdate = Boolean(
    cloudPackage?.version && isNewerVersion(localVersion || "0.0.0", cloudPackage.version),
  );

  /** 刷新一次：桥接状态 + 安装情况 + 云端版本 */
  const refresh = useCallback(async (silent?: boolean) => {
    if (!silent) setRefreshing(true);
    try {
      // 1) 桥接连通情况（三态）
      const probe = await probeBridge(BRIDGE_PORT);
      setBridgeState(probe.state);
      setDesktopVersion(probe.appVersion);
      setBridgePort(probe.port);

      // 2) 桥接的 /extension 端点：带本机安装情况与云端信息
      const info = await fetchBridgeExtensionInfo(BRIDGE_PORT);
      if (info) {
        setInstalled(Boolean(info.installed?.installed));
        setInstalledVersion(String(info.installed?.version || ""));
        // available=false 表示服务器还没放扩展配置，桥接给的是占位包，
        // 不能当作"云端最新版本"展示 —— 走友好提示那一支。
        if (info.available && info.package?.version) {
          setCloudPackage(info.package);
          setCloudFailed(false);
        } else {
          setCloudFailed(true);
        }
        if (info.app_version) setDesktopVersion(info.app_version);
      } else {
        setInstalled(false);
        setInstalledVersion("");
      }

      // 3) 云端直接拉一次：桥接拿不到时也能拿到（服务器已放配置的正常路径）
      const pkg = await fetchExtensionPackage();
      if (pkg) {
        setCloudPackage(pkg);
        setCloudFailed(false);
      } else if (!info?.available) {
        setCloudFailed(true);
      }
    } finally {
      setCloudLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void refresh(true);
  }, [refresh]);

  /** 下载最新版扩展：普通下载落盘到下载目录，再打开所在文件夹 */
  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    toast({
      title: t("settings.extensionSettings.downloading"),
      status: "loading",
    });
    try {
      const result = await downloadExtensionPackage(BRIDGE_PORT);
      if (!result.ok) {
        toast({
          title: t("settings.extensionSettings.downloadFailed"),
          status: "error",
        });
        return;
      }
      await revealExtensionPackage(result.path, BRIDGE_PORT);
      toast({
        title: t("settings.extensionSettings.downloadDone"),
        status: "success",
      });
    } catch {
      toast({
        title: t("settings.extensionSettings.downloadFailed"),
        status: "error",
      });
    } finally {
      setDownloading(false);
    }
  };

  const stateColor = statusColors(bridgeState);
  const stateText = (() => {
    switch (bridgeState) {
      case "connected":
        return t("settings.extensionSettings.stateConnected");
      case "app_not_running":
        return t("settings.extensionSettings.stateAppNotRunning");
      case "port_mismatch":
        return t("settings.extensionSettings.statePortMismatch");
      default:
        return t("settings.extensionSettings.stateChecking");
    }
  })();

  return (
    <Box>
      <HStack mb={6} justify="space-between" align="center">
        <Box>
          <Text fontSize="lg" fontWeight="bold" color={titleColor}>
            {t("settings.extensionSettings.title")}
          </Text>
          <Text fontSize="sm" color={subLabelColor} mt={1}>
            {t("settings.extensionSettings.description")}
          </Text>
        </Box>
        <LiquidGlassButton
          size="sm"
          variant="solid"
          borderRadius="lg"
          onClick={() => void refresh()}
          isDisabled={refreshing}
          leftIcon={
            refreshing ? (
              <LuRefreshCw className="animate-spin" size={14} />
            ) : (
              <LuRefreshCw size={14} />
            )
          }
        >
          {refreshing
            ? t("settings.extensionSettings.refreshing")
            : t("settings.extensionSettings.refresh")}
        </LiquidGlassButton>
      </HStack>

      {/* 连接状态 */}
      <LiquidGlassCard p={5} boxShadow="sm" mb={4}>
        <HStack spacing={3} align="center" mb={4}>
          <Box
            w="8px"
            h="8px"
            borderRadius="full"
            bg={stateColor.fg}
            flexShrink={0}
          />
          <Text fontSize="sm" fontWeight="bold" color={labelColor}>
            {t("settings.extensionSettings.connectionTitle")}
          </Text>
          <Badge
            bg={stateColor.bg}
            color={stateColor.fg}
            borderRadius="md"
            px={2}
            py={0.5}
            fontSize="xs"
          >
            {stateText}
          </Badge>
        </HStack>

        <VStack spacing={3} align="stretch">
          <InfoRow
            label={t("settings.extensionSettings.bridgePort")}
            value={String(bridgePort)}
          />
          <Box h="1px" bg={hairline} />
          <InfoRow
            label={t("settings.extensionSettings.desktopVersion")}
            value={desktopVersion || APP_VERSION}
          />
          <Box h="1px" bg={hairline} />
          <InfoRow
            label={t("settings.extensionSettings.connectionHint")}
            value={t(`settings.extensionSettings.hint.${bridgeState}`)}
            valueColor={stateColor.fg}
          />
        </VStack>
      </LiquidGlassCard>

      {/* 扩展安装情况 */}
      <LiquidGlassCard p={5} boxShadow="sm" mb={4}>
        <HStack spacing={3} align="center" mb={4}>
          <LuPuzzle size={16} color={subLabelColor} />
          <Text fontSize="sm" fontWeight="bold" color={labelColor}>
            {t("settings.extensionSettings.installTitle")}
          </Text>
        </HStack>

        <VStack spacing={3} align="stretch">
          <InfoRow
            label={t("settings.extensionSettings.installed")}
            value={
              installed
                ? t("settings.extensionSettings.installedYes")
                : t("settings.extensionSettings.installedNo")
            }
            valueColor={installed ? "#38a169" : "#d69e2e"}
          />
          <Box h="1px" bg={hairline} />
          <InfoRow
            label={t("settings.extensionSettings.localVersion")}
            value={localVersion || t("settings.extensionSettings.versionUnknown")}
          />
          {!installed && (
            <>
              <Box h="1px" bg={hairline} />
              <HStack spacing={2} align="start">
                <LuTriangleAlert size={14} color="#d69e2e" style={{ marginTop: 2 }} />
                <Text fontSize="sm" color={subLabelColor} lineHeight="1.6">
                  {t("settings.extensionSettings.installHint")}
                </Text>
              </HStack>
            </>
          )}
        </VStack>
      </LiquidGlassCard>

      {/* 云端版本 + 下载 */}
      <LiquidGlassCard p={5} boxShadow="sm">
        <HStack spacing={3} align="center" mb={4}>
          <LuDownload size={16} color={subLabelColor} />
          <Text fontSize="sm" fontWeight="bold" color={labelColor}>
            {t("settings.extensionSettings.cloudTitle")}
          </Text>
          {hasUpdate && (
            <Badge
              bg="rgba(214,158,46,0.16)"
              color="#d69e2e"
              borderRadius="md"
              px={2}
              py={0.5}
              fontSize="xs"
            >
              {t("settings.extensionSettings.newVersion")}
            </Badge>
          )}
        </HStack>

        {cloudLoading ? (
          <HStack spacing={2}>
            <Spinner size="xs" color={subLabelColor} />
            <Text fontSize="sm" color={subLabelColor}>
              {t("settings.extensionSettings.cloudLoading")}
            </Text>
          </HStack>
        ) : cloudFailed || !cloudPackage?.version ? (
          <HStack spacing={2} align="start">
            <LuTriangleAlert size={14} color="#d69e2e" style={{ marginTop: 2 }} />
            <Text fontSize="sm" color={subLabelColor} lineHeight="1.6">
              {t("settings.extensionSettings.cloudUnavailable")}
            </Text>
          </HStack>
        ) : (
          <VStack spacing={3} align="stretch">
            <InfoRow
              label={t("settings.extensionSettings.cloudVersion")}
              value={cloudPackage.version}
              valueColor={hasUpdate ? "#d69e2e" : undefined}
            />
            <Box h="1px" bg={hairline} />
            <InfoRow
              label={t("settings.extensionSettings.cloudSize")}
              value={formatBytes(cloudPackage.size)}
            />
            {cloudPackage.updated_at && (
              <>
                <Box h="1px" bg={hairline} />
                <InfoRow
                  label={t("settings.extensionSettings.cloudUpdated")}
                  value={cloudPackage.updated_at}
                />
              </>
            )}
            <Box h="1px" bg={hairline} />
            <HStack spacing={2}>
              <LiquidGlassButton
                size="sm"
                variant="solid"
                borderRadius="lg"
                onClick={() => void handleDownload()}
                isDisabled={downloading}
                leftIcon={
                  downloading ? (
                    <LuRefreshCw className="animate-spin" size={14} />
                  ) : (
                    <LuDownload size={14} />
                  )
                }
              >
                {downloading
                  ? t("settings.extensionSettings.downloading")
                  : hasUpdate
                    ? t("settings.extensionSettings.downloadLatest")
                    : t("settings.extensionSettings.download")}
              </LiquidGlassButton>
              <LiquidGlassButton
                size="sm"
                variant="outline"
                borderRadius="lg"
                onClick={() =>
                  void window.open(EXTENSION_FALLBACK_URL, "_blank", "noopener")
                }
                leftIcon={<LuFolderOpen size={14} />}
              >
                {t("settings.extensionSettings.openInBrowser")}
              </LiquidGlassButton>
            </HStack>
            {!hasUpdate && localVersion && (
              <HStack spacing={2}>
                <LuCheck size={14} color="#38a169" />
                <Text fontSize="sm" color={subLabelColor}>
                  {t("settings.extensionSettings.upToDate")}
                </Text>
              </HStack>
            )}
          </VStack>
        )}
      </LiquidGlassCard>
    </Box>
  );
}

export default ExtensionSettings;