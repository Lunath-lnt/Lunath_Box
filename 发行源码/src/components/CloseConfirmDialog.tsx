import {
  Box,
  VStack,
  HStack,
  Text,
  Checkbox,
  useColorModeValue,
} from "@chakra-ui/react";
import { AnimatePresence, motion } from "framer-motion";
import { useTranslation } from "react-i18next";
import { useEffect, useId, useRef, useState } from "react";
import { LiquidGlassCard } from "./special/liquid-glass-card";
import { LiquidGlassButton } from "./special/liquid-glass-button";

interface CloseConfirmDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onCloseApp: (savePreference: boolean) => void;
  onMinimizeToTray: (savePreference: boolean) => void;
}

export function CloseConfirmDialog({
  isOpen,
  onClose,
  onCloseApp,
  onMinimizeToTray,
}: CloseConfirmDialogProps) {
  const { t } = useTranslation();
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  const overlayBg = useColorModeValue(
    "rgba(0, 0, 0, 0.5)",
    "rgba(0, 0, 0, 0.7)"
  );
  const titleColor = useColorModeValue("gray.800", "#ffffff");
  const textColor = useColorModeValue("gray.600", "#ffffff");

  const handleMinimizeToTray = () => {
    onMinimizeToTray(dontAskAgain);
  };

  const handleCloseApp = () => {
    onCloseApp(dontAskAgain);
  };

  // Esc 关闭（与点遮罩走同一 onClose，遮罩点击行为不变）；关闭/卸载时清理 keydown 监听。
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  // 可访问性：仅在进入打开态时把焦点移到主按钮；不随父级重渲染重复抢焦点。
  useEffect(() => {
    if (!isOpen) return;
    dialogRef.current?.querySelector<HTMLElement>("#close-dialog-primary")?.focus();
  }, [isOpen]);

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 9999,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
        >
          <Box
            position="absolute"
            top={0}
            left={0}
            right={0}
            bottom={0}
            bg={overlayBg}
            onClick={onClose}
          />
          
          <motion.div
            initial={{ scale: 0.9, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.9, opacity: 0 }}
            transition={{ duration: 0.2 }}
          >
            <LiquidGlassCard
              p={6}
              borderRadius="xl"
              maxW="min(30rem, calc(100vw - 2rem))"
              position="relative"
              zIndex={1}
            >
              <VStack spacing={4} align="stretch">
                <Text id={titleId} fontSize="lg" fontWeight="bold" color={titleColor} textAlign="center">
                  {t("closeDialog.title")}
                </Text>
                
                <Text fontSize="sm" color={textColor} textAlign="center">
                  {t("closeDialog.message")}
                </Text>

                {/* 按钮等宽并排：两列 1fr 在「按内容定宽」下都取较宽那颗的宽度，文字够放就不折行；
                    真放不下（窄窗口 / 超长文案）也只在各自按钮内折行，不会上下堆叠或溢出。
                    弹窗宽度跟着内容走：原来写 w="90%"，而父级宽度本身就由内容撑出，
                    等于永远比内容窄一成，「最小化到托盘」才会被挤成两行。
                    上限 30rem 是为了让德/法文这种长文案也放得下（实测最长的法语需要 428px）。 */}
                <Box
                  display="grid"
                  gridTemplateColumns="repeat(2, minmax(0, 1fr))"
                  gap={3}
                >
                  <LiquidGlassButton
                    size="sm"
                    variant="outline"
                    borderRadius="lg"
                    onClick={handleCloseApp}
                    minW="6.25rem"
                  >
                    {t("closeDialog.closeApp")}
                  </LiquidGlassButton>

                  <LiquidGlassButton
                    id="close-dialog-primary"
                    size="sm"
                    variant="solid"
                    borderRadius="lg"
                    onClick={handleMinimizeToTray}
                    minW="6.25rem"
                  >
                    {t("closeDialog.minimizeToTray")}
                  </LiquidGlassButton>
                </Box>

                <HStack justify="center" pt={2}>
                  <Checkbox
                    size="sm"
                    isChecked={dontAskAgain}
                    onChange={(e) => setDontAskAgain(e.target.checked)}
                    colorScheme="teal"
                  >
                    <Text fontSize="xs" color={textColor}>
                      {t("closeDialog.dontAskAgain")}
                    </Text>
                  </Checkbox>
                </HStack>
              </VStack>
            </LiquidGlassCard>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
