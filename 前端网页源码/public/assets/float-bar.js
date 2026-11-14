/* ============================================================
   assets/float-bar.js — 官网共享「顶部悬浮窗条」 (v1, §3.8)
   用途: 页面顶部常驻一条玻璃悬浮条; 下载页切换时出现的同款悬浮条
         与「新境」专区共用这一份实现, 避免两套观感漂移。
   下载入口: 复用 assets/dl-nav.js 的隐藏链接逻辑 ——
     1) 页面已加载 dl-nav.js 且暴露 window.LunathDl.resolve() 时优先复用;
     2) 否则按同一规则解析: /config/downloads.json 的 exe_url,
        未配置时跟随 /api/releases/latest 的 .exe 资产, 再退 mirrors[0].
     HTML 中不出现下载地址。
   用法:
     window.LunathFloatBar.mount({
       title: '新境', home: 'index.html',
       modes: [{ id: 'web', label: '官网版', href: '#web' },
               { id: 'app', label: '程序版', href: '#app' }],
       source: '同一内容源',
       download: true,           // 是否显示「极速下载」
       downloadFallback: 'download.html'
     });
     window.LunathFloatBar.resolveDownload();   // Promise<string>
   ============================================================ */
(function () {
  'use strict';

  var CLOSE_KEY = 'lunath-float-bar-closed';
  var STYLE_ID = 'lunath-float-bar-style';
  var MIN_TOP_SCROLL = 120; /* 滚过这段后跟随灵动岛导航下移 */

  var CSS = [
    '.lfb{position:fixed;z-index:260;left:50%;top:calc(var(--nav-h,64px) + 12px);',
    'width:min(760px,calc(100% - 24px));display:flex;align-items:center;gap:10px;',
    'padding:7px 9px 7px 12px;border-radius:14px;box-sizing:border-box;',
    'background:var(--glass-bg,rgba(255,255,255,.7));',
    '-webkit-backdrop-filter:var(--glass-blur,blur(20px) saturate(160%));',
    'backdrop-filter:var(--glass-blur,blur(20px) saturate(160%));',
    'border:1px solid var(--border,#e7e5e4);box-shadow:0 12px 34px rgba(0,0,0,.10);',
    'transform:translateX(-50%) translateY(-150%);opacity:0;pointer-events:none;',
    'transition:transform .52s cubic-bezier(.22,1,.36,1),top .42s cubic-bezier(.22,1,.36,1),opacity .28s ease}',
    '.lfb.in{transform:translateX(-50%) translateY(0);opacity:1;pointer-events:auto}',
    '.lfb.pinned{top:70px}',
    '.lfb-brand{display:inline-flex;align-items:center;gap:8px;flex:none;text-decoration:none;color:var(--text,#18181b);min-width:0}',
    '.lfb-hex{width:17px;height:17px;flex:none;background:var(--c-cyan,#06b6d4);',
    'clip-path:polygon(25% 6.7%,75% 6.7%,100% 50%,75% 93.3%,25% 93.3%,0% 50%)}',
    '.lfb-title{font-weight:800;font-size:14px;letter-spacing:.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.lfb-sep{width:1px;height:18px;flex:none;background:var(--border,#e7e5e4)}',
    '.lfb-modes{display:flex;align-items:center;gap:2px;min-width:0;overflow-x:auto;scrollbar-width:none;-ms-overflow-style:none;flex:1}',
    '.lfb-modes::-webkit-scrollbar{display:none}',
    '.lfb-mode{flex:none;font:inherit;font-size:13px;font-weight:600;line-height:1;padding:7px 11px;border-radius:9px;',
    'border:1px solid transparent;background:transparent;color:var(--text-2,#52525b);text-decoration:none;cursor:pointer;white-space:nowrap}',
    '.lfb-mode:hover{color:var(--text,#18181b);background:var(--surface-2,#f4f4f5)}',
    '.lfb-mode[aria-current="true"]{color:var(--text,#18181b);background:var(--surface,#fff);border-color:var(--border,#e7e5e4)}',
    '.lfb-src{flex:none;font-family:var(--mono,ui-monospace,monospace);font-size:11px;letter-spacing:.08em;',
    'color:var(--text-3,#8e8e93);white-space:nowrap;display:inline-flex;align-items:center;gap:5px}',
    '.lfb-src::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--c-green,#22c55e);box-shadow:0 0 0 3px rgba(34,197,94,.16)}',
    '.lfb-end{display:flex;align-items:center;gap:6px;flex:none;margin-left:auto}',
    '.lfb-dl{display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:13px;font-weight:700;line-height:1;',
    'padding:8px 13px;border-radius:9px;border:1px solid transparent;cursor:pointer;white-space:nowrap;',
    'background:var(--invert,#18181b);color:var(--invert-text,#fafaf9);transition:background .2s ease,opacity .2s ease}',
    '.lfb-dl:hover{background:var(--c-blue,#3b82f6)}',
    '.lfb-dl[data-busy]{opacity:.6;cursor:progress}',
    '.lfb-dl svg{width:14px;height:14px;flex:none}',
    '.lfb-x{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:none;',
    'border:none;border-radius:8px;background:transparent;color:var(--text-3,#8e8e93);font-size:17px;line-height:1;cursor:pointer}',
    '.lfb-x:hover{background:var(--surface-2,#f4f4f5);color:var(--text,#18181b)}',
    '.lfb-mini{position:fixed;z-index:260;right:14px;top:calc(var(--nav-h,64px) + 12px);width:34px;height:34px;',
    'display:none;align-items:center;justify-content:center;border-radius:10px;cursor:pointer;',
    'background:var(--glass-bg,rgba(255,255,255,.7));border:1px solid var(--border,#e7e5e4);',
    '-webkit-backdrop-filter:var(--glass-blur,blur(20px));backdrop-filter:var(--glass-blur,blur(20px));',
    'color:var(--text-2,#52525b);font-size:15px;line-height:1}',
    '.lfb-mini.show{display:inline-flex}',
    '.lfb-mini:hover{color:var(--text,#18181b)}',
    '@media (max-width:640px){',
    '.lfb{top:calc(var(--nav-h,64px) + 8px);gap:7px;padding:6px 7px 6px 10px;border-radius:12px}',
    '.lfb.pinned{top:64px}',
    '.lfb-src{display:none}',
    '.lfb-hex{width:15px;height:15px}',
    '.lfb-title{font-size:13px}',
    '.lfb-sep{display:none}',
    '.lfb-mode{font-size:12.5px;padding:6px 9px}',
    '.lfb-dl{font-size:12.5px;padding:7px 10px}',
    '.lfb-x{width:26px;height:26px;font-size:16px}',
    '.lfb-mini{top:calc(var(--nav-h,64px) + 8px);right:10px}',
    '}'
  ].join('');

  function injectCSS() {
    if (document.getElementById(STYLE_ID)) return;
    var s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  function isClosed() {
    try { return sessionStorage.getItem(CLOSE_KEY) === '1'; } catch (e) { return false; }
  }
  function setClosed(v) {
    try { v ? sessionStorage.setItem(CLOSE_KEY, '1') : sessionStorage.removeItem(CLOSE_KEY); } catch (e) {}
  }

  /* ---------- 下载地址解析（与 dl-nav.js 同一套规则） ---------- */
  function resolveDownload() {
    if (window.LunathDl && typeof window.LunathDl.resolve === 'function') {
      try { return Promise.resolve(window.LunathDl.resolve()); } catch (e) {}
    }
    function json(url) {
      return fetch(url).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
    }
    return Promise.all([json('/config/downloads.json'), json('/api/releases/latest')])
      .then(function (x) {
        var dl = x[0] || {};
        var rel = x[1] || {};
        var exe = dl.exe_url || '';
        if (!exe && dl.follow_latest !== false) {
          var list = Array.isArray(rel.assets) ? rel.assets : [];
          for (var i = 0; i < list.length; i++) {
            if (/\.exe$/i.test(list[i] && list[i].name || '')) {
              exe = list[i].browser_download_url || '';
              break;
            }
          }
        }
        if (!exe && dl.mirrors && dl.mirrors[0]) exe = dl.mirrors[0].url || '';
        return exe || '';
      })
      .catch(function () { return ''; });
  }

  var el = null;          /* 悬浮条节点 */
  var mini = null;        /* 收起后的小按钮 */
  var opts = null;
  var api = null;

  function go(href) {
    if (!href) return;
    window.location.href = href;
  }

  function build(o) {
    opts = o;
    injectCSS();

    var bar = document.createElement('div');
    bar.className = 'lfb';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', o.title ? o.title + ' · 悬浮条' : '页面悬浮条');

    var brand = document.createElement('a');
    brand.className = 'lfb-brand';
    brand.href = o.home || 'index.html';
    brand.innerHTML = '<span class="lfb-hex" aria-hidden="true"></span><span class="lfb-title"></span>';
    brand.querySelector('.lfb-title').textContent = o.title || '';
    bar.appendChild(brand);

    if (o.modes && o.modes.length) {
      bar.insertAdjacentHTML('beforeend', '<span class="lfb-sep" aria-hidden="true"></span>');
      var modes = document.createElement('div');
      modes.className = 'lfb-modes';
      modes.setAttribute('role', 'group');
      modes.setAttribute('aria-label', '切换展示方式');
      o.modes.forEach(function (m) {
        var a = document.createElement('a');
        a.className = 'lfb-mode';
        a.href = m.href || ('#' + m.id);
        a.textContent = m.label;
        a.setAttribute('data-mode', m.id);
        a.setAttribute('role', 'tab');
        a.setAttribute('aria-current', 'false');
        modes.appendChild(a);
      });
      bar.appendChild(modes);
    }

    if (o.source) {
      var src = document.createElement('span');
      src.className = 'lfb-src';
      src.textContent = o.source;
      bar.appendChild(src);
    }

    var end = document.createElement('div');
    end.className = 'lfb-end';
    if (o.download !== false) {
      var dl = document.createElement('button');
      dl.type = 'button';
      dl.className = 'lfb-dl';
      dl.innerHTML = '极速下载<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>';
      dl.addEventListener('click', function () {
        if (dl.hasAttribute('data-busy')) return;
        dl.setAttribute('data-busy', '1');
        resolveDownload().then(function (url) {
          if (url) go(url);
          else go(o.downloadFallback || 'download.html');
        }).catch(function () {
          go(o.downloadFallback || 'download.html');
        }).then(function () {
          setTimeout(function () { dl.removeAttribute('data-busy'); }, 1200);
        });
      });
      end.appendChild(dl);
    }
    var x = document.createElement('button');
    x.type = 'button';
    x.className = 'lfb-x';
    x.setAttribute('aria-label', '收起悬浮条');
    x.innerHTML = '&times;';
    x.addEventListener('click', function () { api.hide(true); });
    end.appendChild(x);
    bar.appendChild(end);

    document.body.appendChild(bar);

    mini = document.createElement('button');
    mini.type = 'button';
    mini.className = 'lfb-mini';
    mini.setAttribute('aria-label', '展开悬浮条');
    mini.innerHTML = '&#9662;';
    mini.addEventListener('click', function () { api.hide(false); });
    document.body.appendChild(mini);

    el = bar;

    /* 跟随灵动岛导航: 滚过一屏后整体下移, 避免压住吸顶导航 */
    var pinned = false;
    function onScroll() {
      var p = (window.scrollY || window.pageYOffset) > MIN_TOP_SCROLL;
      if (p !== pinned) {
        pinned = p;
        if (el) el.classList.toggle('pinned', p);
      }
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();

    return bar;
  }

  function mount(o) {
    o = o || {};
    var bar = build(o);
    if (isClosed()) {
      mini.classList.add('show');
    } else {
      bar.classList.add('in');
      mini.classList.remove('show');
    }
    api.setMode(o.mode || '');
    return api;
  }

  api = {
    mount: mount,
    resolveDownload: resolveDownload,
    show: function () { if (el) { setClosed(false); el.classList.add('in'); if (mini) mini.classList.remove('show'); } },
    hide: function (remember) {
      if (remember) setClosed(true);
      if (el) el.classList.remove('in');
      if (mini) mini.classList.add('show');
    },
    setMode: function (id) {
      if (!el) return;
      var list = el.querySelectorAll('[data-mode]');
      for (var i = 0; i < list.length; i++) {
        list[i].setAttribute('aria-current', list[i].getAttribute('data-mode') === id ? 'true' : 'false');
      }
    },
    el: function () { return el; }
  };

  window.LunathFloatBar = api;

  /* 声明式挂载: <div data-float-bar data-title="..."></div> 或不写 JS */
  document.addEventListener('DOMContentLoaded', function () {
    var host = document.querySelector('[data-float-bar]');
    if (!host || el) return;
    var modes = [];
    var rawModes = host.getAttribute('data-modes');
    if (rawModes) {
      rawModes.split(',').forEach(function (pair) {
        var p = pair.split(':');
        if (p[0]) modes.push({ id: p[0].trim(), label: (p[1] || p[0]).trim(), href: '#' + p[0].trim() });
      });
    }
    api.mount({
      title: host.getAttribute('data-title') || '',
      home: host.getAttribute('data-home') || 'index.html',
      source: host.getAttribute('data-source') || '',
      download: host.getAttribute('data-download') !== 'false',
      modes: modes
    });
  });
})();
