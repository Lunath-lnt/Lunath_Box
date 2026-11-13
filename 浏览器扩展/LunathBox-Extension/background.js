// Lunath Box 下载加速器 —— 后台服务工作器（MV3）
//
// 工作方式：
// 1. 注册下载拦截（chrome.downloads.onDeterminingFilename）。
// 2. 浏览器开始下载时拿到真实下载 URL 与建议文件名。
// 3. 把 URL 交给 Lunath Box 桌面端的本地桥接服务（127.0.0.1:5217）。
// 4. 桌面端用内置动态多线程引擎下载；本侧随后取消浏览器自身的下载。
// 5. 桥接服务不在线或失败时，正常调用 suggest() 走浏览器默认下载。
//
// 两个容易踩的坑：
// - chrome.downloads.onDeterminingFilename 的 suggest 参数是【函数】，
//   只能写成 suggest() 或 suggest({ filename })。写成 suggest.filename(...) 会抛
//   TypeError: suggest.filename is not a function，监听器异常退出，浏览器既拿不到
//   文件名回调、也不会回退下载。
// - 异步调用 suggest 时必须让监听器 return true，否则回调通道会提前关闭。
//
// 连接状态分三种（中文短语，不显示原始异常）：
// - 已连接：桥接服务活着且端口一致
// - 桌面端未运行：连不上 127.0.0.1 的端口
// - 端口不对：连上了，但桌面端报的端口和扩展设置里的不是同一个

const DEFAULT_PORT = 5217;

async function getSettings() {
  return new Promise((resolve) => {
    chrome.storage.local.get(
      { enabled: true, bridgePort: DEFAULT_PORT, maxSegments: 0 },
      (cfg) => resolve(cfg)
    );
  });
}

/**
 * 探测桥接服务。
 * 返回 { ok, reason, version, port }，reason 用于界面提示，
 * 不把底层异常原文丢给用户（只进 console）。
 */
async function probeBridge(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/status`, { method: "GET" });
    if (!res.ok) return { ok: false, reason: "bridge_http_" + res.status };
    const data = await res.json();
    if (!data || !data.running) return { ok: false, reason: "bridge_not_running" };
    let version = "";
    try {
      const v = await fetch(`http://127.0.0.1:${port}/version`, { method: "GET" });
      if (v.ok) {
        const vd = await v.json();
        version = vd && vd.app_version ? String(vd.app_version) : "";
      }
    } catch (e) {
      // 版本接口不可用不影响主流程
      console.debug("[LunathBox] /version 探测失败:", e);
    }
    // 桌面端报的端口和扩展里设的不一致 → 端口不对
    const realPort = data.port || port;
    if (realPort !== port) {
      return { ok: false, reason: "bridge_port_mismatch", version, port: realPort };
    }
    return { ok: true, reason: "", version, port: realPort };
  } catch (e) {
    console.debug("[LunathBox] 桥接探测失败:", e);
    // 连不上本地端口 = 桌面端没在运行
    return { ok: false, reason: "bridge_unreachable" };
  }
}

/**
 * 读桌面端桥接的扩展信息：云端最新版本 + 本机安装情况。
 * 和客户端设置页共用同一个数据源（云端 /config/extension.json）。
 */
async function probeExtensionInfo(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/extension`, { method: "GET" });
    if (!res.ok) return null;
    const data = await res.json();
    return data || null;
  } catch (e) {
    console.debug("[LunathBox] /extension 探测失败:", e);
    return null;
  }
}

/**
 * 版本号比较：latest 是否比 current 新。
 * 取每段开头的数字，1.1.0 → [1,1,0]；相同版本不算更新。
 */
function isNewerVersion(current, latest) {
  const seg = (v) =>
    String(v || "")
      .trim()
      .replace(/^v/i, "")
      .split(".")
      .map((s) => {
        const m = /^\d+/.exec(s.trim());
        return m ? Number(m[0]) : 0;
      });
  const a = seg(current);
  const b = seg(latest);
  if (!b.length || b.every((n) => n === 0)) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const cur = a[i] || 0;
    const lat = b[i] || 0;
    if (lat > cur) return true;
    if (lat < cur) return false;
  }
  return false;
}

async function sendToBridge(url, fileName, port, maxSegments) {
  const body = {
    url,
    file_name: fileName || null,
    save_dir: null,
    max_segments: maxSegments || null,
  };
  const res = await fetch(`http://127.0.0.1:${port}/download`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return res.json();
}

/** 从下载项里推导一个真实文件名（字符串），推不出来返回 null */
function pickFileName(item) {
  const fromItem = String((item && item.filename) || "")
    .split(/[\\/]/)
    .pop();
  if (fromItem) return fromItem;
  try {
    const raw = String((item && (item.finalUrl || item.url)) || "");
    const base = decodeURIComponent(new URL(raw).pathname.split("/").pop() || "");
    return base || null;
  } catch {
    return null;
  }
}

/** 让浏览器按默认方式继续（必须调用，否则 Chrome 会告警） */
function acceptDefault(suggest) {
  try {
    suggest();
  } catch (e) {
    console.error("[LunathBox] suggest() 调用失败:", e);
  }
}

async function handleDownload(downloadItem, suggest) {
  const settings = await getSettings();
  if (!settings.enabled) {
    acceptDefault(suggest);
    return;
  }

  const url = downloadItem.finalUrl || downloadItem.url;
  if (!url) {
    acceptDefault(suggest);
    return;
  }

  const probe = await probeBridge(settings.bridgePort);
  if (!probe.ok) {
    // 桌面端没开就老实让浏览器自己下，绝不卡住用户的下载
    acceptDefault(suggest);
    return;
  }

  try {
    const result = await sendToBridge(
      url,
      pickFileName(downloadItem),
      settings.bridgePort,
      settings.maxSegments
    );
    if (result && result.success) {
      // 桌面端已接管：先让 Chrome 完成命名回调，再取消浏览器自身的下载，
      // 避免同一文件被下载两次。
      acceptDefault(suggest);
      try {
        await chrome.downloads.cancel(downloadItem.id);
        await chrome.downloads.erase({ id: downloadItem.id });
      } catch (e) {
        console.error("[LunathBox] 取消浏览器下载失败:", e);
      }
      chrome.runtime
        .sendMessage({ type: "bridge_sent", taskId: result.task_id })
        .catch(() => {});
      return;
    }
    if (result && result.error) {
      console.error("[LunathBox] 桥接返回错误:", result.error);
    }
  } catch (e) {
    console.error("[LunathBox] 桥接失败，回退浏览器下载:", e);
  }
  acceptDefault(suggest);
}

chrome.downloads.onDeterminingFilename.addListener((downloadItem, suggest) => {
  handleDownload(downloadItem, suggest).catch((e) => {
    console.error("[LunathBox] 处理下载异常，回退浏览器下载:", e);
    acceptDefault(suggest);
  });
  // 异步调用 suggest 时必须返回 true 以保持回调通道打开
  return true;
});

/**
 * 弹窗/设置页问桥接状态时统一走这里，避免两处逻辑不一致。
 * 顺带把扩展当前版本与云端最新版本一起报回去，弹窗据此提示"扩展有新版本"。
 */
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== "probe") return;
  Promise.all([getSettings(), chrome.runtime.getManifest()])
    .then(async ([s, manifest]) => {
      const bridge = await probeBridge(s.bridgePort);
      const info = await probeExtensionInfo(s.bridgePort);
      const currentVersion = manifest && manifest.version ? String(manifest.version) : "";
      let latestVersion = "";
      if (info && info.package && info.package.version) {
        latestVersion = String(info.package.version);
      }
      sendResponse({
        ok: bridge.ok,
        reason: bridge.reason,
        version: bridge.version,
        port: bridge.port || s.bridgePort,
        currentVersion,
        latestVersion,
        hasUpdate: isNewerVersion(currentVersion, latestVersion),
        installed: Boolean(info && info.installed && info.installed.installed),
      });
    })
    .catch(() =>
      sendResponse({ ok: false, reason: "probe_failed", hasUpdate: false })
    );
  return true; // 异步响应
});
