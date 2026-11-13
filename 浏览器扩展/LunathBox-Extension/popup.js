const DEFAULT_PORT = 5217;

const $ = (id) => document.getElementById(id);
const elEnabled = $("enabled");
const elDot = $("dot");
const elStatus = $("statusText");
const elHint = $("statusHint");
const elVer = $("verLine");
const elPort = $("stPort");
const elSeg = $("stSeg");
const elUpdate = $("updateRow");
const elUpdateText = $("updateText");

// 连接状态只分三种：已连接 / 桌面端未运行 / 端口不对
const REASON_TEXT = {
  bridge_unreachable: "桌面端未运行，请先启动 Lunath Box。",
  bridge_port_mismatch: "端口不对，请在高级设置里把端口改回 5217。",
  bridge_not_running: "桌面端未运行，请先启动 Lunath Box。",
  bridge_http_error: "桌面端未运行，请先启动 Lunath Box。",
  bridge_http_404: "端口不对，桌面端版本较旧，请更新桌面端。",
  bridge_http_500: "桌面端未运行，请先启动 Lunath Box。",
  probe_failed: "桌面端未运行，请先启动 Lunath Box。",
};

function renderProbe(r) {
  const currentVersion = (r && r.currentVersion) || "";

  if (r && r.ok) {
    elDot.className = "dot on";
    elStatus.textContent = "已连接 Lunath Box 桌面端";
    elHint.textContent = "网页下载会自动交给桌面端的多线程引擎。";
    elVer.textContent = currentVersion
      ? `扩展 ${currentVersion} · 桌面端 ${r.version || "已连接"}`
      : `扩展 · 桌面端 ${r.version || "已连接"}`;
    elPort.textContent = String(r.port || DEFAULT_PORT);
  } else {
    const reason = (r && r.reason) || "probe_failed";
    elDot.className = "dot warn";
    elStatus.textContent =
      reason === "bridge_port_mismatch" ? "桌面端端口不对" : "桌面端未运行";
    elHint.textContent = REASON_TEXT[reason] || "请先启动 Lunath Box 桌面端后再试。";
    elVer.textContent = currentVersion ? `扩展 ${currentVersion} · 未连接` : "扩展 · 未连接";
    elPort.textContent = String((r && r.port) || DEFAULT_PORT);
  }

  // 是否有新版：云端 /config/extension.json 的版本与本扩展版本比较
  if (elUpdate && elUpdateText) {
    if (r && r.hasUpdate && r.latestVersion) {
      elUpdate.style.display = "flex";
      elUpdateText.textContent = `扩展有新版本 ${r.latestVersion}，请在桌面端设置里下载`;
    } else {
      elUpdate.style.display = "none";
      elUpdateText.textContent = "";
    }
  }
}

async function load() {
  const cfg = await chrome.storage.local.get({
    enabled: true,
    bridgePort: DEFAULT_PORT,
    maxSegments: 0,
  });
  elEnabled.checked = !!cfg.enabled;
  elSeg.textContent = cfg.maxSegments ? String(cfg.maxSegments) : "自动";
  elPort.textContent = String(cfg.bridgePort || DEFAULT_PORT);

  let r = null;
  try {
    r = await chrome.runtime.sendMessage({ type: "probe" });
  } catch (e) {
    r = { ok: false, reason: "probe_failed" };
  }
  renderProbe(r);
}

elEnabled.addEventListener("change", async () => {
  await chrome.storage.local.set({ enabled: elEnabled.checked });
});

$("refresh").addEventListener("click", async () => {
  elStatus.textContent = "正在检测桌面端…";
  await load();
});

$("options").addEventListener("click", () => {
  if (chrome.runtime.openOptionsPage) chrome.runtime.openOptionsPage();
  else window.open("options.html");
});

// "打开桌面端"：用自定义协议唤起已安装的桌面端；没装就跳官网
$("openApp").addEventListener("click", async (e) => {
  e.preventDefault();
  try {
    await chrome.tabs.create({ url: "https://lunath.top:8445/download.html" });
  } catch (err) {
    window.open("https://lunath.top:8445/download.html", "_blank", "noopener");
  }
});

load();
