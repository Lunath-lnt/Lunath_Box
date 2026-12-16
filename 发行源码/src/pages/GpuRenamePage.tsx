import {
  Badge,
  Box,
  Button,
  Divider,
  Heading,
  Text,
  VStack,
  useColorModeValue,
  HStack,
  IconButton,
  Input,
  Tooltip,
  Tabs,
  TabList,
  Tab,
  TabPanels,
  TabPanel,
} from "@chakra-ui/react";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import { CustomSelect } from "@/components/special/custom-select";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Cpu, Monitor, RotateCcw, Save, TriangleAlert } from "lucide-react";
import { useThemeColor } from "@/contexts/theme-color-context";
import { hexToRgba } from "@/lib/color-utils";
import { store } from "@/lib/store";

interface GpuInfo {
  name: string;
  is_integrated: boolean;
  original_name: string | null;
  is_backed_up: boolean;
  key_path: string;
}

interface GpuOption {
  id: string;
  name: string;
  category: string;
}

interface GpuRenameResult {
  success: boolean;
  message: string;
}

function SectionHeader({
  icon,
  title,
  tone,
  headingColor,
  subTextColor,
  trailing,
}: {
  icon: ReactNode;
  title: string;
  tone: string;
  headingColor: string;
  subTextColor: string;
  trailing?: ReactNode;
}) {
  return (
    <HStack justify="space-between" align="center" spacing={3} w="full">
      <HStack spacing={3} align="center" minW={0}>
        <Box
          w="2.25rem"
          h="2.25rem"
          flexShrink={0}
          display="flex"
          alignItems="center"
          justifyContent="center"
          borderRadius="lg"
          color={tone}
          backgroundImage={`linear-gradient(135deg, ${tone}2b 0%, ${tone}0b 100%)`}
          boxShadow={`inset 0 0 0 1px ${tone}30`}
        >
          {icon}
        </Box>
        <Text color={headingColor} fontSize="sm" fontWeight="700" noOfLines={1}>
          {title}
        </Text>
      </HStack>
      {trailing ?? <Box aria-hidden="true" color={subTextColor} />}
    </HStack>
  );
}

export default function GpuRenamePage() {
  const { t } = useTranslation();
  const toast = useDynamicIsland("gpu");
  const cpuToast = useDynamicIsland("cpu");
  const navigate = useNavigate();

  const { getActiveColor, getContrastTextColor } = useThemeColor();
  const adaptiveTitle = useAdaptiveTextColor();
  const primaryColor = getActiveColor();
  const contrastText = getContrastTextColor();

  const headingColor = useColorModeValue("gray.900", "#ffffff");
  const textColor = useColorModeValue("gray.600", "#ffffff");
  const cardBorder = useColorModeValue("gray.200", "#333333");
  const fieldBg = useColorModeValue("rgba(255,255,255,0.58)", "rgba(9,11,16,0.34)");
  const subtleSurface = useColorModeValue("rgba(255,255,255,0.34)", "rgba(255,255,255,0.035)");

  const [gpuList, setGpuList] = useState<GpuInfo[]>([]);
  const [gpuOptions, setGpuOptions] = useState<GpuOption[]>([]);
  // targetGpuKey: 选择要改写哪张显卡（按 key_path 精确指定）
  const [targetGpuKey, setTargetGpuKey] = useState<string>("");
  // selectedOption: 选择改写后的目标名字（低端/高端预设）
  const [selectedOption, setSelectedOption] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [tabIndex, setTabIndex] = useState(0);
  const [customName, setCustomName] = useState("");
  const [restarting, setRestarting] = useState(false);

  // CPU 显示改名（别名）：用户可自定义 CPU 在界面上的展示名，持久化到 settings.json
  const [cpuAlias, setCpuAlias] = useState<string>("");
  const [cpuAliasInput, setCpuAliasInput] = useState<string>("");
  const [cpuAliasAction, setCpuAliasAction] = useState<"save" | "reset" | null>(null);
  const cpuAliasBusy = cpuAliasAction !== null;
  const cpuAliasDirty = cpuAliasInput.trim() !== "" && cpuAliasInput.trim() !== cpuAlias;

  // 当前选中要改写的显卡对象
  const targetGpu = gpuList.find((g) => g.key_path === targetGpuKey);
  const targetHasBackup = Boolean(targetGpu?.is_backed_up);

  useEffect(() => {
    loadData();
  }, []);

  // CPU 显示改名：进入页面时读取已保存的别名，保存后即时生效并持久化
  useEffect(() => {
    let cancelled = false;
    store
      .get<string>("lunathbox_cpu_alias")
      .then((v) => {
        if (!cancelled && typeof v === "string") setCpuAlias(v);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCpuAliasSave = async () => {
    const next = cpuAliasInput.trim();
    if (!next) {
      cpuToast({ title: t("gpuRename.cpuRenameEmpty"), status: "warning", duration: 2000, isClosable: true });
      return;
    }
    try {
      setCpuAliasAction("save");
      await store.set("lunathbox_cpu_alias", next);
      await store.save();
      setCpuAlias(next);
      cpuToast({ title: t("gpuRename.cpuRenameSaved"), status: "success", duration: 2000, isClosable: true });
    } catch (e) {
      cpuToast({ title: t("gpuRename.cpuRenameError"), description: String(e), status: "error", duration: 3000, isClosable: true });
    } finally {
      setCpuAliasAction(null);
    }
  };

  const handleCpuAliasReset = async () => {
    try {
      setCpuAliasAction("reset");
      await store.delete("lunathbox_cpu_alias");
      await store.save();
      setCpuAlias("");
      setCpuAliasInput("");
      cpuToast({ title: t("gpuRename.cpuRenameResetDone"), status: "success", duration: 2000, isClosable: true });
    } catch (e) {
      cpuToast({ title: t("gpuRename.cpuRenameError"), description: String(e), status: "error", duration: 3000, isClosable: true });
    } finally {
      setCpuAliasAction(null);
    }
  };

  const loadData = async () => {
    try {
      setLoading(true);
      const [list, options] = await Promise.all([
        invoke<GpuInfo[]>("get_gpu_list"),
        invoke<GpuOption[]>("get_gpu_options"),
      ]);
      const safeList = Array.isArray(list) ? list : [];
      const safeOptions = Array.isArray(options) ? options : [];
      setGpuList(safeList);

      // 改写后的目标名字只从预设中选择（不再把当前显卡名作为改写目标）
      setGpuOptions(safeOptions);

      // 保留用户已选择的显卡；若之前的选择已失效（不在新列表中），则回退到默认独显
      setTargetGpuKey((prev) => {
        if (prev && safeList.some((g) => g.key_path === prev)) {
          return prev;
        }
        const defaultGpu = safeList.find((g) => !g.is_integrated) ?? safeList[0];
        return defaultGpu?.key_path ?? "";
      });
      // 注意：不再重置 selectedOption，保留用户之前选择的改写后名字
    } catch (error) {
      setGpuList([]);
      setGpuOptions([]);
      toast({
        title: t("gpuRename.loadError"),
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      setLoading(false);
    }
  };

  const handleApply = async () => {
    let targetName = "";

    if (tabIndex === 1) {
      if (!customName.trim()) {
        toast({
          title: t("gpuRename.selectGpu"),
          status: "warning",
          duration: 2000,
          isClosable: true,
        });
        return;
      }
      targetName = customName.trim();
    } else {
      if (!selectedOption) {
        toast({
          title: t("gpuRename.selectGpu"),
          status: "warning",
          duration: 2000,
          isClosable: true,
        });
        return;
      }
      const selectedGpu = gpuOptions.find((opt) => opt.id === selectedOption);
      if (!selectedGpu) return;
      targetName = selectedGpu.name;
    }

    if (!targetGpuKey) {
      toast({
        title: t("gpuRename.selectGpu"),
        status: "warning",
        duration: 2000,
        isClosable: true,
      });
      return;
    }

    try {
      setApplying(true);
      const result = await invoke<GpuRenameResult>("apply_gpu_rename", {
        newName: targetName,
        targetKeyPath: targetGpuKey,
      });

      if (result.success) {
        toast({
          title: t("gpuRename.success"),
          description: result.message,
          status: "success",
          duration: 3000,
          isClosable: true,
        });
        await loadData();
      } else {
        toast({
          title: t("gpuRename.error"),
          description: result.message,
          status: "error",
          duration: 3000,
          isClosable: true,
        });
      }
    } catch (error) {
      toast({
        title: t("gpuRename.error"),
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      setApplying(false);
    }
  };

  const handleRestore = async () => {
    if (!targetGpuKey || !targetHasBackup) {
      toast({
        title: t("gpuRename.notBackedUp"),
        status: "warning",
        duration: 2000,
        isClosable: true,
      });
      return;
    }
    try {
      setRestoring(true);
      const result = await invoke<GpuRenameResult>("restore_gpu_name", {
        targetKeyPath: targetGpuKey,
      });

      if (result.success) {
        toast({
          title: t("gpuRename.restored"),
          description: result.message,
          status: "success",
          duration: 3000,
          isClosable: true,
        });
        await loadData();
      } else {
        toast({
          title: t("gpuRename.error"),
          description: result.message,
          status: "error",
          duration: 3000,
          isClosable: true,
        });
      }
    } catch (error) {
      toast({
        title: t("gpuRename.error"),
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      setRestoring(false);
    }
  };

  const handleRestartDriver = async () => {
    try {
      setRestarting(true);
      await invoke("restart_graphics_driver");
      toast({
        title: t("gpuDriverRestart.success"),
        status: "success",
        duration: 3000,
        isClosable: true,
      });
    } catch (error) {
      toast({
        title: t("gpuDriverRestart.error"),
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      setRestarting(false);
    }
  };

  // 当前显卡下拉框的选项：来自实际检测到的显卡列表
  const targetGpuOptions = gpuList.map((g) => ({
    value: g.key_path,
    label: g.is_integrated
      ? `${g.name} (${t("gpuRename.integrated")})`
      : `${g.name} (${t("gpuRename.discrete")})`,
  }));

  return (
    <Box pt={2} pb={8}>
      <VStack align="stretch" spacing={5}>
        <HStack spacing={3} align="center" minW={0}>
          <IconButton
            aria-label={t("builtinTools.back")}
            icon={<ArrowLeft size={20} />}
            variant="ghost"
            onClick={() => navigate("/builtin-tools")}
            color={headingColor}
            flexShrink={0}
          />
          <Box
            w="2.75rem"
            h="2.75rem"
            flexShrink={0}
            display="flex"
            alignItems="center"
            justifyContent="center"
            borderRadius="xl"
            color={primaryColor}
            backgroundImage={`linear-gradient(135deg, ${hexToRgba(primaryColor, 0.18)} 0%, ${hexToRgba(primaryColor, 0.04)} 100%)`}
            boxShadow={`inset 0 0 0 1px ${hexToRgba(primaryColor, 0.2)}`}
          >
            <Monitor size={22} />
          </Box>
          <VStack align="start" spacing={0.5} minW={0}>
            <Heading
              size="lg"
              color={adaptiveTitle.text}
              textShadow={adaptiveTitle.shadow}
              fontWeight="700"
              noOfLines={1}
              title={t("gpuRename.title")}
            >
              {t("gpuRename.title")}
            </Heading>
            <Text color={textColor} fontSize="sm" noOfLines={2}>
              {t("builtinTools.gpuRenameDesc")}
            </Text>
          </VStack>
        </HStack>

        <LiquidGlassCard p={{ base: 4, md: 5 }}>
          <VStack align="stretch" spacing={4}>
            <SectionHeader
              icon={<Cpu size={18} />}
              title={t("gpuRename.cpuRename")}
              tone={primaryColor}
              headingColor={headingColor}
              subTextColor={textColor}
            />

            <HStack spacing={2} align="center" flexWrap="wrap">
              <Input
                aria-label={t("gpuRename.cpuRenamePlaceholder")}
                size="md"
                h="2.5rem"
                value={cpuAliasInput}
                onChange={(e) => setCpuAliasInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && cpuAliasDirty && !cpuAliasBusy) {
                    e.preventDefault();
                    void handleCpuAliasSave();
                  }
                }}
                placeholder={cpuAlias || t("gpuRename.cpuRenamePlaceholder")}
                flex="1 1 16rem"
                minW={0}
                maxW="32rem"
                bg={fieldBg}
                borderRadius="md"
                color={headingColor}
                borderColor={cardBorder}
                _hover={{ borderColor: hexToRgba(primaryColor, 0.45) }}
                _focusVisible={{
                  borderColor: primaryColor,
                  boxShadow: `0 0 0 1px ${hexToRgba(primaryColor, 0.45)}`,
                }}
              />
              <Tooltip label={t("gpuRename.cpuRenameSave")}>
                <span>
                  <Button
                    size="md"
                    h="2.5rem"
                    bg={primaryColor}
                    color={contrastText}
                    leftIcon={<Save size={15} />}
                    isDisabled={!cpuAliasDirty || cpuAliasBusy}
                    isLoading={cpuAliasAction === "save"}
                    onClick={() => void handleCpuAliasSave()}
                    borderRadius="md"
                    whiteSpace="nowrap"
                    _hover={{ bg: hexToRgba(primaryColor, 0.84) }}
                    _active={{ bg: hexToRgba(primaryColor, 0.68) }}
                  >
                    {t("gpuRename.cpuRenameSaveLabel")}
                  </Button>
                </span>
              </Tooltip>
              {cpuAlias && (
                <Tooltip label={t("gpuRename.cpuRenameReset")}>
                  <span>
                    <Button
                      size="md"
                      h="2.5rem"
                      variant="ghost"
                      leftIcon={<RotateCcw size={15} />}
                      isDisabled={cpuAliasBusy}
                      isLoading={cpuAliasAction === "reset"}
                      onClick={() => void handleCpuAliasReset()}
                      borderRadius="md"
                      whiteSpace="nowrap"
                    >
                      {t("gpuRename.cpuRenameResetLabel")}
                    </Button>
                  </span>
                </Tooltip>
              )}
            </HStack>

            {cpuAlias && (
              <Text
                fontSize="xs"
                color={textColor}
                title={t("gpuRename.cpuRenameActive", { name: cpuAlias })}
                noOfLines={1}
              >
                {t("gpuRename.cpuRenameActive", { name: cpuAlias })}
              </Text>
            )}
          </VStack>
        </LiquidGlassCard>

        <LiquidGlassCard p={{ base: 4, md: 5 }}>
          <VStack align="stretch" spacing={4}>
            <SectionHeader
              icon={<Monitor size={18} />}
              title={t("gpuRename.gpuSection")}
              tone="#f59e0b"
              headingColor={headingColor}
              subTextColor={textColor}
              trailing={
                <Badge
                  colorScheme={targetHasBackup ? "green" : "orange"}
                  variant="subtle"
                  borderRadius="full"
                  px={2}
                  py={0.5}
                  flexShrink={0}
                >
                  {targetHasBackup ? t("gpuRename.backedUp") : t("gpuRename.notBackedUp")}
                </Badge>
              }
            />

            {loading ? (
              <Text color={textColor} fontSize="sm">{t("gpuRename.loading")}</Text>
            ) : (
              <>
                <Box w="full">
                  <Text color={textColor} fontSize="sm" mb={2} fontWeight="600">
                    {t("gpuRename.currentGpu")}
                  </Text>
                  <CustomSelect
                    value={targetGpuKey}
                    onChange={setTargetGpuKey}
                    options={targetGpuOptions}
                    placeholder={t("gpuRename.selectPlaceholder")}
                    width="100%"
                  />
                </Box>

                <HStack spacing={4} w="full" align="start" flexWrap="wrap">
                  {targetGpu?.original_name && (
                    <Box flex="1 1 16rem" minW={0}>
                      <Text color={textColor} fontSize="sm" mb={1}>
                        {t("gpuRename.originalGpu")}
                      </Text>
                      <Text color={headingColor} fontWeight="medium" wordBreak="break-all">
                        {targetGpu.original_name}
                      </Text>
                    </Box>
                  )}
                </HStack>

                <Tabs index={tabIndex} onChange={setTabIndex} variant="soft-rounded" size="sm" isLazy w="full">
                  <TabList>
                    <Tab
                      color={textColor}
                      borderRadius="full"
                      _selected={{ color: headingColor, bg: hexToRgba(primaryColor, 0.16), fontWeight: "600" }}
                    >
                      {t("gpuRename.presetTab")}
                    </Tab>
                    <Tab
                      color={textColor}
                      borderRadius="full"
                      _selected={{ color: headingColor, bg: hexToRgba(primaryColor, 0.16), fontWeight: "600" }}
                    >
                      {t("gpuRename.customTab")}
                    </Tab>
                  </TabList>
                  <TabPanels>
                    <TabPanel px={0} pt={4}>
                      <Box w="full">
                        <Text color={textColor} fontSize="sm" mb={2} fontWeight="600">
                          {t("gpuRename.lowEnd")}
                        </Text>
                        <CustomSelect
                          value={selectedOption}
                          onChange={setSelectedOption}
                          options={gpuOptions
                            .filter(option => option.category === "low-end")
                            .map(option => ({ value: option.id, label: option.name }))}
                          placeholder={t("gpuRename.selectPlaceholder")}
                          width="100%"
                        />
                      </Box>
                      <Box w="full" mt={4}>
                        <Text color={textColor} fontSize="sm" mb={2} fontWeight="600">
                          {t("gpuRename.highEnd")}
                        </Text>
                        <CustomSelect
                          value={selectedOption}
                          onChange={setSelectedOption}
                          options={gpuOptions
                            .filter(option => option.category === "high-end")
                            .map(option => ({ value: option.id, label: option.name }))}
                          placeholder={t("gpuRename.selectPlaceholder")}
                          width="100%"
                        />
                      </Box>
                    </TabPanel>
                    <TabPanel px={0} pt={4}>
                      <Box w="full">
                        <Text color={textColor} fontSize="sm" mb={2} fontWeight="600">
                          {t("gpuRename.customTab")}
                        </Text>
                        <Input
                          value={customName}
                          onChange={(e) => setCustomName(e.target.value)}
                          placeholder={t("gpuRename.customPlaceholder")}
                          bg={fieldBg}
                          color={headingColor}
                          borderColor={cardBorder}
                          _hover={{ borderColor: hexToRgba(primaryColor, 0.45) }}
                          _focusVisible={{
                            borderColor: primaryColor,
                            boxShadow: `0 0 0 1px ${hexToRgba(primaryColor, 0.45)}`,
                          }}
                        />
                      </Box>
                    </TabPanel>
                  </TabPanels>
                </Tabs>

                <VStack align="stretch" spacing={3} w="full">
                  <Button
                    bg={primaryColor}
                    color={contrastText}
                    onClick={handleApply}
                    isLoading={applying}
                    loadingText={t("gpuRename.applying")}
                    w="full"
                    _hover={{
                      bg: hexToRgba(primaryColor, 0.84),
                      transform: "translateY(-1px)",
                      boxShadow: `0 6px 16px ${hexToRgba(primaryColor, 0.22)}`,
                    }}
                    _active={{
                      bg: hexToRgba(primaryColor, 0.68),
                      transform: "translateY(0)",
                    }}
                  >
                    {t("gpuRename.apply")}
                  </Button>

                  {targetHasBackup && (
                    <Button
                      colorScheme="orange"
                      variant="outline"
                      onClick={handleRestore}
                      isLoading={restoring}
                      loadingText={t("gpuRename.restoring")}
                      w="full"
                    >
                      {t("gpuRename.restore")}
                    </Button>
                  )}

                  <Divider borderColor={cardBorder} />
                  <Box
                    w="full"
                    p={3}
                    bg={subtleSurface}
                    border="1px solid"
                    borderColor={cardBorder}
                    borderRadius="md"
                  >
                    <HStack spacing={2} align="center" mb={2}>
                      <TriangleAlert size={16} color="#f97316" />
                      <Text color={headingColor} fontSize="sm" fontWeight="600">
                        {t("gpuDriverRestart.pageTitle")}
                      </Text>
                    </HStack>
                    <Text color={textColor} fontSize="xs" mb={3}>
                      {t("gpuDriverRestart.pageDesc")}
                    </Text>
                    <Button
                      colorScheme="red"
                      variant="outline"
                      leftIcon={<RotateCcw size={15} />}
                      onClick={handleRestartDriver}
                      isLoading={restarting}
                      loadingText={t("gpuDriverRestart.waiting")}
                      w="full"
                    >
                      {t("gpuDriverRestart.restartBtn")}
                    </Button>
                  </Box>
                </VStack>
              </>
            )}
          </VStack>
        </LiquidGlassCard>
      </VStack>
    </Box>
  );
}
