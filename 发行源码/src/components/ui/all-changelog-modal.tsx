import {
  Box,
  Button,
  Flex,
  HStack,
  IconButton,
  Input,
  InputGroup,
  InputLeftElement,
  InputRightElement,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalHeader,
  ModalOverlay,
  Spinner,
  Switch,
  Text,
  VStack,
  useColorModeValue,
} from "@chakra-ui/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { LuHistory, LuRefreshCw } from "react-icons/lu";
import { Search, X } from "lucide-react";
import { ChangelogGroups } from "@/components/changelog-groups";
import { CustomSelect } from "@/components/special/custom-select";
import { APP_VERSION } from "@/lib/app-version";
import { useThemeColor } from "@/contexts/theme-color-context";
import {
  fallbackBody,
  filterChangelogEntries,
  fetchChangelog,
  formatChangelogVersion,
  normalizeChangelogVersion,
  preferredChangelogVersion,
  resolveGroups,
  type ChangelogEntry,
} from "@/lib/changelog";

export interface AllChangelogModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/**
 * 全量更新日志弹窗：复用官网同一份 /config/changelog.json，
 * 默认定位当前版本，用户可切换查看历史版本。
 */
export function AllChangelogModal({ isOpen, onClose }: AllChangelogModalProps) {
  const { t } = useTranslation();
  const { getActiveColor, getContrastTextColor } = useThemeColor();
  const activeColor = getActiveColor();
  const modalBg = useColorModeValue("white", "#171717");
  const textColor = useColorModeValue("gray.800", "#ffffff");
  const subTextColor = useColorModeValue("gray.500", "#9ca3af");
  const borderColor = useColorModeValue("gray.200", "#2d2d2d");
  const selectBg = useColorModeValue("white", "#111111");
  const [entries, setEntries] = useState<ChangelogEntry[]>([]);
  const [selectedVersion, setSelectedVersion] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [search, setSearch] = useState("");
  const [onlyCurrent, setOnlyCurrent] = useState(false);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    setLoadError(false);
    try {
      const list = await fetchChangelog(force);
      setEntries(list);
      setSelectedVersion(preferredChangelogVersion(list, APP_VERSION));
      if (!list.length) setLoadError(true);
    } catch {
      setEntries([]);
      setSelectedVersion("");
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    void load();
  }, [isOpen, load]);

  const filteredEntries = useMemo(
    () => filterChangelogEntries(entries, search, APP_VERSION, onlyCurrent),
    [entries, onlyCurrent, search],
  );

  useEffect(() => {
    if (filteredEntries.some((entry) => entry.version === selectedVersion)) return;
    setSelectedVersion(preferredChangelogVersion(filteredEntries, APP_VERSION));
  }, [filteredEntries, selectedVersion]);

  const selectedEntry =
    filteredEntries.find((entry) => entry.version === selectedVersion) ?? null;
  const groups = resolveGroups(selectedEntry);
  const body = fallbackBody(selectedEntry);
  const showLoading = loading || (!loadError && !selectedEntry && entries.length === 0);
  const versionOptions = useMemo(
    () =>
      filteredEntries.map((entry) => ({
        value: normalizeChangelogVersion(entry.version),
        label: `${formatChangelogVersion(entry.version)}${entry.date ? ` · ${entry.date}` : ""}`,
      })),
    [filteredEntries],
  );

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="3xl" isCentered scrollBehavior="inside">
      <ModalOverlay backdropFilter="blur(4px)" />
      <ModalContent bg={modalBg} borderRadius="xl" boxShadow="xl" maxH="86vh">
        <ModalHeader color={textColor} fontSize="lg">
          <HStack spacing={2}>
            <LuHistory size={18} color={activeColor} />
            <Text as="span">{t("settings.aboutSettings.allChangelogTitle")}</Text>
          </HStack>
        </ModalHeader>
        <ModalCloseButton color={textColor} aria-label={String(t("settings.aboutSettings.close"))} />
        <ModalBody pb={6}>
          <VStack align="stretch" spacing={4}>
            <Flex
              direction={{ base: "column", sm: "row" }}
              justify="space-between"
              align={{ base: "stretch", sm: "flex-end" }}
              gap={3}
            >
              <Box flex={1} minW={0}>
                <Text fontSize="xs" color={subTextColor} mb={1}>
                  {t("settings.aboutSettings.allChangelogVersion")}
                </Text>
                <CustomSelect
                  value={selectedVersion}
                  onChange={setSelectedVersion}
                  options={versionOptions}
                  width="100%"
                  disabled={showLoading || filteredEntries.length === 0}
                  placeholder={String(t("settings.aboutSettings.allChangelogVersion"))}
                  aria-label={String(t("settings.aboutSettings.allChangelogVersion"))}
                />
              </Box>
              <Button
                size="sm"
                variant="outline"
                leftIcon={<LuRefreshCw size={14} />}
                onClick={() => void load(true)}
                isLoading={loading}
                loadingText={String(t("settings.aboutSettings.allChangelogLoading"))}
                alignSelf={{ base: "flex-start", sm: "flex-end" }}
                borderColor={borderColor}
                color={textColor}
                _hover={{ bg: `${activeColor}18`, borderColor: activeColor }}
              >
                {t("settings.aboutSettings.allChangelogRefresh")}
              </Button>
            </Flex>

            <Flex direction={{ base: "column", sm: "row" }} align={{ base: "stretch", sm: "center" }} gap={3}>
              <InputGroup flex={1} minW={0}>
                <InputLeftElement pointerEvents="none">
                  <Search size={14} color={subTextColor} />
                </InputLeftElement>
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={String(t("settings.aboutSettings.allChangelogSearch"))}
                  aria-label={String(t("settings.aboutSettings.allChangelogSearch"))}
                  bg={selectBg}
                  borderColor={borderColor}
                  color={textColor}
                  pl={9}
                  pr={search ? 10 : 4}
                />
                {search && (
                  <InputRightElement width="2.25rem">
                    <IconButton
                      size="xs"
                      variant="ghost"
                      icon={<X size={13} />}
                      aria-label={String(t("settings.aboutSettings.allChangelogClearSearch"))}
                      onClick={() => setSearch("")}
                    />
                  </InputRightElement>
                )}
              </InputGroup>
              <HStack
                spacing={2}
                px={3}
                py={2}
                minH="40px"
                border="1px solid"
                borderColor={borderColor}
                borderRadius="md"
                flexShrink={0}
                justify="center"
                align="center"
              >
                <Switch
                  size="md"
                  isChecked={onlyCurrent}
                  onChange={(event) => setOnlyCurrent(event.target.checked)}
                  colorScheme="teal"
                  flexShrink={0}
                  aria-label={String(t("settings.aboutSettings.allChangelogOnlyCurrent"))}
                />
                <Text fontSize="sm" color={textColor} whiteSpace="nowrap" lineHeight="1">
                  {t("settings.aboutSettings.allChangelogOnlyCurrent")}
                </Text>
              </HStack>
            </Flex>

            <Box minH="240px">
              {showLoading ? (
                <VStack py={12} spacing={3} color={subTextColor} role="status" aria-live="polite">
                  <Spinner size="sm" color={activeColor} />
                  <Text fontSize="sm">{t("settings.aboutSettings.allChangelogLoading")}</Text>
                </VStack>
              ) : loadError && !entries.length ? (
                <VStack py={12} spacing={2} role="alert">
                  <Text fontSize="sm" color={subTextColor} textAlign="center">
                    {t("settings.aboutSettings.allChangelogEmpty")}
                  </Text>
                  <Button
                    size="xs"
                    variant="ghost"
                    color={activeColor}
                    onClick={() => void load(true)}
                    leftIcon={<LuRefreshCw size={12} />}
                  >
                    {t("settings.aboutSettings.allChangelogRefresh")}
                  </Button>
                </VStack>
              ) : entries.length > 0 && filteredEntries.length === 0 ? (
                <Text fontSize="sm" color={subTextColor} py={12} textAlign="center">
                  {t("settings.aboutSettings.allChangelogNoMatch")}
                </Text>
              ) : selectedEntry ? (
                <VStack align="stretch" spacing={3}>
                  <HStack justify="space-between" align="baseline" gap={3} flexWrap="wrap">
                    <Text fontSize="md" fontWeight="bold" color={textColor}>
                      {formatChangelogVersion(selectedEntry.version)}
                    </Text>
                    <HStack spacing={2}>
                      {selectedEntry.date && (
                        <Text fontSize="xs" color={subTextColor}>
                          {selectedEntry.date}
                        </Text>
                      )}
                      {selectedEntry.latest && (
                        <Text
                          px={2}
                          py="1px"
                          borderRadius="full"
                          fontSize="10px"
                          fontWeight="bold"
                          color={getContrastTextColor()}
                          bg={activeColor}
                        >
                          {t("settings.aboutSettings.allChangelogLatest")}
                        </Text>
                      )}
                    </HStack>
                  </HStack>
                  {groups.length || body ? (
                    <ChangelogGroups
                      key={selectedEntry.version}
                      groups={groups}
                      body={body}
                      columns={1}
                      collapsible
                      accentColor={activeColor}
                      emptyText={String(t("settings.aboutSettings.noChangelog"))}
                    />
                  ) : (
                    <Text fontSize="sm" color={subTextColor} py={8} textAlign="center">
                      {t("settings.aboutSettings.noChangelog")}
                    </Text>
                  )}
                </VStack>
              ) : (
                <Text fontSize="sm" color={subTextColor} py={12} textAlign="center">
                  {t("settings.aboutSettings.allChangelogEmpty")}
                </Text>
              )}
            </Box>
          </VStack>
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}
