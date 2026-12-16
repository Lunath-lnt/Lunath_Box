import React from "react";
import ReactDOM from "react-dom/client";
import { ChakraProvider, extendTheme } from "@chakra-ui/react";
import App from "./App";
import "./i18n";
import "./App.css";

const theme = extendTheme({
  styles: {
    global: {
      body: {
        bg: "#0a0a0a",
        color: "#ffffff",
      },
    },
  },
  colors: {
    brand: {
      50: "#eff6ff",
      100: "#dbeafe",
      200: "#bfdbfe",
      300: "#93c5fd",
      400: "#60a5fa",
      500: "#3b82f6",
      600: "#2563eb",
      700: "#1d4ed8",
      800: "#1e40af",
      900: "#1e3a8a",
    },
  },
  config: {
    initialColorMode: "dark",
    useSystemColorMode: false,
  },
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ChakraProvider theme={theme}>
      <App />
    </ChakraProvider>
  </React.StrictMode>
);

// 首屏挂载并画出第一帧后通知 Rust 显示窗口（窗口创建时是隐藏的，避免 WebView2 初始化期间白屏）
const notifyReady = () => {
  import("@tauri-apps/api/core")
    .then(({ invoke }) => invoke("uninstaller_frontend_ready").catch(() => {}))
    .catch(() => {});
};
requestAnimationFrame(() => requestAnimationFrame(notifyReady));
window.setTimeout(notifyReady, 150);
