import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig(async () => ({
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
}));
