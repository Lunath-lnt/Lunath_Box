import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => {
  const hooks = {
    slots: [] as Array<{ value: unknown }>,
    cursor: 0,
    effects: [] as Array<() => void | (() => void)>,
  };
  const state = {
    menuItems: [] as unknown[],
    pcItems: [] as unknown[],
    drives: [] as unknown[],
  };
  return {
    hooks,
    state,
    t: vi.fn((key: string) => key),
    toast: vi.fn(),
    invoke: vi.fn(),
    navigate: vi.fn(),
  };
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useState: (init: unknown) => {
      const i = h.hooks.cursor++;
      if (!h.hooks.slots[i]) {
        h.hooks.slots[i] = {
          value: typeof init === "function" ? (init as () => unknown)() : init,
        };
      }
      const slot = h.hooks.slots[i];
      const set = (v: unknown) => {
        slot.value =
          typeof v === "function" ? (v as (prev: unknown) => unknown)(slot.value) : v;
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
  Flex: "Flex",
  Text: "Text",
  Heading: "Heading",
  VStack: "VStack",
  HStack: "HStack",
  Input: "Input",
  Button: "Button",
  Tab: "Tab",
  TabList: "TabList",
  TabPanel: "TabPanel",
  TabPanels: "TabPanels",
  Tabs: "Tabs",
  Spinner: "Spinner",
  Table: "Table",
  Thead: "Thead",
  Tbody: "Tbody",
  Tr: "Tr",
  Th: "Th",
  Td: "Td",
  IconButton: "IconButton",
  Tooltip: "Tooltip",
  Badge: "Badge",
  Image: "Image",
  useColorModeValue: (light: unknown) => light,
}));

vi.mock("lucide-react", () => ({
  Ban: "Ban",
  RotateCcw: "RotateCcw",
  RefreshCw: "RefreshCw",
  ArrowLeft: "ArrowLeft",
  HardDrive: "HardDrive",
  Lock: "Lock",
}));

vi.mock("@/components/ui/dynamic-island", () => ({
  useDynamicIsland: () => h.toast,
}));
vi.mock("@/components/special/liquid-glass-button", () => ({
  LiquidGlassButton: "LiquidGlassButton",
}));
vi.mock("@/components/special/liquid-glass-card", () => ({
  LiquidGlassCard: "LiquidGlassCard",
}));
vi.mock("@/components/context-guard-panel", () => ({
  default: "ContextGuardPanel",
}));
vi.mock("@/contexts/background-context", () => ({
  useBackground: () => ({ liquidGlassEnabled: false }),
}));
vi.mock("@/contexts/theme-color-context", () => ({
  useThemeColor: () => ({
    config: { primaryColor: "#123456" },
    getContrastTextColor: () => "#ffffff",
  }),
}));
vi.mock("@/hooks/use-adaptive-text-color", () => ({
  useAdaptiveTextColor: () => ({ text: "#000000", shadow: "none" }),
}));
vi.mock("react-router-dom", () => ({ useNavigate: () => h.navigate }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: h.t, i18n: { language: "zh" } }),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => h.invoke(...args),
}));

import ContextMenuManagerPage from "./ContextMenuManagerPage";

interface El {
  type: unknown;
  props: Record<string, unknown>;
}

function render(): El {
  h.hooks.cursor = 0;
  h.hooks.effects = [];
  return ContextMenuManagerPage() as unknown as El;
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

const byType = (root: El, type: string) =>
  [...walk(root)].filter((el) => el.type === type);

const texts = (root: El) => collectText(root);

const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
};

async function mountWith(items: unknown[]) {
  h.state.menuItems = items;
  h.state.pcItems = [];
  h.state.drives = [];
  render();
  for (const effect of [...h.hooks.effects]) effect();
  await flush();
  return render();
}

const packagedItem = {
  name: "Qoder",
  verb: "{11111111-2222-3333-4444-555555555555}",
  command: "qoder_context.dll",
  hive: "HKLM",
  category: "uwp",
  reg_path:
    "Software\\Classes\\PackagedCom\\Package\\Qoder_1.0_x64__abc\\Class",
  icon: "",
  is_hidden: false,
  kind: "packaged",
  read_only: false,
  read_only_reason: "",
};

const hiddenPackagedItem = {
  ...packagedItem,
  is_hidden: true,
};

const classicVerbItem = {
  name: "通过 Qoder 打开",
  verb: "Qoder",
  command: "qoder.exe %1",
  hive: "HKCU",
  category: "file",
  reg_path: "Software\\Classes\\*\\shell",
  icon: "",
  is_hidden: false,
  kind: "verb",
  read_only: false,
  read_only_reason: "",
};

beforeEach(() => {
  h.hooks.slots.length = 0;
  h.hooks.cursor = 0;
  h.hooks.effects.length = 0;
  h.t.mockClear();
  h.toast.mockClear();
  h.navigate.mockClear();
  h.invoke.mockReset();
  h.invoke.mockImplementation((command: string) => {
    if (command === "scan_context_menu_items") {
      return Promise.resolve(h.state.menuItems);
    }
    if (command === "scan_this_pc_items") {
      return Promise.resolve(h.state.pcItems);
    }
    if (command === "scan_drives") {
      return Promise.resolve(h.state.drives);
    }
    return Promise.resolve(true);
  });
});

describe("ContextMenuManagerPage 右键菜单来源与保护", () => {
  it("打包应用条目可直接禁用并恢复（不再锁定）", async () => {
    let root = await mountWith([packagedItem]);
    const allText = texts(root);

    expect(allText).toContain("contextMenu.kind.packaged");
    expect(allText).toContain("HKLM");

    const buttons = byType(root, "IconButton");
    const lockButton = buttons.find((button) =>
      String(button.props["aria-label"]).includes("contextMenu.readOnlyAction")
    );
    expect(lockButton).toBeFalsy();

    const hideButton = buttons.find(
      (button) => button.props["aria-label"] === "contextMenu.hide"
    );
    expect(hideButton).toBeTruthy();
    expect(hideButton?.props.isDisabled).toBeFalsy();

    (hideButton?.props.onClick as () => void)();
    await flush();
    expect(h.invoke).toHaveBeenCalledWith("hide_context_menu_item", {
      item: packagedItem,
    });

    // 已隐藏状态：展示恢复按钮
    root = await mountWith([hiddenPackagedItem]);
    const restoreButton = byType(root, "IconButton").find(
      (button) => button.props["aria-label"] === "contextMenu.restore"
    );
    expect(restoreButton).toBeTruthy();
    (restoreButton?.props.onClick as () => void)();
    await flush();
    expect(h.invoke).toHaveBeenCalledWith("restore_context_menu_item", {
      item: hiddenPackagedItem,
    });
  });

  it("普通 HKCU verb 仍可隐藏并恢复", async () => {
    let root = await mountWith([classicVerbItem]);
    let hideButton = byType(root, "IconButton").find(
      (button) => button.props["aria-label"] === "contextMenu.hide"
    );
    expect(hideButton).toBeTruthy();
    expect(hideButton?.props.isDisabled).toBeFalsy();

    (hideButton?.props.onClick as () => void)();
    await flush();
    root = render();

    expect(h.invoke).toHaveBeenCalledWith("hide_context_menu_item", {
      item: classicVerbItem,
    });
    expect(texts(root)).toContain("contextMenu.hidden");

    const restoreButton = byType(root, "IconButton").find(
      (button) => button.props["aria-label"] === "contextMenu.restore"
    );
    expect(restoreButton).toBeTruthy();
    (restoreButton?.props.onClick as () => void)();
    await flush();
    root = render();

    expect(h.invoke).toHaveBeenCalledWith("restore_context_menu_item", {
      item: { ...classicVerbItem, is_hidden: true },
    });
    expect(
      byType(root, "IconButton").some(
        (button) => button.props["aria-label"] === "contextMenu.hide"
      )
    ).toBe(true);
  });

  it("搜索可匹配 Windows 11 程序级来源标签", async () => {
    let root = await mountWith([packagedItem, classicVerbItem]);
    const menuSearch = byType(root, "Input")[0];
    (menuSearch.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "Windows 11" },
    });
    root = render();

    const allText = texts(root);
    expect(allText).toContain("Qoder");
    expect(allText).not.toContain("通过 Qoder 打开");
  });
});
