import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ fetchBox: vi.fn() }));
vi.mock("@/lib/site", () => ({ fetchBox: h.fetchBox }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: vi.fn() }));
vi.mock("react-router-dom", () => ({ useNavigate: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: vi.fn() }));
vi.mock("@/components/ui/dynamic-island", () => ({ useDynamicIsland: vi.fn() }));
vi.mock("@/lib/store", () => ({ store: {} }));
vi.mock("@/contexts/app-startup-context", () => ({ useAppStartup: vi.fn() }));

import { fetchMirrorUrl } from "./update-context";

beforeEach(() => h.fetchBox.mockReset());

describe("云更新镜像选择", () => {
  it("同名资产缺失时不得退而下载任意版本", async () => {
    h.fetchBox.mockResolvedValue({
      json: async () => ({
        mirrors: [{ url: "https://example.com/Lunath_Box_13.0.0.exe" }],
        exe_url: "https://example.com/Lunath_Box_13.0.0.exe",
      }),
    });
    await expect(fetchMirrorUrl("Lunath_Box_13.0.1.exe")).resolves.toBeNull();
  });

  it("无文件名后缀的主链只接受配置声明的同一安装包", async () => {
    h.fetchBox.mockResolvedValue({
      json: async () => ({
        exe_url: "https://dl.lunath.top:8445/lzyyx/lunathbox1301",
        mirrors: [{ url: "https://gitcode.com/releases/Lunath_Box_13.0.1.exe" }],
        asset_name: "Lunath_Box_13.0.1.exe",
      }),
    });
    await expect(fetchMirrorUrl("Lunath_Box_13.0.1.exe")).resolves.toBe(
      "https://dl.lunath.top:8445/lzyyx/lunathbox1301",
    );
  });

  it("只返回与资产文件名一致的 HTTPS 镜像", async () => {
    h.fetchBox.mockResolvedValue({
      json: async () => ({
        mirrors: [
          { url: "http://example.com/Lunath_Box_13.0.1.exe" },
          { url: "https://example.com/Lunath_Box_13.0.1.exe" },
        ],
      }),
    });
    await expect(fetchMirrorUrl("Lunath_Box_13.0.1.exe")).resolves.toBe(
      "https://example.com/Lunath_Box_13.0.1.exe",
    );
  });
});
