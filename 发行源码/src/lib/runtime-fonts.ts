import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { IS_DEMO_BUILD } from "@/lib/build-flags";

/**
 * 从安装目录 resources/fonts 注入自定义字体。
 *
 * 字体合计 34MB，若打进 dist 会被 tauri-codegen 内嵌进二进制，release 编译的
 * rustc 峰值多出约 0.9GB，超出本机 85% 内存红线。字体文件改由安装包随
 * resources/fonts 分发，运行时通过资源协议加载，功能与字重不变。
 */
const FONTS: { family: string; file: string; format: string }[] = [
  { family: "Sinter-Regular", file: "fonts/Sinter-Regular.otf", format: "opentype" },
  { family: "MiSans", file: "fonts/MiSansVF.ttf", format: "truetype" },
  { family: "AiDianFengYaHei", file: "fonts/AiDianFengYaHei.ttf", format: "truetype" },
  { family: "Cubic", file: "fonts/Cubic.ttf", format: "truetype" },
];

let installed = false;

function injectFontRules(rules: string[]) {
  if (rules.length === 0) return;
  const style = document.createElement("style");
  style.id = "lunath-runtime-fonts";
  style.textContent = rules.join("\n");
  document.head.appendChild(style);
}

export async function installRuntimeFonts(): Promise<void> {
  if (installed) return;
  installed = true;
  try {
    // 官网演示站没有 Tauri 资源协议，字体文件作为 /demo/fonts/* 静态资源随站部署。
    if (IS_DEMO_BUILD) {
      const base = import.meta.env.BASE_URL.endsWith("/")
        ? import.meta.env.BASE_URL
        : `${import.meta.env.BASE_URL}/`;
      const rules = FONTS.map(
        (font) =>
          `@font-face{font-family:"${font.family}";src:url("${base}${font.file}") format("${font.format}");font-weight:normal;font-style:normal;font-display:swap;}`,
      );
      injectFontRules(rules);
      return;
    }

    const rules: string[] = [];
    for (const font of FONTS) {
      const path = await invoke<string | null>("get_resource_file", { rel: font.file });
      if (!path) continue;
      rules.push(
        `@font-face{font-family:"${font.family}";src:url("${convertFileSrc(path)}") format("${font.format}");font-weight:normal;font-style:normal;font-display:swap;}`,
      );
    }
    injectFontRules(rules);
  } catch {
    // 字体加载失败时回退到系统字体，不影响主流程
  }
}
