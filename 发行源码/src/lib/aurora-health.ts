export interface AuroraHealthMetrics {
  cpuUsage: number | null;
  cpuTemp: number | null;
  gpuUsage: number | null;
  gpuTemp: number | null;
  memoryUsage: number | null;
  diskUsage: number | null;
}

export type AuroraIssueCode =
  | "cpu_high"
  | "cpu_hot"
  | "gpu_high"
  | "gpu_hot"
  | "memory_high"
  | "disk_full";

export interface AuroraIssue {
  code: AuroraIssueCode;
  severity: "warn" | "risk";
}

export type AuroraHealthGrade = "unknown" | "excellent" | "good" | "watch" | "risk";

export interface AuroraHealthResult {
  score: number | null;
  grade: AuroraHealthGrade;
  issues: AuroraIssue[];
}

export interface AuroraHistorySample {
  t: number;
  cpu?: number | null;
  memPct?: number | null;
  cpuTemp?: number | null;
  gpuTemp?: number | null;
  gpuUsage?: number | null;
}

export interface AuroraTimelinePoint {
  t: number;
  score: number;
}

export interface AuroraIssueCount {
  code: AuroraIssueCode;
  count: number;
  share: number;
}

export type AuroraTrend = "improving" | "declining" | "steady" | "unknown";

export interface AuroraHealthSummary {
  points: AuroraTimelinePoint[];
  average: number | null;
  lowest: number | null;
  highest: number | null;
  latest: number | null;
  trend: AuroraTrend;
  trendDelta: number | null;
  dominantIssue: AuroraIssueCount | null;
  issues: AuroraIssueCount[];
  sampleCount: number;
}

function valid(value: number | null): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function evaluateAuroraHealth(metrics: AuroraHealthMetrics): AuroraHealthResult {
  const issues: AuroraIssue[] = [];
  let penalty = 0;

  if (valid(metrics.cpuUsage)) {
    if (metrics.cpuUsage >= 90) {
      penalty += 24;
      issues.push({ code: "cpu_high", severity: "risk" });
    } else if (metrics.cpuUsage >= 78) {
      penalty += 12;
      issues.push({ code: "cpu_high", severity: "warn" });
    }
  }
  if (valid(metrics.cpuTemp)) {
    if (metrics.cpuTemp >= 90) {
      penalty += 24;
      issues.push({ code: "cpu_hot", severity: "risk" });
    } else if (metrics.cpuTemp >= 82) {
      penalty += 12;
      issues.push({ code: "cpu_hot", severity: "warn" });
    }
  }
  if (valid(metrics.gpuUsage)) {
    if (metrics.gpuUsage >= 95) {
      penalty += 16;
      issues.push({ code: "gpu_high", severity: "risk" });
    } else if (metrics.gpuUsage >= 85) {
      penalty += 8;
      issues.push({ code: "gpu_high", severity: "warn" });
    }
  }
  if (valid(metrics.gpuTemp)) {
    if (metrics.gpuTemp >= 88) {
      penalty += 20;
      issues.push({ code: "gpu_hot", severity: "risk" });
    } else if (metrics.gpuTemp >= 80) {
      penalty += 10;
      issues.push({ code: "gpu_hot", severity: "warn" });
    }
  }
  if (valid(metrics.memoryUsage)) {
    if (metrics.memoryUsage >= 92) {
      penalty += 24;
      issues.push({ code: "memory_high", severity: "risk" });
    } else if (metrics.memoryUsage >= 82) {
      penalty += 12;
      issues.push({ code: "memory_high", severity: "warn" });
    }
  }
  if (valid(metrics.diskUsage)) {
    if (metrics.diskUsage >= 94) {
      penalty += 24;
      issues.push({ code: "disk_full", severity: "risk" });
    } else if (metrics.diskUsage >= 86) {
      penalty += 12;
      issues.push({ code: "disk_full", severity: "warn" });
    }
  }

  const hasMetric =
    valid(metrics.cpuUsage) ||
    valid(metrics.cpuTemp) ||
    valid(metrics.gpuUsage) ||
    valid(metrics.gpuTemp) ||
    valid(metrics.memoryUsage) ||
    valid(metrics.diskUsage);
  if (!hasMetric) return { score: null, grade: "unknown", issues: [] };

  const score = Math.max(0, Math.min(100, Math.round(100 - penalty)));
  const grade: AuroraHealthGrade =
    score >= 90 ? "excellent" : score >= 75 ? "good" : score >= 55 ? "watch" : "risk";
  issues.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "risk" ? -1 : 1));
  return { score, grade, issues };
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function downsampleTimeline(
  points: AuroraTimelinePoint[],
  maxPoints: number,
): AuroraTimelinePoint[] {
  if (points.length <= maxPoints) return points;
  const result: AuroraTimelinePoint[] = [];
  for (let index = 0; index < maxPoints; index += 1) {
    const start = Math.floor((index * points.length) / maxPoints);
    const end = Math.max(start + 1, Math.floor(((index + 1) * points.length) / maxPoints));
    const bucket = points.slice(start, end);
    const bucketMean = mean(bucket.map((point) => point.score)) ?? points[start].score;
    result.push({
      t: bucket[bucket.length - 1]?.t ?? points[start].t,
      score: Math.round(bucketMean),
    });
  }
  return result;
}

/**
 * 将监控中心落盘的历史样本整理成 Aurora 健康时间线。
 *
 * 只使用样本里真实存在且有限的遥测；未知值不按 0 或正常值填充。
 * 返回的 points 会按时间升序并均匀抽稀，统计值仍使用全部有效样本。
 */
export function summarizeAuroraHealth(
  samples: AuroraHistorySample[],
  maxPoints = 72,
): AuroraHealthSummary {
  const sorted = samples
    .filter((sample) => Number.isFinite(sample.t))
    .slice()
    .sort((left, right) => left.t - right.t);
  const scored: AuroraTimelinePoint[] = [];
  const issueCounts = new Map<AuroraIssueCode, number>();

  for (const sample of sorted) {
    const result = evaluateAuroraHealth({
      cpuUsage: valid(sample.cpu ?? null) ? (sample.cpu as number) : null,
      cpuTemp: valid(sample.cpuTemp ?? null) ? (sample.cpuTemp as number) : null,
      gpuUsage: valid(sample.gpuUsage ?? null) ? (sample.gpuUsage as number) : null,
      gpuTemp: valid(sample.gpuTemp ?? null) ? (sample.gpuTemp as number) : null,
      memoryUsage: valid(sample.memPct ?? null) ? (sample.memPct as number) : null,
      diskUsage: null,
    });
    if (result.score == null) continue;
    scored.push({ t: sample.t, score: result.score });
    for (const issue of result.issues) {
      issueCounts.set(issue.code, (issueCounts.get(issue.code) ?? 0) + 1);
    }
  }

  if (scored.length === 0) {
    return {
      points: [],
      average: null,
      lowest: null,
      highest: null,
      latest: null,
      trend: "unknown",
      trendDelta: null,
      dominantIssue: null,
      issues: [],
      sampleCount: 0,
    };
  }

  const scores = scored.map((point) => point.score);
  const average = Math.round(mean(scores) ?? 0);
  const issues: AuroraIssueCount[] = Array.from(issueCounts.entries())
    .map(([code, count]) => ({
      code,
      count,
      share: count / scored.length,
    }))
    .sort((left, right) => right.count - left.count || left.code.localeCompare(right.code));

  let trend: AuroraTrend = "unknown";
  let trendDelta: number | null = null;
  if (scored.length >= 6) {
    const windowSize = Math.max(3, Math.floor(scored.length / 3));
    const early = mean(scores.slice(0, windowSize)) ?? 0;
    const late = mean(scores.slice(-windowSize)) ?? 0;
    trendDelta = Math.round(late - early);
    trend = trendDelta >= 3 ? "improving" : trendDelta <= -3 ? "declining" : "steady";
  }

  const safeMaxPoints = Math.max(8, Math.min(240, Math.floor(maxPoints)));
  return {
    points: downsampleTimeline(scored, safeMaxPoints),
    average,
    lowest: Math.min(...scores),
    highest: Math.max(...scores),
    latest: scores[scores.length - 1],
    trend,
    trendDelta,
    dominantIssue: issues[0] ?? null,
    issues,
    sampleCount: scored.length,
  };
}
