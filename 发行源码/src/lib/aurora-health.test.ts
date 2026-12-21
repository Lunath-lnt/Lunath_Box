import { describe, expect, it } from "vitest";
import {
  evaluateAuroraHealth,
  summarizeAuroraHealth,
  type AuroraHealthMetrics,
  type AuroraHistorySample,
} from "./aurora-health";

const healthy: AuroraHealthMetrics = {
  cpuUsage: 22,
  cpuTemp: 58,
  gpuUsage: 35,
  gpuTemp: 62,
  memoryUsage: 46,
  diskUsage: 55,
};

describe("Aurora 系统健康评分", () => {
  it("平稳指标得到满分和 excellent", () => {
    expect(evaluateAuroraHealth(healthy)).toEqual({
      score: 100,
      grade: "excellent",
      issues: [],
    });
  });

  it("高风险项优先排序并显著扣分", () => {
    const result = evaluateAuroraHealth({
      ...healthy,
      cpuUsage: 93,
      cpuTemp: 91,
      diskUsage: 95,
      memoryUsage: 84,
    });
    expect(result.grade).toBe("risk");
    expect(result.score).toBe(16);
    expect(result.issues.slice(0, 3).every((issue) => issue.severity === "risk")).toBe(true);
    expect(result.issues.map((issue) => issue.code)).toContain("memory_high");
  });

  it("只看可见指标，缺失数据不会伪造异常", () => {
    expect(evaluateAuroraHealth({ ...healthy, gpuTemp: null, cpuTemp: null })).toEqual({
      score: 100,
      grade: "excellent",
      issues: [],
    });
  });

  it("全部遥测缺失时返回 unknown", () => {
    expect(
      evaluateAuroraHealth({
        cpuUsage: null,
        cpuTemp: null,
        gpuUsage: null,
        gpuTemp: null,
        memoryUsage: null,
        diskUsage: null,
      }),
    ).toEqual({ score: null, grade: "unknown", issues: [] });
  });

  it("同一指标只报最高等级问题", () => {
    const result = evaluateAuroraHealth({ ...healthy, cpuUsage: 99 });
    expect(result.issues).toEqual([{ code: "cpu_high", severity: "risk" }]);
  });
});

describe("Aurora 健康时间线", () => {
  const healthySample = (t: number): AuroraHistorySample => ({
    t,
    cpu: 20,
    memPct: 42,
    cpuTemp: 58,
    gpuTemp: 60,
    gpuUsage: 30,
  });

  it("空历史或全部遥测缺失时保持 unknown，不补零", () => {
    expect(summarizeAuroraHealth([])).toEqual({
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
    });

    const missing = summarizeAuroraHealth([
      { t: 1000, cpu: null, cpuTemp: null, gpuUsage: null, gpuTemp: null, memPct: null },
      { t: 2000, cpu: Number.NaN, memPct: Number.POSITIVE_INFINITY },
    ]);
    expect(missing.sampleCount).toBe(0);
    expect(missing.points).toEqual([]);
  });

  it("汇总真实历史、识别主要压力源并计算改善趋势", () => {
    const bad: AuroraHistorySample = {
      t: 0,
      cpu: 95,
      memPct: 45,
      cpuTemp: 60,
      gpuTemp: 60,
      gpuUsage: 30,
    };
    const samples = [
      ...Array.from({ length: 6 }, (_, index) => ({ ...bad, t: index * 1000 })),
      ...Array.from({ length: 4 }, (_, index) => healthySample((index + 6) * 1000)),
    ];

    const summary = summarizeAuroraHealth(samples);
    expect(summary.sampleCount).toBe(10);
    expect(summary.average).toBe(86);
    expect(summary.lowest).toBe(76);
    expect(summary.highest).toBe(100);
    expect(summary.latest).toBe(100);
    expect(summary.trend).toBe("improving");
    expect(summary.trendDelta).toBe(24);
    expect(summary.dominantIssue).toMatchObject({
      code: "cpu_high",
      count: 6,
      share: 0.6,
    });
  });

  it("历史顺序乱序时按时间排序，趋势平稳时不夸大变化", () => {
    const summary = summarizeAuroraHealth([
      healthySample(5000),
      healthySample(1000),
      healthySample(3000),
      healthySample(2000),
      healthySample(4000),
      healthySample(6000),
    ]);
    expect(summary.points.map((point) => point.t)).toEqual([1000, 2000, 3000, 4000, 5000, 6000]);
    expect(summary.trend).toBe("steady");
    expect(summary.trendDelta).toBe(0);
  });

  it("长时间线均匀抽稀但统计仍覆盖全部样本", () => {
    const summary = summarizeAuroraHealth(
      Array.from({ length: 60 }, (_, index) => healthySample(index * 2000)),
      8,
    );
    expect(summary.points).toHaveLength(8);
    expect(summary.points[0].t).toBe(12000);
    expect(summary.points[summary.points.length - 1].t).toBe(118000);
    expect(summary.sampleCount).toBe(60);
    expect(summary.average).toBe(100);
  });
});
