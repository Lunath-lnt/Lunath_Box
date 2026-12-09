/* Lunath Box 官网共享: 导航「GitCode仓库」按钮
   按钮直达官方 GitCode 仓库：https://gitcode.com/Lunath/Lunath_Box
   不再依赖 /config/downloads.json 或 /api/releases/latest，点击即跳转。 */
(function () {
  var GITCODE_URL = 'https://gitcode.com/Lunath/Lunath_Box';
  var b = document.getElementById('navDl');
  if (!b) return;
  b.setAttribute('title', 'GitCode 仓库');
  b.addEventListener('click', function () {
    window.location.href = GITCODE_URL;
  });
})();
