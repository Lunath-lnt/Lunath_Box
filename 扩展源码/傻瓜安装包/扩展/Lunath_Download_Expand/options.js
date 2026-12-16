async function load() {
  const cfg = await chrome.storage.local.get({ extensionEnabled: true, maxSegments: 0 });
  document.getElementById("extensionEnabled").checked = cfg.extensionEnabled !== false;
  document.getElementById("maxSegments").value = cfg.maxSegments || 0;
}

document.getElementById("save").addEventListener("click", async () => {
  const maxSegments = parseInt(document.getElementById("maxSegments").value) || 0;
  const extensionEnabled = document.getElementById("extensionEnabled").checked;
  await chrome.storage.local.set({ extensionEnabled, maxSegments });
  document.getElementById("status").textContent = "已保存";
  setTimeout(() => { document.getElementById("status").textContent = ""; }, 2000);
});

load();
