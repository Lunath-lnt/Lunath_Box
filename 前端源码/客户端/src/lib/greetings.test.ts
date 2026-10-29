import { describe, it, expect, vi, afterEach } from "vitest";
import { getGreeting, rollEasterEgg, EASTER_EGG_TEXT, EASTER_EGG_PROBABILITY } from "./greetings";

afterEach(() => {
  vi.restoreAllMocks();
});

/** 用 local time 构造一个确定的时间点 */
function at(y: number, m: number, d: number, h = 10, min = 0) {
  return new Date(y, m - 1, d, h, min, 0, 0);
}

describe("getGreeting - 节日", () => {
  it("公历节日：元旦命中模板并替换用户名", () => {
    expect(getGreeting(at(2024, 1, 1), "小明").text).toBe(
      "元旦快乐，小明！新年新气象 🎉 (๑˃ᴗ˂)ﻭ"
    );
    expect(getGreeting(at(2024, 12, 25), "K").text).toBe("圣诞快乐，K！🎄 (๑˃ᴗ˂)ﻭ");
  });

  it("用户名为空时把“，{{name}}”整段去掉且不留占位符", () => {
    const r = getGreeting(at(2024, 1, 1), "");
    expect(r.text).toBe("元旦快乐！新年新气象 🎉 (๑˃ᴗ˂)ﻭ");
    expect(r.text).not.toContain("{{name}}");
  });

  it("农历节日：春节 / 端午按 lunar-javascript 的节日名命中", () => {
    expect(getGreeting(at(2024, 2, 10), "阿呆").text).toBe("春节快乐，阿呆！恭喜发财 🧧 (๑˃ᴗ˂)ﻭ");
    expect(getGreeting(at(2024, 6, 10), "阿呆").text).toBe("端午安康，阿呆！记得吃粽子 🐉 (ง •̀_•́)ง");
  });
});

describe("getGreeting - 星期特供", () => {
  it("周末走 WEEKEND_VARIANTS，按 日期+小时 选变体", () => {
    // 2024-01-06 周六；(6+10+0) % 3 === 1
    expect(getGreeting(at(2024, 1, 6), "小美").text).toBe("周末好好放松哦，小美 (´• ω •`)");
  });

  it("周一走 WEEKDAY_VARIANTS，variantOffset 会改变选中的变体", () => {
    // 2024-01-08 周一；(8+10+0) % 3 === 0 / (8+10+1) % 3 === 1
    expect(getGreeting(at(2024, 1, 8), "阿宝").text).toBe("新的一周，阿宝 加油！(ง •̀_•́)ง");
    expect(getGreeting(at(2024, 1, 8), "阿宝", 1).text).toBe("周一啦，阿宝 元气满满！(๑•̀ㅂ•́)و✧");
  });
});

describe("getGreeting - 时段问候与随机分支", () => {
  it("普通工作日落到时段问候，并按月份拼接季节前缀", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5); // >=0.4 → 时段分支
    // 2024-01-09 周二 07:00 → slot 5；(9+7) % 3 === 1
    expect(getGreeting(at(2024, 1, 9, 7), "阿宝").text).toBe("天冷添衣，早安呀，阿宝！(๑˃ᴗ˂)ﻭ");
    // 2024-07-09 周二 10:00 → slot 9；(9+10) % 3 === 1
    expect(getGreeting(at(2024, 7, 9, 10), "阿宝").text).toBe(
      "天气炎热记得补水，元气满满的上午，阿宝 加油鸭 (ง •̀_•́)ง"
    );
  });

  it("random < 0.1 走随机彩蛋（带季节前缀）；0.1~0.4 以关怀小语独立成标题", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.05); // 彩蛋
    // (9+10) % 5 === 4
    expect(getGreeting(at(2024, 1, 9, 10), "小美").text).toBe(
      "天冷添衣，运气守恒，好运会来的，小美！(◕ᴗ◕✿)"
    );

    vi.spyOn(Math, "random").mockReturnValueOnce(0.5).mockReturnValueOnce(0.3); // 关怀
    // (9+10) % 20 === 19
    const care = getGreeting(at(2024, 1, 9, 10), "小美").text;
    expect(care).toBe("天冷了，小美 记得多穿点 (っ˘ω˘ς)");
    expect(care).not.toContain("天冷添衣，");
  });

  it("rollEasterEgg 的概率边界与彩蛋文案常量", () => {
    expect(EASTER_EGG_PROBABILITY).toBe(0.00001);
    expect(EASTER_EGG_TEXT).toContain("小南梁");
    vi.spyOn(Math, "random").mockReturnValue(0.000005);
    expect(rollEasterEgg()).toBe(true);
    vi.spyOn(Math, "random").mockReturnValue(0.00001); // 等于阈值 → 不算命中
    expect(rollEasterEgg()).toBe(false);
  });
});