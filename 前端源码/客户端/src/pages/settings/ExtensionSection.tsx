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
  LuShieldCheck,
  LuCopy,
} from "react-icons/lu";
import { Fragment, useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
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
  type BridgeState,
  type ExtensionPackage,
} from "@/lib/extension";
import { APP_VERSION } from "@/lib/app-version";

/** 浏览器授权状态（Rust extension_policy::extension_policy_status） */
interface ExtensionPolicyStatus {
  extension_id: string;
  policies: { browser: string; allowlisted: boolean; forcelisted: boolean; registered: boolean }[];
  browsers: { browser: string; profile: string; installed: boolean; enabled: boolean; version: string }[];
}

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
  const [portDraft, setPortDraft] = useState(String(BRIDGE_PORT));
  const [portSaving, setPortSaving] = useState(false);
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

  // 浏览器授权状态（Edge/Chrome 白名单 + 扩展启用情况）
  const [policy, setPolicy] = useState<ExtensionPolicyStatus | null>(null);
  const [policyFixing, setPolicyFixing] = useState(false);

  // 返回状态本身：一键安装后要立刻拿这份回读结果决定提示文案
  const refreshPolicy = useCallback(async (): Promise<ExtensionPolicyStatus | null> => {
    const st = await invoke<ExtensionPolicyStatus>("extension_policy_status").catch(() => null);
    setPolicy(st);
    return st;
  }, []);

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
      // 0) 先问后端当前实际端口（用户可能改过，重启生效）
      const current = await invoke<number>("bridge_get_port").catch(() => BRIDGE_PORT);
      setBridgePort(current);
      setPortDraft(String(current));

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
      if (!result.ok) {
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

  /** 下载并直接注册安装到浏览器（白名单 + 外部安装注册表），装完回读真实状态 */
  const handleInstall = async () => {
    if (installing) return;
    setInstalling(true);
    try {
      const result = await downloadExtensionPackage(bridgePort);
      if (!result.ok || !result.path) {
        toast({
          title: t("settings.extensionSettings.installDownloadFailed"),
          status: "error",
          duration: 2400,
        });
        return;
      }
      // 必须过云端 sha256 校验：verified=false 一律报错，绝不提示"已安装"
      if (!result.verified) {
        toast({
          title: result.expectedSha256
            ? t("settings.extensionSettings.installVerifyFailed")
            : t("settings.extensionSettings.installVerifyMissing"),
          status: "error",
          duration: 3600,
        });
        return;
      }
      // 后端 register_install 内已顺带写白名单，这里失败要给出后端的具体原因
      await invoke("extension_register_install", {
        crxPath: result.path,
        version: cloudPackage?.version || installedVersion || "",
      });
      // 注册成功 ≠ 装好：回读 Secure Preferences 的 installed/enabled/version 再出文案
      const st = await refreshPolicy();
      const best = pickAuthoritativeInstall(st?.browsers);
      if (!best.installed) {
        toast({
          title: t("settings.extensionSettings.installNotDetected"),
          status: "warning",
          duration: 4200,
        });
      } else if (!best.enabled) {
        toast({
          title: t("settings.extensionSettings.installDisabled"),
          status: "warning",
          duration: 4200,
        });
      } else {
        toast({
          title: t("settings.extensionSettings.installDone"),
          status: "success",
          duration: 3200,
        });
      }
      await refresh(true);
    } catch (e) {
      // 失败要给出具体原因：后端返回的中文原因直接用，取不到才退回通用文案
      const reason =
        typeof e === "string" && e.trim()
          ? e
          : t("settings.extensionSettings.installFailed");
      toast({ title: reason, status: "error", duration: 3600 });
    } finally {
      setInstalling(false);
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
          <HStack justify="space-between" align="center">
            <Text fontSize="sm" color={labelColor}>
              {t("settings.extensionSettings.bridgePort")}
            </Text>
            <HStack spacing={2}>
              <input
                value={portDraft}
                onChange={(e) => setPortDraft(e.target.value.replace(/[^0-9]/g, ""))}
                style={{ width: 90, height: 30, borderRadius: 6, border: "1px solid " + hairline, background: "transparent", color: "inherit", fontSize: 13, textAlign: "right", padding: "0 8px" }}
                aria-label={t("settings.extensionSettings.bridgePort")}
              />
              <LiquidGlassButton
                px={3}
                py={1.5}
                fontSize="xs"
                disabled={portSaving || portDraft === String(bridgePort)}
                onClick={async () => {
                  const port = parseInt(portDraft, 10);
                  if (!(port >= 1024 && port <= 65535)) {
                    toast({ title: "端口需在 1024-65535", status: "error", duration: 2200, isClosable: true });
                    return;
                  }
                  setPortSaving(true);
                  try {
                    await invoke("bridge_set_port", { port });
                    setBridgePort(port);
                    toast({ title: `已保存：重启应用后生效（新端口 ${port}）`, status: "success", duration: 3200, isClosable: true });
                  } catch (e) {
                    toast({ title: String(e || "保存失败"), status: "error", duration: 2600, isClosable: true });
                  } finally {
                    setPortSaving(false);
                  }
                }}
              >
                保存
              </LiquidGlassButton>
            </HStack>
          </HStack>
          <HStack justify="space-between" align="center">
            <Text fontSize="sm" color={labelColor}>
              并发分段（0 = 自动）
            </Text>
            <CustomSelect
              width="min(7.5rem, 100%)"
              value={String(threadValue)}
              options={ACCEL_THREAD_OPTIONS.map((v) => ({
                value: String(v),
                label: v === 0 ? "自动" : `${v} 段`,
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
        </HStack>

        <VStack spacing={3} align="stretch">
          <InfoRow
            label={t("settings.extensionSettings.installed")}
            value={
              installedAny
                ? t("settings.extensionSettings.installedYes")
                : t("settings.extensionSettings.installedNo")
            }
            valueColor={installedAny ? "#38a169" : "#d69e2e"}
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
                <LuTriangleAlert size={14} color="#d69e2e" style={{ marginTop: 2 }} />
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
            <Badge bg="rgba(56,161,105,0.14)" color="#38a169" borderRadius="md" px={2} py={0.5} fontSize="xs">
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
                  valueColor={p.forcelisted ? "#38a169" : "#d69e2e"}
                />
                <InfoRow
                  label={`${t("settings.extensionSettings.policyAllowlist")} · ${p.browser}`}
                  value={p.allowlisted ? t("settings.extensionSettings.policyAllowed") : t("settings.extensionSettings.policyMissing")}
                  valueColor={p.allowlisted ? "#38a169" : "#d69e2e"}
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
                valueColor={b.enabled ? "#38a169" : "#d69e2e"}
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
            <LuTriangleAlert size={14} color="#d69e2e" style={{ marginTop: 2 }} />
            <Text fontSize="sm" color={subLabelColor} lineHeight="1.6">
              {t("settings.extensionSettings.policyHint")}
            </Text>
          </HStack>
          <HStack spacing={2} align="start">
            <LuShieldCheck size={14} color="#38a169" style={{ marginTop: 2 }} />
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
              <Box
                as="button"
                aria-label="copy id"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(policy.extension_id)
                    .then(() => toast({ title: t("settings.extensionSettings.copyIdOk"), status: "success", duration: 1500, isClosable: true }))
                    .catch(() => {});
                }}
                flexShrink={0}
              >
                <LuCopy size={12} color={subLabelColor} />
              </Box>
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
              <LiquidGlassButton
                size="sm"
                variant="outline"
                borderRadius="lg"
                isDisabled={installing}
                onClick={() => void handleInstall()}
                leftIcon={<LuPuzzle size={14} />}
              >
                {t("settings.extensionSettings.installOneClick")}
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
