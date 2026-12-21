export interface ScreenModeSummary {
  device_name: string;
  model: string;
  is_primary: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  refresh_rate: number;
  bits_per_pixel?: number;
  color_depth?: number | null;
  color_encoding?: string | null;
  output_technology?: string | null;
  hdr_supported?: boolean | null;
  hdr_enabled?: boolean | null;
  wide_color_enabled?: boolean | null;
}

export type HdrState = "unknown" | "unsupported" | "available" | "enabled";
export type GamutState = "unknown" | "standard" | "wide";

export function resolveHdrState(mode: ScreenModeSummary): HdrState {
  if (mode.hdr_supported == null) return "unknown";
  if (!mode.hdr_supported) return "unsupported";
  return mode.hdr_enabled ? "enabled" : "available";
}

export function resolveGamutState(mode: ScreenModeSummary): GamutState {
  if (mode.wide_color_enabled == null) return "unknown";
  return mode.wide_color_enabled ? "wide" : "standard";
}
