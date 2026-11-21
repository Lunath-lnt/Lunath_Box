import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import http from "node:http";
import { fileURLToPath } from "node:url";

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workspace = path.resolve(sourceRoot, "..");
const extensionFiles = ["manifest.json", "background.js", "options.html", "options.js", "popup.html", "popup.js"];
const extensionRoots = [
  path.join(workspace, "扩展源码"),
  path.join(sourceRoot, "src-tauri", "shared-extension"),
  path.join(workspace, "扩展源码", "傻瓜安装包", "扩展", "Lunath_Download_Expand"),
];
const backgroundSource = () => fs.readFileSync(path.join(extensionRoots[0], "background.js"), "utf8");
const tick = () => new Promise((resolve) => setImmediate(resolve));

function event() {
  const listeners = [];
  return { listeners, addListener(fn) { listeners.push(fn); } };
}

function harness(fetchImpl) {
  const data = { enabled: true, extensionEnabled: true, bridgePort: 5212, maxSegments: 0 };
  const writes = [];
  const calls = { cancel: [], erase: [], alarms: [], messages: [] };
  const events = {
    installed: event(), startup: event(), alarm: event(), created: event(),
    determining: event(), message: event(),
  };
  const storage = {
    async set(values, callback) { Object.assign(data, values); writes.push(values); callback?.(); },
  };
  storage.get = (defaults, callback) => {
    const value = { ...defaults, ...data };
    if (callback) { callback(value); return; }
    return Promise.resolve(value);
  };
  const chrome = {
    storage: { local: storage },
    alarms: {
      create(name, options) { calls.alarms.push({ name, options }); },
      onAlarm: events.alarm,
    },
    runtime: {
      onInstalled: events.installed, onStartup: events.startup, onMessage: events.message,
      lastError: null,
      sendMessage(message) { calls.messages.push(message); return Promise.resolve(); },
    },
    downloads: {
      onCreated: events.created, onDeterminingFilename: events.determining,
      cancel(id, callback) { calls.cancel.push(id); callback?.(); return Promise.resolve(); },
      erase(query, callback) { calls.erase.push(query); callback?.(); return Promise.resolve(); },
    },
  };
  const context = vm.createContext({
    chrome, fetch: fetchImpl, console, URL, AbortController, Map, Date, JSON, Number, String,
    setTimeout, clearTimeout,
  });
  vm.runInContext(backgroundSource(), context, { filename: "background.js" });
  return { data, writes, calls, events, context };
}

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, async json() { return body; } };
}

function protocolFetch({ products = {}, configs = {}, downloads = [], posts = [] } = {}) {
  return async (rawUrl, options = {}) => {
    const url = new URL(rawUrl);
    const port = Number(url.port);
    if (url.pathname === "/status") return response({ running: true, port });
    if (url.pathname === "/version") {
      return response({ running: true, port, app_version: "1.1.0", ...(products[port] ? { product: products[port] } : {}) });
    }
    if (url.pathname === "/extension/config") return response({ enabled: configs[port] ?? true, app_version: "1.1.0" });
    if (url.pathname === "/extension/ping") return response({ ok: true, port, app_version: "1.1.0" });
    if (url.pathname === "/download") {
      const body = JSON.parse(options.body);
      posts.push({ port, body, contentType: options.headers["Content-Type"] });
      return downloads.length ? downloads.shift() : response({ success: true, task_id: "task-1", file_name: "a.bin", save_dir: "D:\\dl", error: null });
    }
    return response({}, 404);
  };
}

async function determine(h, item = { id: 7, url: "https://example.com/a.bin", filename: "C:\\tmp\\a.bin" }) {
  let suggestions = 0;
  let suggested;
  const completed = new Promise((resolve) => { suggested = resolve; });
  const returned = h.events.determining.listeners[0](item, () => { suggestions += 1; suggested(); });
  assert.equal(returned, true, "异步命名回调通道必须保持打开");
  const timer = new Promise((_, reject) => setTimeout(() => reject(new Error("命名回调未及时完成")), 5000));
  await Promise.race([completed, timer]);
  // suggest 在 cancel/erase 之前调用，让同一微任务队列里的后续操作落定。
  for (let i = 0; i < 8; i += 1) await tick();
  return { suggestions };
}

test("三份发行扩展完全同步，清单和权限保持参考 1.2.2 契约", () => {
  const [root, ...copies] = extensionRoots;
  for (const copy of copies) {
    for (const file of extensionFiles) {
      assert.deepEqual(fs.readFileSync(path.join(copy, file)), fs.readFileSync(path.join(root, file)), copy + ": " + file + " 未同步");
    }
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  assert.equal(manifest.name, "Lunath_Download_Expand");
  assert.equal(manifest.version, "1.2.2");
  assert.deepEqual(manifest.permissions, ["downloads", "storage", "alarms"]);
  if (process.env.LUNATH_REFERENCE_DIR) {
    const reference = path.join(process.env.LUNATH_REFERENCE_DIR, "扩展源码", "浏览器扩展");
    for (const file of extensionFiles) {
      assert.deepEqual(fs.readFileSync(path.join(root, file)), fs.readFileSync(path.join(reference, file)), "参考 " + file + " 未完整适配");
    }
  }
});

test("端口矩阵：记住端口优先探测，但 LunathDownloadTool 永远优先于 Box", async () => {
  const posts = [];
  const h = harness(protocolFetch({ products: { 5212: "LunathBox", 5213: "LunathDownloadTool" }, posts }));
  const result = await determine(h);
  assert.equal(result.suggestions, 1);
  assert.equal(posts.at(-1).port, 5213);
  assert.ok(h.writes.some((write) => write.bridgePort === 5213));
});

test("端口矩阵：下载器不在线时回退到第一个存活 Box 端口并记住", async () => {
  const posts = [];
  const base = protocolFetch({ products: { 5215: "LunathBox" }, posts });
  const h = harness(async (url, options) => {
    const port = new URL(url).port;
    if (port !== "5215") throw new Error("closed");
    return base(url, options);
  });
  await determine(h);
  assert.equal(posts.at(-1).port, 5215);
  assert.ok(h.writes.some((write) => write.bridgePort === 5215));
});

test("字段契约：url/file_name/save_dir/max_segments 原样发送，成功后取消并擦除浏览器任务", async () => {
  const posts = [];
  const h = harness(protocolFetch({ products: { 5212: "LunathBox" }, posts }));
  h.data.maxSegments = 12;
  const result = await determine(h);
  assert.equal(result.suggestions, 1);
  assert.deepEqual(h.calls.cancel, [7]);
  assert.deepEqual(h.calls.erase.map((query) => ({ ...query })), [{ id: 7 }]);
  assert.deepEqual(posts[0], {
    port: 5212,
    contentType: "application/json",
    body: { url: "https://example.com/a.bin", file_name: "a.bin", save_dir: null, max_segments: 12 },
  });
});

test("失败契约：success=false 回退原生下载，绝不取消浏览器任务", async () => {
  const h = harness(protocolFetch({ products: { 5212: "LunathBox" }, downloads: [response({ success: false, task_id: "", file_name: "", save_dir: "", error: "busy" })] }));
  const result = await determine(h);
  assert.equal(result.suggestions, 1);
  assert.deepEqual(h.calls.cancel, []);
  assert.deepEqual(h.calls.erase, []);
});

test("事件契约：HTTP 失败重试一次；onCreated 对 8 秒内已接管 URL 兜底取消", async () => {
  const posts = [];
  const h = harness(protocolFetch({
    products: { 5212: "LunathBox" }, posts,
    downloads: [response({}, 503), response({ success: true, task_id: "retry", file_name: "a.bin", save_dir: "D:\\dl", error: null })],
  }));
  const result = await determine(h);
  assert.equal(result.suggestions, 1);
  assert.equal(posts.length, 2);
  h.events.created.listeners[0]({ id: 99, finalUrl: "https://example.com/a.bin" });
  assert.ok(h.calls.cancel.includes(99));
  assert.ok(h.calls.erase.some((query) => query.id === 99));
});

test("启停契约：安装/启动注册每分钟 alarm，桌面 enabled=false 同步后回退原生下载", async () => {
  const h = harness(protocolFetch({ products: { 5212: "LunathBox" }, configs: { 5212: false } }));
  h.events.installed.listeners[0]();
  for (let i = 0; i < 8; i += 1) await tick();
  assert.deepEqual(h.calls.alarms.map((entry) => ({ name: entry.name, options: { ...entry.options } })), [{ name: "ldt-config", options: { periodInMinutes: 1 } }]);
  assert.equal(h.data.enabled, false);
  const result = await determine(h);
  assert.equal(result.suggestions, 1);
  assert.deepEqual(h.calls.cancel, []);
});

test("真实 loopback：参考事件链访问临时 HTTP 桥，状态/版本/配置/心跳/下载字段全部可执行", async (t) => {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ method: req.method, url: req.url, body, contentType: req.headers["content-type"] });
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Access-Control-Allow-Origin", "*");
    if (req.url === "/status") return res.end(JSON.stringify({ running: true, port: server.address().port }));
    if (req.url === "/version") return res.end(JSON.stringify({ running: true, port: server.address().port, app_version: "1.1.0", product: "LunathDownloadTool" }));
    if (req.url === "/extension/config") return res.end(JSON.stringify({ enabled: true, app_version: "1.1.0" }));
    if (req.url.startsWith("/extension/ping")) return res.end(JSON.stringify({ ok: true, port: server.address().port, app_version: "1.1.0" }));
    if (req.url === "/download" && req.method === "POST") return res.end(JSON.stringify({ success: true, task_id: "loopback-task", file_name: "a.bin", save_dir: "D:\\dl", error: null }));
    res.statusCode = 404;
    res.end(JSON.stringify({ success: false, task_id: "", file_name: "", save_dir: "", error: "not found" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  const h = harness(fetch);
  h.data.bridgePort = port;
  const result = await determine(h);
  assert.equal(result.suggestions, 1);
  assert.deepEqual(h.calls.cancel, [7]);
  const post = requests.find((request) => request.url === "/download");
  assert.equal(post.method, "POST");
  assert.equal(post.contentType, "application/json");
  assert.deepEqual(JSON.parse(post.body), { url: "https://example.com/a.bin", file_name: "a.bin", save_dir: null, max_segments: null });
  for (const endpoint of ["/status", "/version", "/extension/config", "/download"]) {
    assert.ok(requests.some((request) => request.url === endpoint), "未访问 " + endpoint);
  }
});
