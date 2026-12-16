import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workspace = path.resolve(root, "..");
const guide = path.join(workspace, "扩展源码", "傻瓜安装包");

test("傻瓜包完整：教程、说明、3 图、扩展和 4 个启动入口", () => {
  const files = ["图文教程.html", "使用说明.txt", "install.ps1", "open-ext.ps1", "一键准备安装.cmd", "安装扩展.cmd", "打开扩展管理页.cmd", "复制扩展文件夹路径.cmd", "扩展/Lunath_Download_Expand/manifest.json"];
  for (const file of files) assert.ok(fs.statSync(path.join(guide, file)).isFile(), file);
  const html = fs.readFileSync(path.join(guide, "图文教程.html"), "utf8");
  for (const image of ["01-address.png", "02-load-unpacked.png", "03-select-folder.png"]) {
    assert.ok(html.includes("images/" + image));
    assert.deepEqual(fs.readFileSync(path.join(guide, "images", image)), fs.readFileSync(path.join(root, "src-tauri", "tutorial", image)));
    assert.deepEqual(fs.readFileSync(path.join(guide, "images", image)), fs.readFileSync(path.join(root, "src", "assets", "tutorial", image)));
  }
  for (const step of [1, 2, 3, 4, 5]) assert.ok(html.includes('<span class="num">' + step + "</span>"));
  assert.ok(html.includes("Lunath Box"));
  assert.ok(html.includes("LunathDownloadTool"));
});

test("Box 设置页和安装器完成页都有显眼教程入口及后端命令", () => {
  const settings = fs.readFileSync(path.join(root, "src/pages/settings/ExtensionSection.tsx"), "utf8");
  assert.ok(settings.includes("ExtensionGuideModal"));
  assert.ok(settings.includes("settings.extensionSettings.installGuide"));
  const zh = JSON.parse(fs.readFileSync(path.join(root, "src/locales/zh.json"), "utf8"));
  assert.equal(zh.settings.extensionSettings.installGuide, "安装教程");
  const modal = fs.readFileSync(path.join(root, "src/components/special/extension-guide-modal.tsx"), "utf8");
  for (const command of ["extension_prepare_manual", "extension_open_manager", "extension_guide_export", "guide_open_folder"]) assert.ok(modal.includes(command));
  const finish = fs.readFileSync(path.join(root, "installer/src/pages/FinishPage.tsx"), "utf8");
  assert.ok(finish.includes("openExtensionGuide"));
  const bridge = fs.readFileSync(path.join(root, "installer/src/lib/bridge.ts"), "utf8");
  assert.ok(bridge.includes('"open_extension_guide"'));
  const installer = fs.readFileSync(path.join(root, "installer/src-tauri/src/installer.rs"), "utf8");
  assert.ok(installer.includes("浏览器扩展安装教程"));
  const lib = fs.readFileSync(path.join(root, "src-tauri/src/lib.rs"), "utf8");
  for (const command of ["extension_prepare_manual", "extension_open_manager", "extension_guide_export", "guide_open_folder"]) assert.ok(lib.includes("tutorial::" + command));
});

test("payload 脚本使用实际扩展源码路径并强制检查教程，不含旧静默漏包分支", () => {
  const pack = fs.readFileSync(path.join(root, "installer/pack-payload.ps1"), "utf8");
  assert.ok(pack.includes('扩展源码\\傻瓜安装包'));
  assert.ok(pack.includes('浏览器扩展安装教程'));
  assert.ok(pack.includes('浏览器扩展安装教程\\扩展\\Lunath_Download_Expand\\manifest.json'));
  assert.ok(pack.includes('throw "缺少浏览器扩展图文教程'));
  assert.ok(!pack.includes('浏览器扩展\\傻瓜安装包'));
});

test("安装脚本只做准备和教程：无注册表/浏览器自动安装命令", () => {
  const scripts = [path.join(workspace, "扩展源码/install.ps1"), path.join(guide, "install.ps1")];
  for (const file of scripts) {
    const text = fs.readFileSync(file, "utf8");
    assert.ok(!/New-ItemProperty|Set-ItemProperty|ExtensionInstallForcelist|reg(?:\.exe)?\s+add/i.test(text), file);
    assert.ok(!/--load-extension/i.test(text), file);
  }
  for (const file of scripts) {
    const parsed = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "$e=$null;[System.Management.Automation.Language.Parser]::ParseFile('" + file.replaceAll("'", "''") + "',[ref]$null,[ref]$e)|Out-Null;if($e.Count){$e|ForEach-Object{$_.Message};exit 1}"], { encoding: "utf8" });
    assert.equal(parsed.status, 0, parsed.stdout + parsed.stderr);
  }
});

test("隔离复制路径演练：重定向剪贴板，确认不打开浏览器且返回真实 manifest 目录", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "lunath-guide-test-"));
  try {
    const script = path.join(guide, "install.ps1");
    const command = "$c=$null;function Set-Clipboard($Value){$script:c=$Value};. '" + script.replaceAll("'", "''") + "' -PrepareOnly; if($c -ne (Join-Path '" + guide.replaceAll("'", "''") + "' '扩展\\Lunath_Download_Expand')){throw '路径错误'}; if(-not(Test-Path (Join-Path $c 'manifest.json'))){throw 'manifest 缺失'}; Write-Output ('ISOLATED_CLIPBOARD_OK=' + $c)";
    const result = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command], { encoding: "utf8", cwd: temp });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(result.stdout.includes("ISOLATED_CLIPBOARD_OK="));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
