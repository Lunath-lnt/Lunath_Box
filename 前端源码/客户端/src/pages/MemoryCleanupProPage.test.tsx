import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// 本仓库测试环境是 node（无 jsdom/testing-library），React 组件沿用 LyricsView.test 的
// 「只测真实逻辑」路线，但这里默认导出就是整个组件、无具名纯函数可测，因此用
// vi.mock("react") 把 hooks 换成可控桩，把组件当纯函数调用拿到元素树，再直接触发
// 元素上的 onClick/onChange 处理器驱动状态流转（与 img-retry.test 的桩驱动思路一致）。
// 被测的真实逻辑：状态拉取与轮询、fmtMb 边界格式化、预览/搜索过滤、勾选统计口径、
// 清理参数组装、自动清理开关与失败回滚。UI 组件全部桩成字符串标签，不动 UI 代码。

const h = vi.hoisted(() => {
  const hooks = {
    slots: [] as Array<{ value: unknown }>,
    cursor: 0,
    effects: [] as Array<() => void | (() => void)>,
  };
  return {
    hooks,
    t: vi.fn((key: string) => key),
    navigate: vi.fn(),
    invoke: vi.fn(),
    navPosition: "side" as string,
  };
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useState: (init: unknown) => {
      const i = h.hooks.cursor++;
      if (!h.hooks.slots[i]) {
        h.hooks.slots[i] = { value: typeof init === "function" ? (init as () => unknown)() : init };
      }
      const slot = h.hooks.slots[i];
      const set = (v: unknown) => {
        slot.value = typeof v === "function" ? (v as (p: unknown) => unknown)(slot.value) : v;
      };
      return [slot.value, set];
    },
    useEffect: (cb: () => void | (() => void)) => {
      h.hooks.effects.push(cb);
    },
    useMemo: (fn: () => unknown) => fn(),
    useCallback: (fn: unknown) => fn,
  };
});

vi.mock("@chakra-ui/react", () => ({
  Box: "Box",
  Text: "Text",
  Heading: "Heading",
  VStack: "VStack",
  HStack: "HStack",
  IconButton: "IconButton",
  Button: "Button",
  Badge: "Badge",
  Switch: "Switch",
  Input: "Input",
  InputGroup: "InputGroup",
  InputLeftElement: "InputLeftElement",
  Checkbox: "Checkbox",
  SimpleGrid: "SimpleGrid",
  useColorModeValue: (light: unknown) => light,
}));

vi.mock("lucide-react", () => ({
  ArrowLeft: "ArrowLeft",
  Layers: "Layers",
  MemoryStick: "MemoryStick",
  RefreshCw: "RefreshCw",
  Search: "Search",
  Trash2: "Trash2",
}));

vi.mock("@/components/special/liquid-glass-card", () => ({ LiquidGlassCard: "LiquidGlassCard" }));
vi.mock("@/contexts/theme-color-context", () => ({
  useThemeColor: () => ({ getActiveColor: () => "#123456" }),
}));
vi.mock("@/hooks/use-adaptive-text-color", () => ({
  useAdaptiveTextColor: () => ({ text: "#000", shadow: "none" }),
}));
vi.mock("@/components/ui/main-layout", () => ({ useNavPosition: () => h.navPosition }));
vi.mock("react-router-dom", () => ({ useNavigate: () => h.navigate }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: h.t }) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => h.invoke(...args),
}));

import MemoryCleanupProPage from "./MemoryCleanupProPage";

interface El {
  type: unknown;
  props: Record<string, unknown>;
}

function render(): El {
  h.hooks.cursor = 0;
  h.hooks.effects = [];
  return MemoryCleanupProPage() as unknown as El;
}

function* walk(node: unknown): Generator<El> {
  if (Array.isArray(node)) {
    for (const n of node) yield* walk(n);
    return;
  }
  if (node === null || typeof node !== "object") return;
  const el = node as El;
  if (el.props) {
    yield el;
    yield* walk(el.props.children);
  }
}

const byType = (root: El, type: string) => [...walk(root)].filter((e) => e.type === type);

function collectText(node: unknown, out: string[] = []): string[] {
  if (node === null || node === undefined || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const n of node) collectText(n, out);
    return out;
  }
  const el = node as El;
  if (el.props) collectText(el.props.children, out);
  return out;
}

const texts = (root: El) => collectText(root);

/** 按子文本找按钮（如 "memoryCleanupPro.preview"） */
function buttonByText(root: El, label: string) {
  return byType(root, "Button").find((b) => collectText(b).includes(label));
}

/** 勾选框按 “PID n” 文本定位（JSX 里 "PID " 与数字是分段节点，需拼接匹配） */
function checkboxByPid(root: El, pid: number) {
  return byType(root, "Checkbox").find((c) => collectText(c).join("").includes("PID " + pid));
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/** 初始树 */
const root0 = () => render();

const detailFixture = {
  physical_total: 16384,
  physical_used: 1,
  physical_available: 1023,
  virtual_total: 1,
  virtual_used: 2048,
  virtual_available: 1,
  working_set_total: 1,
  working_set_used: 1,
  working_set_available: 1,
};
const listsFixture = {
  available: true,
  zeroed_mb: 1,
  free_mb: 2,
  standby_mb: 3072,
  modified_mb: 512,
  combined_mb: 1,
};
const selfFixture = { working_set_mb: 768, private_mb: 100, peak_working_set_mb: 5120 };
const targetsFixture = [
  { pid: 100, name: "LunathBox.exe", memory_mb: 2048, is_self: true },
  { pid: 200, name: "Code.exe", memory_mb: 3072, is_self: false },
  { pid: 300, name: "chrome.exe", memory_mb: 1023, is_self: false },
];

function installInvokeDefault() {
  h.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "get_detailed_memory_status") return detailFixture;
    if (cmd === "get_memory_list_sizes") return listsFixture;
    if (cmd === "get_self_memory_usage") return selfFixture;
    if (cmd === "get_memory_trim_targets") return targetsFixture;
    if (cmd === "trim_memory_selected_pids") return { success: true, message: "已释放 256 MB", freed_mb: 256 };
    return undefined;
  });
}

/** 触发刷新按钮的 loadStatus 并等它落定 */
async function refresh(root: El) {
  const btn = buttonByText(root, "memoryCleanupPro.refresh");
  await (btn!.props.onClick as () => Promise<void>)();
}

/** 走一遍预览流程，返回新树 */
async function preview(root: El) {
  const btn = buttonByText(root, "memoryCleanupPro.preview");
  await (btn!.props.onClick as () => Promise<void>)();
  return render();
}

beforeEach(() => {
  h.hooks.slots.length = 0;
  h.hooks.cursor = 0;
  h.hooks.effects.length = 0;
  h.t.mockClear();
  h.navigate.mockClear();
  h.invoke.mockReset();
  h.navPosition = "side";
  installInvokeDefault();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("状态加载与轮询", () => {
  it("挂载即拉三类状态，每 2 秒轮询；清理函数解除定时器", async () => {
    const setIntervals: { id: number; fn: () => void; ms: number }[] = [];
    const cleared: number[] = [];
    vi.stubGlobal("setInterval", (fn: () => void, ms: number) => {
      const id = setIntervals.length + 1;
      setIntervals.push({ id, fn, ms });
      return id;
    });
    vi.stubGlobal("clearInterval", (id: number) => {
      cleared.push(id);
    });

    render();
    expect(h.hooks.effects).toHaveLength(1);
    const cleanup = h.hooks.effects[0]();
    await flush();

    const cmds = h.invoke.mock.calls.map((c) => c[0]);
    expect(cmds).toEqual([
      "get_detailed_memory_status",
      "get_memory_list_sizes",
      "get_self_memory_usage",
    ]);
    expect(setIntervals).toHaveLength(1);
    expect(setIntervals[0].ms).toBe(2000);

    (cleanup as () => void)();
    expect(cleared).toEqual([setIntervals[0].id]);
  });

  it("刷新按钮重新拉取，卡片按 fmtMb 格式化（GB 两位小数/MB 取整）", async () => {
    let root = render();
    await refresh(root);
    root = render();

    const shown = texts(root);
    expect(shown).toContain("16.00 GB"); // physical_total 16384
    expect(shown).toContain("1023 MB"); // physical_available 1023 → 取整
    expect(shown).toContain("2.00 GB"); // virtual_used 2048
    expect(shown).toContain("3.00 GB"); // standby_mb 3072
    expect(shown).toContain("512 MB"); // modified_mb
    expect(shown).toContain("768 MB"); // self working_set
    expect(shown).toContain("5.00 GB"); // self peak 5120
    expect(h.invoke).toHaveBeenCalledWith("get_detailed_memory_status");
    expect(h.invoke).toHaveBeenCalledWith("get_memory_list_sizes");
    expect(h.invoke).toHaveBeenCalledWith("get_self_memory_usage");
  });

  it("状态数值为 0/负数/NaN 或列表不可用时统一显示 --", async () => {
    h.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_detailed_memory_status") {
        return {
          physical_total: 0,
          physical_available: -5,
          virtual_used: NaN,
          physical_used: 1,
          virtual_total: 1,
          virtual_available: 1,
          working_set_total: 1,
          working_set_used: 1,
          working_set_available: 1,
        };
      }
      if (cmd === "get_memory_list_sizes") {
        return { available: false, zeroed_mb: 1, free_mb: 2, standby_mb: 3072, modified_mb: 512, combined_mb: 1 };
      }
      return { working_set_mb: 0, private_mb: -1, peak_working_set_mb: NaN };
    });
    let root = render();
    await refresh(root);
    root = render();

    const shown = texts(root);
    // 8 张卡片：total/available/committed/standby/modified/selfWs/selfPrivate/selfPeak 全部兜底
    expect(shown.filter((s) => s === "--")).toHaveLength(8);
  });

  it("拉取失败只记 console.error，不崩也不误显示错误区", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    h.invoke.mockRejectedValue(new Error("ipc down"));
    let root = render();
    await refresh(root);
    root = render();

    expect(err).toHaveBeenCalled();
    // loadStatus 的失败不上报到错误区（只有预览/清理/自动清理走 error 状态）
    expect(texts(root).some((s) => s.includes("ipc down"))).toBe(false);
    err.mockRestore();
  });
});

describe("预览、搜索与勾选统计", () => {
  it("预览后列出进程；本程序行强制勾选且禁用；未预览时清理按钮禁用", async () => {
    let root = render();
    // 未预览：清理按钮禁用 + 未预览徽标
    const cleanBtn = buttonByText(root, "memoryCleanupPro.clean")!;
    expect(cleanBtn.props.isDisabled).toBe(true);
    expect(texts(root)).toContain("memoryCleanupPro.notPreviewed");

    root = await preview(root);
    expect(h.invoke).toHaveBeenCalledWith("get_memory_trim_targets");

    const boxes = byType(root, "Checkbox");
    expect(boxes).toHaveLength(3);
    const selfBox = checkboxByPid(root, 100)!;
    expect(selfBox.props.isDisabled).toBe(true);
    expect(selfBox.props.isChecked).toBe(true);
    expect(checkboxByPid(root, 200)!.props.isChecked).toBe(false);
    expect(buttonByText(root, "memoryCleanupPro.clean")!.props.isDisabled).toBe(false);
    // 预览徽标 = 本程序 1 个（尚无勾选）
    expect(h.t).toHaveBeenCalledWith("memoryCleanupPro.previewCount", { n: 1 });
  });

  it("搜索大小写不敏感；无匹配显示空态", async () => {
    let root = await preview(root0());
    const input = byType(root, "Input")[0];

    (input.props.onChange as (e: unknown) => void)({ target: { value: "CODE" } });
    root = render();
    const boxes = byType(root, "Checkbox");
    expect(boxes).toHaveLength(1);
    expect(collectText(boxes[0])).toContain("Code.exe");

    (byType(root, "Input")[0].props.onChange as (e: unknown) => void)({ target: { value: "zzz" } });
    root = render();
    expect(byType(root, "Checkbox")).toHaveLength(0);
    expect(texts(root)).toContain("memoryCleanupPro.empty");

    // 清空查询恢复全量
    (byType(root, "Input")[0].props.onChange as (e: unknown) => void)({ target: { value: "  " } });
    root = render();
    expect(byType(root, "Checkbox")).toHaveLength(3);
  });

  it("勾选/取消勾选更新统计数与清理参数", async () => {
    let root = await preview(root0());
    const box = checkboxByPid(root, 200)!;
    (box.props.onChange as (e: unknown) => void)({ target: { checked: true } });
    root = render();
    expect(h.t).toHaveBeenCalledWith("memoryCleanupPro.previewCount", { n: 2 });

    await (buttonByText(root, "memoryCleanupPro.clean")!.props.onClick as () => Promise<void>)();
    expect(h.invoke).toHaveBeenCalledWith("trim_memory_selected_pids", { pids: [200] });

    // 取消勾选后统计回落
    (checkboxByPid(root, 200)!.props.onChange as (e: unknown) => void)({ target: { checked: false } });
    root = render();
    expect(h.t).toHaveBeenCalledWith("memoryCleanupPro.previewCount", { n: 1 });
  });

  it("全选/清空全按钮操作勾选集合，全选不把本程序计入重复统计", async () => {
    let root = await preview(root0());
    await (buttonByText(root, "memoryCleanupPro.selectAll")!.props.onClick as () => Promise<void>)();
    root = render();
    expect(checkboxByPid(root, 200)!.props.isChecked).toBe(true);
    expect(checkboxByPid(root, 300)!.props.isChecked).toBe(true);
    // 修复后口径：本程序自己总是被清理（固定计 1），全选只勾「其他进程」2 个，
    // 1 + 2 = 3；修复前全选把 is_self 的 PID 也算进 selected，1 + 3 = 4（自身重复计数）。
    expect(h.t).toHaveBeenCalledWith("memoryCleanupPro.previewCount", { n: 3 });

    // 清理参数同样不重复传自身 PID（自身由后端隐式清理，重复传会重复统计释放量）
    await (buttonByText(root, "memoryCleanupPro.clean")!.props.onClick as () => Promise<void>)();
    expect(h.invoke).toHaveBeenCalledWith("trim_memory_selected_pids", { pids: [200, 300] });

    await (buttonByText(root, "memoryCleanupPro.clearAll")!.props.onClick as () => Promise<void>)();
    root = render();
    expect(checkboxByPid(root, 200)!.props.isChecked).toBe(false);
    expect(checkboxByPid(root, 300)!.props.isChecked).toBe(false);
    expect(checkboxByPid(root, 100)!.props.isChecked).toBe(true); // 本程序不受清空影响
  });

  it("只清本程序：隐藏列表、统计固定 1、清理参数为空 PID 列表", async () => {
    let root = await preview(root0());
    const selfSwitch = byType(root, "Switch")[0]; // 第一个是 selfOnly 开关
    (selfSwitch.props.onChange as (e: unknown) => void)({ target: { checked: true } });
    root = render();
    expect(byType(root, "Checkbox")).toHaveLength(0); // 列表隐藏
    expect(h.t).toHaveBeenCalledWith("memoryCleanupPro.previewCount", { n: 1 });

    await (buttonByText(root, "memoryCleanupPro.clean")!.props.onClick as () => Promise<void>)();
    expect(h.invoke).toHaveBeenCalledWith("trim_memory_selected_pids", { pids: [] });
  });
});

describe("执行清理 runClean", () => {
  it("成功后显示后端消息并重新拉取状态", async () => {
    let root = await preview(root0());
    (checkboxByPid(root, 300)!.props.onChange as (e: unknown) => void)({ target: { checked: true } });
    root = render();
    h.invoke.mockClear();

    await (buttonByText(root, "memoryCleanupPro.clean")!.props.onClick as () => Promise<void>)();
    root = render();

    expect(h.invoke).toHaveBeenCalledWith("trim_memory_selected_pids", { pids: [300] });
    expect(texts(root)).toContain("已释放 256 MB");
    // 清理后刷新三类状态
    const cmds = h.invoke.mock.calls.map((c) => c[0]);
    expect(cmds).toEqual(
      expect.arrayContaining(["get_detailed_memory_status", "get_memory_list_sizes", "get_self_memory_usage"])
    );
  });

  it("后端报错显示错误文本，按钮恢复可用", async () => {
    let root = await preview(root0());
    h.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "trim_memory_selected_pids") throw new Error("boom");
      return undefined;
    });

    const btn = buttonByText(root, "memoryCleanupPro.clean")!;
    await (btn.props.onClick as () => Promise<void>)();
    root = render();

    expect(texts(root).some((s) => s.includes("Error: boom"))).toBe(true);
    expect(buttonByText(root, "memoryCleanupPro.clean")!.props.isLoading).toBe(false);
  });
});

describe("自动清理开关 toggleAuto", () => {
  it("开启走 start_auto_clean 并带固定配置，关闭走 stop_auto_clean", async () => {
    const root = render();
    const autoSwitch = byType(root, "Switch")[1]; // 第二个是自动清理开关

    await (autoSwitch.props.onChange as (e: unknown) => Promise<void>)({ target: { checked: true } });
    expect(h.invoke).toHaveBeenCalledWith("start_auto_clean", {
      config: { enabled: true, interval_seconds: 300, threshold_mb: 12288, clean_type: "working_set" },
    });

    await (autoSwitch.props.onChange as (e: unknown) => Promise<void>)({ target: { checked: false } });
    expect(h.invoke).toHaveBeenCalledWith("stop_auto_clean");
  });

  it("开启失败回滚为关闭态并显示错误", async () => {
    let root = render();
    h.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "start_auto_clean") throw new Error("denied");
      return undefined;
    });
    const autoSwitch = byType(root, "Switch")[1];
    await (autoSwitch.props.onChange as (e: unknown) => Promise<void>)({ target: { checked: true } });

    root = render();
    expect(texts(root)).toContain("memoryCleanupPro.autoOff"); // 回滚后徽标仍是关闭
    expect(texts(root).some((s) => s.includes("Error: denied"))).toBe(true);
  });
});

describe("导航与布局", () => {
  it("返回按钮调 navigate(-1)", () => {
    const root = render();
    const back = byType(root, "IconButton")[0];
    (back.props.onClick as () => void)();
    expect(h.navigate).toHaveBeenCalledWith(-1);
  });

  it("navPosition=top 时内容区高度换算不同", () => {
    h.navPosition = "top";
    const root = render();
    expect(byType(root, "Box")[0].props.minH).toBe("calc(100vh - 152px)");

    h.navPosition = "side";
    const root2 = render();
    expect(byType(root2, "Box")[0].props.minH).toBe("calc(100vh - 88px)");
  });
});
