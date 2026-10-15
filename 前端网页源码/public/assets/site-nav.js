/* Lunath Box 官网共用导航脚本：主题切换 / 抽屉菜单 / 浮动导航 / 滚动显现
   由 index.html 内联脚本抽出，供 docs / feedback / love 等子页面复用。 */
(function () {
  var root = document.documentElement;

  /* 主题切换 */
  var btn = document.getElementById('themeToggle');
  if (btn) {
    btn.addEventListener('click', function () {
      var dark = root.classList.toggle('dark');
      try { localStorage.setItem('lunathbox-theme', dark ? 'dark' : 'light'); } catch (e) {}
    });
  }

  /* 抽屉菜单 */
  var menuBtn = document.getElementById('menuBtn');
  var drawer = document.getElementById('drawer');
  if (menuBtn && drawer) {
    menuBtn.addEventListener('click', function () { drawer.classList.toggle('open'); });
    document.addEventListener('click', function (e) {
      if (!drawer.contains(e.target) && !menuBtn.contains(e.target)) drawer.classList.remove('open');
    });
  }

  /* 灵动岛导航：下拉后收缩为居中悬浮胶囊 */
  (function () {
    var nav = document.querySelector('.nav');
    if (!nav) return;
    var pinned = false;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    function update() {
      var p = (window.scrollY || window.pageYOffset) > 60;
      if (p !== pinned) { pinned = p; nav.classList.toggle('is-pinned', p); }
    }
    window.addEventListener('scroll', update, { passive: true });
    if (!reduce) update();
  })();

  /* 滚动显现 */
  (function () {
    if (!('IntersectionObserver' in window)) {
      document.querySelectorAll('.reveal').forEach(function (el) { el.classList.add('in'); });
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e, i) {
        if (e.isIntersecting) {
          setTimeout(function () { e.target.classList.add('in'); }, (i % 5) * 90);
          io.unobserve(e.target);
        }
      });
    }, { threshold: 0.08, rootMargin: '0px 0px -30px 0px' });
    document.querySelectorAll('.reveal').forEach(function (el) { io.observe(el); });
  })();
})();
