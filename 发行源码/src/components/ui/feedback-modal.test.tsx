import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { APP_VERSION } from "@/lib/app-version";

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
    "form",
    "placeholder",
    "value",
    "maxLength",
    "autoComplete",
    "role",
    "aria-label",
    "aria-live",
    "disabled",
    "onClick",
    "onSubmit",
    "onChange",
  ]);
  const clean = (props: Record<string, unknown>) => {
    const { children, ...rest } = props;
    const htmlProps = Object.fromEntries(
      Object.entries(rest).filter(
        ([key]) => keep.has(key) || key.startsWith("data-") || key.startsWith("aria-"),
      ),
    );
    return { children, htmlProps };
  };
  const Box = ({ children, ...props }: Record<string, unknown>) => {
    const cleanProps = clean(props);
    return React.createElement("div", cleanProps.htmlProps, children as React.ReactNode);
  };
  const Text = ({ children, ...props }: Record<string, unknown>) => {
    const cleanProps = clean(props);
    return React.createElement("span", cleanProps.htmlProps, children as React.ReactNode);
  };
  const Button = ({ children, ...props }: Record<string, unknown>) => {
    const cleanProps = clean(props);
    return React.createElement("button", cleanProps.htmlProps, children as React.ReactNode);
  };
  const Input = React.forwardRef<HTMLInputElement, Record<string, unknown>>((props, ref) => {
    const cleanProps = clean(props);
    return React.createElement("input", { ...cleanProps.htmlProps, ref });
  });
  const Textarea = React.forwardRef<HTMLTextAreaElement, Record<string, unknown>>((props, ref) => {
    const cleanProps = clean(props);
    return React.createElement("textarea", { ...cleanProps.htmlProps, ref });
  });
  const Select = ({ children, ...props }: Record<string, unknown>) => {
    const cleanProps = clean(props);
    return React.createElement("select", cleanProps.htmlProps, children as React.ReactNode);
  };
  const Modal = ({ isOpen, children }: { isOpen: boolean; children?: React.ReactNode }) =>
    isOpen ? React.createElement("div", { "data-testid": "feedback-modal" }, children) : null;

  return {
    Box,
    Button,
    FormControl: Box,
    FormErrorMessage: ({ children }: { children?: React.ReactNode }) =>
      React.createElement("span", { role: "alert" }, children),
    FormLabel: ({ children }: { children?: React.ReactNode }) =>
      React.createElement("label", null, children),
    HStack: Box,
    Input,
    Modal,
    ModalBody: Box,
    ModalCloseButton: ({ "aria-label": ariaLabel }: { "aria-label"?: string }) =>
      React.createElement("button", { "aria-label": ariaLabel }, "x"),
    ModalContent: ({ children }: { children?: React.ReactNode }) =>
      React.createElement("section", { role: "dialog" }, children),
    ModalFooter: Box,
    ModalHeader: ({ children }: { children?: React.ReactNode }) =>
      React.createElement("h2", null, children),
    ModalOverlay: () => React.createElement("div", { "data-testid": "overlay" }),
    Select,
    Text,
    Textarea,
    VStack: Box,
    useColorModeValue: (light: unknown) => light,
  };
});

vi.mock("@/components/special/custom-select", () => ({
  CustomSelect: ({ value, options }: { value: string; options: Array<{ value: string; label: string }> }) => (
    <div role="combobox" aria-label="custom-select">
      {options.find((option) => option.value === value)?.label ?? value}
    </div>
  ),
}));

import { FeedbackModal } from "./feedback-modal";

describe("内置问题反馈弹窗", () => {
  it("关闭时不渲染弹窗，打开时渲染表单、自动版本号和关闭入口", () => {
    const closed = renderToStaticMarkup(<FeedbackModal isOpen={false} onClose={() => {}} />);
    expect(closed).toBe("");

    const opened = renderToStaticMarkup(<FeedbackModal isOpen onClose={() => {}} />);
    expect(opened).toContain('data-testid="feedback-modal"');
    expect(opened).toContain("feedback.title");
    expect(opened).toContain("feedback.versionLabel");
    expect(opened).toContain("feedback.versionAuto");
    expect(opened).toContain(APP_VERSION);
    expect(opened).toContain("feedback.submit");
    expect(opened).toContain("feedback.cancel");
    expect(opened).toContain("feedback.antiAbuse");
    expect(opened).toContain('aria-label="feedback.close"');
  });
});
