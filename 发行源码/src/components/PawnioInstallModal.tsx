import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  Text,
  Alert,
  AlertIcon,
  Spinner,
} from "@chakra-ui/react";
import { useTranslation } from "react-i18next";
import { useState, useCallback, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

interface PawnioInstallModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** 安装成功后的回调 */
  onSuccess?: () => void;
}

type InstallPhase = "confirm" | "installing" | "success" | "failure";

function formatInstallError(error: unknown, fallback: string): string {
  if (typeof error === "string" && error.trim()) return error.trim();
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return fallback;
}

/**
 * PawnIO 驱动安装对话框
 * 流程：确认 → 安装中 → 完成/失败 → 用户手动重启
 */
export function PawnioInstallModal({ isOpen, onClose, onSuccess }: PawnioInstallModalProps) {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<InstallPhase>("confirm");
  const [errorMsg, setErrorMsg] = useState("");

  // 每次打开时重置
  useEffect(() => {
    if (isOpen) {
      setPhase("confirm");
      setErrorMsg("");
    }
  }, [isOpen]);

  const handleInstall = useCallback(async () => {
    setPhase("installing");
    setErrorMsg("");
    try {
      const result = await invoke<string>("install_pawnio_driver");
      if (result === "already_installed") {
        setPhase("success");
      } else if (result === "success") {
        setPhase("success");
      } else {
        setErrorMsg(result);
        setPhase("failure");
      }
    } catch (e) {
      setErrorMsg(formatInstallError(e, t("audioEq.installFailed")));
      setPhase("failure");
    }
  }, [t]);

  const canDismiss = phase === "confirm" || phase === "failure";

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      isCentered
      size="md"
      closeOnOverlayClick={canDismiss}
      closeOnEsc={canDismiss}
    >
      <ModalOverlay bg="blackAlpha.600" backdropFilter="blur(4px)" />
      <ModalContent
        mx="auto"
        maxW={{ base: "calc(100vw - 2rem)", sm: "28rem" }}
        borderRadius="xl"
        overflow="hidden"
        boxShadow="2xl"
      >
        {/* 确认阶段 */}
        {phase === "confirm" && (
          <>
            <ModalHeader>{t("pawnio.installTitle")}</ModalHeader>
            <ModalBody>
              <Text mb={3}>
                {t("pawnio.installDesc")}</Text>
              <Alert status="info" borderRadius="md">
                <AlertIcon />
                <Text fontSize="sm">
                  {t("pawnio.installEffect")}</Text>
              </Alert>
            </ModalBody>
            <ModalFooter>
              <Button variant="ghost" mr={3} onClick={onClose}>{t("common.cancel")}</Button>
              <Button colorScheme="blue" borderRadius="lg" onClick={handleInstall}>
                {t("steam.install")}</Button>
            </ModalFooter>
          </>
        )}

        {/* 安装中 */}
        {phase === "installing" && (
          <>
            <ModalHeader>{t("pawnio.installing")}</ModalHeader>
            <ModalBody textAlign="center" py={6}>
              <Spinner size="xl" mb={4} />
              <Text>{t("pawnio.installingHint")}</Text>
              <Text fontSize="sm" color="gray.500" mt={2} lineHeight="1.6">
                {t("pawnio.adminConfirm")}</Text>
            </ModalBody>
          </>
        )}

        {/* 安装成功 */}
        {phase === "success" && (
          <>
            <ModalHeader>{t("tools.messages.installComplete")}</ModalHeader>
            <ModalBody>
              <Text mb={3}>{t("pawnio.installDone")}</Text>
              <Alert status="warning" borderRadius="md">
                <AlertIcon />
                <Text fontSize="sm">
                  {t("pawnio.restartHint")}</Text>
              </Alert>
            </ModalBody>
            <ModalFooter>
              <Button
                colorScheme="blue"
                borderRadius="lg"
                onClick={() => {
                  onClose();
                  onSuccess?.();
                }}
              >
                {t("home.confirmAnnouncement")}</Button>
            </ModalFooter>
          </>
        )}

        {/* 安装失败 */}
        {phase === "failure" && (
          <>
            <ModalHeader>{t("audioEq.installFailed")}</ModalHeader>
            <ModalBody>
              <Alert status="error" borderRadius="md" alignItems="flex-start">
                <AlertIcon />
                <Text color="red.400" fontSize="sm" wordBreak="break-word">
                  {errorMsg}
                </Text>
              </Alert>
            </ModalBody>
            <ModalFooter>
              <Button variant="ghost" borderRadius="lg" onClick={onClose}>
                {t("common.close")}
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
