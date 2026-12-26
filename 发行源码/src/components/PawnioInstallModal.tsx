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
import {
  classifyPawnIoCommandResult,
  isPawnIoRunning,
  planPawnIoAction,
  type PawnIoStatusSnapshot,
} from "@/lib/pawnio-state";

interface PawnioInstallModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** 安装/修复/启动成功且复核为 running 后的回调 */
  onSuccess?: () => void;
  /** 后端 PawnIO 四态：not_installed | installed_stopped | running | files_missing | unknown */
  statusState?: string | null;
}

type InstallPhase = "confirm" | "installing" | "success" | "failure";

function formatInstallError(error: unknown, fallback: string): string {
  if (typeof error === "string" && error.trim()) return error.trim();
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return fallback;
}

/**
 * PawnIO 驱动安装 / 修复 / 服务启动对话框。
 * 关键契约：
 * 1. already_installed 只代表安装器跳过安装，必须 check_pawnio_status 复核 state === "running"；
 * 2. 若已安装但服务未运行，先尝试 start_pawnio_service 再复核；
 * 3. 只有复核为 running 才进入 success 阶段，绝不拿 installed 或 already_installed 冒充已激活。
 */
export function PawnioInstallModal({ isOpen, onClose, onSuccess, statusState }: PawnioInstallModalProps) {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<InstallPhase>("confirm");
  const [errorMsg, setErrorMsg] = useState("");
  const plan = planPawnIoAction(statusState);

  useEffect(() => {
    if (isOpen) {
      setPhase("confirm");
      setErrorMsg("");
    }
  }, [isOpen, statusState]);

  const handleInstall = useCallback(async () => {
    setPhase("installing");
    setErrorMsg("");
    try {
      if (plan.mode === "start") {
        try {
          const startRaw = await invoke<string>("start_pawnio_service");
          if (classifyPawnIoCommandResult(startRaw) === "error") {
            await invoke<string>("install_pawnio_driver");
          }
        } catch {
          // 服务启动失败（例如驱动文件被安全软件删除），回退执行一次修复安装
          await invoke<string>("install_pawnio_driver");
        }
      } else {
        const installRaw = await invoke<string>("install_pawnio_driver");
        const cls = classifyPawnIoCommandResult(installRaw);
        if (cls === "error") {
          throw new Error(formatInstallError(installRaw, t("audioEq.installFailed")));
        }
      }

      let after = await invoke<PawnIoStatusSnapshot>("check_pawnio_status");
      if (!isPawnIoRunning(after)) {
        try {
          await invoke<string>("start_pawnio_service");
          after = await invoke<PawnIoStatusSnapshot>("check_pawnio_status");
        } catch {
          /* 下方按真实复核结果判定并展示原因 */
        }
      }

      if (isPawnIoRunning(after)) {
        setPhase("success");
        onSuccess?.();
      } else {
        setErrorMsg(t("pawnio.stillNotRunning"));
        setPhase("failure");
      }
    } catch (e) {
      setErrorMsg(formatInstallError(e, t("audioEq.installFailed")));
      setPhase("failure");
    }
  }, [plan.mode, onSuccess, t]);

  const titleText = plan.mode === "start"
    ? t("pawnio.startServiceTitle")
    : plan.mode === "repair"
      ? t("pawnio.repairTitle")
      : t("pawnio.installTitle");
  const descText = plan.mode === "start"
    ? t("pawnio.stoppedDesc")
    : plan.mode === "repair"
      ? t("pawnio.missingDesc")
      : t("pawnio.installDesc");
  const btnText = plan.mode === "start"
    ? t("pawnio.startServiceBtn")
    : plan.mode === "repair"
      ? t("pawnio.repairBtn")
      : t("pawnio.installConfirmBtn");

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
        {phase === "confirm" && (
          <>
            <ModalHeader>{titleText}</ModalHeader>
            <ModalBody>
              <Text mb={3}>{descText}</Text>
              <Alert status="info" borderRadius="md">
                <AlertIcon />
                <Text fontSize="sm">{t("pawnio.installEffect")}</Text>
              </Alert>
            </ModalBody>
            <ModalFooter>
              <Button variant="ghost" mr={3} onClick={onClose}>{t("common.cancel")}</Button>
              <Button colorScheme="blue" borderRadius="lg" onClick={handleInstall} whiteSpace="nowrap">
                {btnText}
              </Button>
            </ModalFooter>
          </>
        )}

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

        {phase === "success" && (
          <>
            <ModalHeader>{t("tools.messages.installComplete")}</ModalHeader>
            <ModalBody>
              <Text mb={3}>{t("pawnio.installDoneActive")}</Text>
              <Alert status="info" borderRadius="md">
                <AlertIcon />
                <Text fontSize="sm">{t("pawnio.restartHint")}</Text>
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
              <Button colorScheme="blue" borderRadius="lg" ml={3} onClick={handleInstall} whiteSpace="nowrap">
                {btnText}
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
