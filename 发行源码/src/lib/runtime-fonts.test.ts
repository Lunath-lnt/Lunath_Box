import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  convertFileSrc: vi.fn((path: string) => `asset://localhost/${path}`),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => h.invoke(...args),
  convertFileSrc: (path: string) => h.convertFileSrc(path),
}));

beforeEach(() => {
  h.invoke.mockReset();
  h.convertFileSrc.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("runtime fonts", () => {
  it("demo 构建注入 /demo/fonts/* 的 @font-face，不调用 Tauri 资源接口", async () => {
    const appended: Array<{ id: string; textContent: string }> = [];
    vi.stubGlobal("document", {
      createElement: () => ({ id: "", textContent: "" }),
      head: { appendChild: (el: { id: string; textContent: string }) => appended.push(el) },
    });
    vi.stubEnv("VITE_DEMO_BUILD", "true");
    vi.stubEnv("BASE_URL", "/demo/");
    vi.resetModules();

    const mod = await import("./runtime-fonts");
    await mod.installRuntimeFonts();

    expect(h.invoke).not.toHaveBeenCalled();
    expect(appended).toHaveLength(1);
    expect(appended[0].id).toBe("lunath-runtime-fonts");
    expect(appended[0].textContent).toContain('url("/demo/fonts/Sinter-Regular.otf")');
    expect(appended[0].textContent).toContain('url("/demo/fonts/MiSansVF.ttf")');
    expect(appended[0].textContent.match(/@font-face/g)).toHaveLength(4);
  });

  it("桌面端继续通过 Tauri 资源协议注册字体", async () => {
    const appended: Array<{ id: string; textContent: string }> = [];
    vi.stubGlobal("document", {
      createElement: () => ({ id: "", textContent: "" }),
      head: { appendChild: (el: { id: string; textContent: string }) => appended.push(el) },
    });
    h.invoke.mockResolvedValue("C:\\Program Files\\Lunath Box\\fonts\\MiSansVF.ttf");
    vi.stubEnv("VITE_DEMO_BUILD", "false");
    vi.resetModules();

    const mod = await import("./runtime-fonts");
    await mod.installRuntimeFonts();

    expect(h.invoke).toHaveBeenCalledTimes(4);
    expect(appended).toHaveLength(1);
    expect(appended[0].textContent).toContain("asset://localhost/C:\\Program Files\\Lunath Box\\fonts\\MiSansVF.ttf");
    expect(appended[0].textContent).toContain('format("truetype")');
  });
});
