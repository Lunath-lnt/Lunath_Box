import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const SRC_DIR = path.join(ROOT, "src");
const TAURI_SRC = path.join(ROOT, "src-tauri", "src");

function walk(dir: string, filter: (f: string) => boolean): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const p = path.join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...walk(p, filter));
    else if (filter(p)) out.push(p);
  }
  return out;
}

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\r\n]*/g, "");
}

/** 用括号深度配对提取 generate_handler![...] 内部列表，避免宏体内嵌方括号导致截断 */
function extractGenerateHandlerBodies(rustCode: string): string[] {
  const bodies: string[] = [];
  const re = /generate_handler!\s*\[/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rustCode)) !== null) {
    const start = rustCode.indexOf("[", m.index);
    let depth = 0;
    for (let i = start; i < rustCode.length; i++) {
      if (rustCode[i] === "[") depth++;
      else if (rustCode[i] === "]") {
        depth--;
        if (depth === 0) {
          bodies.push(rustCode.slice(start + 1, i));
          re.lastIndex = i + 1;
          break;
        }
      }
    }
  }
  return bodies;
}

function loadRegisteredCommands(): Set<string> {
  const names = new Set<string>();
  for (const file of walk(TAURI_SRC, (f) => f.endsWith(".rs"))) {
    const code = stripComments(readFileSync(file, "utf8"));
    for (const body of extractGenerateHandlerBodies(code)) {
      for (const m of body.matchAll(/[A-Za-z_][A-Za-z0-9_:]*/g)) {
        const seg = m[0].split("::").pop()!;
        if (seg && seg !== "self") names.add(seg);
      }
    }
  }
  return names;
}

function loadFrontendInvokes(): Array<{ command: string; file: string; argsText: string }> {
  const list: Array<{ command: string; file: string; argsText: string }> = [];
  for (const file of walk(SRC_DIR, (f) => /\.(ts|tsx)$/.test(f) && !f.includes(".test."))) {
    const raw = stripComments(readFileSync(file, "utf8"));
    const rel = path.relative(ROOT, file).replace(/\\/g, "/");
    const re = /invoke(?:\s*<[^>]*>)?\s*\(\s*["']([^"']+)["']/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(raw)) !== null) {
      // 取该次 invoke 后续 600 字符内第二个参数对象字面量片段用于配对检查
      list.push({ command: m[1], file: rel, argsText: raw.slice(re.lastIndex, re.lastIndex + 600) });
    }
  }
  return list;
}

function snakeToCamel(s: string): string {
  return s.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

function splitTopLevel(s: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  let inStr: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      cur += ch;
      if (ch === inStr && s[i - 1] !== "\\") inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = ch; cur += ch; continue; }
    if ("<([{".includes(ch)) depth++;
    else if (">)]}".includes(ch)) depth = Math.max(0, depth - 1);
    if (ch === sep && depth === 0) { parts.push(cur); cur = ""; }
    else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

/** 提取所有 #[tauri::command] 函数的参数名（剔除 AppHandle/State/Window 等注入参数） */
function loadRustCommandParams(): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  const rustDirs = [TAURI_SRC, path.join(ROOT, "src-tauri", "crates")];
  for (const rd of rustDirs) {
    if (!statSync(rd, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const file of walk(rd, (f) => f.endsWith(".rs"))) {
      const code = stripComments(readFileSync(file, "utf8"));
      const re = /#\[tauri::command[^\]]*\]\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z0-9_]+)\s*\(/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(code)) !== null) {
        const openParen = code.indexOf("(", m.index + m[0].length - 1);
        let depth = 0;
        let closeParen = -1;
        for (let i = openParen; i < code.length; i++) {
          if (code[i] === "(") depth++;
          else if (code[i] === ")") {
            depth--;
            if (depth === 0) { closeParen = i; break; }
          }
        }
        if (closeParen < 0) continue;
        const paramsStr = code.slice(openParen + 1, closeParen);
        const valid = new Set<string>();
        for (const rawParam of splitTopLevel(paramsStr, ",")) {
          const p = rawParam.trim();
          if (!p) continue;
          const colon = p.indexOf(":");
          if (colon < 0) continue;
          const name = p.slice(0, colon).replace(/^mut\s+/, "").trim();
          const ty = p.slice(colon + 1);
          if (/AppHandle|State\s*<|Window|Webview|App\s*</.test(ty)) continue;
          const cleanName = name.replace(/^_/, "");
          valid.add(name);
          valid.add(snakeToCamel(name));
          valid.add(cleanName);
          valid.add(snakeToCamel(cleanName));
        }
        map.set(m[1], valid);
      }
    }
  }
  return map;
}

/** 解析 invoke 第二参数字面量对象中的顶层显式 key（忽略 ...spread） */
function extractObjectLiteralKeys(argsText: string): string[] | null {
  const trimmed = argsText.replace(/^\s*,\s*/, "");
  if (!trimmed.startsWith("{")) return null;
  const keys: string[] = [];
  let depth = 0;
  let inStr: string | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inStr) {
      if (ch === inStr && trimmed[i - 1] !== "\\") inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      // 仅对象 key 位置（前面是 { 或 ,）才作为候选键名捕获
      let j = i - 1;
      while (j >= 0 && /\s/.test(trimmed[j])) j--;
      if (depth === 1 && (trimmed[j] === "{" || trimmed[j] === ",")) {
        const endQ = trimmed.indexOf(ch, i + 1);
        if (endQ > i) {
          let k = endQ + 1;
          while (k < trimmed.length && /\s/.test(trimmed[k])) k++;
          if (trimmed[k] === ":") keys.push(trimmed.slice(i + 1, endQ));
        }
      }
      inStr = ch;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") { depth--; if (depth === 0) break; }
    else if (depth === 1) {
      // 捕获未加引号的标识符 key: 且前一个非空字符是 { 或 ,
      if (/[A-Za-z_$]/.test(ch)) {
        let j = i - 1;
        while (j >= 0 && /\s/.test(trimmed[j])) j--;
        if (trimmed[j] === "{" || trimmed[j] === ",") {
          const m = trimmed.slice(i).match(/^([A-Za-z_$][A-Za-z0-9_$]*)\s*:/);
          if (m) keys.push(m[1]);
        }
      }
    }
  }
  return keys;
}

describe("Tauri IPC 防断链契约（防测试全过但真机按钮报 Command not found）", () => {
  const registered = loadRegisteredCommands();
  const invokes = loadFrontendInvokes();
  const uniqueCommands = [...new Set(invokes.map((i) => i.command))];

  it("Rust generate_handler! 注册了大量命令且解析完整（≥800 条）", () => {
    expect(registered.size).toBeGreaterThanOrEqual(800);
    expect(registered.has("cmd_start_receive")).toBe(true);
    expect(registered.has("cmd_send_lan_file")).toBe(true);
    expect(registered.has("update_eq_bands")).toBe(true);
    expect(registered.has("export_hardware_report_png")).toBe(true);
  });

  it(`前端所有 ${uniqueCommands.length} 个字面量 invoke("${'"cmd"'}") 命令均在已注册集合内（0 未注册）`, () => {
    const missing = uniqueCommands.filter((cmd) => !registered.has(cmd));
    expect(missing).toEqual([]);
  });

  it("本轮核心功能 invoke 参数键名符合 Rust camelCase 参数契约（Tauri v2 规则）", () => {
    const byCommand = (name: string) => invokes.find((i) => i.command === name)?.argsText ?? "";
    // cmd_send_lan_file(app, path, peer, code, on_conflict) -> JS { path, peer, code, onConflict }
    const sendArgs = byCommand("cmd_send_lan_file");
    for (const key of [/\bpath\b/, /\bpeer\b/, /\bcode\b/, /\bonConflict\b/]) {
      expect(sendArgs).toMatch(key);
    }
    // cmd_start_receive(app, receive_dir, code) -> JS { receiveDir, code }
    const startArgs = byCommand("cmd_start_receive");
    expect(startArgs).toMatch(/\breceiveDir\b/);
    expect(startArgs).toMatch(/\bcode\b/);
    // cmd_get_lan_transfer_history(limit)
    const histArgs = byCommand("cmd_get_lan_transfer_history");
    expect(histArgs).toMatch(/\blimit\b/);
    // 静态自检 camelCase 转换辅助
    expect(snakeToCamel("receive_dir")).toBe("receiveDir");
    expect(snakeToCamel("on_conflict")).toBe("onConflict");
  });

  it("前端所有对象字面量 invoke 参数 key 均属于对应 Rust 函数 camelCase 参数集合（防拼写不一致 invalid args）", () => {
    const paramMap = loadRustCommandParams();
    expect(paramMap.size).toBeGreaterThan(500);
    const mismatches: string[] = [];
    let checkedCalls = 0;
    let checkedKeys = 0;
    for (const inv of invokes) {
      const validKeys = paramMap.get(inv.command);
      if (!validKeys) continue;
      const jsKeys = extractObjectLiteralKeys(inv.argsText);
      if (!jsKeys) continue;
      checkedCalls += 1;
      for (const k of jsKeys) {
        checkedKeys += 1;
        if (!validKeys.has(k)) mismatches.push(`${inv.file}: ${inv.command} 传了未知参数 "${k}"，Rust 参数键集合=${[...validKeys].join(",")}`);
      }
    }
    expect(checkedCalls).toBeGreaterThanOrEqual(100);
    expect(checkedKeys).toBeGreaterThanOrEqual(200);
    expect(mismatches).toEqual([]);
  });

  it("局域网发送只走原生 Rust sendLanFileNative，不再回退 WebView fetch 发送文件", () => {
    const dialogSrc = readFileSync(path.join(SRC_DIR, "components", "lan-transfer-panel.tsx"), "utf8");
    expect(dialogSrc).toContain("sendLanFileNative(");
    expect(dialogSrc).not.toMatch(/[^a-zA-Z]sendLanFile\(/);
    expect(dialogSrc).toContain("<QRCodeCanvas");
  });
});
