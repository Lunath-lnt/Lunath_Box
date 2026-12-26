/* Lunath Box 极简选择弹窗（在线体验 & GitCode 仓库共用）
   规则：无全屏暗色遮罩背景、不内嵌 iframe、点击空白处/Esc 带过渡动效关闭、入口悬停不露链接。 */
(function () {
  'use strict';
  if (window.LunathExperience) return;

  var PC_DEMO_URL = '/demo/windows';
  var ANDROID_DEMO_URL = '/demo/android';
  var PC_REPO_URL = 'https://gitcode.com/Lunath/Lunath_Box';
  var ANDROID_REPO_URL = 'https://gitcode.com/Lunath/Lunath_Box_Android';

  var root = null;
  var card = null;
  var labelEl = null;
  var btnPc = null;
  var btnAn = null;
  var isOpenFlag = false;
  var currentMode = 'demo';
  var closeTimer = null;
  var keyHandler = null;

  function buildDom() {
    if (root && document.contains(root)) return;
    root = document.createElement('div');
    root.className = 'lbx-exp-root';
    root.id = 'lbx-exp-root';
    root.hidden = true;

    card = document.createElement('div');
    card.className = 'lbx-exp-dialog';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'false');

    labelEl = document.createElement('p');
    labelEl.className = 'lbx-exp-label';

    var row = document.createElement('div');
    row.className = 'lbx-exp-btns';

    btnPc = document.createElement('button');
    btnPc.type = 'button';
    btnPc.className = 'lbx-exp-choice lbx-exp-choice-pc';
    btnPc.textContent = '电脑版';

    btnAn = document.createElement('button');
    btnAn.type = 'button';
    btnAn.className = 'lbx-exp-choice lbx-exp-choice-android';
    btnAn.textContent = '手机版';

    row.appendChild(btnPc);
    row.appendChild(btnAn);
    card.appendChild(labelEl);
    card.appendChild(row);
    root.appendChild(card);
    document.body.appendChild(root);

    root.addEventListener('click', function (e) {
      if (e.target === root || !card.contains(e.target)) close();
    });

    btnPc.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var url = currentMode === 'repo' ? PC_REPO_URL : PC_DEMO_URL;
      try { window.open(url, '_blank', 'noopener'); } catch (_) {}
      close();
    });
    btnAn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var url = currentMode === 'repo' ? ANDROID_REPO_URL : ANDROID_DEMO_URL;
      try { window.open(url, '_blank', 'noopener'); } catch (_) {}
      close();
    });
  }

  function open(mode) {
    currentMode = mode === 'repo' ? 'repo' : 'demo';
    buildDom();
    labelEl.textContent = currentMode === 'repo' ? '请选择仓库端' : '请选择演示端';
    card.setAttribute('aria-label', labelEl.textContent);

    if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
    if (!isOpenFlag) {
      keyHandler = function (e) {
        if (e.key === 'Escape') { e.preventDefault(); close(); }
      };
      document.addEventListener('keydown', keyHandler, true);
    }
    root.hidden = false;
    isOpenFlag = true;
    void card.offsetWidth;
    root.classList.add('is-open');
    try { btnPc.focus({ preventScroll: true }); } catch (_) {}
  }

  function close() {
    if (!root || !isOpenFlag) return;
    isOpenFlag = false;
    root.classList.remove('is-open');
    if (keyHandler) {
      document.removeEventListener('keydown', keyHandler, true);
      keyHandler = null;
    }
    if (closeTimer) clearTimeout(closeTimer);
    closeTimer = setTimeout(function () {
      if (!isOpenFlag && root) root.hidden = true;
      closeTimer = null;
    }, 240);
  }

  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || typeof t.closest !== 'function') return;
    if (t.closest('.lbx-exp-root')) return;
    var repoTrigger = t.closest('#navDl, [data-open-repo]');
    if (repoTrigger) {
      e.preventDefault();
      e.stopPropagation();
      open('repo');
      return;
    }
    var demoTrigger = t.closest('[data-open-experience]');
    if (demoTrigger) {
      e.preventDefault();
      e.stopPropagation();
      open('demo');
    }
  }, true);

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var t = e.target;
    if (!t || typeof t.closest !== 'function' || t.nodeName === 'BUTTON') return;
    if (t.closest('.lbx-exp-root')) return;
    var repoTrigger = t.closest('#navDl, [data-open-repo]');
    var demoTrigger = t.closest('[data-open-experience]');
    if (repoTrigger || demoTrigger) {
      e.preventDefault();
      e.stopPropagation();
      open(repoTrigger ? 'repo' : 'demo');
    }
  }, true);

  window.LunathExperience = {
    open: function (mode) { open(mode || 'demo'); },
    openRepo: function () { open('repo'); },
    close: close,
    isOpen: function () { return isOpenFlag; },
    version: '3.0.0'
  };
})();
