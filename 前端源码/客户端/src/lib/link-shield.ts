/**
 * 演示站链接隐藏化（站规：悬停时浏览器状态栏不显示任何链接地址）。
 *
 * 官网用 assets/hidden-links.js 做这件事（把 <a> 的 href 换成 data-nav + 点击代理）；
 * 演示站是 React SPA，路由链接由 React 反复渲染，所以这里是 SPA 感知的同款方案：
 * - <a href> 改写为 data-nav：悬停不再显示地址，右键"复制链接"随之失效（与官网一致）
 * - 路由内链接（/demo/*）用 History API 跳转，不整页刷新；
 *   React Router 的 <Link> 自带 onClick，会先完成 SPA 导航，这里只做兜底（同址幂等）
 * - 站外链接 / 带 target 的链接一律新标签打开
 * - 保留键盘可达（Enter）与中键新标签
 *
 * 仅演示构建（IS_DEMO_BUILD）启用；桌面端没有浏览器状态栏，维持现状。
 */

const BASENAME = (import.meta.env.BASE_URL || "/").replace(/\/$/, "");

/** href 是否需要处理（跳过空锚、纯 # 与 javascript/mailto/tel 伪协议） */
export function shouldStrip(href: string): boolean {
  if (!href || href === "#") return false;
  return !/^(javascript|mailto|tel):/i.test(href);
}

/**
 * 链接去向分类：
 * - "spa"     ：落在演示站路由（同源且在 basename 之下），SPA 内跳转
 * - "external"：站外域名或显式 target，新标签打开
 * - "location"：同源但不属路由（如 /feedback、/docs.html），整页跳转
 */
export function classify(
  href: string,
  opts: { origin: string; pathname: string; hasTarget: boolean; base?: string },
): "spa" | "external" | "location" {
  const base = opts.base ?? BASENAME;
  let url: URL;
  try {
    url = new URL(href, opts.origin + opts.pathname);
  } catch {
    return "external";
  }
  if (url.origin !== opts.origin || opts.hasTarget) return "external";
  const under = url.pathname === base || url.pathname.startsWith(base + "/");
  return under ? "spa" : "location";
}

function spaTo(href: string): void {
  const url = new URL(href, location.href);
  const to = url.pathname + url.search + url.hash;
  const cur = location.pathname + location.search + location.hash;
  if (to === cur) return; // React Router 可能已处理完，同址幂等
  history.pushState(null, "", to);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

function open(href: string, hasTarget: boolean): void {
  const kind = classify(href, {
    origin: location.origin,
    pathname: location.pathname,
    hasTarget,
  });
  if (kind === "spa") spaTo(href);
  else if (kind === "external") window.open(href, "_blank", "noopener");
  else location.href = href;
}

function strip(root: ParentNode): void {
  const list = (root as Document | Element).querySelectorAll<HTMLAnchorElement>("a[href]");
  list.forEach((a) => {
    const h = a.getAttribute("href");
    if (!h || !shouldStrip(h)) return;
    a.setAttribute("data-nav", h);
    a.removeAttribute("href");
    a.classList.add("nav-hidden");
    if (!a.hasAttribute("role")) a.setAttribute("role", "link");
    if (!a.hasAttribute("tabindex")) a.setAttribute("tabindex", "0");
  });
}

/** 安装链接隐藏化（幂等，可在任意时机调用） */
export function installLinkShield(): void {
  strip(document);

  document.addEventListener("click", (e) => {
    const a = (e.target as Element | null)?.closest?.("a[data-nav]");
    if (!a) return;
    e.preventDefault();
    open(a.getAttribute("data-nav") || "", a.hasAttribute("target"));
  });
  document.addEventListener("auxclick", (e) => {
    if (e.button !== 1) return; // 仅中键
    const a = (e.target as Element | null)?.closest?.("a[data-nav]");
    if (!a) return;
    e.preventDefault();
    window.open(a.getAttribute("data-nav") || "", "_blank", "noopener");
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const a = (e.target as Element | null)?.closest?.("a[data-nav]");
    if (!a || a !== e.target) return;
    e.preventDefault();
    open(a.getAttribute("data-nav") || "", a.hasAttribute("target"));
  });

  // React 每次渲染都可能把 href 加回来（属性变更也要抓），动态插入的节点同样处理
  if (typeof MutationObserver !== "undefined") {
    new MutationObserver((muts) => {
      muts.forEach((m) => {
        if (m.type === "attributes") {
          const t = m.target as Element;
          if (t.tagName === "A" && t.hasAttribute("href")) strip(t.parentNode || document);
          return;
        }
        Array.from(m.addedNodes || []).forEach((n) => {
          if (!n || n.nodeType !== 1) return;
          const el = n as Element;
          if (el.tagName === "A" && el.hasAttribute("href")) strip(el.parentNode || document);
          else if (el.querySelector && el.querySelector("a[href]")) strip(el);
        });
      });
    }).observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["href"],
    });
  }
}
