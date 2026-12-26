/* Lunath Box 官网共享：导航栏「GitCode仓库」按钮
   点击弹出与「在线体验」同款的极简小弹窗（电脑版 / 手机版），不直接裸跳链接。
   脚本去重：弹窗逻辑由 site-experience.js 单例提供，本文件只兜底补齐资源。 */
(function () {
  'use strict';

  function ensureExperience(cb) {
    if (window.LunathExperience) { cb(); return; }
    if (!document.querySelector('link[href*="site-experience.css"]')) {
      var link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = '/assets/site-experience.css?v=8';
      document.head.appendChild(link);
    }
    var existing = document.querySelector('script[src*="site-experience.js"]');
    if (existing) {
      var tries = 0;
      var timer = setInterval(function () {
        tries++;
        if (window.LunathExperience || tries > 40) {
          clearInterval(timer);
          cb();
        }
      }, 50);
      return;
    }
    var s = document.createElement('script');
    s.src = '/assets/site-experience.js?v=8';
    s.onload = function () { cb(); };
    s.onerror = function () { cb(); };
    document.head.appendChild(s);
  }

  function start() {
    ensureExperience(function () {
      var b = document.getElementById('navDl');
      if (b) {
        b.removeAttribute('href');
        b.style.cursor = 'pointer';
        b.setAttribute('aria-label', 'GitCode 仓库（选择电脑版或手机版）');
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
