// 自 DisplayFilterPage.tsx 拆出：页面弹窗组（游戏滤镜名单、保存预设、删除用户预设、删除 ICC 确认）
// JSX 原样搬移，样式与文案不变；仅将原闭包变量改为 props/hooks 注入。
import {
  AlertDialog,
  AlertDialogBody,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogOverlay,
  Button,
  Input,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  SimpleGrid,
  Text,
  Tooltip,
} from "@chakra-ui/react";
import { useTranslation } from "react-i18next";
import type { GameEntry } from "./types";
import { useDisplayFilterStyles } from "./styles";

export function DisplayFilterDialogs({
  isGameFilterListOpen,
  setIsGameFilterListOpen,
  gameFilterGames,
  showSavePresetDialog,
  setShowSavePresetDialog,
  presetNameInput,
  setPresetNameInput,
  saveCurrentAsPreset,
  cancelDeleteRef,
  deleteUserPresetId,
  setDeleteUserPresetId,
  handleDeleteUserPreset,
  isLoading,
  deleteIccId,
  setDeleteIccId,
  handleDeleteIcc,
}: {
  isGameFilterListOpen: boolean;
  setIsGameFilterListOpen: (v: boolean) => void;
  gameFilterGames: GameEntry[];
  showSavePresetDialog: boolean;
  setShowSavePresetDialog: (v: boolean) => void;
  presetNameInput: string;
  setPresetNameInput: (v: string) => void;
  saveCurrentAsPreset: () => Promise<void> | void;
  cancelDeleteRef: React.RefObject<HTMLButtonElement>;
  deleteUserPresetId: string | null;
  setDeleteUserPresetId: (id: string | null) => void;
  handleDeleteUserPreset: () => Promise<void> | void;
  isLoading: boolean;
  deleteIccId: string | null;
  setDeleteIccId: (id: string | null) => void;
  handleDeleteIcc: () => Promise<void> | void;
}) {
  const { t } = useTranslation();
  const {
    textColor,
    subTextColor,
    cardBg,
    inputBg,
    cardBorder,
    primaryColor,
    contrastText,
    getHoverColor,
  } = useDisplayFilterStyles();

  return (
    <>
      {/* 已支持的游戏名单 */}
      <Modal isOpen={isGameFilterListOpen} onClose={() => setIsGameFilterListOpen(false)} isCentered scrollBehavior="inside">
        <ModalOverlay />
        <ModalContent bg={cardBg}>
          <ModalHeader color={textColor}>{t("displayFilter.gameFilterSupportedTitle")}</ModalHeader>
          <ModalCloseButton color={subTextColor} />
          <ModalBody pb={4}>
            <SimpleGrid columns={{ base: 2, sm: 3 }} spacing={2}>
              {gameFilterGames.map((game) => (
                <Tooltip key={game.id} label={game.name}>
                  <Text
                    color={textColor}
                    fontSize="sm"
                    fontWeight="500"
                    noOfLines={1}
                  >
                    {game.name}
                  </Text>
                </Tooltip>
              ))}
            </SimpleGrid>
          </ModalBody>
        </ModalContent>
      </Modal>

      {/* Save Preset Dialog */}
      <Modal isOpen={showSavePresetDialog} onClose={() => setShowSavePresetDialog(false)} isCentered>
        <ModalOverlay />
        <ModalContent bg={cardBg}>
          <ModalHeader color={textColor}>{t("displayFilter.saveAsPreset")}</ModalHeader>
          <ModalCloseButton color={subTextColor} />
          <ModalBody>
            <Input
              placeholder={t("displayFilter.presetNamePlaceholder")}
              value={presetNameInput}
              onChange={(e) => setPresetNameInput(e.target.value)}
              bg={inputBg}
              color={textColor}
              borderColor={cardBorder}
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Enter") saveCurrentAsPreset();
              }}
            />
          </ModalBody>
          <ModalFooter>
            <Button variant="ghost" mr={3} onClick={() => setShowSavePresetDialog(false)}>
              {t("displayFilter.cancel")}
            </Button>
            <Button
              bg={primaryColor}
              color={contrastText}
              onClick={saveCurrentAsPreset}
              isDisabled={!presetNameInput.trim()}
              _hover={{ bg: getHoverColor() }}
            >
              {t("displayFilter.save")}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* Delete User Preset Confirmation Dialog */}
      <AlertDialog
        isOpen={deleteUserPresetId !== null}
        leastDestructiveRef={cancelDeleteRef}
        onClose={() => setDeleteUserPresetId(null)}
      >
        <AlertDialogOverlay>
          <AlertDialogContent>
            <AlertDialogHeader fontSize="lg" fontWeight="bold">
              {t("displayFilter.deletePreset")}
            </AlertDialogHeader>
            <AlertDialogBody>
              {t("displayFilter.deletePresetConfirm")}
            </AlertDialogBody>
            <AlertDialogFooter>
              <Button ref={cancelDeleteRef} onClick={() => setDeleteUserPresetId(null)}>
                {t("displayFilter.cancel")}
              </Button>
              <Button colorScheme="red" onClick={handleDeleteUserPreset} ml={3} isLoading={isLoading}>
                {t("displayFilter.delete")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogOverlay>
      </AlertDialog>

      {/* Delete ICC Confirmation Dialog */}
      <AlertDialog
        isOpen={deleteIccId !== null}
        leastDestructiveRef={cancelDeleteRef}
        onClose={() => setDeleteIccId(null)}
      >
        <AlertDialogOverlay>
          <AlertDialogContent>
            <AlertDialogHeader fontSize="lg" fontWeight="bold">
              {t("displayFilter.deleteIcc")}
            </AlertDialogHeader>
            <AlertDialogBody>
              {t("displayFilter.deleteIccConfirm")}
            </AlertDialogBody>
            <AlertDialogFooter>
              <Button ref={cancelDeleteRef} onClick={() => setDeleteIccId(null)}>
                {t("displayFilter.cancel")}
              </Button>
              <Button colorScheme="red" onClick={handleDeleteIcc} ml={3} isLoading={isLoading}>
                {t("displayFilter.delete")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogOverlay>
      </AlertDialog>
    </>
  );
}
