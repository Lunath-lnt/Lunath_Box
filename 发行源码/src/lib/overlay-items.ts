export const OVERLAY_ITEM_CATEGORIES = [
  "cpu",
  "gpu",
  "boardMemoryStorage",
  "networkGame",
  "time",
] as const;

export type OverlayItemCategory = (typeof OVERLAY_ITEM_CATEGORIES)[number];

export interface OverlayDisplayItem {
  id: string;
  label: string;
  category: OverlayItemCategory;
  enabled: boolean;
}

interface OverlayItemDefinition extends OverlayDisplayItem {}

const OVERLAY_ITEM_DEFINITIONS: readonly OverlayItemDefinition[] = [
  { id: "cpu_temp", label: "CPU温度", category: "cpu", enabled: false },
  { id: "cpu_usage", label: "CPU占用", category: "cpu", enabled: true },
  { id: "cpu_fan_speed", label: "CPU风扇转速", category: "cpu", enabled: false },
  { id: "cpu_clock", label: "CPU频率", category: "cpu", enabled: false },
  { id: "cpu_voltage", label: "CPU电压", category: "cpu", enabled: false },
  { id: "cpu_power", label: "CPU功耗", category: "cpu", enabled: false },

  { id: "gpu_temp", label: "GPU温度", category: "gpu", enabled: true },
  { id: "gpu_usage", label: "GPU占用", category: "gpu", enabled: true },
  { id: "gpu_fan_speed", label: "GPU风扇转速", category: "gpu", enabled: false },
  { id: "gpu_power", label: "GPU功耗", category: "gpu", enabled: false },
  { id: "gpu_clock", label: "GPU频率", category: "gpu", enabled: false },
  { id: "gpu_voltage", label: "GPU电压", category: "gpu", enabled: false },
  { id: "gpu_vram", label: "GPU显存占用", category: "gpu", enabled: false },
  { id: "gpu_memory_clock", label: "GPU显存频率", category: "gpu", enabled: false },
  { id: "gpu_vram_used", label: "显存已用", category: "gpu", enabled: false },
  { id: "gpu_vram_total", label: "显存总量", category: "gpu", enabled: false },

  { id: "motherboard_temp", label: "主板温度", category: "boardMemoryStorage", enabled: false },
  { id: "memory_usage", label: "内存占用", category: "boardMemoryStorage", enabled: true },
  { id: "ssd_temp", label: "硬盘温度", category: "boardMemoryStorage", enabled: false },

  { id: "fps", label: "FPS", category: "networkGame", enabled: true },
  { id: "fps_1low", label: "1% Low", category: "networkGame", enabled: false },
  { id: "fps_01low", label: "0.1% Low", category: "networkGame", enabled: false },
  { id: "game_ping", label: "游戏延迟", category: "networkGame", enabled: true },
  { id: "delta_password", label: "三角洲密码", category: "networkGame", enabled: false },
  { id: "net_down", label: "下载速率", category: "networkGame", enabled: false },
  { id: "net_up", label: "上传速率", category: "networkGame", enabled: false },

  { id: "time", label: "时间", category: "time", enabled: false },
  { id: "net_time", label: "网络时间", category: "time", enabled: false },
];

const DEFINITION_BY_ID = new Map(
  OVERLAY_ITEM_DEFINITIONS.map((definition) => [definition.id, definition]),
);

export function createDefaultOverlayDisplayItems(): OverlayDisplayItem[] {
  return OVERLAY_ITEM_DEFINITIONS.map((item) => ({ ...item }));
}

export function getOverlayItemCategory(id: string): OverlayItemCategory {
  return DEFINITION_BY_ID.get(id)?.category ?? "networkGame";
}

export interface NormalizedOverlayDisplayItems {
  items: OverlayDisplayItem[];
  changed: boolean;
}

/**
 * 兼容历史 0..1 小数与当前 0..255 字节刻度。
 * 老配置里的 0.85 曾被直接除以 255，导致面板背景几乎完全透明。
 */
export function normalizeOverlayOpacity(value: unknown, fallback = 200): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const scaled = value > 0 && value <= 1 ? value * 255 : value;
  return Math.min(255, Math.max(0, Math.round(scaled)));
}

/**
 * 补齐新显示项和分类元数据，保留用户原有顺序与启用状态。
 */
export function normalizeOverlayDisplayItems(input: unknown): NormalizedOverlayDisplayItems {
  const rawItems = Array.isArray(input) ? input : [];
  const items: OverlayDisplayItem[] = [];
  const seen = new Set<string>();

  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id : "";
    const definition = DEFINITION_BY_ID.get(id);
    if (!definition || seen.has(id)) continue;
    seen.add(id);
    items.push({
      ...definition,
      enabled: typeof record.enabled === "boolean" ? record.enabled : definition.enabled,
    });
  }

  for (const definition of OVERLAY_ITEM_DEFINITIONS) {
    if (!seen.has(definition.id)) {
      items.push({ ...definition });
    }
  }

  const changed =
    rawItems.length !== items.length ||
    items.some((item, index) => {
      const raw = rawItems[index];
      if (!raw || typeof raw !== "object") return true;
      const record = raw as Record<string, unknown>;
      return (
        record.id !== item.id ||
        record.label !== item.label ||
        record.category !== item.category ||
        record.enabled !== item.enabled
      );
    });

  return { items, changed };
}
