"use client";

import { useEffect, useState } from "react";
import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalCloseButton,
  ModalBody,
  ModalFooter,
  Button,
  useColorModeValue,
  Text,
  VStack,
  HStack,
  Box,
} from "@chakra-ui/react";
import { useTranslation } from "react-i18next";
import { LiquidGlassButton } from "@/components/special/liquid-glass-button";
import { ChangelogGroups } from "@/components/changelog-groups";
import { useUpdate } from "@/contexts/update-context";
import { useThemeColor } from "@/contexts/theme-color-context";
import { findChangelogForVersion, resolveGroups, fallbackBody, type ChangelogEntry } from "@/lib/changelog";
import { fetchSponsorQr, type SponsorQr } from "@/lib/sponsors";
import { LuDownload, LuRefreshCw, LuX } from "react-icons/lu";

/** 统一更新弹窗：版本号 / 分组更新日志 / 主题色进度条 / 收款码 / 可关闭（关闭后继续下载） */
interface UpdateModalProps {
  /** 弹窗可见性上报给外层互斥调度；可见性来源仍是 update-context 的 isModalOpen（未改 context） */
  onVisibleChange?: (visible: boolean) => void;
  /** 被更高优先级弹窗压住时不渲染 Modal；内部更新检查/下载流程状态不变 */
  hidden?: boolean;
}

export function UpdateModal({ onVisibleChange, hidden = false }: UpdateModalProps) {
  const { t } = useTranslation();
  const {
    isModalOpen,
    closeModal,
    latestRelease,
    isDownloading,
    downloadProgress,
    downloadBytes,
    downloadTotal,
    downloadError,
    isDownloadComplete,
    manualDownload,
    cancelDownload,
    retryDownload,
    handleInstall,
    handleSkip,
  } = useUpdate();
  // 上报当前"想显示"的状态给 App 侧互斥门闩（只读 context，不改 context 文件）
  useEffect(() => {
    onVisibleChange?.(isModalOpen);
  }, [isModalOpen, onVisibleChange]);
  const { getActiveColor } = useThemeColor();
  const activeColor = getActiveColor();

  const labelColor = useColorModeValue("gray.700", "#ffffff");
  const subLabelColor = useColorModeValue("gray.500", "#ffffff");
  const modalBg = useColorModeValue("white", "#111111");
  const modalBorderColor = useColorModeValue("gray.200", "#333333");
  const notesBg = useColorModeValue("gray.50", "#1a1a1a");
  const completeBg = useColorModeValue("green.50", "rgba(72, 187, 120, 0.1)");
  const completeBorder = useColorModeValue("green.200", "rgba(72, 187, 120, 0.3)");
  const completeText = useColorModeValue("green.600", "green.300");
  const errorBg = useColorModeValue("red.50", "rgba(245, 101, 101, 0.12)");
  const errorBorder = useColorModeValue("red.200", "rgba(245, 101, 101, 0.35)");
  const errorText = useColorModeValue("red.600", "red.300");
  // 总长未知（服务端没给 Content-Length）时改显示已下载体积，避免进度条永远停在 0%
  const downloadedMb = (downloadBytes / 1048576).toFixed(1);
  const qrCardBg = useColorModeValue("white", "#1a1a1a");
  const qrCardBorder = useColorModeValue("gray.200", "#333333");

  // 更新日志：与关于页、官网读同一份 changelog.json，按分组展示；拿不到时退回接口 body
  const [releaseEntry, setReleaseEntry] = useState<ChangelogEntry | null>(null);
  useEffect(() => {
    const tag = latestRelease?.tag_name;
    if (!isModalOpen || !tag) return;
    let cancelled = false;
    findChangelogForVersion(tag).then((entry) => {
      if (!cancelled) setReleaseEntry(entry);
    });
    return () => {
      cancelled = true;
    };
  }, [isModalOpen, latestRelease?.tag_name]);

  // 收款码：与赞助页同源；服务器缺配时由 fetchSponsorQr 回退到内置裁剪图
  const [sponsors, setSponsors] = useState<SponsorQr | null>(null);
  useEffect(() => {
    if (!isModalOpen || sponsors) return;
    let cancelled = false;
    fetchSponsorQr().then((qr) => {
      if (!cancelled) setSponsors(qr);
    });
    return () => {
      cancelled = true;
    };
  }, [isModalOpen, sponsors]);

  // 服务器结构化分组优先；拉不到时把发行版正文那篇 Markdown 拆成同样的三段式，
  // 不再整篇铺进弹窗（这就是"更新说明不换行、糊成一片"的根因）。
  const groups = resolveGroups(releaseEntry, latestRelease?.body);
  const bodyText = fallbackBody(releaseEntry) || latestRelease?.body || "";
  const showSponsorRow = Boolean(sponsors);

  return (
    <Modal isOpen={hidden ? false : isModalOpen} onClose={closeModal} isCentered closeOnOverlayClick scrollBehavior="inside" size={showSponsorRow ? "lg" : "md"}>
      <ModalOverlay />
      <ModalContent bg={modalBg} borderColor={modalBorderColor} borderRadius="xl">
        <ModalHeader color={labelColor}>
          {t("settings.aboutSettings.updateModal.title")}
        </ModalHeader>
        <ModalCloseButton />
        <ModalBody overflowY="auto">
          <VStack align="start" spacing={4}>
            <HStack>
              <Text color={subLabelColor} fontSize="sm">
                {t("settings.aboutSettings.updateModal.version")}:
              </Text>
              <Text color={labelColor} fontWeight="medium">
                {latestRelease?.tag_name}
              </Text>
            </HStack>
            <Box w="full">
              <Text color={subLabelColor} fontSize="sm" mb={2}>
                {t("settings.aboutSettings.updateModal.releaseNotes")}:
              </Text>
              <Box p={3} borderRadius="lg" bg={notesBg}>
                {bodyText || groups.length ? (
                  <ChangelogGroups groups={groups} body={bodyText} maxH="min(18.75rem, 50vh)" columns={1} accentColor={activeColor} />
                ) : (
                  <Text color={subLabelColor} fontSize="sm">
                    {t("settings.aboutSettings.updateModal.noReleaseNotes")}</Text>
                )}
              </Box>
            </Box>
            {isDownloading && !isDownloadComplete && (
              <Box w="full">
                <Box w="full" h="0.375rem" borderRadius="full" bg={notesBg} overflow="hidden">
                  <Box
                    h="full"
                    borderRadius="full"
                    bg={activeColor}
                    width={
                      downloadTotal > 0
                        ? `${Math.max(0, Math.min(100, downloadProgress))}%`
                        : "100%"
                    }
                    opacity={downloadTotal > 0 ? 1 : 0.35}
                    transition="width 0.15s"
                  />
                </Box>
                <Text
                  color={subLabelColor}
                  fontSize="xs"
                  mt={1}
                  minW="2.75rem"
                >
                  {downloadTotal > 0
                    ? `${t("settings.aboutSettings.updateModal.downloading")} ${Math.round(downloadProgress)}%`
                    : t("settings.aboutSettings.updateModal.downloadedBytes", { size: downloadedMb + " MB" })}
                </Text>
                {downloadTotal === 0 && (
                  <Text color={subLabelColor} fontSize="xs" mt={0.5}>
                    {t("settings.aboutSettings.updateModal.noSizeHint")}
                  </Text>
                )}
              </Box>
            )}
            {downloadError && !isDownloading && (
              <Box
                w="full"
                p={3}
                borderRadius="lg"
                bg={errorBg}
                border="1px solid"
                borderColor={errorBorder}
              >
                <Text color={errorText} fontSize="sm" fontWeight="medium">
                  {t("settings.aboutSettings.updateModal.downloadFailed")}
                </Text>
                <Text color={subLabelColor} fontSize="xs" mt={1}>
                  {downloadError}
                </Text>
              </Box>
            )}
            {isDownloadComplete && (
              <Box
                w="full"
                p={3}
                borderRadius="lg"
                bg={completeBg}
                border="1px solid"
                borderColor={completeBorder}
              >
                <Text color={completeText} fontSize="sm" fontWeight="medium">
                  {t("settings.aboutSettings.updateModal.downloadComplete")}
                </Text>
              </Box>
            )}
            {showSponsorRow && (
              <Box w="full">
                <Text color={subLabelColor} fontSize="sm" mb={2}>
                  {t("settings.aboutSettings.sponsorHint")}
                </Text>
                <HStack spacing={4} justify="center" w="full">
                  <VStack spacing={2}>
                    <Box
                      w="min(9rem, 100%)"
                      aspectRatio="1"
                      borderRadius="lg"
                      overflow="hidden"
                      border="1px solid"
                      borderColor={qrCardBorder}
                      bg={qrCardBg}
                      display="flex"
                      alignItems="center"
                      justifyContent="center"
                    >
                      <img loading="lazy"                         src={sponsors.wechat}
                        alt={t("settings.aboutSettings.updateModal.wechatQrAlt")}
                        style={{ width: "100%", height: "100%", objectFit: "contain" }}
                        onError={(e) => {
                          (e.target as HTMLImageElement).style.visibility = "hidden";
                        }}
                      />
                    </Box>
                    <Text fontSize="xs" color={labelColor}>
                      {t("settings.aboutSettings.updateModal.wechat")}</Text>
                  </VStack>
                  <VStack spacing={2}>
                    <Box
                      w="min(9rem, 100%)"
                      aspectRatio="1"
                      borderRadius="lg"
                      overflow="hidden"
                      border="1px solid"
                      borderColor={qrCardBorder}
                      bg={qrCardBg}
                      display="flex"
                      alignItems="center"
                      justifyContent="center"
                    >
                      <img loading="lazy"                         src={sponsors.alipay}
                        alt={t("settings.aboutSettings.updateModal.alipayQrAlt")}
                        style={{ width: "100%", height: "100%", objectFit: "contain" }}
                        onError={(e) => {
                          (e.target as HTMLImageElement).style.visibility = "hidden";
                        }}
                      />
                    </Box>
                    <Text fontSize="xs" color={labelColor}>
                      {t("settings.sponsorSettings.alipay")}</Text>
                  </VStack>
                </HStack>
              </Box>
            )}
          </VStack>
        </ModalBody>
        <ModalFooter>
          {downloadError && !isDownloading && !isDownloadComplete ? (
            <>
              <Button variant="ghost" mr={3} onClick={closeModal}>
                {t("settings.aboutSettings.updateModal.cancel")}
              </Button>
              <LiquidGlassButton
                colorScheme="teal"
                onClick={retryDownload}
                leftIcon={<LuRefreshCw size={14} />}
              >
                {t("settings.aboutSettings.updateModal.retry")}
              </LiquidGlassButton>
            </>
          ) : isDownloadComplete ? (
            <>
              <Button variant="ghost" mr={3} onClick={handleSkip}>
                {t("settings.aboutSettings.updateModal.skip")}
              </Button>
              <LiquidGlassButton
                colorScheme="teal"
                onClick={handleInstall}
                leftIcon={<LuRefreshCw size={14} />}
              >
                {t("settings.aboutSettings.updateModal.restartInstall")}
              </LiquidGlassButton>
            </>
          ) : isDownloading ? (
            <Button
              variant="outline"
              colorScheme="red"
              leftIcon={<LuX size={14} />}
              onClick={() => void cancelDownload()}
            >
              {t("settings.aboutSettings.updateModal.cancelDownload")}
            </Button>
          ) : (
            <>
              {!isDownloading && (
                <Button variant="ghost" mr={3} onClick={closeModal}>
                  {t("settings.aboutSettings.updateModal.cancel")}
                </Button>
              )}
              <LiquidGlassButton
                colorScheme="teal"
                onClick={manualDownload}
                isDisabled={isDownloading}
                isLoading={isDownloading}
                leftIcon={!isDownloading ? <LuDownload size={14} /> : undefined}
              >
                {isDownloading
                  ? t("settings.aboutSettings.updateModal.downloading")
                  : t("settings.aboutSettings.updateModal.download")}
              </LiquidGlassButton>
            </>
          )}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
