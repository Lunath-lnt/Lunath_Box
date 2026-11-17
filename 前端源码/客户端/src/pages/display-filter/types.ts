// 自 DisplayFilterPage.tsx 拆出：显示器滤镜页面的数据类型定义（原样搬移，内容不变）

export interface FilterSettings {
  temperature: number;
  brightness: number;
  contrast: number;
  saturation: number;
  r_gamma: number;
  g_gamma: number;
  b_gamma: number;
  s_curve: number;
  r_boost: number;
  g_boost: number;
  b_boost: number;
  mode: number;
  is_active: boolean;
  icc_active: boolean;
  active_icc_id: string | null;
  preview_filter_icc: string | null;
  preview_tint_color_icc: string | null;
  preview_tint_opacity_icc: number | null;
  stacked: boolean;
  stack_preset_ids: string[];
}

export interface FilterToggleResult {
  success: boolean;
  message?: string;
  settings: FilterSettings;
  skipped_stale?: boolean;
  degraded?: boolean;
}

export interface FilterPreset {
  id: string;
  name: string;
  mode: number;
  temperature: number;
  brightness: number;
  contrast: number;
  saturation: number;
  description: string;
}

export interface IccPresetInfo {
  id: string;
  name: string;
  description: string;
}

export interface UserFilterPresetInfo {
  id: string;
  name: string;
  temperature: number;
  brightness: number;
  contrast: number;
  saturation: number;
  r_gamma: number;
  g_gamma: number;
  b_gamma: number;
}

export interface DisplayInfo {
  index: number;
  name: string;
  device_name: string;
  is_primary: boolean;
  width: number;
  height: number;
}

export interface GameEntry {
  id: string;
  name: string;
  process_names: string[];
  is_builtin: boolean;
}

export interface GameFilterStatus {
  enabled: boolean;
  games: GameEntry[];
}
