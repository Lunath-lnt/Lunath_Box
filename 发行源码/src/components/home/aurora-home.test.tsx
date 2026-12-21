import { ChakraProvider } from "@chakra-ui/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/hooks/use-sampling-demand", () => ({ useSamplingDemand: vi.fn() }));

import { AuroraHome } from "./aurora-home";

describe("Aurora 指挥舱首页", () => {
  it("首屏可完整渲染指标、健康时间线空态、建议与八个快捷入口", () => {
    const html = renderToStaticMarkup(
      <ChakraProvider>
        <AuroraHome greeting="早上好" extraContent={<div data-extra="aurora-deck" />} />
      </ChakraProvider>,
    );

    expect(html).toContain("早上好");
    expect(html).toContain("auroraHome.health");
    expect(html).toContain("auroraHome.historyEmptyTitle");
    expect(html).toContain("auroraHome.recommendations");
    expect(html.match(/lunath-aurora-action /g)).toHaveLength(8);
    expect(html.match(/lunath-aurora-metric/g)).toHaveLength(4);
    expect(html).toContain("auroraHome.refreshNow");
    expect(html).toContain("auroraHome.refreshInterval");
    expect(html).toContain('data-extra="aurora-deck"');
  });
});
