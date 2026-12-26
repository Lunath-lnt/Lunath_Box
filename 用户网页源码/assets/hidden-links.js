/* Lunath Box 官网全站链接隐藏化与手型光标
   规则：页面上的 <a> 一律不把 href 留在 DOM 上，因此鼠标放在任何链接/按钮上，
   浏览器左下角都不会显示任何链接地址；点击行为保持不变。 */
(function () {
  'use strict';

  function isDownloadUrl(pathname) {
    var p = String(pathname || '').split('?')[0].split('#')[0];
    return /\.(exe|apk|zip|crx|msi|dmg)$/i.test(p) || /^\/downloads\/[^/]+\.(?:exe|apk|zip|crx)$/i.test(p);
  }

  function triggerDownload(href, name) {
    try {
      var u = new URL(href, location.href);
      var a = document.createElement('a');
      a.setAttribute('data-dl-tmp', '1');
      a.href = u.href;
      a.setAttribute('download', name || '');
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { if (a.parentNode) a.parentNode.removeChild(a); }, 1500);
    } catch (_) {
      location.href = href;
    }
  }

  function go(a, h, forceNewTab) {
    if (!h) return;
    if (/^javascript:/i.test(h)) return;
    var u;
    try { u = new URL(h, location.href); } catch (_) { return; }
    if (isDownloadUrl(u.pathname)) {
      triggerDownload(u.href, a.getAttribute('data-dl-name') || '');
      return;
    }
    if (h.charAt(0) === '#') {
      var target = document.getElementById(decodeURIComponent(h.slice(1)));
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    var wantBlank = forceNewTab || a.getAttribute('data-nav-blank') === '1';
    if (wantBlank || u.origin !== location.origin) {
      window.open(u.href, '_blank', 'noopener');
    } else {
      location.href = u.pathname + u.search + u.hash;
    }
  }

  function stripOne(a) {
    if (!a || a.nodeName !== 'A') return;
    if (a.hasAttribute('data-dl-tmp')) return;
    if (a.closest && a.closest('.lbx-exp-root')) return;
    var h = a.getAttribute('href');
    if (!h) return;
    a.setAttribute('data-nav', h);
    if (a.getAttribute('target') === '_blank') a.setAttribute('data-nav-blank', '1');
    var nm = a.getAttribute('download');
    if (nm && typeof nm === 'string' && nm !== '') a.setAttribute('data-dl-name', nm);
    a.removeAttribute('href');
    a.removeAttribute('target');
    a.removeAttribute('download');
    if (!a.hasAttribute('role') && !a.hasAttribute('data-open-experience')) a.setAttribute('role', 'link');
    if (!a.hasAttribute('tabindex')) a.setAttribute('tabindex', '0');
  }

  function strip(rootEl) {
    var scope = rootEl || document;
    if (scope.nodeType === 1 && scope.nodeName === 'A') stripOne(scope);
    var list = scope.querySelectorAll ? scope.querySelectorAll('a[href]') : [];
    for (var i = 0; i < list.length; i++) stripOne(list[i]);
  }

  function injectCursorStyle() {
    if (document.getElementById('lbx-link-cursor-style')) return;
    var st = document.createElement('style');
    st.id = 'lbx-link-cursor-style';
    st.textContent = 'button:not(:disabled), .btn, a, [role="button"], [role="link"], [role="tab"], [data-open-experience], [data-open-repo], .plat-tab, summary { cursor: pointer !important; } button:disabled, .btn:disabled, [disabled] { cursor: default !important; }';
    (document.head || document.documentElement).appendChild(st);
  }

  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || typeof t.closest !== 'function') return;
    if (t.closest('.lbx-exp-root')) return;
    if (t.closest('[data-open-experience], [data-open-repo], #navDl')) return;
    var a = t.closest('a[data-nav]');
    if (!a) return;
    e.preventDefault();
    go(a, a.getAttribute('data-nav'), e.ctrlKey || e.metaKey || e.shiftKey);
  });

  document.addEventListener('auxclick', function (e) {
    if (e.button !== 1) return;
    var t = e.target;
    if (!t || typeof t.closest !== 'function') return;
    var a = t.closest('a[data-nav]');
    if (!a) return;
    e.preventDefault();
    var h = a.getAttribute('data-nav');
    try { window.open(new URL(h, location.href).href, '_blank', 'noopener'); } catch (_) {}
  });

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var t = e.target;
    if (!t || typeof t.closest !== 'function') return;
    var a = t.closest('a[data-nav]');
    if (!a || a !== t) return;
    e.preventDefault();
    go(a, a.getAttribute('data-nav'), e.ctrlKey || e.metaKey);
  });

  function start() {
    injectCursorStyle();
    strip(document);
    if (window.MutationObserver) {
      new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          var m = muts[i];
          if (m.type === 'attributes') {
            if (m.target && m.target.nodeName === 'A' && m.target.hasAttribute('href')) stripOne(m.target);
          } else if (m.addedNodes && m.addedNodes.length) {
            for (var j = 0; j < m.addedNodes.length; j++) {
              var n = m.addedNodes[j];
              if (n && n.nodeType === 1) strip(n);
            }
          }
        }
      }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
