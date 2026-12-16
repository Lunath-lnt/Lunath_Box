import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

// 演示构建部署在官网的 /demo/ 子路径下，必须用相对 base，
// 否则产物里的 /assets/xxx 绝对路径会在 /demo/ 下解析成站点根目录的
// /assets/xxx，直接 404（页面白屏 + 一串 404）。
// 桌面端构建仍然用默认的 "/"。
export default defineConfig(async ({ mode }) => {
  // vite 的 --mode demo 只把 .env.demo 注入到 import.meta.env，
  // 不会写进 process.env，所以这里必须用 mode 判断，不能读 process.env。
  const DEMO_BUILD = mode === "demo";

  return {
    plugins: [
      react({
        jsxImportSource: "@emotion/react",
        babel: {
          plugins: ["@emotion/babel-plugin"],
        },
      }),
    ],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    clearScreen: false,
    // 用绝对 base "/demo/"（不是 "./"）：深链接如 /demo/optimize/storage-clean
    // 用相对路径会把资源解析成 /demo/optimize/assets/xxx（404，页面报
    // "MIME type text/html"）。绝对 base 与路由的 basename "/demo" 对齐。
    base: DEMO_BUILD ? "/demo/" : "/",
    build: {
      // 默认 4KB 以下内联成 base64。工具图标重采样后大多落在 2-4KB，
      // 全被塞进主包（index.js 反而涨了 117KB）。它们本来就是 eager 引入的，
      // 落成独立文件让 WebView 并行取更划算，主包也回到原来的体积。
      assetsInlineLimit: 1024,
    },
    server: {
      port: 3000,
      host: "127.0.0.1",
      strictPort: true,
      watch: {
        ignored: ["**/src-tauri/**"],
      },
    },
  };
});
