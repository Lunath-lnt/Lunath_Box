#!/usr/bin/env node
/* Lunath Box 后端 (lunath.top)
 * 零依赖 Node http 服务。监听 127.0.0.1:5216, 由 nginx lunath.top:443 反代。
 * - /            官网前端 (public/)
 * - /admin       管理端 (admin/)
 * - /api/*       程序后端: DeltaForce + releases + config + 管理写接口
 * - /config/*    App 运行时拉取的 JSON 配置(只读)
 * - /downloads/* 安装包/icc-tools 等静态下载
 */
const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = __dirname;
const DATA = path.join(ROOT, "data");
const CONFIG = path.join(DATA, "config");
const PUBLIC = path.join(ROOT, "public");
const ADMIN = path.join(ROOT, "admin");
const DOWNLOADS = path.join(ROOT, "downloads");
const PORT = parseInt(process.env.PORT || "5216", 10);
const HOST = process.env.HOST || "127.0.0.1";
const PAGE_SIZE = 12;

// 可对外提供/可编辑的配置白名单。/config/<name> 以前不做校验，
// 任何 .json（含 changelog.draft 等未发布草稿）都能被匿名枚举读取。
const CONFIG_FILES = [
  "ads", "notice", "qq_groups", "thanks", "sponsors", "contributors",
  "peripheral_drivers", "community_tools", "changelog", "site", "downloads",
  "recommendations", "ai_prompts", "extension",
];

// ---------- 管理鉴权 ----------
// 密钥只保存在服务器端 .adminkey（deploy.sh 生成, 权限 600）。严禁写入源码、日志或仓库。
// 按 mtime 惰性重载：轮换密钥后无需重启服务（原实现只在启动时读一次）。
let ADMIN_KEY = "";
let ADMIN_KEY_MTIME = -1;
function adminKey() {
  const p = path.join(ROOT, ".adminkey");
  try {
    const mtime = fs.statSync(p).mtimeMs;
    if (mtime !== ADMIN_KEY_MTIME) {
      ADMIN_KEY_MTIME = mtime;
      ADMIN_KEY = fs.readFileSync(p, "utf8").trim();
    }
  } catch {
    ADMIN_KEY = "";
    ADMIN_KEY_MTIME = -1;
  }
  return ADMIN_KEY;
}

// ---------- 客户端 IP ----------
// 后端只监听 127.0.0.1，公网流量全部经 nginx 反代。若直接取 socket.remoteAddress，
// 所有访客都是 127.0.0.1，按 IP 限频会退化成"全站共享一个配额"（例如任意人提交 5 条
// 反馈就把所有用户挡在门外）。因此仅在连接来自本机代理时才信任 X-Forwarded-For。
function clientIp(req) {
  const sock = String(req.socket.remoteAddress || "");
  const viaLocalProxy =
    sock === "127.0.0.1" || sock === "::1" || sock.startsWith("::ffff:127.");
  if (viaLocalProxy) {
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string") {
      const first = xff.split(",")[0].trim();
      if (first) return first.slice(0, 64);
    }
    const xreal = req.headers["x-real-ip"];
    if (typeof xreal === "string" && xreal.trim()) return xreal.trim().slice(0, 64);
  }
  return sock || "unknown";
}

// ---------- 频率限制（内存态，重启即清空）----------
// key 带用途前缀（feedback:/mood:/loadout:/admin:），各用途互不占用配额。
const rateHits = new Map();
function rateLimited(key, max, windowMs) {
  const now = Date.now();
  const hits = (rateHits.get(key) || []).filter((t) => now - t < windowMs);
  if (hits.length >= max) {
    rateHits.set(key, hits);
    return true;
  }
  hits.push(now);
  rateHits.set(key, hits);
  return false;
}
// 清理不活跃键，避免 2G 内存机器上 Map 随访客数无界增长
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of rateHits) {
    const alive = v.filter((t) => now - t < 60 * 60 * 1000);
    if (alive.length === 0) rateHits.delete(k);
    else rateHits.set(k, alive);
  }
}, 10 * 60 * 1000).unref();

// 密钥比较先做 SHA-256 定长摘要再用 timingSafeEqual：
// 原始 === 比较会短路返回，留下按字节的可测时序侧信道，且长度也不同步。
function adminOk(req) {
  const key = adminKey();
  const given = req.headers["x-admin-key"];
  if (!key || typeof given !== "string" || !given) return false;
  const a = crypto.createHash("sha256").update(key).digest();
  const b = crypto.createHash("sha256").update(given).digest();
  return crypto.timingSafeEqual(a, b);
}

// 管理接口守卫：校验失败按 IP 限频（10 分钟 20 次），阻断在线爆破。
// 返回 false 时已写出响应，调用方直接 return。
function needAdmin(req, res) {
  if (adminOk(req)) return true;
  if (rateLimited("admin:" + clientIp(req), 20, 10 * 60 * 1000)) {
    sendText(res, 429, "too many failed attempts");
    return false;
  }
  sendText(res, 403, "admin key required");
  return false;
}

// ---------- 数据读写(JSON 文件存储) ----------
function readJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA, file), "utf8"));
  } catch {
    return fallback;
  }
}
function readConfig(file) {
  try {
    return JSON.parse(fs.readFileSync(path.join(CONFIG, file), "utf8"));
  } catch {
    return null;
  }
}
// 原子写入：先写同目录 .tmp 再 rename，并留一份 .bak。
// 直接 writeFileSync 覆盖时，进程在写入中途被 kill/断电会留下半截 JSON，
// 之后所有读取都落到 catch 分支返回空数组 —— 配置与留言会在无人察觉的情况下"清空"。
function writeFileAtomic(p, obj) {
  const tmp = p + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), "utf8");
  try {
    if (fs.existsSync(p)) fs.copyFileSync(p, p + ".bak");
  } catch {}
  fs.renameSync(tmp, p);
}
function writeConfig(file, obj) {
  writeFileAtomic(path.join(CONFIG, file), obj);
}
function writeData(file, obj) {
  writeFileAtomic(path.join(DATA, file), obj);
}

function loadCategories() {
  return readJSON("categories.json", []) || [];
}
function loadWeapons() {
  return readJSON("weapons.json", []) || [];
}
function loadLoadouts() {
  return readJSON("loadouts.json", []) || [];
}
function loadReleases() {
  return readJSON("releases.json", []) || [];
}
function loadFeedback() {
  return readJSON("feedback.json", []) || [];
}
function loadChangelog() {
  try {
    return JSON.parse(fs.readFileSync(path.join(CONFIG, "changelog.json"), "utf8"));
  } catch {
    return [];
  }
}
// changelog 条目 -> App 更新检查 ReleaseInfo
function toRelease(entry) {
  const groups = entry.groups || [];
  // 更新检查接口的兜底正文：一条一行、分组用 ## 小标题，和官网更新日志页同一个排版口径。
  // 以前是 "【新增】a b c  【修复】d e" 一整行铺出来，客户端拉不到结构化分组时只能整段显示，
  // 就是用户反复圈的"更新说明不换行、糊成一片"。现在客户端的 groupsFromPlainText 能原样拆回三段。
  const body = groups
    .map((g) => (g.label ? "## " + g.label + "\n" : "") + (g.items || []).filter(Boolean).map((it) => "- " + it).join("\n"))
    .filter((s) => s.trim())
    .join("\n\n");
  return {
    tag_name: entry.version || "",
    name: entry.version || "",
    body: body || entry.description || "",
    assets: entry.asset
      ? [{ name: entry.asset.name || entry.version + ".exe", browser_download_url: entry.asset.url, size: entry.asset.size || 0 }]
      : [],
    published_at: String(entry.date || "").split(" · ")[0],
    html_url: "https://lunath.top:8445/changelog.html",
  };
}
function releasesFromChangelog() {
  const cl = loadChangelog();
  return cl.length ? cl.map(toRelease) : loadReleases();
}

// 计算每个 category 的 loadout_count
function categoriesWithCount() {
  const loadouts = loadLoadouts();
  const cats = loadCategories();
  return cats.map((c) => ({
    ...c,
    loadout_count: loadouts.filter((l) => Number(l.category_id) === Number(c.id)).length,
  }));
}

// ---------- HTTP 工具 ----------
// CORS：管理端与官网同源（浏览器不发跨源请求），桌面客户端只需公开接口。
// 原先所有响应都声明 `*` 且允许 `x-admin-key`，等于告诉任意网页"可以带着管理密钥跨源写"。
// 现在只对白名单来源回显 Origin 并放行管理头，其余来源一律只允许 Content-Type。
const ALLOWED_ORIGINS = new Set([
  "https://lunath.top:8445",
  "http://lunath.top:8445",
  "https://lunath.top",
  "http://lunath.top",
  "http://127.0.0.1:" + PORT,
  "http://localhost:" + PORT,
]);
function corsHeaders(req) {
  const origin = String((req && req.headers && req.headers.origin) || "");
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, x-admin-key",
      Vary: "Origin",
    };
  }
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}
function sendJSON(req, res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    ...corsHeaders(req),
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}
function sendText(res, code, text, type = "text/plain; charset=utf-8") {
  res.writeHead(code, { "Content-Type": type });
  res.end(text);
}
// 读取并解析 JSON 请求体。返回 undefined 表示已写出错误响应，调用方直接 return。
// 允许对象与数组（config/changelog.json 等本身就是数组），拒绝 null 与标量。
// 原实现两个缺陷：超限只 req.destroy() 却从不 resolve，await 协程永久挂起（连接泄漏、无 413）；
// 且 data += c 逐块把 Buffer 转字符串再拼接，大包是 O(n²)。
function readJson(req, res, limit = 2e6) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (code, msg) => {
      if (settled) return;
      settled = true;
      sendText(res, code, msg);
      // 不主动 destroy：响应字节需先落入 socket，Node 会在 end 之后处理未读完的请求体
      resolve(undefined);
    };
    const cl = parseInt(String(req.headers["content-length"] || ""), 10);
    if (Number.isFinite(cl) && cl > limit) return fail(413, "payload too large");
    req.on("data", (c) => {
      if (settled) return;
      size += c.length;
      if (size > limit) return fail(413, "payload too large");
      chunks.push(c);
    });
    req.on("aborted", () => fail(400, "bad request body"));
    req.on("error", () => fail(400, "bad request body"));
    req.on("end", () => {
      if (settled) return;
      settled = true;
      let parsed;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      } catch {
        sendText(res, 400, "bad json");
        return resolve(undefined);
      }
      if (parsed === null || typeof parsed !== "object") {
        sendText(res, 400, "json object or array required");
        return resolve(undefined);
      }
      resolve(parsed);
    });
  });
}
// 只保留 [A-Za-z0-9_.-]，并禁止以点开头（原实现放行 ".."，配合 path.join 即可穿越目录）
function safeName(name) {
  const s = String(name || "").replace(/[^\w.-]/g, "");
  return s.replace(/^\.+/, "");
}
// 路径穿越防护: 解析后的绝对路径必须落在 base 目录内, 否则返回 null。
// 即便上层路由已做规范化, 这里再兜一层, 防止将来改动或直连时越权读到目录外文件。
function safeJoin(base, rel) {
  const abs = path.resolve(base, "." + path.sep + String(rel || "").replace(/^[/\\]+/, ""));
  const root = path.resolve(base);
  if (abs !== root && !abs.startsWith(root + path.sep)) return null;
  return abs;
}
// 上传子目录：只接受管理端实际使用的三种值。
// 不做"清洗后放行"（旧实现 safeName("..") 仍是 ".."，配合 path.join 直接逃出 downloads，
// subdir:".." + filename:"server.cjs" 即可覆写以 root 运行的后端 = 远程代码执行）。
function safeSubdir(raw) {
  const s = String(raw == null ? "" : raw);
  return s === "" || s === "media" || s === "icons" ? s : null;
}
// 上传文件名：拒绝分隔符、控制字符、Windows 非法字符、点号开头（隐藏文件）与 ..；
// 并限定扩展名白名单——否则管理端误传一个 .html 就是落在 lunath.top/downloads/ 上的存储型 XSS。
// 不复用 safeName：它的 [^w.-] 会把中文文件名整体剥掉。
function safeFileName(raw) {
  const s = String(raw == null ? "" : raw);
  if (!s || s.length > 160) return null;
  if (/[\\/\x00-\x1f<>:"|?*]/.test(s) || s.includes("..")) return null;
  const name = s.replace(/^\.+/, "");
  if (!name) return null;
  if (!UPLOAD_EXTS.has(path.extname(name).toLowerCase())) return null;
  return name;
}
const UPLOAD_EXTS = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".ico", ".svg",
  ".zip", ".7z", ".rar", ".exe", ".msi", ".dll", ".node", ".jar",
  ".json", ".txt", ".md", ".pdf", ".ttf", ".otf", ".woff", ".woff2",
  ".mp3", ".wav", ".ogg",
]);
// 解析上传落点：子目录与文件名都必须合法，且解析结果仍落在 downloads 内，否则 null。
// 删除接口用同一个函数，避免"校验基准跟着一起穿越"导致 startsWith 恒真。
function uploadTarget(rawSub, rawFname) {
  const sub = safeSubdir(rawSub);
  if (sub === null) return null;
  const name = safeFileName(rawFname);
  if (!name) return null;
  return safeJoin(DOWNLOADS, (sub ? sub + "/" : "") + name);
}

// 静态服务
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".zip": "application/zip",
  ".exe": "application/octet-stream",
  ".woff2": "font/woff2",
};
function serveFile(res, abs) {
  fs.stat(abs, (err, st) => {
    if (err || !st.isFile()) {
      sendText(res, 404, "404 Not Found");
      return;
    }
    const ext = path.extname(abs).toLowerCase();
    const headers = {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Length": st.size,
      "Cache-Control": "no-cache",
      // 禁止浏览器按内容嗅探类型（否则纯文本/图片可能被当脚本执行）
      "X-Content-Type-Options": "nosniff",
    };
    // SVG 可以内嵌脚本，且这里与官网同源，必须锁死；被 <img> 引用时不受影响
    if (ext === ".svg" || ext === ".xml") {
      headers["Content-Security-Policy"] = "default-src 'none'; sandbox";
    }
    res.writeHead(200, headers);
    fs.createReadStream(abs).pipe(res);
  });
}

// ---------- 心声墙(心境)数据层 ----------
// 数据存 data/mood_posts.json，公开可投递（限频），管理端可隐藏/删除。
// 这一段原先由 add_mood.py 直接插进 http.createServer 回调内部：函数声明与常量
// 每个请求都重新求值一次，且缩进脱离所在作用域，后续维护几乎无法察觉。
const MOOD_MOODS = ["平静", "喜悦", "感慨", "忧愁", "迷茫", "释然"];

function loadMoodPosts() {
  return readJSON("mood_posts.json", []) || [];
}
function saveMoodPosts(list) {
  writeData("mood_posts.json", list);
}
// 每次只取前 300 条公开展示(新的在前)
function publicMoodPosts(list, mood) {
  let out = list.filter((x) => !x.hidden);
  if (mood && mood !== "all") out = out.filter((x) => x.mood === mood);
  return out.slice(0, 300).map((x) => ({ id: x.id, name: x.name, mood: x.mood, text: x.text, time: x.time }));
}

// ---------- 路由 ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const p = url.pathname;
  const m = req.method;

  // CORS 预检
  if (m === "OPTIONS") {
    res.writeHead(204, {
      ...corsHeaders(req),
      "Access-Control-Max-Age": "86400",
    });
    return res.end();
  }

  try {
    // ===== 管理端静态 =====
    if (m === "GET" && (p === "/admin" || p.startsWith("/admin/"))) {
      const rel = p.replace(/^\/admin/, "");
      if (rel === "" || rel === "/") return serveFile(res, path.join(ADMIN, "index.html"));
      // 空或仅斜杠 -> 管理端首页; 其余 -> admin/ 下资源(限定在 admin 目录内)
      const target = safeJoin(ADMIN, decodeURIComponent(rel));
      if (!target) return sendText(res, 404, "404 Not Found");
      return serveFile(res, target);
    }

    // ===== 下载静态(installer / icc-tools) =====
    if (m === "GET" && p.startsWith("/downloads/")) {
      const rel = p.replace(/^\/downloads/, "");
      // 限定在 downloads 目录内, 防止 ../ 越权读取
      const target = safeJoin(DOWNLOADS, decodeURIComponent(rel));
      if (!target) return sendText(res, 404, "404 Not Found");
      return serveFile(res, target);
    }
    if (m === "GET" && p === "/icc-tools.zip") {
      return serveFile(res, path.join(DOWNLOADS, "icc-tools.zip"));
    }

    // ===== 官网友好路径别名 =====
    // 客户端「心境」窗口与快捷入口使用 /love, 不能落入 SPA 回退, 否则会返回首页
    if (m === "GET" && (p === "/love" || p === "/love/" || p === "/love.html")) {
      return serveFile(res, path.join(PUBLIC, "love.html"));
    }
    if (m === "GET" && (p === "/docs" || p === "/docs/")) {
      return serveFile(res, path.join(PUBLIC, "docs.html"));
    }

    // ===== App 运行时 JSON 配置(只读) =====
    if (m === "GET" && p.startsWith("/config/")) {
      const file = safeName(p.replace(/^\/config\//, "")).replace(/\.json$/i, "");
      if (!CONFIG_FILES.includes(file)) return sendText(res, 404, "404", "application/json");
      const obj = readConfig(file + ".json");
      if (obj === null) return sendText(res, 404, "404", "application/json");
      return sendJSON(req, res, 200, obj);
    }

    // ===== DeltaForce API =====
    if (m === "GET" && p === "/api/categories") {
      return sendJSON(req, res, 200, categoriesWithCount());
    }
    if (m === "GET" && p.startsWith("/api/weapons/")) {
      const catId = safeName(p.split("/").pop());
      const weapons = loadWeapons().filter((w) => String(w.category_id) === String(catId));
      return sendJSON(req, res, 200, weapons.map((w) => ({ weapon_name: w.weapon_name, count: w.count })));
    }
    if (m === "GET" && p === "/api/loadouts") {
      const q = url.searchParams;
      const categoryId = q.get("category_id");
      const weaponName = q.get("weapon_name");
      const search = (q.get("search") || "").toLowerCase();
      let page = parseInt(q.get("page") || "1", 10) || 1;
      let list = loadLoadouts();
      if (categoryId && categoryId !== "all") list = list.filter((l) => String(l.category_id) === String(categoryId));
      if (weaponName) list = list.filter((l) => String(l.weapon_name) === String(weaponName));
      if (search) {
        list = list.filter(
          (l) =>
            (l.weapon_name || "").toLowerCase().includes(search) ||
            (l.code || "").toLowerCase().includes(search) ||
            (l.description || "").toLowerCase().includes(search)
        );
      }
      const total = list.length;
      const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      if (page > totalPages) page = totalPages;
      if (page < 1) page = 1;
      const start = (page - 1) * PAGE_SIZE;
      // 分类表只读一次并建索引（原实现把 loadCategories() 放进 .map() 里，
      // 每页 12 条就是 12 次读盘 + JSON.parse）
      const nameById = new Map(loadCategories().map((c) => [String(c.id), c.name || ""]));
      const data = list.slice(start, start + PAGE_SIZE).map((l) => ({
        ...l,
        category_name: nameById.get(String(l.category_id)) || "",
      }));
      return sendJSON(req, res, 200, { data, total, page, totalPages });
    }

    // ===== releases(更新检查, 由 changelog.json 派生) =====
    if (m === "GET" && p === "/api/releases/latest") {
      const list = releasesFromChangelog();
      return sendJSON(req, res, 200, list[0] || null);
    }
    if (m === "GET" && p === "/api/releases") {
      return sendJSON(req, res, 200, releasesFromChangelog());
    }
    if (m === "GET" && p.startsWith("/api/releases/tags/")) {
      const tag = safeName(p.split("/").pop()).replace(/^v/, "");
      const found = releasesFromChangelog().find((r) => String(r.tag_name).replace(/^v/, "") === tag);
      return found ? sendJSON(req, res, 200, found) : sendText(res, 404, "404");
    }
    // App「查看发布」链接 /releases/tag/:tag -> 重定向到更新日志页(版本列表由 changelog 管理)
    if (m === "GET" && p.startsWith("/releases/tag/")) {
      res.writeHead(302, { Location: "/changelog.html" });
      return res.end();
    }

    // ===== 配装互动与投稿 =====
    if (m === "POST" && p.startsWith("/api/loadouts/")) {
      const parts = p.split("/");
      const id = parseInt(parts[parts.length - 2], 10);
      const action = parts[parts.length - 1]; // like / report
      if (action === "like" || action === "report") {
        if (!Number.isInteger(id)) return sendText(res, 400, "bad id");
        // 公开接口，按 IP 限频，避免脚本刷赞/刷标记
        if (rateLimited("loadout:" + action + ":" + clientIp(req), 60, 10 * 60 * 1000)) {
          return sendText(res, 429, "操作太频繁，休息一下");
        }
        const loadouts = loadLoadouts();
        const item = loadouts.find((l) => Number(l.id) === id);
        if (!item) return sendText(res, 404, "loadout not found");
        if (action === "like") {
          item.likes = (item.likes || 0) + 1;
        } else {
          item.status = "reported";
        }
        writeData("loadouts.json", loadouts);
        return sendJSON(req, res, 200, { id: item.id, likes: item.likes || 0, status: item.status });
      }
    }
    if (m === "POST" && p === "/api/loadouts") {
      // 社区投稿：App 内「上传配装」面向普通用户, 开放写入(无密钥);
      // 滥用治理由 审核删除(DELETE 需密钥) + report 标记 承担。
      // 公开写入必须自带护栏（长度上限 + 每 IP 限频 + 总量上限），否则一条脚本即可撑爆 JSON 文件。
      const b = await readJson(req, res, 64e3);
      if (b === undefined) return;
      // 投稿是公开写入：去掉尖括号，作为渲染端转义之外的第二道防线。
      const strip = (v) => String(v || "").replace(/[<>]/g, "").trim();
      const weapon = strip(b.weapon_name).slice(0, 60);
      const code = strip(b.code).slice(0, 120);
      const desc = strip(b.description).slice(0, 500);
      const author = strip(b.author).slice(0, 40) || "Lunath";
      if (!weapon || !code) return sendText(res, 400, "weapon_name and code required");
      const ip = clientIp(req);
      if (rateLimited("loadout:post:" + ip, 3, 10 * 60 * 1000)) {
        return sendText(res, 429, "提交太快，请 10 分钟后再来");
      }
      const loadouts = loadLoadouts();
      if (loadouts.length >= 5000) return sendText(res, 507, "配装库已满，请稍后再试");
      const catId = Number(b.category_id) || 0;
      if (!loadCategories().some((c) => Number(c.id) === catId)) {
        return sendText(res, 400, "unknown category_id");
      }
      const item = {
        id: loadouts.reduce((mx, l) => Math.max(mx, Number(l.id) || 0), 0) + 1,
        category_id: catId,
        weapon_name: weapon,
        code,
        description: desc,
        cost: Math.max(0, Number(b.cost) || 0),
        author,
        likes: 0,
        status: "active",
        created_at: new Date().toISOString(),
      };
      loadouts.unshift(item);
      writeData("loadouts.json", loadouts);
      return sendJSON(req, res, 200, item);
    }
    if (m === "DELETE" && p.startsWith("/api/loadouts/")) {
      const id = parseInt(p.split("/").pop(), 10);
      if (!needAdmin(req, res)) return;
      if (!Number.isInteger(id)) return sendText(res, 400, "bad id");
      writeData("loadouts.json", loadLoadouts().filter((l) => Number(l.id) !== id));
      return sendJSON(req, res, 200, { ok: true, id });
    }

    // ===== 用户反馈 =====
    // 公开提交(无密钥): 官网「问题反馈」页与应用内反馈入口共用。
    // 滥用治理: 单条长度上限 + 每 IP 十分钟 5 条 + 总量上限, 由管理端查看与删除。
    if (m === "POST" && p === "/api/feedback") {
      const b = await readJson(req, res, 64e3);
      if (b === undefined) return;
      const type = String(b.type || "其他").trim().slice(0, 20);
      const title = String(b.title || "").trim().slice(0, 80);
      const content = String(b.content || "").trim().slice(0, 2000);
      const contact = String(b.contact || "").trim().slice(0, 120);
      const version = String(b.version || "").trim().slice(0, 40);
      if (!title || !content) return sendText(res, 400, "title and content required");

      const ip = clientIp(req);
      if (rateLimited("feedback:" + ip, 5, 10 * 60 * 1000)) {
        return sendText(res, 429, "too many requests");
      }

      const list = loadFeedback();
      if (list.length >= 5000) return sendText(res, 507, "feedback storage full");
      const nextId = list.reduce((mx, f) => Math.max(mx, Number(f.id) || 0), 0) + 1;
      const item = {
        id: nextId,
        type,
        title,
        content,
        contact,
        version,
        status: "new",
        created_at: new Date().toISOString(),
      };
      list.unshift(item);
      writeData("feedback.json", list);
      return sendJSON(req, res, 200, { ok: true, id: item.id });
    }
    if (m === "GET" && p === "/api/feedback") {
      if (!needAdmin(req, res)) return;
      return sendJSON(req, res, 200, loadFeedback());
    }
    if (m === "POST" && p.startsWith("/api/feedback/") && p.endsWith("/status")) {
      if (!needAdmin(req, res)) return;
      const id = parseInt(p.split("/")[3], 10);
      if (!Number.isInteger(id)) return sendText(res, 400, "bad id");
      const b = await readJson(req, res, 16e3);
      if (b === undefined) return;
      const status = ["new", "read", "done"].includes(String(b.status)) ? String(b.status) : "read";
      const list = loadFeedback();
      const hit = list.find((f) => Number(f.id) === id);
      if (!hit) return sendText(res, 404, "not found");
      hit.status = status;
      writeData("feedback.json", list);
      return sendJSON(req, res, 200, hit);
    }
    if (m === "DELETE" && p.startsWith("/api/feedback/")) {
      if (!needAdmin(req, res)) return;
      const id = parseInt(p.split("/").pop(), 10);
      if (!Number.isInteger(id)) return sendText(res, 400, "bad id");
      writeData("feedback.json", loadFeedback().filter((f) => Number(f.id) !== id));
      return sendJSON(req, res, 200, { ok: true, id });
    }

    // ===== releases 只读 =====
    // 版本列表唯一来源是 config/changelog.json（管理端「更新日志」板块直接编辑它），
    // /api/releases* 全部由 changelog 派生。原先这里还有 POST/DELETE /api/releases
    // 写 data/releases.json，但 releasesFromChangelog() 在 changelog 非空时根本不读
    // 那个文件，管理端"发布版本"看起来成功（返回 200）实际什么都没发生。
    // 全站无任何调用方，故删除这两个死接口；需要改版本请走 /api/config/changelog。

    // ===== 下载链接实测(管理端, 需 key) =====
    // 「下载管理」可以填任意直链(如 GitCode 发行版附件)。浏览器跨域只能拿到 opaque 响应,
    // 401/404 与 200 在前端看起来一模一样, 所以由服务端实测一次: 带 Range 的 GET 既省流量
    // 又能拿到真实状态码与总大小(部分 CDN 拒绝 HEAD, -I 会一律返回 401, 不能用 HEAD 判活)。
    if (m === "GET" && p === "/api/admin/link-test") {
      if (!needAdmin(req, res)) return;
      const raw = String(url.searchParams.get("url") || "").trim();
      let parsed;
      try { parsed = new URL(raw); } catch { return sendText(res, 400, "bad url"); }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return sendText(res, 400, "bad protocol");
      const probe = (target, hop) => new Promise((resolve) => {
        const lib = target.startsWith("https:") ? https : http;
        const req2 = lib.request(target, {
          method: "GET",
          headers: { "user-agent": "LunathBox-LinkTest/1.0", range: "bytes=0-0", accept: "*/*" },
          timeout: 15000,
        }, (r) => {
          const status = r.statusCode || 0;
          const loc = r.headers.location;
          r.resume();
          if (loc && status >= 300 && status < 400 && hop < 5) {
            return resolve(probe(new URL(loc, target).toString(), hop + 1));
          }
          const cr = String(r.headers["content-range"] || "");
          const total = cr.includes("/") ? Number(cr.split("/").pop()) : Number(r.headers["content-length"] || 0);
          resolve({
            ok: status >= 200 && status < 400,
            status,
            finalUrl: target,
            type: String(r.headers["content-type"] || ""),
            size: Number.isFinite(total) ? total : 0,
          });
        });
        req2.on("timeout", () => req2.destroy(new Error("timeout")));
        req2.on("error", (e) => resolve({ ok: false, status: 0, error: String((e && e.message) || e) }));
        req2.end();
      });
      const t0 = Date.now();
      const info = await probe(raw, 0);
      return sendJSON(req, res, 200, Object.assign({ url: raw, ms: Date.now() - t0 }, info));
    }

    // ===== config 读写 =====
    if (m === "POST" && p.startsWith("/api/config/")) {
      const file = safeName(p.replace(/^\/api\/config\//, ""));
      if (!CONFIG_FILES.includes(file)) return sendText(res, 400, "not an editable config");
      if (!needAdmin(req, res)) return;
      const b = await readJson(req, res, 4e6);
      if (b === undefined) return;
      writeConfig(file + ".json", b);
      return sendJSON(req, res, 200, { ok: true, file });
    }
    if (m === "GET" && p.startsWith("/api/config/")) {
      const file = safeName(p.replace(/^\/api\/config\//, ""));
      if (!CONFIG_FILES.includes(file)) return sendText(res, 400, "not a config");
      const obj = readConfig(file + ".json");
      return sendJSON(req, res, 200, obj || null);
    }

    // ===== 图片/媒体上传(管理端, 需 key; base64 入参) =====
    if (m === "POST" && p === "/api/upload") {
      if (!needAdmin(req, res)) return;
      const b = await readJson(req, res, 130e6); // 允许 ~95MB 二进制(base64 后约 127MB)
      if (b === undefined) return;
      // 子目录: 未传=media; 显式传空=根目录(/downloads/xxx)，与更新日志资产扁平 URL 一致
      const sub = b.subdir === undefined ? "media" : b.subdir;
      const target = uploadTarget(sub, b.filename || "upload.bin");
      if (!target) return sendText(res, 400, "invalid subdir or filename");
      const buf = Buffer.from(String(b.dataBase64 || ""), "base64");
      if (buf.length === 0) return sendText(res, 400, "empty payload");
      if (buf.length > 95 * 1024 * 1024) return sendText(res, 413, "file too large");
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, buf);
      const pubUrl = `https://lunath.top:8445/downloads/${sub ? sub + "/" : ""}${encodeURIComponent(path.basename(target))}`;
      return sendJSON(req, res, 200, { url: pubUrl, size: buf.length });
    }

    // ===== 媒体删除(管理端, 需 key) =====
    if (m === "DELETE" && p === "/api/upload") {
      if (!needAdmin(req, res)) return;
      const subParam = url.searchParams.get("subdir");
      const target = uploadTarget(subParam === null ? "media" : subParam, url.searchParams.get("file"));
      if (!target) return sendText(res, 400, "invalid subdir or filename");
      if (fs.existsSync(target) && fs.statSync(target).isFile()) {
        fs.unlinkSync(target);
        return sendJSON(req, res, 200, { ok: true });
      }
      return sendText(res, 404, "not found");
    }

    // ===== 已上传文件列表(管理端, 需 key; 图标选择与找回上传的文件) =====
    if (m === "GET" && p === "/api/uploads/list") {
      if (!needAdmin(req, res)) return;
      const raw = url.searchParams.get("subdir");
      const sub = raw === "media" || raw === "icons" ? raw : raw === "root" ? "" : null;
      if (sub === null) return sendText(res, 400, "invalid subdir");
      const dir = sub ? path.join(DOWNLOADS, sub) : DOWNLOADS;
      let files = [];
      if (fs.existsSync(dir)) {
        files = fs.readdirSync(dir)
          .filter((n) => !n.startsWith(".") && !n.endsWith(".part"))
          .map((n) => {
            const full = path.join(dir, n);
            let st; try { st = fs.statSync(full); } catch { return null; }
            if (!st.isFile()) return null;
            const base = sub ? sub + "/" : "";
            return {
              name: n,
              url: "https://lunath.top:8445/downloads/" + base + encodeURIComponent(n),
              size: st.size,
              mtime: st.mtime.toISOString().slice(0, 10),
            };
          })
          .filter(Boolean)
          .sort((a, b) => b.mtime.localeCompare(a.mtime) || a.name.localeCompare(b.name));
      }
      return sendJSON(req, res, 200, { subdir: sub, files });
    }

    // ===== 管理端数据读(全量, 需 admin key) =====
    if (m === "GET" && p === "/api/admin/loadouts") {
      if (!needAdmin(req, res)) return;
      return sendJSON(req, res, 200, loadLoadouts());
    }
    if (m === "GET" && p === "/api/admin/categories") {
      if (!needAdmin(req, res)) return;
      return sendJSON(req, res, 200, loadCategories());
    }
    if (m === "GET" && p === "/api/admin/weapons") {
      if (!needAdmin(req, res)) return;
      return sendJSON(req, res, 200, loadWeapons());
    }

    // ===== 心声墙路由 =====
    if (m === "GET" && p === "/api/mood/posts") {
      const mood = url.searchParams.get("mood") || "all";
      return sendJSON(req, res, 200, publicMoodPosts(loadMoodPosts(), mood));
    }
    if (m === "POST" && p === "/api/mood/posts") {
      const b = await readJson(req, res, 1e5);
      if (b === undefined) return;
      const text = String(b.text || "").trim().slice(0, 300);
      const name = String(b.name || "").trim().slice(0, 20) || "匿名";
      const mood = MOOD_MOODS.includes(String(b.mood)) ? String(b.mood) : "平静";
      if (!text) return sendText(res, 400, "text required");
      if (/[<>]|https?:/i.test(text)) return sendText(res, 400, "内容请勿包含链接或特殊符号");
      // 限频: 同 IP 10 分钟 3 条
      if (rateLimited("mood:" + clientIp(req), 3, 10 * 60 * 1000)) {
        return sendText(res, 429, "说太多啦，休息一下再来");
      }
      const list = loadMoodPosts();
      if (list.length >= 20000) return sendText(res, 507, "墙满了，感谢支持");
      const item = {
        id: (list.reduce((mx, x) => Math.max(mx, Number(x.id) || 0), 0) + 1),
        name, mood, text,
        time: new Date().toISOString(),
        hidden: false,
      };
      list.unshift(item);
      saveMoodPosts(list);
      return sendJSON(req, res, 201, { id: item.id, name: item.name, mood: item.mood, text: item.text, time: item.time });
    }
    // 管理端: 全量(含隐藏)
    if (m === "GET" && p === "/api/mood/all") {
      if (!needAdmin(req, res)) return;
      return sendJSON(req, res, 200, loadMoodPosts());
    }
    if (m === "POST" && p === "/api/mood/hide") {
      if (!needAdmin(req, res)) return;
      const b = await readJson(req, res, 1e5);
      if (b === undefined) return;
      const list = loadMoodPosts();
      const hit = list.find((x) => Number(x.id) === Number(b.id));
      if (!hit) return sendText(res, 404, "not found");
      hit.hidden = !!b.hidden;
      saveMoodPosts(list);
      return sendJSON(req, res, 200, { ok: true, id: hit.id, hidden: hit.hidden });
    }
    if (m === "DELETE" && p.startsWith("/api/mood/")) {
      if (!needAdmin(req, res)) return;
      const id = parseInt(p.split("/").pop(), 10);
      if (!Number.isInteger(id)) return sendText(res, 400, "bad id");
      saveMoodPosts(loadMoodPosts().filter((x) => Number(x.id) !== id));
      return sendJSON(req, res, 200, { ok: true, id });
    }

    // ===== 健康检查 =====
    if (m === "GET" && p === "/api/status") {
      return sendJSON(req, res, 200, { ok: true, service: "box-backend", ts: new Date().toISOString() });
    }

    // ===== 未知 /api/ 路径 -> 404 JSON(不落入 SPA 回退, 避免 API 客户端拿到 HTML) =====
    if (p.startsWith("/api/") && m !== "OPTIONS") {
      return sendJSON(req, res, 404, { ok: false, error: "unknown api route" });
    }

    // ===== 官网多页静态 (public/ 目录, URL 解码路径) =====
    // 处理 / /changelog.html /download.html /author.html /styles.index.css /assets/* /logo/* 等
    if (m === "GET") {
      const rel = (p === "/" ? "/index.html" : p).replace(/^\/public/, "");
      let decoded;
      try {
        decoded = decodeURIComponent(rel);
      } catch {
        decoded = rel;
      }
      // 原判断 abs.startsWith(PUBLIC) 少了一个路径分隔符：
      // public 的同名前缀目录（如 public_bak）会被当成"在目录内"而放行。
      const abs = safeJoin(PUBLIC, decoded);
      if (abs) {
        const finishFallback = (target) => {
          // 未知"文档"路径(无扩展名) -> 回落官网首页; 未知资源 -> 404
          if (!/\.[a-z0-9]+$/i.test(path.basename(target))) {
            return serveFile(res, path.join(PUBLIC, "index.html"));
          }
          sendText(res, 404, "404 Not Found");
        };
        fs.stat(abs, (err, st) => {
          if (!err && st.isFile()) return serveFile(res, abs);
          // 目录 -> 先尝试其 index.html (feedback/ 等子页)
          if (!err && st.isDirectory()) {
            const idx = path.join(abs, "index.html");
            fs.stat(idx, (e2, st2) => {
              if (!e2 && st2.isFile()) return serveFile(res, idx);
              finishFallback(abs);
            });
            return;
          }
          finishFallback(abs);
        });
        return;
      }
    }

    sendText(res, 404, "404 Not Found");
  } catch (e) {
    // 细节只进 journald（systemd 捕获 stdout/stderr），不回显给访客：
    // 原来的 "500 " + e.message 会把绝对路径、JSON 解析片段等内部信息暴露到公开页面。
    const code = e && e.code === "ENOENT" ? 404 : 500;
    console.error("[box-backend] " + m + " " + p + " -> " + (e && e.stack ? e.stack : e));
    if (res.headersSent) {
      try { res.end(); } catch {}
      return;
    }
    sendText(res, code, code === 404 ? "404 Not Found" : "500 Internal Server Error");
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[box-backend] listening on http://${HOST}:${PORT}`);
  if (!adminKey()) {
    console.warn("[box-backend] 警告: 未找到 .adminkey，所有管理接口将返回 403（公开接口不受影响）");
  }
});
