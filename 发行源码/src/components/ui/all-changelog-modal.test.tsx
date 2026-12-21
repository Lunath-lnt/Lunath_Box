import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock("@chakra-ui/react", async () => {
  const React = await import("react");
  const keep = new Set([
    "id",
    "name",
    "type",
    "placeholder",
    "value",
    "role",
    "aria-label",
    "aria-live",
    "disabled",
    "onClick",
    "onChange",
  ]);
  const clean = (props: Record<string, unknown>) => {
    const { children, ...rest } = props;
    return {
      children,
      htmlProps: Object.fromEntries(
        Object.entries(rest).filter(([key]) => keep.has(key) || key.startsWith("data-")),
      ),
    };
  };
  const Box = ({ children, ...props }: Record<string, unknown>) => {
    const { children: child, htmlProps } = clean({ children, ...props });
    return React.createElement("div", htmlProps, child as React.ReactNode);
  };
  const Text = ({ children, ...props }: Record<string, unknown>) => {
    const { children: child, htmlProps } = clean({ children, ...props });
    return React.createElement("span", htmlProps, child as React.ReactNode);
  };
  const Button = ({ children, ...props }: Record<string, unknown>) => {
    const { children: child, htmlProps } = clean({ children, ...props });
    return React.createElement("button", htmlProps, child as React.ReactNode);
  };
  const Input = (props: Record<string, unknown>) => {
    const { htmlProps } = clean(props);
    return React.createElement("input", htmlProps);
  };
  const Select = ({ children, ...props }: Record<string, unknown>) => {
    const { children: child, htmlProps } = clean({ children, ...props });
    return React.createElement("select", htmlProps, child as React.ReactNode);
  };
  const Modal = ({ isOpen, children }: { isOpen: boolean; children?: React.ReactNode }) =>
    isOpen ? React.createElement("div", { "data-testid": "all-changelog-modal" }, children) : null;

  return {
    Box,
    Button,
    Flex: Box,
    HStack: Box,
    IconButton: ({ "aria-label": ariaLabel }: { "aria-label"?: string }) =>
      React.createElement("button", { "aria-label": ariaLabel }, "i"),
    Input,
    InputGroup: Box,
    InputLeftElement: () => null,
    InputRightElement: Box,
    Modal,
    ModalBody: Box,
    ModalCloseButton: ({ "aria-label": ariaLabel }: { "aria-label"?: string }) =>
      React.createElement("button", { "aria-label": ariaLabel }, "x"),
    ModalContent: ({ children }: { children?: React.ReactNode }) =>
      React.createElement("section", { role: "dialog" }, children),
    ModalHeader: ({ children }: { children?: React.ReactNode }) =>
      React.createElement("h2", null, children),
    ModalOverlay: () => null,
    Select,
    Spinner: () => React.createElement("span", { role: "status" }, "loading"),
    Switch: () => React.createElement("input", { type: "checkbox" }),
    Text,
    VStack: Box,
    useColorModeValue: (light: unknown) => light,
  };
});

vi.mock("@/contexts/theme-color-context", () => ({
  useThemeColor: () => ({
    getActiveColor: () => "#14b8a6",
    getContrastTextColor: () => "#ffffff",
    getHoverColor: () => "#0d9488",
  }),
}));

vi.mock("@/components/changelog-groups", () => ({
  ChangelogGroups: () => null,
}));

vi.mock("@/components/special/custom-select", () => ({
  CustomSelect: ({ value, options }: { value: string; options: Array<{ value: string; label: string }> }) => (
    <div role="combobox" aria-label="custom-select">
      {options.find((option) => option.value === value)?.label ?? value}
    </div>
  ),
}));

vi.mock("@/lib/changelog", () => ({
  fallbackBody: () => "",
  filterChangelogEntries: () => [],
  fetchChangelog: vi.fn(async () => []),
  formatChangelogVersion: (version: string) => `v${String(version).replace(/^v+/i, "")}`,
  normalizeChangelogVersion: (version: string) => String(version).replace(/^v+/i, ""),
  preferredChangelogVersion: () => "",
  resolveGroups: () => [],
}));

vi.mock("@/lib/app-version", () => ({
  APP_VERSION: "13.4.0",
}));

vi.mock("react-icons/lu", () => ({
  LuHistory: () => null,
  LuRefreshCw: () => null,
}));

import { AllChangelogModal } from "./all-changelog-modal";

describe("全量更新日志弹窗", () => {
  it("关闭时不渲染，打开时提供标题、版本选择、加载态与关闭入口", () => {
    const closed = renderToStaticMarkup(
      <AllChangelogModal isOpen={false} onClose={() => {}} />,
    );
    expect(closed).toBe("");

    const opened = renderToStaticMarkup(
      <AllChangelogModal isOpen onClose={() => {}} />,
    );
    expect(opened).toContain('data-testid="all-changelog-modal"');
    expect(opened).toContain('role="dialog"');
    expect(opened).toContain("settings.aboutSettings.allChangelogTitle");
    expect(opened).toContain("settings.aboutSettings.allChangelogLoading");
    expect(opened).toContain("settings.aboutSettings.allChangelogRefresh");
    expect(opened).toContain("settings.aboutSettings.allChangelogSearch");
    expect(opened).toContain("settings.aboutSettings.allChangelogOnlyCurrent");
    expect(opened).toContain('aria-label="settings.aboutSettings.close"');
  });
});
