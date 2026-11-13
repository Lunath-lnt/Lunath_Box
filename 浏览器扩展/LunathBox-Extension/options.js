const DEFAULT_PORT = 5217;

async function load() {
  const cfg = await chrome.storage.local.get({ bridgePort: DEFAULT_PORT, maxSegments: 0 });
  document.getElementById("bridgePort").value = cfg.bridgePort;
  document.getElementById("maxSegments").value = cfg.maxSegments || 0;
}

document.getElementById("save").addEventListener("click", async () => {
  const port = parseInt(document.getElementById("bridgePort").value) || DEFAULT_PORT;
  const maxSegments = parseInt(document.getElementById("maxSegments").value) || 0;
  await chrome.storage.local.set({ bridgePort: port, maxSegments });
  document.getElementById("status").textContent = "已保存";
  setTimeout(() => { document.getElementById("status").textContent = ""; }, 2000);
});

load();