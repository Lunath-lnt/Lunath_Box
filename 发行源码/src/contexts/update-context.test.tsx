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

import { buildInstallUpdateArgs, fetchMirrorUrl } from "./update-context";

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
        exe_url: "https://dl.lunath.cn/lzyyx/lunathbox1301",
        mirrors: [{ url: "https://gitcode.com/releases/Lunath_Box_13.0.1.exe" }],
        asset_name: "Lunath_Box_13.0.1.exe",
      }),
    });
    await expect(fetchMirrorUrl("Lunath_Box_13.0.1.exe")).resolves.toBe(
      "https://dl.lunath.cn/lzyyx/lunathbox1301",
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

describe("更新安装参数", () => {
  it("携带大小与 SHA-256 供后端启动前二次校验", () => {
    const sha256 = "a".repeat(64);
    expect(
      buildInstallUpdateArgs("C:\\Users\\demo\\AppData\\Local\\LunathBox\\updates\\Lunath.exe", {
        expectedSize: 123456,
        expectedSha256: sha256,
      }),
    ).toEqual({
      filePath: "C:\\Users\\demo\\AppData\\Local\\LunathBox\\updates\\Lunath.exe",
      expectedSize: 123456,
      expectedSha256: sha256,
    });
  });

  it("忽略无效大小且无元数据时只传路径", () => {
    expect(buildInstallUpdateArgs("Lunath.exe", { expectedSize: 0 })).toEqual({
      filePath: "Lunath.exe",
    });
    expect(
      buildInstallUpdateArgs("Lunath.exe", { expectedSize: Number.NaN }),
    ).toEqual({ filePath: "Lunath.exe" });
  });
});
