import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

const eslintConfig = [
  {
    ignores: [
      ".next/**",
      "out/**",
      "node_modules/**",
      "src-tauri/target/**",
      "tools/bin/**",
      "tools/obj/**",
      "next-env.d.ts",
      // 第三方代码，不修改：Chart.js 4.4.1 发行版 / 汽水鉴权 SDK（bdms、sdk-glue）/ React 17 生产构建
      "src-tauri/resources/chart.umd.min.js",
      "src-tauri/resources/qishui-auth/bdms.js",
      "src-tauri/resources/qishui-auth/sdk-glue.js",
      "src-tauri/resources/qishui-auth/react-dom.js",
    ],
  },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    // 自研 CommonJS 运行脚本（node / ELECTRON_RUN_AS_NODE 启动，require 为运行时必需，不改为 import）
    files: [
      "src-tauri/resources/qishui-auth/qishui-decrypt.js",
      "src-tauri/resources/qishui-auth/qishui-signer.js",
    ],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
];

export default eslintConfig;
