import { describe, expect, it } from "vitest";
import { reorderPlayQueue, resolveQueueLocateProps } from "./music-queue";

describe("播放队列自动跟随定位参数", () => {
  it("开启自动跟随时随当前曲目索引变化", () => {
    const locate = (currentIndex: number) =>
      resolveQueueLocateProps({
        autoFollow: true,
        currentIndex,
        locateNonce: 0,
        manualTarget: null,
      });

    expect(locate(2)).toEqual({
      scrollToIndex: 2,
      locateRequest: "auto:0:2",
    });
    expect(locate(3)).toEqual({
      scrollToIndex: 3,
      locateRequest: "auto:0:3",
    });
  });

  it("关闭自动跟随且未手动定位时不产生新签名", () => {
    expect(
      resolveQueueLocateProps({
        autoFollow: false,
        currentIndex: 5,
        locateNonce: 0,
        manualTarget: null,
      }),
    ).toEqual({});
  });

  it("关闭自动跟随后只定位到用户明确指定的目标", () => {
    expect(
      resolveQueueLocateProps({
        autoFollow: false,
        currentIndex: 7,
        locateNonce: 2,
        manualTarget: 4,
      }),
    ).toEqual({
      scrollToIndex: 4,
      locateRequest: "manual:2:4",
    });
  });

  it("空队列或非法索引安全降级为空定位参数", () => {
    expect(
      resolveQueueLocateProps({
        autoFollow: true,
        currentIndex: -1,
        locateNonce: 0,
        manualTarget: null,
      }),
    ).toEqual({});
    expect(
      resolveQueueLocateProps({
        autoFollow: false,
        currentIndex: -1,
        locateNonce: 1,
        manualTarget: -1,
      }),
    ).toEqual({});
  });
});

describe("播放队列重排索引回归", () => {
  const queue = ["A", "B", "C", "D"];

  it("移动正在播放的歌曲时 currentIndex 跟随到新位置", () => {
    expect(reorderPlayQueue(queue, 2, 2, 0)).toEqual({
      queue: ["C", "A", "B", "D"],
      currentIndex: 0,
    });
  });

  it("把当前歌曲之前的项拖到后面时索引前移一位", () => {
    expect(reorderPlayQueue(queue, 2, 0, 3)).toEqual({
      queue: ["B", "C", "D", "A"],
      currentIndex: 1,
    });
  });

  it("把当前歌曲之后的项拖到前面时索引后移一位", () => {
    expect(reorderPlayQueue(queue, 1, 3, 0)).toEqual({
      queue: ["D", "A", "B", "C"],
      currentIndex: 2,
    });
  });

  it("非法或原地拖拽安全返回 null", () => {
    expect(reorderPlayQueue(queue, 1, 1, 1)).toBeNull();
    expect(reorderPlayQueue(queue, 1, -1, 2)).toBeNull();
    expect(reorderPlayQueue(queue, 1, 0, 9)).toBeNull();
    expect(reorderPlayQueue([], -1, 0, 0)).toBeNull();
  });
});
