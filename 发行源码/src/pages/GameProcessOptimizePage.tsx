import {
  Box,
  Text,
  Heading,
  VStack,
  HStack,
  Button,
  SimpleGrid,
  useColorModeValue,
  Badge,
  IconButton,
  Switch,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalCloseButton,
  ModalBody,
  ModalFooter,
  Checkbox,
  useDisclosure,
  Tooltip,
  Input,
  InputGroup,
  InputLeftElement,
} from "@chakra-ui/react";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import { useProcessIcons } from "@/hooks/use-process-icons";
import { useState, useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  Gamepad2,
  FileSearch,
  FolderOpen,
  ListFilter,
  MonitorCog,
  Trash2,
  Cpu,
  Zap,
  Settings2,
  ShieldAlert,
  Search,
  Play,
  RotateCcw,
  Rocket,
  HardDrive,
  Monitor,
  MemoryStick,
  Leaf,
  Eye,
} from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useBackground } from "@/contexts/background-context";
import { useNavigate } from "react-router-dom";
import { useThemeColor } from "@/contexts/theme-color-context";

// ─── 类型（合并 game + startup 两套后端配置） ───

type PriorityLevel = "realtime" | "high" | "abovenormal" | "normal" | "belownormal" | "idle";

interface GameOptimizeConfig {
  id: string;
  name: string;
  process_names: string[];
  priority: PriorityLevel;
  affinity_mask: number | null;
  auto_optimize_priority: boolean;
  auto_optimize_affinity: boolean;
  auto_optimize_ifeo: boolean;
}

interface StartupEntry {
  id: string;
  name: string;
  exe_path: string;
  process_name: string;
  enabled: boolean;
  permanent: boolean;
  priority: PriorityLevel;
  affinity_mask: number | null;
  boost_io: boolean;
  boost_gpu: boolean;
  boost_memory: boolean;
  disable_eco: boolean;
  /** 在 Windows 图形设置里把该 exe 登记为「高性能」 */
  gpu_pref: boolean;
}

interface UnifiedEntry extends GameOptimizeConfig {
  startup_id: string | null;
  exe_path: string;
  monitor_enabled: boolean;
  permanent: boolean;
  boost_io: boolean;
  boost_gpu: boolean;
  boost_memory: boolean;
  disable_eco: boolean;
  gpu_pref: boolean;
}

interface ClearPermanentResult {
  startup_entries: number;
  game_entries: number;
  failed: string[];
  message: string;
}

interface GameAutoStatus {
  game_id: string;
  running: boolean;
  optimized: boolean;
  priority_applied: boolean;
  affinity_applied: boolean;
  ifeo_applied: boolean;
  last_apply: string | null;
}

interface StartupStatus {
  id: string;
  running: boolean;
  applied: boolean;
  pids: number[];
  last_apply: string | null;
}

interface RunningProcessInfo {
  name: string;
  pid: number;
  memory_mb: number;
  exe_path: string;
}

interface GameExecutableInfo {
  path: string;
  process_name: string;
  game_name: string;
}

interface FilterGameEntry {
  id: string;
  name: string;
  process_names: string[];
  is_builtin: boolean;
}

interface FilterStatus {
  enabled: boolean;
  games: FilterGameEntry[];
}

const PRIORITY_OPTIONS: { value: PriorityLevel; label: string }[] = [
  { value: "realtime", label: "gameProcessOptimize.priority.realtime" },
  { value: "high", label: "bsodLog.severity.high" },
  { value: "abovenormal", label: "gameProcessOptimize.priority.aboveNormal" },
  { value: "normal", label: "timeSync.normal" },
  { value: "belownormal", label: "gameProcessOptimize.priority.belowNormal" },
  { value: "idle", label: "bsodLog.severity.low" },
];

let idSeq = 0;
function makeStartupId(processName: string): string {
  idSeq += 1;
  return `su-${processName.toLowerCase()}-${Date.now()}-${idSeq}`;
}

function emptyGame(id: string, name: string, processNames: string[]): GameOptimizeConfig {
  return {
    id,
    name,
    process_names: processNames,
    priority: "high",
    affinity_mask: null,
    auto_optimize_priority: false,
    auto_optimize_affinity: false,
    auto_optimize_ifeo: false,
  };
}

// ─── 核心选择弹窗 ───
function CoreSelectionModal({
  isOpen,
  onClose,
  coreCount,
  currentSavedMask,
  onSave,
}: {
  isOpen: boolean;
  onClose: () => void;
  coreCount: number;
  currentSavedMask: number;
  onSave: (mask: number) => void;
}) {
  const { t } = useTranslation();
  const { getActiveColor } = useThemeColor();
  const modalBg = useColorModeValue("white", "#1a1a1a");
  const borderColor = useColorModeValue("gray.200", "#333333");
  const headingColor = useColorModeValue("gray.900", "#ffffff");

  const [selectedCores, setSelectedCores] = useState<number[]>([]);

  useEffect(() => {
    const cores: number[] = [];
    for (let i = 0; i < coreCount; i++) {
      if (((currentSavedMask / Math.pow(2, i)) % 2) >= 1) {
        cores.push(i);
      }
    }
    setSelectedCores(cores);
  }, [currentSavedMask, coreCount, isOpen]);

  const handleToggle = (coreIndex: number) => {
    setSelectedCores((prev) =>
      prev.includes(coreIndex) ? prev.filter((c) => c !== coreIndex) : [...prev, coreIndex]
    );
  };

  const handleSave = () => {
    const mask = selectedCores.reduce((acc, core) => acc + Math.pow(2, core), 0);
    onSave(mask);
    onClose();
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} isCentered size="md">
      <ModalOverlay backdropFilter="blur(4px)" />
      <ModalContent bg={modalBg} borderColor={borderColor} borderRadius="xl">
        <ModalHeader color={headingColor}>
          {t("gameProcessOptimize.affinitySettings.title")}
          <Text fontSize="xs" color="gray.500" fontWeight="normal" mt={1}>
            {t("gameProcessOptimize.affinitySettings.description", { count: coreCount })}
          </Text>
        </ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <VStack align="stretch" spacing={1}>
            <HStack justify="space-between" mb={2} flexWrap="wrap" gap={2}>
              <Text fontSize="xs" color="gray.500">
                CPU0 - CPU{coreCount - 1}
              </Text>
              <HStack spacing={2}>
                <Button size="xs" variant="ghost" onClick={() => setSelectedCores(Array.from({ length: coreCount }, (_, i) => i))}>
                  {t("gameProcessOptimize.affinitySettings.selectAll")}
                </Button>
                <Button size="xs" variant="ghost" onClick={() => setSelectedCores([])}>
                  {t("gameProcessOptimize.affinitySettings.clearAll")}
                </Button>
              </HStack>
            </HStack>
            <Box
              maxH="300px"
              overflowY="auto"
              sx={{
                "&::-webkit-scrollbar": { width: "4px" },
                "&::-webkit-scrollbar-thumb": { bg: "gray.600", borderRadius: "full" },
              }}
            >
              <SimpleGrid columns={{ base: 3, sm: 4, md: 6 }} spacing={2}>
                {Array.from({ length: coreCount }, (_, i) => (
                  <Checkbox
                    key={i}
                    isChecked={selectedCores.includes(i)}
                    onChange={() => handleToggle(i)}
                    size="sm"
                    sx={{
                      "& .chakra-checkbox__control": { borderColor: getActiveColor() },
                      "& .chakra-checkbox__control[data-checked]": {
                        bg: getActiveColor(),
                        borderColor: getActiveColor(),
                        color: "white",
                      },
                    }}
                  >
                    <Text fontSize="xs" color={headingColor}>
                      CPU{i}
                    </Text>
                  </Checkbox>
                ))}
              </SimpleGrid>
            </Box>
          </VStack>
        </ModalBody>
        <ModalFooter gap={3}>
          <Button variant="ghost" onClick={onClose}>
            {t("gameProcessOptimize.affinitySettings.cancel")}
          </Button>
          <Button bg={getActiveColor()} color="white" _hover={{ bg: getActiveColor(), opacity: 0.9 }} onClick={handleSave}>
            {t("gameProcessOptimize.affinitySettings.save")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

// ─── 进程选择弹窗 ───
function ProcessPickerModal({
  isOpen,
  onClose,
  processes,
  onPick,
  icons,
}: {
  isOpen: boolean;
  onClose: () => void;
  processes: RunningProcessInfo[];
  onPick: (p: RunningProcessInfo) => void;
  icons: Record<string, string>;
}) {
  const { t } = useTranslation();
  const { getActiveColor } = useThemeColor();
  const modalBg = useColorModeValue("white", "#1a1a1a");
  const borderColor = useColorModeValue("gray.200", "#333333");
  const headingColor = useColorModeValue("gray.900", "#ffffff");

  const [query, setQuery] = useState("");
  useEffect(() => {
    if (!isOpen) setQuery("");
  }, [isOpen]);

  const filtered = query ? processes.filter((p) => p.name.toLowerCase().includes(query.toLowerCase())) : processes;

  return (
    <Modal isOpen={isOpen} onClose={onClose} isCentered size="lg">
      <ModalOverlay backdropFilter="blur(4px)" />
      <ModalContent bg={modalBg} borderColor={borderColor} borderRadius="xl" maxH="70vh">
        <ModalHeader color={headingColor}>
          {t("gameProcessOptimize.fromProcess")}
          <Text fontSize="xs" color="gray.500" fontWeight="normal" mt={1}>
            {t("gameProcessOptimize.fromProcessDesc")}
          </Text>
        </ModalHeader>
        <ModalCloseButton />
        <ModalBody pb={4}>
          <InputGroup mb={3} size="sm">
            <InputLeftElement pointerEvents="none">
              <Search size={14} color="gray.500" />
            </InputLeftElement>
            <Input placeholder={t("gameProcessOptimize.searchProcess")} value={query} onChange={(e) => setQuery(e.target.value)} />
          </InputGroup>
          <Box
            maxH="45vh"
            overflowY="auto"
            sx={{
              "&::-webkit-scrollbar": { width: "4px" },
              "&::-webkit-scrollbar-thumb": { bg: "gray.600", borderRadius: "full" },
            }}
          >
            {filtered.length === 0 ? (
              <Text fontSize="sm" color="gray.500" textAlign="center" py={8}>
                {t("gameProcessOptimize.noResults")}
              </Text>
            ) : (
              <VStack align="stretch" spacing={1}>
                {filtered.map((p) => (
                  <Box
                    key={`${p.pid}-${p.name}`}
                    px={3}
                    py={2}
                    borderRadius="lg"
                    cursor="pointer"
                    _hover={{ bg: getActiveColor(), opacity: 0.15 }}
                    onClick={() => {
                      onPick(p);
                      onClose();
                    }}
                  >
                    <HStack justify="space-between">
                      <HStack spacing={2.5} minW="0">
                        <Box
                          w={7}
                          h={7}
                          borderRadius="md"
                          bg={icons[p.exe_path] ? "transparent" : `${getActiveColor()}15`}
                          display="flex"
                          alignItems="center"
                          justifyContent="center"
                          flexShrink={0}
                          overflow="hidden"
                        >
                          {icons[p.exe_path] ? (
                            <img src={icons[p.exe_path]} alt="" style={{ width: "100%", height: "100%", objectFit: "contain" }} loading="lazy" />
                          ) : (
                            <MonitorCog size={14} color={getActiveColor()} />
                          )}
                        </Box>
                        <Text fontSize="sm" color={headingColor} fontWeight="medium" isTruncated>
                          {p.name}
                        </Text>
                      </HStack>
                      <Text fontSize="2xs" color="gray.500">
                        {p.memory_mb.toFixed(0)} MB
                      </Text>
                    </HStack>
                  </Box>
                ))}
              </VStack>
            )}
          </Box>
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}

// ─── 滤镜名单选择弹窗 ───
function FilterPickerModal({
  isOpen,
  onClose,
  games,
  onPick,
}: {
  isOpen: boolean;
  onClose: () => void;
  games: FilterGameEntry[];
  onPick: (g: FilterGameEntry) => void;
}) {
  const { t } = useTranslation();
  const { getActiveColor } = useThemeColor();
  const modalBg = useColorModeValue("white", "#1a1a1a");
  const borderColor = useColorModeValue("gray.200", "#333333");
  const headingColor = useColorModeValue("gray.900", "#ffffff");

  const [query, setQuery] = useState("");
  useEffect(() => {
    if (!isOpen) setQuery("");
  }, [isOpen]);

  const filtered = query
    ? games.filter((g) => g.name.toLowerCase().includes(query.toLowerCase()) || g.process_names.some((n) => n.toLowerCase().includes(query.toLowerCase())))
    : games;

  return (
    <Modal isOpen={isOpen} onClose={onClose} isCentered size="lg">
      <ModalOverlay backdropFilter="blur(4px)" />
      <ModalContent bg={modalBg} borderColor={borderColor} borderRadius="xl" maxH="70vh">
        <ModalHeader color={headingColor}>
          {t("gameProcessOptimize.fromFilterList")}
          <Text fontSize="xs" color="gray.500" fontWeight="normal" mt={1}>
            {t("gameProcessOptimize.fromFilterListDesc")}
          </Text>
        </ModalHeader>
        <ModalCloseButton />
        <ModalBody pb={4}>
          <InputGroup mb={3} size="sm">
            <InputLeftElement pointerEvents="none">
              <Search size={14} color="gray.500" />
            </InputLeftElement>
            <Input placeholder={t("gameProcessOptimize.searchGame")} value={query} onChange={(e) => setQuery(e.target.value)} />
          </InputGroup>
          <Box
            maxH="45vh"
            overflowY="auto"
            sx={{
              "&::-webkit-scrollbar": { width: "4px" },
              "&::-webkit-scrollbar-thumb": { bg: "gray.600", borderRadius: "full" },
            }}
          >
            {filtered.length === 0 ? (
              <Text fontSize="sm" color="gray.500" textAlign="center" py={8}>
                {t("gameProcessOptimize.noResults")}
              </Text>
            ) : (
              <VStack align="stretch" spacing={1}>
                {filtered.map((g) => (
                  <Box
                    key={g.id}
                    px={3}
                    py={2}
                    borderRadius="lg"
                    cursor="pointer"
                    _hover={{ bg: getActiveColor(), opacity: 0.15 }}
                    onClick={() => {
                      onPick(g);
                      onClose();
                    }}
                  >
                    <HStack justify="space-between">
                      <Text fontSize="sm" color={headingColor} fontWeight="medium">
                        {g.name}
                      </Text>
                      <Badge colorScheme={g.is_builtin ? "gray" : "purple"} variant="subtle" fontSize="2xs">
                        {g.process_names.length} proc
                      </Badge>
                    </HStack>
                  </Box>
                ))}
              </VStack>
            )}
          </Box>
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}

// ─── 单个条目卡片 ───
function EntryCard({
  entry,
  gameStatus,
  startupStatus,
  isAdmin,
  busy,
  onToggleField,
  onApplyPriority,
  onApplyAffinity,
  onApplyIfeo,
  onRestoreIfeo,
  onOpenCoreSettings,
  onApplyNow,
  onRestoreNow,
  onLaunchAndOptimize,
  onDelete,
}: {
  entry: UnifiedEntry;
  gameStatus: GameAutoStatus | undefined;
  startupStatus: StartupStatus | undefined;
  isAdmin: boolean;
  busy: { priority: boolean; affinity: boolean; ifeo: boolean; ifeoRestore: boolean; launch: boolean };
  onToggleField: (id: string, patch: Partial<UnifiedEntry>) => void;
  onApplyPriority: (id: string) => void;
  onApplyAffinity: (id: string) => void;
  onApplyIfeo: (id: string) => void;
  onRestoreIfeo: (id: string) => void;
  onOpenCoreSettings: (id: string) => void;
  onApplyNow: (id: string) => void;
  onRestoreNow: (id: string) => void;
  onLaunchAndOptimize: (entry: UnifiedEntry) => void;
  onDelete: (id: string) => void;
}) {
  const { t } = useTranslation();
  const { liquidGlassEnabled } = useBackground();
  const textColor = useColorModeValue("gray.800", "#ffffff");
  const subTextColor = useColorModeValue("gray.500", "#a1a1aa");
  const borderColor = useColorModeValue("gray.200", "#333333");
  const rowBg = useColorModeValue("gray.50", "#1a1a1a");
  const { getActiveColor } = useThemeColor();

  const running = gameStatus?.running ?? startupStatus?.running ?? false;
  const optimized = gameStatus?.optimized ?? startupStatus?.applied ?? false;
  const ifeoApplied = gameStatus?.ifeo_applied ?? false;

  const chipSwitch = (
    icon: React.ReactNode,
    label: string,
    checked: boolean,
    onChange: (v: boolean) => void,
    disabled = false,
    hint?: string,
  ) => (
    <HStack spacing={1.5} px={2.5} py={1.5} borderRadius="lg" bg={rowBg} border="1px solid" borderColor={borderColor} title={hint}>
      <Box color={getActiveColor()} display="flex" alignItems="center">
        {icon}
      </Box>
      <Text fontSize="xs" color={textColor} whiteSpace="nowrap">
        {label}
      </Text>
      <Switch size="sm" isChecked={checked} onChange={(e) => onChange(e.target.checked)} isDisabled={disabled} />
    </HStack>
  );

  const content = (
    <VStack align="stretch" spacing={3}>
      <HStack justify="space-between" align="flex-start">
        <HStack spacing={3} align="center" minW="0">
          <Box w={10} h={10} borderRadius="lg" bg={`${getActiveColor()}18`} display="flex" alignItems="center" justifyContent="center" color={getActiveColor()} flexShrink={0}>
            <Gamepad2 size={20} />
          </Box>
          <VStack align="flex-start" spacing={1} minW="0">
            <HStack spacing={2} flexWrap="wrap">
              <Text fontWeight="bold" fontSize="md" color={textColor}>
                {entry.name}
              </Text>
              {running && (
                <Badge colorScheme="green" variant="subtle" fontSize="2xs" px={2} py={0.5} borderRadius="full">
                  {t("gameProcessOptimize.status.running")}
                </Badge>
              )}
              {optimized && (
                <Badge colorScheme="blue" variant="subtle" fontSize="2xs" px={2} py={0.5} borderRadius="full">
                  {t("gameProcessOptimize.status.optimized")}
                </Badge>
              )}
              {entry.permanent && (
                <Badge colorScheme="purple" variant="subtle" fontSize="2xs" px={2} py={0.5} borderRadius="full">
                  {t("startupOptimize.permanentBadge")}
                </Badge>
              )}
            </HStack>
            <HStack spacing={1} wrap="wrap">
              {entry.process_names.map((p) => (
                <Badge key={p} variant="outline" fontSize="2xs" px={2} py={0.5} borderRadius="full" color={getActiveColor()}>
                  {p}
                </Badge>
              ))}
            </HStack>
          </VStack>
        </HStack>
        <IconButton
          aria-label={t("gameProcessOptimize.delete")}
          icon={<Trash2 size={16} />}
          size="sm"
          variant="ghost"
          colorScheme="red"
          onClick={() => onDelete(entry.id)}
        />
      </HStack>

      <HStack spacing={2} flexWrap="wrap">
        <Button
          size="sm"
          bg="#10b981"
          color="white"
          _hover={{ bg: "#10b981", opacity: 0.9 }}
          leftIcon={<Rocket size={14} />}
          onClick={() => onLaunchAndOptimize(entry)}
          isLoading={busy.launch}
          loadingText=""
          isDisabled={!entry.exe_path || !entry.startup_id}
          title={!entry.exe_path ? t("gameProcessOptimize.noExePath") : undefined}
        >
          {t("gameProcessOptimize.launchAndOptimize")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          color={getActiveColor()}
          borderColor={getActiveColor()}
          _hover={{ bg: getActiveColor(), color: "white", opacity: 0.9 }}
          leftIcon={<Zap size={14} />}
          onClick={() => onApplyNow(entry.id)}
          isLoading={busy.priority}
          loadingText=""
        >
          {t("startupOptimize.applyNow")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          colorScheme="red"
          leftIcon={<RotateCcw size={14} />}
          onClick={() => onRestoreNow(entry.id)}
        >
          {t("startupOptimize.restoreNow")}
        </Button>
      </HStack>

      <HStack spacing={2} flexWrap="wrap">
        {chipSwitch(<Eye size={13} />, t("startupOptimize.enable"), entry.monitor_enabled, (v) => onToggleField(entry.id, { monitor_enabled: v }))}
        {chipSwitch(<ShieldAlert size={13} />, t("startupOptimize.permanent"), entry.permanent, (v) => onToggleField(entry.id, { permanent: v }), !isAdmin)}
        {chipSwitch(
          <Zap size={13} />,
          t("startupOptimize.gpuPref"),
          entry.gpu_pref,
          (v) => onToggleField(entry.id, { gpu_pref: v }),
          !entry.exe_path,
          entry.exe_path ? t("startupOptimize.gpuPrefHint") : t("startupOptimize.gpuPrefNoPath")
        )}
        <HStack spacing={1.5} px={2.5} py={1.5} borderRadius="lg" bg={rowBg} border="1px solid" borderColor={borderColor} wrap="wrap">
          <Box color={getActiveColor()} display="flex" alignItems="center">
            <Cpu size={13} />
          </Box>
          <Text fontSize="xs" color={textColor} whiteSpace="nowrap">
            {t("startupOptimize.priority")}
          </Text>
          <HStack spacing={1}>
            {PRIORITY_OPTIONS.map((o) => (
              <Box
                key={o.value}
                as="button"
                onClick={() => onToggleField(entry.id, { priority: o.value })}
                px={2}
                py={0.5}
                borderRadius="md"
                fontSize="2xs"
                fontWeight={entry.priority === o.value ? "700" : "400"}
                bg={entry.priority === o.value ? getActiveColor() : "transparent"}
                color={entry.priority === o.value ? "white" : subTextColor}
                border="1px solid"
                borderColor={entry.priority === o.value ? getActiveColor() : borderColor}
                _hover={{ opacity: 0.85 }}
                transition="all 0.15s"
                whiteSpace="nowrap"
              >
                {t(o.label, o.label)}
              </Box>
            ))}
          </HStack>
        </HStack>
        {chipSwitch(<HardDrive size={13} />, t("startupOptimize.boostIo"), entry.boost_io, (v) => onToggleField(entry.id, { boost_io: v }))}
        {chipSwitch(<Monitor size={13} />, t("startupOptimize.boostGpu"), entry.boost_gpu, (v) => onToggleField(entry.id, { boost_gpu: v }))}
        {chipSwitch(<MemoryStick size={13} />, t("startupOptimize.boostMemory"), entry.boost_memory, (v) => onToggleField(entry.id, { boost_memory: v }))}
        {chipSwitch(<Leaf size={13} />, t("startupOptimize.disableEco"), entry.disable_eco, (v) => onToggleField(entry.id, { disable_eco: v }))}
      </HStack>

      <HStack spacing={2} flexWrap="wrap">
        <Button size="xs" variant="outline" leftIcon={<Settings2 size={12} />} onClick={() => onOpenCoreSettings(entry.id)}>
          {t("gameProcessOptimize.affinitySettings.title")}
        </Button>
        <Button
          size="xs"
          variant="outline"
          color={getActiveColor()}
          borderColor={getActiveColor()}
          _hover={{ bg: getActiveColor(), color: "white", opacity: 0.9 }}
          onClick={() => onApplyAffinity(entry.id)}
          isLoading={busy.affinity}
        >
          {t("gameProcessOptimize.apply")} {t("gameProcessOptimize.affinityOptimize.title")}
        </Button>
        <Button
          size="xs"
          variant="outline"
          color={getActiveColor()}
          borderColor={getActiveColor()}
          _hover={{ bg: getActiveColor(), color: "white", opacity: 0.9 }}
          onClick={() => onApplyIfeo(entry.id)}
          isLoading={busy.ifeo}
          isDisabled={!isAdmin}
        >
          {t("gameProcessOptimize.ifeoOptimize.title")}
        </Button>
        <Button size="xs" variant="ghost" colorScheme="red" onClick={() => onRestoreIfeo(entry.id)} isDisabled={!isAdmin || !ifeoApplied}>
          {t("gameProcessOptimize.restore")}
        </Button>
      </HStack>
    </VStack>
  );

  if (liquidGlassEnabled) {
    return <LiquidGlassCard p={4}>{content}</LiquidGlassCard>;
  }
  return (
    <Box p={4} borderRadius="xl" bg={rowBg} border="1px solid" borderColor={borderColor}>
      {content}
    </Box>
  );
}

// ─── 主页面 ───
export default function StartupProcessOptimizePage() {
  const { t } = useTranslation();
  const toast = useDynamicIsland("rocket");
  const navigate = useNavigate();
  const { icons, ensureIcons } = useProcessIcons();

  const { liquidGlassEnabled } = useBackground();
  const headingColor = useColorModeValue("gray.900", "#ffffff");
  const cardBg = useColorModeValue("white", "#111111");
  const borderColorVal = useColorModeValue("gray.200", "#333333");
  const { getActiveColor } = useThemeColor();
  const adaptiveTitle = useAdaptiveTextColor();

  const [entries, setEntries] = useState<UnifiedEntry[]>([]);
  const [gameStatuses, setGameStatuses] = useState<Record<string, GameAutoStatus>>({});
  const [startupStatuses, setStartupStatuses] = useState<Record<string, StartupStatus>>({});
  const [isAdmin, setIsAdmin] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [snapshotInfo, setSnapshotInfo] = useState<{ exists: boolean; count: number } | null>(null);
  const [restoringSnapshot, setRestoringSnapshot] = useState(false);
  const [coreCount, setCoreCount] = useState(4);
  const [busy, setBusy] = useState<Record<string, { priority: boolean; affinity: boolean; ifeo: boolean; ifeoRestore: boolean; launch: boolean }>>({});
  const [topology, setTopology] = useState<{ has_e_cores: boolean; default_mask: number }>({ has_e_cores: false, default_mask: 0 });

  const [coreTarget, setCoreTarget] = useState<string | null>(null);
  const { isOpen: isCoreOpen, onOpen: onCoreOpen, onClose: onCoreClose } = useDisclosure();

  const { isOpen: isProcOpen, onOpen: onProcOpen, onClose: onProcClose } = useDisclosure();
  const { isOpen: isFilterOpen, onOpen: onFilterOpen, onClose: onFilterClose } = useDisclosure();
  const [processes, setProcesses] = useState<RunningProcessInfo[]>([]);
  const [filterGames, setFilterGames] = useState<FilterGameEntry[]>([]);

  const isMountedRef = useRef(true);

  const getDefaultMask = useCallback((cores: number) => (cores > 0 ? Math.pow(2, cores) - 2 : 0), []);

  const loadAll = useCallback(async () => {
    try {
      const [gameCfgs, startupEntries] = await Promise.all([
        invoke<GameOptimizeConfig[] | null>("get_game_optimize_configs"),
        invoke<StartupEntry[] | null>("get_startup_optimize_configs"),
      ]);
      const safeGameCfgs = Array.isArray(gameCfgs) ? gameCfgs : [];
      const safeStartupEntries = Array.isArray(startupEntries) ? startupEntries : [];
      const startupByProc = new Map<string, StartupEntry>();
      for (const se of safeStartupEntries) {
        startupByProc.set(se.process_name.toLowerCase().replace(/\.exe$/i, ""), se);
      }
      const merged: UnifiedEntry[] = safeGameCfgs.map((gc) => {
        const firstProc = (gc.process_names[0] ?? "").toLowerCase().replace(/\.exe$/i, "");
        const se = startupByProc.get(firstProc);
        return {
          ...gc,
          startup_id: se?.id ?? null,
          exe_path: se?.exe_path ?? "",
          monitor_enabled: se?.enabled ?? true,
          permanent: se?.permanent ?? false,
          boost_io: se?.boost_io ?? true,
          boost_gpu: se?.boost_gpu ?? true,
          boost_memory: se?.boost_memory ?? true,
          disable_eco: se?.disable_eco ?? true,
          gpu_pref: se?.gpu_pref ?? false,
          priority: se?.priority ?? gc.priority,
        };
      });
      if (isMountedRef.current) setEntries(merged);
    } catch (e) {
      console.error("加载配置失败:", e);
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    setCoreCount(navigator.hardwareConcurrency || 4);
    invoke<boolean | null>("check_game_optimize_admin").then((v) => setIsAdmin(Boolean(v))).catch(() => setIsAdmin(true));
    invoke<{ has_e_cores: boolean; default_mask: number } | null>("get_affinity_topology")
      .then((tp) => {
        if (isMountedRef.current && tp && typeof tp.default_mask === "number") setTopology(tp);
      })
      .catch(() => {});
    invoke<{ exists: boolean; count: number }>("cmd_get_game_priority_snapshot_info")
      .then((info) => { if (isMountedRef.current) setSnapshotInfo(info); })
      .catch(() => {});
    void loadAll();
    return () => {
      isMountedRef.current = false;
    };
  }, [loadAll]);

  useEffect(() => {
    const poll = async () => {
      try {
        const [gs, ss] = await Promise.all([
          invoke<GameAutoStatus[] | null>("get_game_auto_optimize_status"),
          invoke<StartupStatus[] | null>("get_startup_optimize_status"),
        ]);
        if (!isMountedRef.current) return;
        const gm: Record<string, GameAutoStatus> = {};
        for (const s of (Array.isArray(gs) ? gs : [])) gm[s.game_id] = s;
        setGameStatuses(gm);
        const sm: Record<string, StartupStatus> = {};
        for (const s of (Array.isArray(ss) ? ss : [])) sm[s.id] = s;
        setStartupStatuses(sm);
      } catch {
        /* ignore */
      }
    };
    poll();
    const timer = window.setInterval(poll, 3000);
    return () => window.clearInterval(timer);
  }, []);

  const persist = useCallback(
    async (next: UnifiedEntry[]) => {
      setEntries(next);
      const gameCfgs: GameOptimizeConfig[] = next.map((u) => ({
        id: u.id,
        name: u.name,
        process_names: u.process_names,
        priority: u.priority,
        affinity_mask: u.affinity_mask,
        auto_optimize_priority: u.auto_optimize_priority,
        auto_optimize_affinity: u.auto_optimize_affinity,
        auto_optimize_ifeo: u.auto_optimize_ifeo,
      }));
      const startupEntries: StartupEntry[] = next
        .filter((u) => u.startup_id)
        .map((u) => ({
          id: u.startup_id!,
          name: u.name,
          exe_path: u.exe_path,
          process_name: u.process_names[0] ?? "",
          enabled: u.monitor_enabled,
          permanent: u.permanent,
          priority: u.priority,
          affinity_mask: u.affinity_mask,
          boost_io: u.boost_io,
          boost_gpu: u.boost_gpu,
          boost_memory: u.boost_memory,
          disable_eco: u.disable_eco,
          gpu_pref: u.gpu_pref,
        }));
      try {
        await invoke("save_game_optimize_configs", { configs: gameCfgs });
        await invoke("save_startup_optimize_configs", { configs: startupEntries });
        return true;
      } catch (e) {
        toast({ title: t("gameProcessOptimize.saveFailed", { e: String(e) }), status: "error", duration: 3200, isClosable: true });
        return false;
      }
    },
    [toast]
  );

  const runBusy = useCallback((id: string, key: "priority" | "affinity" | "ifeo" | "ifeoRestore" | "launch", val: boolean) => {
    setBusy((prev) => ({ ...prev, [id]: { ...prev[id], [key]: val } }));
  }, []);

  const handleToggleField = useCallback(
    (id: string, patch: Partial<UnifiedEntry>) => {
      void persist(entries.map((e) => (e.id === id ? { ...e, ...patch } : e)));
    },
    [entries, persist]
  );

  const handleApplyPriority = useCallback(
    async (id: string) => {
      runBusy(id, "priority", true);
      try {
        const r = await invoke<{ success: boolean; message: string }>("optimize_game_priority", { gameId: id });
        toast({ title: r.message, status: r.success ? "success" : "info", duration: 2000 });
      } catch (e) {
        toast({ title: String(e), status: "error", duration: 2000 });
      } finally {
        runBusy(id, "priority", false);
      }
    },
    [toast, runBusy]
  );

  const handleApplyAffinity = useCallback(
    async (id: string) => {
      runBusy(id, "affinity", true);
      try {
        const r = await invoke<{ success: boolean; message: string }>("optimize_game_affinity", { gameId: id, mask: null });
        toast({ title: r.message, status: r.success ? "success" : "info", duration: 2000 });
      } catch (e) {
        toast({ title: String(e), status: "error", duration: 2000 });
      } finally {
        runBusy(id, "affinity", false);
      }
    },
    [toast, runBusy]
  );

  const handleApplyIfeo = useCallback(
    async (id: string) => {
      runBusy(id, "ifeo", true);
      try {
        const r = await invoke<{ success: boolean; message: string }>("apply_game_ifeo", { gameId: id });
        toast({ title: r.message, status: r.success ? "success" : "info", duration: 2000 });
      } catch (e) {
        toast({ title: String(e), status: "error", duration: 2000 });
      } finally {
        runBusy(id, "ifeo", false);
      }
    },
    [toast, runBusy]
  );

  const handleRestoreIfeo = useCallback(
    async (id: string) => {
      runBusy(id, "ifeoRestore", true);
      try {
        const r = await invoke<{ success: boolean; message: string }>("restore_game_ifeo", { gameId: id });
        toast({ title: r.message, status: r.success ? "success" : "info", duration: 2000 });
      } catch (e) {
        toast({ title: String(e), status: "error", duration: 2000 });
      } finally {
        runBusy(id, "ifeoRestore", false);
      }
    },
    [toast, runBusy]
  );

  const handleRestoreSnapshot = useCallback(
    async () => {
      setRestoringSnapshot(true);
      try {
        const n = await invoke<number>("cmd_restore_game_priority_snapshot");
        toast({ title: `Restored ${n} original priority entries`, status: "success", duration: 2000 });
        const info = await invoke<{ exists: boolean; count: number }>("cmd_get_game_priority_snapshot_info");
        setSnapshotInfo(info);
      } catch (e) {
        toast({ title: String(e), status: "error", duration: 2000 });
      } finally {
        setRestoringSnapshot(false);
      }
    },
    [toast]
  );

  const handleApplyNow = useCallback(
    async (id: string) => {
      const entry = entries.find((e) => e.id === id);
      if (!entry?.startup_id) {
        toast({ title: t("gameProcessOptimize.noProgramPath"), status: "warning", duration: 2000 });
        return;
      }
      try {
        const ok = await invoke<boolean>("apply_startup_optimize_now", { id: entry.startup_id });
        toast({
          title: ok ? t("gameProcessOptimize.appliedOptim", { name: entry.name }) : t("gameProcessOptimize.notRunning", { name: entry.name }),
          status: ok ? "success" : "warning",
          duration: 2000,
        });
      } catch (e) {
        toast({ title: String(e), status: "error", duration: 2000 });
      }
    },
    [entries, toast]
  );

  const handleRestoreNow = useCallback(
    async (id: string) => {
      const entry = entries.find((e) => e.id === id);
      if (!entry?.startup_id) return;
      try {
        await invoke("restore_startup_optimize_now", { id: entry.startup_id });
        toast({ title: t("gameProcessOptimize.restored", { name: entry.name }), status: "success", duration: 2000 });
      } catch (e) {
        toast({ title: String(e), status: "error", duration: 2000 });
      }
    },
    [entries, toast]
  );

  const handleLaunchAndOptimize = useCallback(
    async (entry: UnifiedEntry) => {
      if (!entry.startup_id) {
        toast({ title: t("gameProcessOptimize.noPathReadd"), status: "warning", duration: 2500 });
        return;
      }
      runBusy(entry.id, "launch", true);
      try {
        await invoke("launch_startup_entry", { id: entry.startup_id });
        toast({ title: t("gameProcessOptimize.launched", { name: entry.name }), status: "success", duration: 2500 });
      } catch (e) {
        toast({ title: String(e), status: "error", duration: 3000 });
      } finally {
        runBusy(entry.id, "launch", false);
      }
    },
    [toast, runBusy]
  );

  const handleOpenCoreSettings = useCallback((id: string) => {
    setCoreTarget(id);
    onCoreOpen();
  }, [onCoreOpen]);

  const handleSaveCoreConfig = useCallback(
    async (mask: number) => {
      if (!coreTarget) return;
      const defaultMask = topology.default_mask || getDefaultMask(coreCount);
      const normalized: number | null = mask === defaultMask ? null : mask;
      const saved = await persist(entries.map((c) => (c.id === coreTarget ? { ...c, affinity_mask: normalized } : c)));
      if (!saved) return;
      toast({ title: t("gameProcessOptimize.affinitySettings.configSaved"), status: "success", duration: 1500 });
    },
    [coreTarget, entries, persist, getDefaultMask, coreCount, toast, t, topology]
  );

  const handleDelete = useCallback(
    async (id: string) => {
      const entry = entries.find((c) => c.id === id);
      if (!entry) return;
      if (!window.confirm(t("gameProcessOptimize.deleteConfirm", { name: entry.name }))) return;
      const saved = await persist(entries.filter((c) => c.id !== id));
      if (!saved) {
        await loadAll();
        return;
      }
      toast({ title: t("gameProcessOptimize.gameDeleted"), status: "success", duration: 1500 });
    },
    [entries, persist, toast, t, loadAll]
  );

  const isDuplicate = useCallback(
    (processNames: string[]) => {
      const norm = (s: string) => s.trim().replace(/\.exe$/i, "").toLowerCase();
      const existing = new Set(entries.flatMap((c) => c.process_names.map(norm)));
      return processNames.some((n) => existing.has(norm(n)));
    },
    [entries]
  );

  const handleAddFromExe = useCallback(async () => {
    try {
      const info = await invoke<GameExecutableInfo | null>("select_game_executable");
      if (!info) return;
      if (isDuplicate([info.process_name])) {
        toast({ title: t("gameProcessOptimize.gameExists"), status: "warning", duration: 2000 });
        return;
      }
      const gameId = `game_${Date.now()}`;
      const seId = makeStartupId(info.process_name);
      const displayName =
        (info.game_name || (info as unknown as { name?: string }).name || info.process_name).trim() ||
        info.process_name;
      const newEntry: UnifiedEntry = {
        ...emptyGame(gameId, displayName, [info.process_name]),
        startup_id: seId,
        exe_path: info.path,
        monitor_enabled: true,
        permanent: false,
        boost_io: true,
        boost_gpu: true,
        boost_memory: true,
        disable_eco: true,
        // 手动选 exe 的基本都是游戏，默认帮他在图形设置里选高性能；
        // 没勾永久增强，退出后会自动收回。
        gpu_pref: true,
        priority: "high",
      };
      const saved = await persist([...entries, newEntry]);
      if (!saved) {
        await loadAll();
        return;
      }
      toast({ title: t("gameProcessOptimize.gameAdded"), status: "success", duration: 1500 });
    } catch (e) {
      toast({ title: String(e), status: "error", duration: 2000 });
    }
  }, [entries, persist, toast, t, isDuplicate, loadAll]);

  const handleAddFromFolder = useCallback(async () => {
    try {
      const dir = await invoke<string | null>("select_startup_directory");
      if (!dir) return;
      const scanned = await invoke<GameExecutableInfo[] | null>("scan_startup_directory", { path: dir });
      const infos = Array.isArray(scanned) ? scanned : [];
      if (infos.length === 0) {
        toast({ title: t("gameProcessOptimize.noExeInFolder"), status: "info", duration: 2200 });
        return;
      }
      const existing = new Set(entries.flatMap((entry) => entry.process_names.map((name) => name.toLowerCase())));
      const added: UnifiedEntry[] = [];
      let skipped = 0;
      for (const info of infos) {
        const key = info.process_name.toLowerCase();
        if (existing.has(key)) {
          skipped += 1;
          continue;
        }
        existing.add(key);
        // 后端旧版本可能只回 name 字段，做一次兜底，避免名称为空导致保存被过滤。
        const displayName =
          (info.game_name || (info as unknown as { name?: string }).name || info.process_name).trim() ||
          info.process_name;
        added.push({
          ...emptyGame(`game_${Date.now()}_${added.length}`, displayName, [info.process_name]),
          startup_id: makeStartupId(info.process_name),
          exe_path: info.path,
          monitor_enabled: true,
          permanent: false,
          boost_io: true,
          boost_gpu: true,
          boost_memory: true,
          disable_eco: true,
          gpu_pref: true,
          priority: "high",
        });
      }
      const saved = added.length > 0 ? await persist([...entries, ...added]) : false;
      if (added.length > 0 && !saved) {
        await loadAll();
        return;
      }
      toast({
        title: added.length > 0 ? t("gameProcessOptimize.addedCount", { n: added.length }) : t("gameProcessOptimize.alreadyInList"),
        description: skipped > 0 ? t("gameProcessOptimize.skippedCount", { n: skipped }) : undefined,
        status: added.length > 0 ? "success" : "info",
        duration: 2600,
      });
    } catch (e) {
      toast({ title: t("gameProcessOptimize.folderScanFailed"), description: String(e), status: "error", duration: 4000 });
    }
  }, [entries, persist, toast, loadAll]);

  const clearPermanent = useCallback(async () => {
    if (!isAdmin) {
      toast({ title: t("optimization.memoryLimit.adminRequired"), description: t("gameProcessOptimize.runAsAdminClear"), status: "warning", duration: 3000 });
      return;
    }
    if (!window.confirm(t("gameProcessOptimize.clearConfirm"))) return;
    setClearing(true);
    try {
      const result = await invoke<ClearPermanentResult>("clear_startup_permanent_optimizations");
      await loadAll();
      toast({
        title: result.message,
        description: result.failed.length ? result.failed.join(t("common.semicolon")) : undefined,
        status: result.failed.length ? "warning" : "success",
        duration: 4500,
      });
    } catch (e) {
      toast({ title: t("gameProcessOptimize.clearFailed"), description: String(e), status: "error", duration: 5000 });
    } finally {
      setClearing(false);
    }
  }, [isAdmin, loadAll, toast]);

  const handleOpenProcessPicker = useCallback(async () => {
    try {
      const response = await invoke<RunningProcessInfo[] | null>("list_running_processes");
      const list = Array.isArray(response) ? response : [];
      setProcesses(list);
      ensureIcons(list.map((p) => p.exe_path));
      onProcOpen();
    } catch (e) {
      toast({ title: String(e), status: "error", duration: 2000 });
    }
  }, [onProcOpen, toast, ensureIcons]);

  const handlePickProcess = useCallback(
    async (p: RunningProcessInfo) => {
      if (isDuplicate([p.name])) {
        toast({ title: t("gameProcessOptimize.gameExists"), status: "warning", duration: 2000 });
        return;
      }
      const newEntry: UnifiedEntry = {
        ...emptyGame(`game_${Date.now()}`, p.name, [p.name]),
        startup_id: null,
        // 保留后端给出的 exe 路径：列表靠它取进程图标，图形设置登记也要用它，
        // 以前这里写死空串，导致从进程列表添加的游戏一律没有图标
        exe_path: p.exe_path ?? "",
        monitor_enabled: true,
        permanent: false,
        boost_io: true,
        boost_gpu: true,
        boost_memory: true,
        disable_eco: true,
        // 有 exe 路径才登记得了图形设置（后端按路径写注册表），拿不到路径就保持关闭
        gpu_pref: !!p.exe_path,
        priority: "high",
      };
      const saved = await persist([...entries, newEntry]);
      if (!saved) {
        await loadAll();
        return;
      }
      toast({ title: t("gameProcessOptimize.gameAdded"), status: "success", duration: 1500 });
    },
    [entries, persist, toast, t, isDuplicate, loadAll]
  );

  const handleOpenFilterPicker = useCallback(async () => {
    try {
      const status = await invoke<FilterStatus | null>("get_game_filter_status");
      setFilterGames(Array.isArray(status?.games) ? status.games : []);
      onFilterOpen();
    } catch (e) {
      toast({ title: String(e), status: "error", duration: 2000 });
    }
  }, [onFilterOpen, toast]);

  const handlePickFilterGame = useCallback(
    async (g: FilterGameEntry) => {
      const processNames = g.process_names.length > 0 ? g.process_names : [g.name];
      if (isDuplicate(processNames)) {
        toast({ title: t("gameProcessOptimize.gameExists"), status: "warning", duration: 2000 });
        return;
      }
      const newEntry: UnifiedEntry = {
        ...emptyGame(`game_${Date.now()}`, g.name, processNames),
        startup_id: null,
        exe_path: "",
        monitor_enabled: true,
        permanent: false,
        boost_io: true,
        boost_gpu: true,
        boost_memory: true,
        disable_eco: true,
        // 没有 exe 路径（从进程列表/过滤游戏添加）就登记不了图形设置，保持关闭
        gpu_pref: false,
        priority: "high",
      };
      const saved = await persist([...entries, newEntry]);
      if (!saved) {
        await loadAll();
        return;
      }
      toast({ title: t("gameProcessOptimize.gameAdded"), status: "success", duration: 1500 });
    },
    [entries, persist, toast, t, isDuplicate, loadAll]
  );

  const addEntryCard = (title: string, desc: string, icon: React.ReactNode, onClick: () => void) => {
    // 点击挂在整张卡片上。以前 onClick 只绑在内层 HStack，卡片那圈 16px 内边距点了没反应，
    // 而鼠标扫过去整张卡片又都显示成可点的样子——用户看到的就是"选择可执行文件点不动"。
    const cardProps = {
      p: 4,
      cursor: "pointer",
      onClick,
      role: "button",
      tabIndex: 0,
      className: "lunath-lift",
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      },
      _hover: { transform: "translateY(-2px)", borderColor: getActiveColor() },
      transition: "transform 0.2s ease-out, border-color 0.2s ease-out",
    };
    const content = (
      <HStack spacing={3} align="center">
        <Box w={10} h={10} borderRadius="lg" bg={`${getActiveColor()}15`} display="flex" alignItems="center" justifyContent="center" color={getActiveColor()} flexShrink={0}>
          {icon}
        </Box>
        <VStack align="flex-start" spacing={0}>
          <Text fontWeight="bold" fontSize="sm" color={headingColor}>
            {title}
          </Text>
          <Text fontSize="xs" color="gray.500" noOfLines={2}>
            {desc}
          </Text>
        </VStack>
      </HStack>
    );
    if (liquidGlassEnabled) {
      return (
        <LiquidGlassCard {...cardProps}>{content}</LiquidGlassCard>
      );
    }
    return (
      <Box borderRadius="xl" bg={cardBg} border="1px solid" borderColor={borderColorVal} {...cardProps}>
        {content}
      </Box>
    );
  };

  return (
    <Box pt={8} pb={8} px={6}>
      <HStack justify="space-between" mb={4} flexWrap="wrap" gap={3}>
        <HStack>
          <IconButton aria-label={t("builtinTools.back")} icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate("/optimize")} color={headingColor} />
          <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
            {t("optimization.startupProcessOptimize.title")}
          </Heading>
        </HStack>
        <HStack spacing={3} flexWrap="wrap">
          {!isAdmin && (
            <Badge colorScheme="orange" variant="subtle" px={3} py={1} borderRadius="full" fontSize="xs">
              <HStack spacing={1}>
                <ShieldAlert size={14} />
                <Text>{t("gameProcessOptimize.needsAdmin")}</Text>
              </HStack>
            </Badge>
          )}
          <Button size="sm" variant="outline" leftIcon={<RotateCcw size={14} />} isLoading={restoringSnapshot} onClick={handleRestoreSnapshot} isDisabled={!snapshotInfo?.exists}>
            {t("gameProcessOptimize.restoreSnapshot")}{snapshotInfo?.count ? ` (${snapshotInfo.count})` : ""}
          </Button>
          <Button size="sm" variant="outline" colorScheme="red" leftIcon={<Trash2 size={14} />} isLoading={clearing} onClick={clearPermanent}>
            {t("gameProcessOptimize.clearPermanent")}
          </Button>
        </HStack>
      </HStack>

      <Text fontSize="sm" color="gray.500" mb={6}>
        {t("gameProcessOptimize.startupDesc")}
      </Text>

      <SimpleGrid columns={{ base: 1, md: 2, xl: 4 }} spacing={4} mb={6}>
        {addEntryCard(
          t("gameProcessOptimize.fromExe"),
          t("gameProcessOptimize.fromExeCardDesc"),
          <FileSearch size={20} />,
          handleAddFromExe,
        )}
        {addEntryCard(
          t("gameProcessOptimize.fromFolder"),
          t("gameProcessOptimize.fromFolderDesc"),
          <FolderOpen size={20} />,
          handleAddFromFolder,
        )}
        {addEntryCard(
          t("gameProcessOptimize.fromProcess"),
          t("gameProcessOptimize.fromProcessDesc"),
          <MonitorCog size={20} />,
          handleOpenProcessPicker,
        )}
        {addEntryCard(
          t("gameProcessOptimize.fromFilterList"),
          t("gameProcessOptimize.fromFilterListDesc"),
          <ListFilter size={20} />,
          handleOpenFilterPicker,
        )}
      </SimpleGrid>

      {entries.length === 0 ? (
        <LiquidGlassCard p={10} isDashed>
          <VStack align="center" spacing={2}>
            <Gamepad2 size={32} color="gray.500" />
            <Text fontWeight="bold" color={headingColor}>
              {t("gameProcessOptimize.emptyTitle")}
            </Text>
            <Text fontSize="sm" color="gray.500">
              {t("gameProcessOptimize.emptyDesc")}
            </Text>
          </VStack>
        </LiquidGlassCard>
      ) : (
        <SimpleGrid columns={{ base: 1, lg: 2 }} spacing={5}>
          {entries.map((e) => (
            <EntryCard
              key={e.id}
              entry={e}
              gameStatus={gameStatuses[e.id]}
              startupStatus={e.startup_id ? startupStatuses[e.startup_id] : undefined}
              isAdmin={isAdmin}
              busy={busy[e.id] ?? { priority: false, affinity: false, ifeo: false, ifeoRestore: false, launch: false }}
              onToggleField={handleToggleField}
              onApplyPriority={handleApplyPriority}
              onApplyAffinity={handleApplyAffinity}
              onApplyIfeo={handleApplyIfeo}
              onRestoreIfeo={handleRestoreIfeo}
              onOpenCoreSettings={handleOpenCoreSettings}
              onApplyNow={handleApplyNow}
              onRestoreNow={handleRestoreNow}
              onLaunchAndOptimize={handleLaunchAndOptimize}
              onDelete={handleDelete}
            />
          ))}
        </SimpleGrid>
      )}

      <CoreSelectionModal
        isOpen={isCoreOpen}
        onClose={onCoreClose}
        coreCount={coreCount}
        currentSavedMask={
          coreTarget ? (entries.find((c) => c.id === coreTarget)?.affinity_mask ?? (topology.default_mask || getDefaultMask(coreCount))) : topology.default_mask || getDefaultMask(coreCount)
        }
        onSave={handleSaveCoreConfig}
      />
      <ProcessPickerModal isOpen={isProcOpen} onClose={onProcClose} processes={processes} onPick={handlePickProcess} icons={icons} />
      <FilterPickerModal isOpen={isFilterOpen} onClose={onFilterClose} games={filterGames} onPick={handlePickFilterGame} />
    </Box>
  );
}
