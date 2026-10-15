/* Lunath Box 官网共享: 导航「极速下载」按钮 (隐藏链接)
   链接不写死在 HTML 中: 优先取 /config/downloads.json 的 exe_url,
   未配置时跟随 /api/releases/latest(更新日志最新版)的 .exe 资产。
   悬停不显示链接、右键已全局禁用、查看源码不可见 URL。 */
(function () {
  var b = document.getElementById('navDl');
  if (!b) return;
  b.addEventListener('click', function () {
    Promise.all([
      fetch('/config/downloads.json').then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }),
      fetch('/api/releases/latest').then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })
    ]).then(function (x) {
      var dl = x[0] || {}, rel = x[1] || {};
      var exe = dl.exe_url || '';
      if (!exe && dl.follow_latest !== false) {
        var a = (rel.assets || []).find(function (q) { return /\.exe$/i.test(q.name || ''); });
        if (a) exe = a.browser_download_url || '';
      }
      if (exe) window.location.href = exe;
    });
  });
})();
