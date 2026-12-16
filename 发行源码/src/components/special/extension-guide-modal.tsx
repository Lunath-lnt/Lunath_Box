"use client";

import {
  Box, Button, Flex, HStack, Image, Modal, ModalBody, ModalContent, ModalFooter,
  ModalHeader, ModalOverlay, Text, VStack, useColorModeValue, useToast,
} from "@chakra-ui/react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { BookOpenCheck, CircleAlert, Copy, ExternalLink, FolderOpen } from "lucide-react";
import { useState } from "react";
import imgAddress from "@/assets/tutorial/01-address.png";
import imgUnpacked from "@/assets/tutorial/02-load-unpacked.png";
import imgSelect from "@/assets/tutorial/03-select-folder.png";

/** 参考下载器同款教程：准备/复制路径、扩展页、桌面导出、5 步与 3 张截图。 */
export function ExtensionGuideModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [extDir, setExtDir] = useState("");
  const [guideDir, setGuideDir] = useState("");
  const titleColor = useColorModeValue("gray.800", "#f2f4f8");
  const subTextColor = useColorModeValue("gray.500", "gray.400");
  const cardBg = useColorModeValue("gray.50", "rgba(255,255,255,0.04)");
  const cardBorder = useColorModeValue("gray.200", "rgba(255,255,255,0.10)");
  const warnBg = useColorModeValue("orange.50", "rgba(255,170,60,0.10)");
  const warnBorder = useColorModeValue("orange.200", "rgba(255,170,60,0.35)");
  const warnColor = useColorModeValue("orange.700", "orange.200");
  const pathBg = useColorModeValue("gray.800", "rgba(0,0,0,0.55)");
  const stepBg = useColorModeValue("blue.500", "blue.400");
  const showError = (e: unknown) => toast({ title: String(e || t("guard.failed")), status: "error", duration: 4500, isClosable: true });

  const prepare = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await invoke<{ ok: boolean; dir: string }>("extension_prepare_manual");
      setExtDir(r.dir);
      const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
      await writeText(r.dir);
      toast({ title: t("extensionGuide.copiedReady"), description: r.dir, status: "success", duration: 4000, isClosable: true });
    } catch (e) { showError(e); } finally { setBusy(false); }
  };

  const exportGuide = async () => {
    try {
      const dir = extDir || (await invoke<{ dir: string }>("extension_prepare_manual")).dir;
      setExtDir(dir);
      const g = await invoke<{ dir: string }>("extension_guide_export", { extDir: dir });
      setGuideDir(g.dir);
      toast({ title: t("extensionGuide.exported"), description: g.dir, status: "success", duration: 4000, isClosable: true });
    } catch (e) { showError(e); }
  };

  const Step = ({ n, title, children }: { n: number; title: string; children: React.ReactNode }) => (
    <Box bg={cardBg} border="1px solid" borderColor={cardBorder} borderRadius="10px" p={4}>
      <HStack spacing={2} mb={2} align="center">
        <Flex w="26px" h="26px" borderRadius="50%" bg={stepBg} color="white" align="center" justify="center" fontSize="13px" fontWeight="700" flexShrink={0}>{n}</Flex>
        <Text fontSize="14px" fontWeight="600" color={titleColor}>{title}</Text>
      </HStack>
      {children}
    </Box>
  );

  return (
    <Modal isOpen={isOpen} onClose={onClose} isCentered size="2xl" scrollBehavior="inside">
      <ModalOverlay bg="rgba(0,0,0,0.55)" />
      <ModalContent borderRadius="12px" maxW="min(880px, 92vw)">
        <ModalHeader fontSize="16px" fontWeight="600" color={titleColor} pb={2}>
          <HStack spacing={2}><BookOpenCheck size={18} /><Text>{t("extensionGuide.title")}</Text></HStack>
        </ModalHeader>
        <ModalBody pt={0}>
          <Text fontSize="12.5px" color={subTextColor} lineHeight="1.7" mb={3}>
            {t("extensionGuide.desc")}</Text>
          <Flex gap={2} wrap="wrap" mb={3}>
            <Button size="sm" colorScheme="blue" leftIcon={<Copy size={14} />} isLoading={busy} loadingText={t("extensionGuide.preparing")} onClick={() => void prepare()}>{t("extensionGuide.prepareButton")}</Button>
            <Button size="sm" variant="outline" leftIcon={<ExternalLink size={14} />} onClick={async () => {
              try { await invoke("extension_open_manager"); } catch (e) { showError(e); }
            }}>{t("extensionGuide.openExtensionsPage")}</Button>
            <Button size="sm" variant="ghost" leftIcon={<FolderOpen size={14} />} onClick={() => void exportGuide()}>{t("extensionGuide.exportButton")}</Button>
            {guideDir && <Button size="sm" variant="ghost" onClick={() => void invoke("guide_open_folder", { dir: guideDir }).catch(showError)}>{t("extensionGuide.openFolder")}</Button>}
          </Flex>
          {extDir && <Box bg={pathBg} color="white" px={3} py={2} borderRadius="8px" fontFamily="Consolas, monospace" fontSize="12px" mb={3} wordBreak="break-all">{extDir}</Box>}
          <VStack spacing={3} align="stretch">
            <Step n={1} title={t("extensionGuide.step1Title")}>
              <Text fontSize="12.5px" color={subTextColor} mb={2}>{t("extensionGuide.step1Text")}</Text>
              <Box bg={pathBg} color="white" px={3} py={2} borderRadius="8px" fontFamily="Consolas, monospace" fontSize="13px" mb={2}>edge://extensions/</Box>
              <Image src={imgAddress} alt="edge://extensions/" borderRadius="8px" border="1px solid" borderColor={cardBorder} w="100%" />
            </Step>
            <Step n={2} title={t("extensionGuide.step2Title")}>
              <Text fontSize="12.5px" color={subTextColor} mb={2}>{t("extensionGuide.step2Text")}</Text>
              <Image src={imgUnpacked} alt={t("extensionGuide.step2Alt")} borderRadius="8px" border="1px solid" borderColor={cardBorder} w="100%" />
            </Step>
            <Step n={3} title={t("extensionGuide.step3Title")}>
              <Text fontSize="12.5px" color={subTextColor} mb={2}>{t("extensionGuide.step3Text")}</Text>
              {extDir ? <Box bg={pathBg} color="white" px={3} py={2} borderRadius="8px" fontFamily="Consolas, monospace" fontSize="12px" mb={2} wordBreak="break-all">{extDir}</Box> : <Box bg={warnBg} border="1px solid" borderColor={warnBorder} color={warnColor} px={3} py={2} borderRadius="8px" fontSize="12px" mb={2}>{t("extensionGuide.step3Hint")}</Box>}
              <Box bg={warnBg} border="1px solid" borderColor={warnBorder} color={warnColor} p={3} borderRadius="8px" mb={2}>
                <HStack spacing={2} align="flex-start"><CircleAlert size={15} style={{ marginTop: 2, flexShrink: 0 }} /><Text fontSize="12px">{t("extensionGuide.step3Text2")}</Text></HStack>
              </Box>
              <Image src={imgSelect} alt={t("extensionGuide.step3Title")} borderRadius="8px" border="1px solid" borderColor={cardBorder} w="100%" />
            </Step>
            <Step n={4} title={t("extensionGuide.step4Title")}>
              <Text fontSize="12.5px" color={subTextColor} whiteSpace="pre-line">{t("extensionGuide.step4Text")}</Text>
            </Step>
            <Step n={5} title={t("extensionGuide.step5Title")}>
              <Text fontSize="12.5px" color={subTextColor} whiteSpace="pre-line">{t("extensionGuide.step5Text")}</Text>
            </Step>
          </VStack>
        </ModalBody>
        <ModalFooter><Button size="sm" variant="ghost" onClick={onClose}>{t("common.close")}</Button></ModalFooter>
      </ModalContent>
    </Modal>
  );
}
