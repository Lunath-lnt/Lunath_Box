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
  IconButton,
} from "@chakra-ui/react";
import {
  LuDownload,
  LuRefreshCw,
  LuFolderOpen,
  LuCheck,
  LuPuzzle,
  LuBookOpen,
  LuStore,
  LuTriangleAlert,
  LuShieldCheck,
  LuCopy,
} from "react-icons/lu";
import { Fragment, useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { ExtensionGuideModal } from "@/components/special/extension-guide-modal";
import { LiquidGlassButton } from "@/components/special/liquid-glass-button";
import { CustomSelect } from "@/components/special/custom-select";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import {
  ACCEL_THREAD_OPTIONS,
  loadAccelThreads,
  saveAccelThreads,
} from "@/lib/accel-threads";
import {
  BRIDGE_PORT,
  EXTENSION_FALLBACK_URL,
  downloadExtensionPackage,
  fetchBridgeExtensionInfo,
  fetchExtensionPackage,
  formatBytes,
  isNewerVersion,
  pickAuthoritativeInstall,
  probeBridge,
  revealExtensionPackage,
  STORE_EXTENSION_URL,
  type BridgeState,
  type ExtensionPackage,
} from "@/lib/extension";
import { APP_VERSION } from "@/lib/app-version";
import { localizeBackendError } from "@/lib/localize-backend-error";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";

/** 浏览器授权状态（Rust extension_policy::extension_policy_status） */
interface ExtensionPolicyStatus {
  extension_id: string;
  policies: { browser: string; allowlisted: boolean; forcelisted: boolean; registered: boolean }[];
  browsers: { browser: string; profile: string; installed: boolean; enabled: boolean; version: string }[];
}

/** 状态徽章配色：好 / 提醒 / 异常 */
function statusColors(state: BridgeState, palette: { ok: string; warn: string; muted: string; err: string }) {
  switch (state) {
    case "connected":
      return { fg: palette.ok, bg: "rgba(56,161,105,0.14)" };
    case "app_not_running":
      return { fg: palette.warn, bg: "rgba(214,158,46,0.14)" };
    case "port_mismatch":
      return { fg: palette.warn, bg: "rgba(214,158,46,0.14)" };
    case "unknown":
      return { fg: palette.muted, bg: "rgba(160,174,192,0.14)" };
    default:
      return { fg: palette.err, bg: "rgba(229,62,62,0.12)" };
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
  const labelColor = useColorModeValue("gray.800", "white");
  const valueTextColor = useColorModeValue("gray.800", "white");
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
  const adaptiveTitle = useAdaptiveTextColor();
  const okFg = useColorModeValue("green.700", "green.300");
  const warnFg = useColorModeValue("yellow.700", "yellow.300");
  const errFg = useColorModeValue("red.700", "red.300");
  const mutedFg = useColorModeValue("gray.500", "gray.400");
  const labelColor = useColorModeValue("gray.800", "white");
  const subLabelColor = useColorModeValue("gray.600", "gray.300");
  const hairline = useColorModeValue("gray.100", "#262626");

  const [bridgeState, setBridgeState] = useState<BridgeState>("unknown");
  const [desktopVersion, setDesktopVersion] = useState("");
  // v13.2.1：端口不再是用户可改项，这里只保留「读后端实际端口」用于连接探测
  const [bridgePort, setBridgePort] = useState(BRIDGE_PORT);
  // 并发分段（0 = 自动），与下载器共用同一份设置
  const [threadValue, setThreadValue] = useState(0);
  useEffect(() => {
    void loadAccelThreads().then((s) => setThreadValue(s.value));
  }, []);

  const [installed, setInstalled] = useState(false);
  const [installedVersion, setInstalledVersion] = useState("");

  const [cloudPackage, setCloudPackage] = useState<ExtensionPackage | null>(null);
  const [cloudLoading, setCloudLoading] = useState(true);
  const [cloudFailed, setCloudFailed] = useState(false);

  const [refreshing, setRefreshing] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);

  // 浏览器授权状态（Edge/Chrome 白名单 + 扩展启用情况）
  const [policy, setPolicy] = useState<ExtensionPolicyStatus | null>(null);
  const [policyFixing, setPolicyFixing] = useState(false);

  // 刷新浏览器授权状态（白名单 + 已安装浏览器状态）
  const refreshPolicy = useCallback(async (): Promise<ExtensionPolicyStatus | null> => {
    const st = await invoke<ExtensionPolicyStatus>("extension_policy_status").catch(() => null);
    setPolicy(st);
    return st;
  }, []);

  const openExternalUrl = (url: string) => {
    void invoke("open_system_browser", { url }).catch((error) => {
      console.debug("[extension] open_system_browser failed:", error);
      window.open(url, "_blank", "noopener");
    });
  };

  const handleCopyExtensionId = async () => {
    const id = policy?.extension_id;
    if (!id) return;
    let copied = false;
    try {
      const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
      await writeText(id);
      copied = true;
    } catch (error) {
      console.debug("[extension] clipboard plugin failed:", error);
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(id);
          copied = true;
        }
      } catch (fallbackError) {
        console.debug("[extension] navigator.clipboard failed:", fallbackError);
      }
    }
    toast({
      title: copied
        ? t("settings.extensionSettings.copyIdOk")
        : t("networkOptimize.publicIp.copyFailed"),
      status: copied ? "success" : "error",
      duration: 1500,
      isClosable: true,
    });
  };

  /** 一键修复授权：把扩展 ID 写进全部已装浏览器的安装白名单 */
  const handlePolicyFix = async () => {
    if (policyFixing) return;
    setPolicyFixing(true);
    try {
      await invoke("extension_policy_fix");
      await refreshPolicy();
      toast({
        title: t("settings.extensionSettings.policyFixed"),
        status: "success",
        duration: 2200,
        isClosable: true,
      });
    } catch {
      toast({
        title: t("settings.extensionSettings.policyFixFailed"),
        status: "error",
        duration: 2600,
        isClosable: true,
      });
    } finally {
      setPolicyFixing(false);
    }
  };

  // 比对基准改为浏览器策略里的权威版本：先取 enabled 且版本最大者，
  // 否则取所有命中里版本最大者；桥接的文件扫描结果只在策略完全没命中时兜底
  const policyBest = pickAuthoritativeInstall(policy?.browsers);
  /** 到底装没装：策略命中优先，其次桥接的文件扫描 */
  const installedAny = policyBest.installed || installed;
  /** 当前已安装版本：策略里的最大版本优先，没有命中才退回文件扫描的版本 */
  const localVersion = policyBest.installed ? policyBest.version : installedVersion;
  // 未检测到安装、或版本读不出来时不判"有新版本"：去掉 || "0.0.0" 退化后
  // 空版本不再被当成 0.0.0 而误报更新
  const hasUpdate = Boolean(
    installedAny &&
      localVersion.trim() !== "" &&
      cloudPackage?.version &&
      isNewerVersion(localVersion, cloudPackage.version),
  );

  /** 刷新一次：桥接状态 + 安装情况 + 云端版本 */
  const refresh = useCallback(async (silent?: boolean) => {
    if (!silent) setRefreshing(true);
    try {
      // 0) 先问后端当前实际端口（读实际监听值，只用于连接探测，不再对用户暴露）
      const current = await invoke<number>("bridge_get_port").catch(() => BRIDGE_PORT);
      setBridgePort(current);

      // 1) 桥接连通情况（三态）
      const probe = await probeBridge(current);
      setBridgeState(probe.state);
      setDesktopVersion(probe.appVersion);
      setBridgePort(probe.port || current);

      // 2) 桥接的 /extension 端点：带本机安装情况与云端信息
      const info = await fetchBridgeExtensionInfo(current);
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
    void refreshPolicy();
  }, [refresh, refreshPolicy]);

  /** 下载最新版扩展：普通下载落盘到下载目录，再打开所在文件夹 */
  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    toast({
      title: t("settings.extensionSettings.downloading"),
      status: "loading",
    });
    try {
      const result = await downloadExtensionPackage(bridgePort);
      // 兼容尚未升级摘要策略的旧桥接：只要服务器声明了摘要，就必须确认一致才允许打开目录。
      if (!result.ok || (result.expectedSha256 && !result.verified)) {
        toast({
          title: t("settings.extensionSettings.downloadFailed"),
          status: "error",
        });
        return;
      }
      await revealExtensionPackage(result.path, bridgePort);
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

  /** 安装/修复内嵌共享扩展：不下载旧 CRX，不写旧扩展 ID。 */
  const handleInstall = async () => {
    if (installing) return;
    setInstalling(true);
    try {
      const extensionId = await invoke("extension_install_shared");
      if (typeof extensionId !== "string" || !extensionId.trim()) {
        throw new Error(t("settings.extensionSettings.installFailed"));
      }
      toast({ title: t("settings.extensionSettings.installDone"), status: "success", duration: 3200 });
      await refreshPolicy();
      await refresh(true);
    } catch (e) {
      const reason = typeof e === "string" && e.trim() ? localizeBackendError(e, t) : t("settings.extensionSettings.installFailed");
      toast({ title: reason, status: "error", duration: 3600 });
    } finally {
      setInstalling(false);
    }
  };

  const stateColor = statusColors(bridgeState, { ok: okFg, warn: warnFg, muted: mutedFg, err: errFg });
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
        <Box minW={0}>
          <Text fontSize="lg" fontWeight="bold" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
            {t("settings.extensionSettings.title")}
          </Text>
          <Text fontSize="sm" color={subLabelColor} mt={1}>
            {t("settings.extensionSettings.description")}
          </Text>
        </Box>
        <HStack spacing={2} flexShrink={0}>
          <LiquidGlassButton size="sm" variant="solid" borderRadius="lg" whiteSpace="nowrap" leftIcon={<LuBookOpen size={14} />} onClick={() => setGuideOpen(true)}>
            {t("settings.extensionSettings.installGuide")}
          </LiquidGlassButton>
          {/* v13.2.1：扩展改走 Edge 商店分发，直接给一个「去商店获取」入口，
              比让用户照着图文教程找包省事；图文教程保留不动。 */}
          <LiquidGlassButton
            size="sm"
            variant="solid"
            borderRadius="lg"
            leftIcon={<LuStore size={14} />}
            onClick={() => openExternalUrl(STORE_EXTENSION_URL)}
          >
            {t("settings.extensionSettings.openStore")}
          </LiquidGlassButton>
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
      </HStack>

      <ExtensionGuideModal isOpen={guideOpen} onClose={() => setGuideOpen(false)} />

      {/* 连接状态 */}
      <LiquidGlassCard p={5} boxShadow="sm" mb={4}>
        <HStack spacing={3} align="center" mb={4}>
          <Box
            w="0.5rem"
            h="0.5rem"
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
          {/* v13.2.1：去掉「桥接端口」自定义输入框。
              端口是客户端内部固定值，让用户改只会让扩展连不上、还得重启才生效，
              属于不该暴露的设置项。 */}
          <HStack justify="space-between" align="center">
            <Text fontSize="sm" color={labelColor}>
              {t("settings.extensionSettings.concurrencyLabel")}
            </Text>
            <CustomSelect
              width="min(7.5rem, 100%)"
              value={String(threadValue)}
              options={ACCEL_THREAD_OPTIONS.map((v) => ({
                value: String(v),
                label: v === 0 ? t("downloadAccel.segmentsAuto") : t("settings.extensionSettings.segments", { v }),
              }))}
              onChange={(v) => {
                const n = parseInt(v, 10);
                setThreadValue(n);
                void saveAccelThreads(n);
              }}
            />
          </HStack>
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
          <LiquidGlassButton
            ml="auto"
            size="sm"
            variant="solid"
            borderRadius="lg"
            whiteSpace="nowrap"
            isDisabled={installing}
            onClick={() => void handleInstall()}
            leftIcon={
              installing ? (
                <LuRefreshCw className="animate-spin" size={14} />
              ) : (
                <LuPuzzle size={14} />
              )
            }
          >
            {t("settings.extensionSettings.installOneClick")}
          </LiquidGlassButton>
        </HStack>

        <VStack spacing={3} align="stretch">
          <InfoRow
            label={t("settings.extensionSettings.installed")}
            value={
              installedAny
                ? t("settings.extensionSettings.installedYes")
                : t("settings.extensionSettings.installedNo")
            }
            valueColor={installedAny ? okFg : warnFg}
          />
          <Box h="1px" bg={hairline} />
          <InfoRow
            label={t("settings.extensionSettings.localVersion")}
            value={localVersion || t("settings.extensionSettings.versionUnknown")}
          />
          {!installedAny && (
            <>
              <Box h="1px" bg={hairline} />
              <HStack spacing={2} align="start">
                <LuTriangleAlert size={14} color={warnFg} style={{ marginTop: 2 }} />
                <Text fontSize="sm" color={subLabelColor} lineHeight="1.6">
                  {t("settings.extensionSettings.installHint")}
                </Text>
              </HStack>
            </>
          )}
        </VStack>
      </LiquidGlassCard>

      {/* 浏览器授权：扩展被 Edge/Chrome 以"未知来源"禁用的根治卡 */}
      <LiquidGlassCard p={5} boxShadow="sm" mb={4}>
        <HStack spacing={3} align="center" mb={4}>
          <LuShieldCheck size={16} color={subLabelColor} />
          <Text fontSize="sm" fontWeight="bold" color={labelColor}>
            {t("settings.extensionSettings.policyTitle")}
          </Text>
          {policy && policy.policies.some((p) => p.allowlisted && p.forcelisted) && (
            <Badge bg="rgba(56,161,105,0.14)" color={okFg} borderRadius="md" px={2} py={0.5} fontSize="xs">
              {t("settings.extensionSettings.policyOk")}
            </Badge>
          )}
          <LiquidGlassButton
            size="sm"
            variant="solid"
            borderRadius="lg"
            ml="auto"
            onClick={() => void handlePolicyFix()}
            isDisabled={policyFixing}
            leftIcon={
              policyFixing ? (
                <LuRefreshCw className="animate-spin" size={14} />
              ) : (
                <LuShieldCheck size={14} />
              )
            }
          >
            {policyFixing
              ? t("settings.extensionSettings.policyFixing")
              : policy?.policies.length && policy.policies.every((p) => p.allowlisted && p.forcelisted)
                ? t("settings.extensionSettings.policyRewrite")
                : t("settings.extensionSettings.policyFix")}
          </LiquidGlassButton>
        </HStack>

        <VStack spacing={3} align="stretch">
          {policy && policy.policies.length > 0 ? (
            policy.policies.map((p) => (
              <Fragment key={p.browser}>
                <InfoRow
                  label={`${t("settings.extensionSettings.policyForcelist")} · ${p.browser}`}
                  value={p.forcelisted ? t("settings.extensionSettings.policyAllowed") : t("settings.extensionSettings.policyMissing")}
                  valueColor={p.forcelisted ? okFg : warnFg}
                />
                <InfoRow
                  label={`${t("settings.extensionSettings.policyAllowlist")} · ${p.browser}`}
                  value={p.allowlisted ? t("settings.extensionSettings.policyAllowed") : t("settings.extensionSettings.policyMissing")}
                  valueColor={p.allowlisted ? okFg : warnFg}
                />
              </Fragment>
            ))
          ) : (
            <InfoRow
              label={t("settings.extensionSettings.policyAllowlist")}
              value={t("settings.extensionSettings.policyUnknown")}
            />
          )}
          <Box h="1px" bg={hairline} />
          {policy && policy.browsers.length > 0 ? (
            policy.browsers.map((b, i) => (
              <InfoRow
                key={`${b.browser}-${b.profile}-${i}`}
                label={`${b.browser} · ${b.profile}`}
                value={
                  b.enabled
                    ? t("settings.extensionSettings.browserEnabled")
                    : t("settings.extensionSettings.browserDisabled")
                }
                valueColor={b.enabled ? okFg : warnFg}
              />
            ))
          ) : (
            <InfoRow
              label={t("settings.extensionSettings.browserStateTitle")}
              value={t("settings.extensionSettings.browserNotDetected")}
            />
          )}
          <Box h="1px" bg={hairline} />
          <HStack spacing={2} align="start">
            <LuTriangleAlert size={14} color={warnFg} style={{ marginTop: 2 }} />
            <Text fontSize="sm" color={subLabelColor} lineHeight="1.6">
              {t("settings.extensionSettings.policyHint")}
            </Text>
          </HStack>
          <HStack spacing={2} align="start">
            <LuShieldCheck size={14} color={okFg} style={{ marginTop: 2 }} />
            <Text fontSize="sm" color={subLabelColor} lineHeight="1.6">
              {t("settings.extensionSettings.policyForcelistHint")}
            </Text>
          </HStack>
          {policy && (
            <HStack spacing={2} align="center">
              <Text fontSize="xs" color={subLabelColor} flexShrink={0}>
                {t("settings.extensionSettings.policyIdLabel")}
              </Text>
              <Text fontSize="xs" color={subLabelColor} wordBreak="break-all">
                {policy.extension_id}
              </Text>
              <IconButton
                aria-label={`${t("settings.extensionSettings.policyIdLabel")}: ${t("networkOptimize.publicIp.copy")}`}
                title={`${t("settings.extensionSettings.policyIdLabel")}: ${t("networkOptimize.publicIp.copy")}`}
                icon={<LuCopy size={12} />}
                size="xs"
                variant="ghost"
                color={subLabelColor}
                _hover={{ color: labelColor }}
                onClick={() => void handleCopyExtensionId()}
                flexShrink={0}
              />
            </HStack>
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
              color={warnFg}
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
            <LuTriangleAlert size={14} color={warnFg} style={{ marginTop: 2 }} />
            <Text fontSize="sm" color={subLabelColor} lineHeight="1.6">
              {t("settings.extensionSettings.cloudUnavailable")}
            </Text>
          </HStack>
        ) : (
          <VStack spacing={3} align="stretch">
            <InfoRow
              label={t("settings.extensionSettings.cloudVersion")}
              value={cloudPackage.version}
              valueColor={hasUpdate ? warnFg : undefined}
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
                isDisabled={downloading || bridgeState !== "connected"}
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
                onClick={() => openExternalUrl(EXTENSION_FALLBACK_URL)}
                leftIcon={<LuFolderOpen size={14} />}
              >
                {t("settings.extensionSettings.openInBrowser")}
              </LiquidGlassButton>
            </HStack>
            {!hasUpdate && localVersion && (
              <HStack spacing={2}>
                <LuCheck size={14} color={okFg} />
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
