import { describe, expect, it } from "vitest";
import { PlaybackResumeGuard } from "@/lib/playback-race";

describe("PlaybackResumeGuard 播放代次令牌", () => {
  it("begin 返回的令牌在作废前有效", () => {
    const guard = new PlaybackResumeGuard();
    const token = guard.begin();
    expect(guard.isValid(token)).toBe(true);
  });

  it("invalidate 后旧令牌失效，新令牌有效", () => {
    const guard = new PlaybackResumeGuard();
    const old = guard.begin();
    guard.invalidate();
    expect(guard.isValid(old)).toBe(false);
    const next = guard.begin();
    expect(guard.isValid(next)).toBe(true);
  });

  it("多次 begin 之间旧令牌互相作废", () => {
    const guard = new PlaybackResumeGuard();
    const first = guard.begin();
    const second = guard.begin();
    expect(guard.isValid(first)).toBe(false);
    expect(guard.isValid(second)).toBe(true);
  });
});
