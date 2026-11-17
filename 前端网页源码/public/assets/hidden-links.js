/* Lunath Box 官网: 链接地址隐藏化 (站内 + 站外全覆盖)
   把所有 <a> 的 href 移除, 改为 data-nav + 全局点击代理:
   - 悬停时浏览器状态栏不再显示任何链接地址(含鸣谢卡片/仓库入口等外链)
   - 右键"复制链接"已被全站禁用
   - 站内链接当前页跳转; 站外链接(第三方域名 或 带 target)新标签打开
   - 保留键盘可达(Enter)与中键新标签, 避免失去可用性 */
(function () {
  var SELF = /^https?:\/\/([a-z0-9-]+\.)*box\.lunath\.top/i;
  function isExternal(h, a) {
    if (/^https?:/i.test(h)) return !SELF.test(h) || a.hasAttribute('target');
    return a.hasAttribute('target');
  }
  function go(a, h) {
    if (!h) return;
    if (isExternal(h, a)) window.open(h, '_blank', 'noopener');
    else location.href = h;
  }
  function strip(root) {
    var list = (root || document).querySelectorAll('a[href]');
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      var h = a.getAttribute('href');
      if (!h || h === '#') continue;
      if (/^(javascript|mailto|tel):/i.test(h)) continue;
      a.setAttribute('data-nav', h);
      a.removeAttribute('href');
      a.classList.add('nav-hidden');
      if (!a.hasAttribute('role')) a.setAttribute('role', 'link');
      if (!a.hasAttribute('tabindex')) a.setAttribute('tabindex', '0');
    }
  }
  document.addEventListener('click', function (e) {
    var a = e.target.closest ? e.target.closest('a[data-nav]') : null;
    if (!a) return;
    e.preventDefault();
    go(a, a.getAttribute('data-nav'));
  });
  document.addEventListener('auxclick', function (e) {
    if (e.button !== 1) return; // 仅中键
    var a = e.target.closest ? e.target.closest('a[data-nav]') : null;
    if (!a) return;
    e.preventDefault();
    window.open(a.getAttribute('data-nav'), '_blank', 'noopener');
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    var a = e.target && e.target.closest ? e.target.closest('a[data-nav]') : null;
    if (!a || a !== e.target) return;
    e.preventDefault();
    go(a, a.getAttribute('data-nav'));
  });
  function start() {
    strip();
    // 脚本/接口动态插入的链接(如运行时渲染的卡片)同样处理；
    // 运行时给 <a> 补写 href 的（如 float-bar.js 建链接后才赋值）也要抓，否则状态栏会漏地址
    if (window.MutationObserver) {
      new MutationObserver(function (muts) {
        muts.forEach(function (m) {
          if (m.type === 'attributes') {
            var t = m.target;
            if (t.tagName === 'A' && t.hasAttribute('href')) strip(t.parentNode || document);
            return;
          }
          Array.prototype.forEach.call(m.addedNodes || [], function (n) {
            if (!n || n.nodeType !== 1) return;
            if (n.tagName === 'A' && n.hasAttribute('href')) strip(n.parentNode || document);
            else if (n.querySelector && n.querySelector('a[href]')) strip(n);
          });
        });
      }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
