/* Lunath Box 官网共享: 导航「GitCode仓库」按钮
   按钮直达官方 GitCode 仓库：https://gitcode.com/Lunath/Lunath_Box
   跳转方式与站内其它外链一致：新标签页打开（window.open + noopener），
   不在当前页跳走，避免用户丢失官网浏览位置。
   不再依赖 /config/downloads.json 或 /api/releases/latest。 */
(function () {
  var GITCODE_URL = 'https://gitcode.com/Lunath/Lunath_Box';
  var b = document.getElementById('navDl');
  if (!b) return;
  b.setAttribute('title', 'GitCode 仓库');
  b.addEventListener('click', function (e) {
    e.preventDefault();
    window.open(GITCODE_URL, '_blank', 'noopener');
  });
})();
