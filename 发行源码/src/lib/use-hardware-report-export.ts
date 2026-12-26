import { useCallback, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import { useTranslation } from "react-i18next";

/** 硬件报告导出格式：HTML（内置网页）/ Markdown / PNG。 */
export type HardwareReportFormat = "html" | "markdown" | "png";

/** 各格式对应的 Tauri 命令名（与 Rust 端注册保持一致）。 */
export function resolveExportCommand(format: HardwareReportFormat): string {
  switch (format) {
    case "markdown":
      return "export_hardware_report_markdown";
    case "png":
      return "export_hardware_report_png";
    case "html":
    default:
      return "export_hardware_report";
  }
}

/** 各格式的保存对话框过滤器与默认扩展名（纯函数，便于单测）。 */
export function buildSaveOptions(format: HardwareReportFormat) {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  switch (format) {
    case "markdown":
      return {
        filters: [{ name: "Markdown", extensions: ["md"] }],
        defaultPath: `LunathBox-Hardware-Report-${stamp}.md`,
      };
    case "png":
      return {
        filters: [{ name: "PNG", extensions: ["png"] }],
        defaultPath: `LunathBox-Hardware-Report-${stamp}.png`,
      };
    case "html":
    default:
      return {
        filters: [{ name: "HTML", extensions: ["html"] }],
        defaultPath: `LunathBox-Hardware-Report-${stamp}.html`,
      };
  }
}

/**
 * 硬件报告导出 Hook
 *
 * 在硬件信息页面和悬浮框页面共用。
 * 选择格式 → 弹出文件保存对话框 → 调用后端生成 → 写入文件 → toast 反馈。
 */
export function useHardwareReportExport() {
  const toast = useDynamicIsland("file");
  const { t } = useTranslation();
  const [isExporting, setIsExporting] = useState(false);

  const exportReport = useCallback(
    async (format: HardwareReportFormat = "html") => {
      if (isExporting) return;

      try {
        const options = buildSaveOptions(format);
        const path = await save({
          filters: options.filters,
          title: t("hardwareReport.selectPath") || "选择导出位置",
          defaultPath: options.defaultPath,
        });

        if (!path) return; // 用户取消

        setIsExporting(true);
        const toastId = "exporting";
        if (!toast.isActive(toastId)) {
          toast({
            id: toastId,
            title: t("hardwareReport.exporting") || "正在生成报告...",
            status: "loading",
            duration: null,
          });
        }

        const command = resolveExportCommand(format);
        const result = await invoke<string>(command, { path });

        toast.update(toastId, {
          title: t("hardwareReport.exportSuccess") || "报告导出成功",
          description: result,
          status: "success",
          duration: 5000,
          isClosable: true,
        });
      } catch (error) {
        const errorMsg = String(error);
        if (errorMsg.includes("记录器未启动")) {
          toast({
            title: t("hardwareReport.exportFailed") || "导出失败",
            description: t("hardwareReport.recorderNotStarted") || "记录器未启动，请稍后重试",
            status: "error",
            duration: 5000,
            isClosable: true,
          });
        } else {
          toast({
            title: t("hardwareReport.exportFailed") || "导出失败",
            description: errorMsg,
            status: "error",
            duration: 5000,
            isClosable: true,
          });
        }
      } finally {
        setIsExporting(false);
      }
    },
    [isExporting, toast, t]
  );

  return { exportReport, isExporting };
}
