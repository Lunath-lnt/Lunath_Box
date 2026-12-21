// 自 SettingsPage.tsx 拆出：网络设置分组
import { Box, HStack, Text, VStack, useColorModeValue, IconButton, Input } from "@chakra-ui/react";
import { asset } from "@/lib/asset-path";
import { LuRefreshCw, LuGlobe, LuPlus, LuTrash2 } from "react-icons/lu";
import { useState, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { LiquidGlassButton } from "@/components/special/liquid-glass-button";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";

function NetworkSettings() {
  const bgValue = useColorModeValue("gray.50", "#1a1a1a");
  const { t } = useTranslation();
  const adaptiveTitle = useAdaptiveTextColor();
  const okFg = useColorModeValue("green.700", "green.300");
  const warnFg = useColorModeValue("yellow.700", "yellow.300");
  const errFg = useColorModeValue("red.700", "red.300");
  const labelColor = useColorModeValue("gray.800", "white");
  const subLabelColor = useColorModeValue("gray.600", "gray.300");
  const inputBg = useColorModeValue("white", "#1a1a1a");
  const inputBorder = useColorModeValue("gray.200", "#333333");

  const presetServers = [
    { id: "baidu", url: "https://www.baidu.com/img/flexible/logo/pc/result.png" },
    { id: "gitcode", url: asset("/logo/gitcode.ico") },
    { id: "github", url: "https://github.githubassets.com/favicons/favicon-dark.svg" },
    { id: "qq", url: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%2312B7F5'/%3E%3Ctext x='16' y='22' text-anchor='middle' fill='white' font-size='14' font-weight='bold' font-family='Arial,sans-serif'%3EQQ%3C/text%3E%3C/svg%3E" },
    { id: "aliyun", url: "https://img.alicdn.com/tfs/TB1_ZXuNcfpK1RjSZFOXXa6nFXa-32-32.ico" },
    { id: "wangyi", url: "https://www.163.com/favicon.ico" },
    { id: "bilibili", url: "https://www.bilibili.com/favicon.ico" },
    { id: "douyin", url: "https://www.douyin.com/favicon.ico" },
    { id: "jd", url: "https://www.jd.com/favicon.ico" },
    { id: "zhihu", url: "https://www.zhihu.com/favicon.ico" },
  ];

  const CUSTOM_SERVERS_KEY = "lunathbox_network_custom_servers";
  const [customServers, setCustomServers] = useState<{ id: string; hostname: string; url: string }[]>(() => {
    try {
      const saved = localStorage.getItem(CUSTOM_SERVERS_KEY);
      return saved ? JSON.parse(saved) : [];
    } catch { return []; }
  });
  const [newServerInput, setNewServerInput] = useState("");

  const allServers: { id: string; url: string; hostname?: string }[] = useMemo(
    () => [...presetServers, ...customServers],
    [customServers],
  );

  const [latencies, setLatencies] = useState<Record<string, number | null>>({});
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [testingAll, setTestingAll] = useState(false);
  const [imgErrors, setImgErrors] = useState<Record<string, boolean>>({});

  const testLatency = async (serverId: string, serverUrl: string) => {
    setTesting((prev) => ({ ...prev, [serverId]: true }));
    const startTime = performance.now();
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);

      await fetch(serverUrl, {
        mode: "no-cors",
        signal: controller.signal,
      });

      clearTimeout(timeoutId);
      const endTime = performance.now();
      const latency = Math.round(endTime - startTime);
      setLatencies((prev) => ({ ...prev, [serverId]: latency }));
    } catch {
      const endTime = performance.now();
      const elapsed = Math.round(endTime - startTime);
      if (elapsed >= 5000) {
        setLatencies((prev) => ({ ...prev, [serverId]: -1 }));
      } else {
        setLatencies((prev) => ({ ...prev, [serverId]: -2 }));
      }
    } finally {
      setTesting((prev) => ({ ...prev, [serverId]: false }));
    }
  };

  const testAll = async () => {
    setTestingAll(true);
    const promises = allServers.map((server) =>
      testLatency(server.id, server.url)
    );
    await Promise.all(promises);
    setTestingAll(false);
  };

  const getLatencyColor = (latency: number | null | undefined): string => {
    if (latency === undefined || latency === null) return subLabelColor;
    if (latency < 0) return errFg;
    if (latency < 100) return okFg;
    if (latency < 300) return warnFg;
    return errFg;
  };

  const getLatencyText = (latency: number | null | undefined): string => {
    if (latency === undefined || latency === null) return "--";
    if (latency === -1) return t("settings.networkSettings.timeout");
    if (latency === -2) return t("settings.networkSettings.unreachable");
    return `${latency} ms`;
  };

  const addCustomServer = () => {
    const hostname = newServerInput.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (!hostname) return;
    const newServer = {
      id: `custom-${Date.now()}`,
      hostname,
      url: `https://${hostname}/favicon.ico`,
    };
    const updated = [...customServers, newServer];
    setCustomServers(updated);
    localStorage.setItem(CUSTOM_SERVERS_KEY, JSON.stringify(updated));
    setNewServerInput("");
  };

  const removeCustomServer = (id: string) => {
    const updated = customServers.filter((s) => s.id !== id);
    setCustomServers(updated);
    localStorage.setItem(CUSTOM_SERVERS_KEY, JSON.stringify(updated));
    setLatencies((prev) => { const n = { ...prev }; delete n[id]; return n; });
  };

  const handleInputKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") addCustomServer();
  };

  return (
    <Box>
      <HStack mb={6} justify="space-between" align="center">
        <Box>
          <Text fontSize="lg" fontWeight="bold" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
            {t("settings.networkSettings.title")}
          </Text>
          <Text fontSize="sm" color={subLabelColor} mt={1}>
            {t("settings.networkSettings.description")}
          </Text>
        </Box>
        <LiquidGlassButton
          size="sm"
          variant="solid"
          borderRadius="lg"
          onClick={testAll}
          isDisabled={testingAll}
          leftIcon={testingAll ? <LuRefreshCw className="animate-spin" size={14} /> : <LuGlobe size={14} />}
        >
          {testingAll ? t("settings.networkSettings.testingAll") : t("settings.networkSettings.testAll")}
        </LiquidGlassButton>
      </HStack>

      {/* 自定义服务器添加 */}
      <Box mb={5}>
        <HStack spacing={2}>
          <Input
            value={newServerInput}
            onChange={(e) => setNewServerInput(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={t("settings.networkSettings.customServerPlaceholder")}
            size="sm"
            bg={inputBg}
            border="1px solid"
            borderColor={inputBorder}
            borderRadius="md"
            fontSize="sm"
            flex={1}
          />
          <LiquidGlassButton
            size="sm"
            variant="solid"
            borderRadius="md"
            onClick={addCustomServer}
            isDisabled={!newServerInput.trim()}
            leftIcon={<LuPlus size={14} />}
          >
            {t("settings.networkSettings.addServer")}
          </LiquidGlassButton>
        </HStack>
      </Box>

      <Box>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}
          mb={3}
          textTransform="uppercase"
          letterSpacing="0.05em"
        >
          {t("settings.networkSettings.latency")}
        </Text>
        <VStack spacing={3} align="stretch">
          {allServers.map((server) => {
            const latency = latencies[server.id];
            const isTesting = testing[server.id];
            const latencyColor = getLatencyColor(latency);
            const isCustom = server.id.startsWith("custom-");

            return (
              <LiquidGlassCard key={server.id} px={4} py={3} boxShadow="sm">
                <HStack justify="space-between" align="center">
                  <HStack spacing={3}>
                    <Box
                      w="2rem"
                      h="2rem"
                      borderRadius="md"
                      overflow="hidden"
                      flexShrink={0}
                      bg={bgValue}
                      display="flex"
                      alignItems="center"
                      justifyContent="center"
                      position="relative"
                    >
                      {isCustom ? (
                        <Text fontSize="sm" fontWeight="bold" color={subLabelColor}>
                          {(server.hostname || "?").charAt(0).toUpperCase()}
                        </Text>
                      ) : !imgErrors[server.id] ? (
                        <img loading="lazy"                           src={server.url}
                          alt=""
                          style={{ width: "20px", height: "20px", objectFit: "contain" }}
                          onError={() => {
                            setImgErrors((prev) => ({ ...prev, [server.id]: true }));
                          }}
                        />
                      ) : (
                        <Text fontSize="sm" fontWeight="bold" color={subLabelColor}>
                          {t(`settings.networkSettings.servers.${server.id}`, "").charAt(0) || "?"}
                        </Text>
                      )}
                    </Box>
                    <Text fontSize="sm" color={labelColor} fontWeight="medium">
                      {isCustom ? (server.hostname || "") : t(`settings.networkSettings.servers.${server.id}`)}
                    </Text>
                    {isCustom && (
                      <IconButton
                        aria-label={t("settings.networkSettings.remove")}
                        icon={<LuTrash2 size={13} />}
                        size="xs"
                        variant="ghost"
                        color={subLabelColor}
                        _hover={{ color: errFg }}
                        onClick={(e) => {
                          e.stopPropagation();
                          removeCustomServer(server.id);
                        }}
                      />
                    )}
                  </HStack>
                  <HStack spacing={3}>
                    <Text
                      fontSize="sm"
                      fontWeight="bold"
                      color={latencyColor}
                      minW="3.75rem"
                      textAlign="right"
                    >
                      {getLatencyText(latency)}
                    </Text>
                    <LiquidGlassButton
                      size="xs"
                      variant="outline"
                      borderRadius="md"
                      onClick={() => testLatency(server.id, server.url)}
                      isDisabled={isTesting || testingAll}
                    >
                      {isTesting ? t("settings.networkSettings.testing") : t("settings.networkSettings.testButton")}
                    </LiquidGlassButton>
                  </HStack>
                </HStack>
              </LiquidGlassCard>
            );
          })}
        </VStack>
      </Box>
    </Box>
  );
 }

export default NetworkSettings;
