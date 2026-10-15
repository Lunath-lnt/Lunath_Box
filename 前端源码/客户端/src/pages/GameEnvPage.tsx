import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Badge,
  Box,
  Button,
  Divider,
  HStack,
  Heading,
  SimpleGrid,
  Spinner,
  Switch,
  Text,
  VStack,
  useColorModeValue,
} from "@chakra-ui/react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { RotateCcw, Sparkles, RefreshCw, TriangleAlert, ArrowLeft } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";

interface GameEnvTweak {
  id: string;
  title: string;
  desc: string;
  category: string;
  needsRelogin: boolean;
  applied: boolean;
  revertible: boolean;
}

const CATEGORY_ORDER = ["视觉响应", "后台干扰", "隐私与开销"];

export default function GameEnvPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { getActiveColor } = useThemeColor();
  const toast = useDynamicIsland("sparkles");
  const adaptiveTitle = useAdaptiveTextColor();
  const titleColor = useColorModeValue("gray.800", "#ffffff");
  const bodyColor = useColorModeValue("gray.600", "#cccccc");
  const faintColor = useColorModeValue("gray.500", "#999999");
  const dividerColor = useColorModeValue("gray.200", "#333333");

  const [tweaks, setTweaks] = useState<GameEnvTweak[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const list = (await invoke<GameEnvTweak[] | null>("get_game_env_tweaks")) ?? [];
      setTweaks(list);
    } catch (e) {
      toast({ title: t("gameEnv.loadFailed"), description: String(e), status: "error", duration: 3000 });
    } finally {
      setLoading(false);
    }
  }, [t, toast]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const grouped = useMemo(() => {
    const map = new Map<string, GameEnvTweak[]>();
    for (const item of tweaks) {
      const bucket = map.get(item.category) ?? [];
      bucket.push(item);
      map.set(item.category, bucket);
    }
    return CATEGORY_ORDER.filter((c) => map.has(c)).map((c) => ({
      category: c,
      items: map.get(c) ?? [],
    }));
  }, [tweaks]);

  const appliedCount = tweaks.filter((x) => x.applied).length;
  const pending = tweaks.filter((x) => !x.applied).map((x) => x.id);
  const revertible = tweaks.filter((x) => x.revertible).map((x) => x.id);

  const run = async (command: "apply" | "revert", ids: string[], label: string) => {
    if (!ids.length) return;
    try {
      await invoke(`${command}_game_env_tweaks`, { ids });
      await refresh();
      toast({ title: label, status: "success", duration: 2000 });
    } catch (e) {
      toast({ title: t("gameEnv.failed"), description: String(e), status: "error", duration: 3500 });
    }
  };

  const toggleOne = async (item: GameEnvTweak, next: boolean) => {
    setBusyId(item.id);
    await run(next ? "apply" : "revert", [item.id], next ? item.title : `${item.title} · ${t("gameEnv.reverted")}`);
    setBusyId(null);
  };

  return (
    <Box pb={10}>
      <HStack justify="space-between" align="center" mb={2} flexWrap="wrap" gap={3}>
        <Button
          size="sm"
          variant="ghost"
          leftIcon={<ArrowLeft size={16} />}
          onClick={() => navigate("/optimize")}
          color={adaptiveTitle.text}
          textShadow={adaptiveTitle.shadow}
        >
          {t("builtinTools.back")}
        </Button>
        <HStack spacing={2}>
          <Badge colorScheme="blue" fontSize="xs" px={2} py={1} borderRadius="full">
            {t("gameEnv.appliedCount", { done: appliedCount, total: tweaks.length })}
          </Badge>
          <Button size="sm" variant="ghost" leftIcon={<RefreshCw size={14} />} onClick={refresh} color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
            {t("gameEnv.refresh")}
          </Button>
        </HStack>
      </HStack>
      <Box mb={5}>
        <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow} fontWeight="700">
          {t("gameEnv.pageTitle")}
        </Heading>
        <Text fontSize="sm" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow} opacity={0.85} mt={1.5} maxW="78ch">
          {t("gameEnv.pageDesc")}
        </Text>
      </Box>

      <LiquidGlassCard px={4} py={3} boxShadow="sm" mb={6}>
        <HStack spacing={3} flexWrap="wrap" gap={3}>
          <Button
            size="sm"
            leftIcon={bulkBusy ? <Spinner size="14px" /> : <Sparkles size={14} />}
            isDisabled={!pending.length || bulkBusy}
            bg={getActiveColor()}
            color="white"
            _hover={{ bg: getActiveColor(), filter: "brightness(0.94)" }}
            onClick={async () => {
              setBulkBusy(true);
              await run("apply", pending, t("gameEnv.appliedAll"));
              setBulkBusy(false);
            }}
          >
            {t("gameEnv.applyAll")}
            {pending.length ? ` (${pending.length})` : ""}
          </Button>
          <Button
            size="sm"
            variant="outline"
            borderColor={dividerColor}
            color={bodyColor}
            leftIcon={<RotateCcw size={14} />}
            isDisabled={!revertible.length || bulkBusy}
            onClick={async () => {
              setBulkBusy(true);
              await run("revert", revertible, t("gameEnv.revertedAll"));
              setBulkBusy(false);
            }}
          >
            {t("gameEnv.revertAll")}
          </Button>
          <HStack spacing={1.5} color={faintColor}>
            <TriangleAlert size={13} />
            <Text fontSize="xs">{t("gameEnv.safetyNote")}</Text>
          </HStack>
        </HStack>
      </LiquidGlassCard>

      {loading ? (
        <HStack spacing={3} color={bodyColor} py={10} justify="center">
          <Spinner size="sm" color={getActiveColor()} />
          <Text fontSize="sm">{t("gameEnv.loading")}</Text>
        </HStack>
      ) : (
        <VStack spacing={6} align="stretch">
          {grouped.map((group) => (
            <Box key={group.category}>
              <HStack spacing={3} mb={3}>
                <Text
                  fontSize="xs"
                  fontWeight="semibold"
                  color={faintColor}
                  textTransform="uppercase"
                  letterSpacing="0.05em"
                >
                  {group.category}
                </Text>
                <Box flex={1}>
                  <Divider borderColor={dividerColor} />
                </Box>
              </HStack>
              <SimpleGrid columns={{ base: 1, lg: 2 }} spacing={3}>
                {group.items.map((item) => (
                  <LiquidGlassCard key={item.id} px={4} py={3} boxShadow="sm">
                    <HStack spacing={3} align="flex-start">
                      <Box flex={1} minW={0}>
                        <HStack spacing={2} mb={1}>
                          <Text fontSize="sm" fontWeight="medium" color={titleColor}>
                            {item.title}
                          </Text>
                          {item.applied ? (
                            <Badge colorScheme="green" fontSize="10" px={1.5}>
                              {t("gameEnv.statusApplied")}
                            </Badge>
                          ) : (
                            <Badge colorScheme="gray" fontSize="10" px={1.5}>
                              {t("gameEnv.statusIdle")}
                            </Badge>
                          )}
                          {item.needsRelogin && (
                            <Badge colorScheme="yellow" fontSize="10" px={1.5}>
                              {t("gameEnv.needsRelogin")}
                            </Badge>
                          )}
                        </HStack>
                        <Text fontSize="xs" color={bodyColor} lineHeight="1.6">
                          {item.desc}
                        </Text>
                      </Box>
                      <Switch
                        isChecked={item.applied}
                        isDisabled={busyId === item.id}
                        onChange={(e) => toggleOne(item, e.target.checked)}
                        sx={{
                          "& .chakra-switch__track[data-checked]": { bg: getActiveColor() },
                          "& .chakra-switch__thumb[data-checked]": { bg: "white" },
                        }}
                      />
                    </HStack>
                  </LiquidGlassCard>
                ))}
              </SimpleGrid>
            </Box>
          ))}
        </VStack>
      )}
    </Box>
  );
}
