import { describe, it, expect } from "vitest";
import {
  zeroBands,
  readBands,
  BandSmoother,
  getAudioContext,
  ensureAudioContextActive,
  type BandValues,
} from "./audio-spectrum";

// 频段/派生量均为纯计算，无 DOM 依赖，可直接断言具体数值。

describe("zeroBands", () => {
  it("频段归零，仅 smoothness/density 保留基线值", () => {
    const b = zeroBands();
    expect(b.subBass).toBe(0);
    expect(b.bass).toBe(0);
    expect(b.lowMid).toBe(0);
    expect(b.mid).toBe(0);
    expect(b.highMid).toBe(0);
    expect(b.presence).toBe(0);
    expect(b.brilliance).toBe(0);
    expect(b.air).toBe(0);
    expect(b.treble).toBe(0);
    expect(b.energy).toBe(0);
    expect(b.kickEnvelope).toBe(0);
    expect(b.sharpness).toBe(0);
    expect(b.smoothness).toBe(0.8);
    expect(b.density).toBe(0.45);
  });
});

describe("readBands", () => {
  it("全 0 数据：各频段与能量为 0，smoothness 取公式值 1", () => {
    const b = readBands(new Uint8Array(512).fill(0));
    expect(b.subBass).toBe(0);
    expect(b.air).toBe(0);
    expect(b.treble).toBe(0);
    expect(b.energy).toBe(0);
    expect(b.kickEnvelope).toBe(0);
    expect(b.sharpness).toBe(0);
    // smoothness = 1 - treble*0.42 + mid*0.14 = 1（注意与 zeroBands 的 0.8 不同）
    expect(b.smoothness).toBeCloseTo(1, 10);
    expect(b.density).toBeCloseTo(0.45, 10);
  });

  it("满量程数据：各频段为 1，派生量按公式封顶", () => {
    const b = readBands(new Uint8Array(512).fill(255));
    expect(b.subBass).toBeCloseTo(1, 6);
    expect(b.bass).toBeCloseTo(1, 6);
    expect(b.mid).toBeCloseTo(1, 6);
    expect(b.air).toBeCloseTo(1, 6);
    expect(b.treble).toBeCloseTo(1, 6);
    expect(b.energy).toBeCloseTo(1, 6);
    // clamp01(1.2+1.0+0.35+0.25)=clamp01(2.8)=1
    expect(b.kickEnvelope).toBeCloseTo(1, 6);
    expect(b.sharpness).toBeCloseTo(0.9, 6); // 0.7*1 + 0.2*1
    expect(b.smoothness).toBeCloseTo(0.72, 6); // 1 - 0.42 + 0.14
    expect(b.density).toBeCloseTo(0.9, 6); // 0.45 + 0.35 + 0.1
  });

  it("均匀 51/255：各频段 0.2，派生量可精确核算", () => {
    const b = readBands(new Uint8Array(512).fill(51));
    expect(b.subBass).toBeCloseTo(0.2, 6);
    expect(b.bass).toBeCloseTo(0.2, 6);
    expect(b.treble).toBeCloseTo(0.2, 6);
    expect(b.energy).toBeCloseTo(0.2, 6);
    expect(b.kickEnvelope).toBeCloseTo(0.56, 6); // 2.8 * 0.2
    expect(b.sharpness).toBeCloseTo(0.252, 6); // 0.7*0.2 + 0.2*0.56
    expect(b.smoothness).toBeCloseTo(0.944, 6); // 1 - 0.42*0.2 + 0.14*0.2
    expect(b.density).toBeCloseTo(0.576, 6); // 0.45 + 0.35*0.2 + 0.1*0.56
  });

  it("空数据：无 bin 可统计，全部归零（不抛错）", () => {
    const b = readBands(new Uint8Array(0));
    expect(b.subBass).toBe(0);
    expect(b.bass).toBe(0);
    expect(b.energy).toBe(0);
  });

  it("复用 out 对象：返回同一引用且被就地写入", () => {
    const out = {} as BandValues;
    const r = readBands(new Uint8Array(512).fill(255), 44100, 1024, out);
    expect(r).toBe(out);
    expect(out.energy).toBeCloseTo(1, 6);
    expect(out.treble).toBeCloseTo(1, 6);
  });
});

describe("BandSmoother", () => {
  it("默认 rate=10，可自定义；初始值取 zeroBands 基线", () => {
    const s = new BandSmoother();
    expect(s.rate).toBe(10);
    expect(s.values.smoothness).toBe(0.8);
    expect(s.values.bass).toBe(0);
    expect(new BandSmoother(3).rate).toBe(3);
  });

  it("step 按 1 - e^(-dt*rate) 指数逼近目标，并就地返回自身 values", () => {
    const s = new BandSmoother(10);
    const target = zeroBands();
    target.bass = 1;
    const out = s.step(target, 0.1);
    expect(out).toBe(s.values);
    // blend = 1 - e^(-0.1*10) = 1 - e^-1
    expect(out.bass).toBeCloseTo(1 - Math.exp(-1), 6);
  });

  it("dt 越大越贴近目标；极小 dt 几乎不动", () => {
    const t = zeroBands();
    t.mid = 1;
    const near = new BandSmoother(10).step({ ...t }, 0.001).mid;
    const far = new BandSmoother(10).step({ ...t }, 1).mid;
    expect(near).toBeLessThan(0.02);
    expect(far).toBeGreaterThan(0.99);
    expect(far).toBeGreaterThan(near);
  });

  it("触发阈值：kick>0.3 / snare>0.25，level 由 target 封顶到 1", () => {
    const s = new BandSmoother();
    const t = zeroBands();
    t.kickEnvelope = 1.5; // >0.3，level 封顶为 1
    t.presence = 0.5;
    t.brilliance = 0.5; // snare = 0.3 + 0.35 = 0.65
    const kinds: string[] = [];
    const levels: number[] = [];
    s.step(t, 0.1, (k, l) => {
      kinds.push(k);
      levels.push(l);
    });
    expect(kinds).toEqual(["kick", "snare"]);
    expect(levels).toHaveLength(2);
    expect(levels[0]).toBe(1); // kick 封顶
    expect(levels[1]).toBeCloseTo(0.65, 6); // snare = 0.5*0.6 + 0.5*0.7
  });

  it("低于阈值不触发回调", () => {
    const s = new BandSmoother();
    const t = zeroBands();
    t.kickEnvelope = 0.3; // 需 > 0.3，等于不触发
    t.presence = 0.1;
    t.brilliance = 0.1; // snare = 0.06 + 0.07 = 0.13 < 0.25
    let calls = 0;
    s.step(t, 0.1, () => {
      calls++;
    });
    expect(calls).toBe(0);
  });

  it("idle 向全 0 回落（smoothness→0.8、density→0.45）", () => {
    const s = new BandSmoother(10);
    const full = zeroBands();
    for (const k of Object.keys(full) as (keyof BandValues)[]) full[k] = 1;
    s.step(full, 5); // 先逼近全 1
    const r = s.idle(5);
    expect(r.bass).toBeCloseTo(0, 6);
    expect(r.mid).toBeCloseTo(0, 6);
    expect(r.smoothness).toBeCloseTo(0.8, 6);
    expect(r.density).toBeCloseTo(0.45, 6);
  });
});

describe("AudioContext 获取（node 无浏览器音频栈）", () => {
  it("无 AudioContext 时 getAudioContext 返回 null，激活返回 false", async () => {
    expect(getAudioContext()).toBeNull();
    await expect(ensureAudioContextActive()).resolves.toBe(false);
  });
});