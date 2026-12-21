"use client";

import {
  Box,
  Button,
  Flex,
  HStack,
  IconButton,
  Input,
  InputGroup,
  InputLeftElement,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalHeader,
  ModalOverlay,
  Text,
  VStack,
  useColorModeValue,
} from "@chakra-ui/react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSyncExternalStore } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Info,
  Loader2,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useThemeColor } from "@/contexts/theme-color-context";
import {
  clearNotificationHistory,
  getNotificationHistorySnapshot,
  markNotificationHistoryRead,
  subscribeNotificationHistory,
  type NotificationRecord,
} from "@/lib/notification-history";

export function useNotificationHistory() {
  return useSyncExternalStore(
    subscribeNotificationHistory,
    getNotificationHistorySnapshot,
    getNotificationHistorySnapshot,
  );
}

function statusVisual(status: string) {
  switch (status) {
    case "success":
      return { icon: CheckCircle2, color: "green.400", scheme: "green" };
    case "error":
      return { icon: AlertCircle, color: "red.400", scheme: "red" };
    case "warning":
      return { icon: AlertTriangle, color: "orange.400", scheme: "orange" };
    case "loading":
      return { icon: Loader2, color: "blue.400", scheme: "blue" };
    case "blue":
      return { icon: Sparkles, color: "blue.400", scheme: "blue" };
    default:
      return { icon: Info, color: "gray.400", scheme: "gray" };
  }
}

function formatRecordTime(timestamp: number, language: string): string {
  try {
    return new Intl.DateTimeFormat(language || "zh", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).format(timestamp);
  } catch {
    return new Date(timestamp).toLocaleString();
  }
}

function statusLabelKey(status: string): string {
  if (status === "success") return "statusSuccess";
  if (status === "error") return "statusError";
  if (status === "warning") return "statusWarning";
  if (status === "loading") return "statusLoading";
  if (status === "blue") return "statusBlue";
  return "statusInfo";
}

function NotificationRow({
  record,
  copied,
  onCopy,
}: {
  record: NotificationRecord;
  copied: boolean;
  onCopy: (record: NotificationRecord) => void;
}) {
  const { t, i18n } = useTranslation();
  const visual = statusVisual(record.status);
  const rowBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const iconBg = useColorModeValue(`${visual.scheme}.50`, "whiteAlpha.100");
  const borderColor = useColorModeValue("gray.200", "whiteAlpha.200");
  const textColor = useColorModeValue("gray.800", "white");
  const subColor = useColorModeValue("gray.500", "gray.400");
  const Icon = visual.icon;

  return (
    <HStack
      align="flex-start"
      spacing={3}
      px={3}
      py={3}
      borderRadius="md"
      border="1px solid"
      borderColor={borderColor}
      bg={rowBg}
    >
      <Box
        w="30px"
        h="30px"
        flexShrink={0}
        borderRadius="md"
        display="flex"
        alignItems="center"
        justifyContent="center"
        color={visual.color}
        bg={iconBg}
      >
        <Icon size={16} className={record.status === "loading" ? "spin" : undefined} />
      </Box>
      <VStack align="start" spacing={1} minW={0} flex={1}>
        <Flex w="full" gap={2} align="baseline" justify="space-between">
          <Text fontSize="sm" fontWeight="600" color={textColor} wordBreak="break-word">
            {record.title || t(`notificationCenter.${statusLabelKey(record.status)}`)}
          </Text>
          <Text fontSize="2xs" color={subColor} flexShrink={0}>
            {formatRecordTime(record.at, i18n.language)}
          </Text>
        </Flex>
        {record.description && (
          <Text fontSize="xs" color={subColor} lineHeight="1.65" whiteSpace="pre-wrap" wordBreak="break-word">
            {record.description}
          </Text>
        )}
        {record.progress !== undefined && (
          <Text fontSize="2xs" color={subColor} sx={{ fontVariantNumeric: "tabular-nums" }}>
            {Math.round(record.progress)}%
          </Text>
        )}
      </VStack>
      <IconButton
        size="xs"
        variant="ghost"
        flexShrink={0}
        aria-label={String(t("notificationCenter.copy"))}
        icon={copied ? <CheckCircle2 size={13} /> : <Copy size={13} />}
        color={copied ? "green.400" : subColor}
        onClick={() => onCopy(record)}
      />
    </HStack>
  );
}

export function NotificationHistoryModal({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { getActiveColor } = useThemeColor();
  const { items, unread } = useNotificationHistory();
  const [search, setSearch] = useState("");
  const [copiedId, setCopiedId] = useState("");
  const modalBg = useColorModeValue("white", "#171717");
  const textColor = useColorModeValue("gray.800", "white");
  const subColor = useColorModeValue("gray.500", "gray.400");
  const borderColor = useColorModeValue("gray.200", "whiteAlpha.200");
  const activeColor = getActiveColor();

  useEffect(() => {
    if (isOpen) markNotificationHistoryRead();
  }, [isOpen]);

  useEffect(() => {
    if (!copiedId) return;
    const timer = window.setTimeout(() => setCopiedId(""), 1600);
    return () => window.clearTimeout(timer);
  }, [copiedId]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return items;
    return items.filter((item) =>
      [item.title, item.description, item.status].some((value) =>
        value.toLowerCase().includes(query),
      ),
    );
  }, [items, search]);

  const copyRecord = async (record: NotificationRecord) => {
    const text = [
      record.title,
      record.description,
      record.progress !== undefined ? `${Math.round(record.progress)}%` : "",
    ]
      .filter(Boolean)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(record.id);
    } catch {
      setCopiedId("");
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="lg" isCentered scrollBehavior="inside">
      <ModalOverlay backdropFilter="blur(5px)" />
      <ModalContent bg={modalBg} borderRadius="xl" boxShadow="2xl" maxH="84vh">
        <ModalHeader color={textColor} fontSize="lg">
          <HStack spacing={2}>
            <Sparkles size={18} color={activeColor} />
            <Text as="span">{t("notificationCenter.title")}</Text>
            <Text as="span" fontSize="xs" color={subColor} fontWeight="500">
              {items.length}
            </Text>
          </HStack>
        </ModalHeader>
        <ModalCloseButton color={textColor} aria-label={String(t("common.close"))} />
        <ModalBody pb={5}>
          <VStack align="stretch" spacing={3}>
            <Flex gap={2} align="center">
              <InputGroup size="sm" flex={1}>
                <InputLeftElement pointerEvents="none">
                  <Search size={14} color={subColor} />
                </InputLeftElement>
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={String(t("notificationCenter.search"))}
                  aria-label={String(t("notificationCenter.search"))}
                  borderColor={borderColor}
                  color={textColor}
                  pl={9}
                />
              </InputGroup>
              <Button
                size="sm"
                variant="outline"
                leftIcon={<Trash2 size={13} />}
                borderColor={borderColor}
                color={subColor}
                isDisabled={items.length === 0}
                onClick={clearNotificationHistory}
              >
                {t("notificationCenter.clear")}
              </Button>
            </Flex>

            {items.length === 0 ? (
              <VStack py={12} spacing={2} color={subColor}>
                <Sparkles size={24} color={activeColor} />
                <Text fontSize="sm" color={textColor} fontWeight="500">
                  {t("notificationCenter.empty")}
                </Text>
                <Text fontSize="xs" textAlign="center">
                  {t("notificationCenter.emptyHint")}
                </Text>
              </VStack>
            ) : filtered.length === 0 ? (
              <Text py={10} textAlign="center" fontSize="sm" color={subColor}>
                {t("notificationCenter.noMatch")}
              </Text>
            ) : (
              <VStack align="stretch" spacing={2}>
                {filtered.map((record) => (
                  <NotificationRow
                    key={record.id}
                    record={record}
                    copied={copiedId === record.id}
                    onCopy={(item) => void copyRecord(item)}
                  />
                ))}
              </VStack>
            )}
            {unread > 0 && (
              <Text fontSize="2xs" color={subColor} textAlign="right">
                {t("notificationCenter.unread")}: {unread}
              </Text>
            )}
          </VStack>
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}
