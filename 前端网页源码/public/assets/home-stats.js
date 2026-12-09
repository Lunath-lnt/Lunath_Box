  /* stats: 内存→帧率换算（诚实公式：线性近似 + 说明） */
  (function(){
    var r = document.getElementById('stats-range');
    if(!r) return;
    var out = document.getElementById('stats-mem');
    var fps = document.getElementById('stats-fps');
    function upd(){
      var mem = Number(r.value);
      out.textContent = mem;
      /* 演示公式: 每 100MB 后台占用 ≈ 2.5 FPS 代价 (2080S/1440p/极端场景参考量级) */
      fps.textContent = (mem / 40).toFixed(mem >= 400 ? 0 : 1);
    }
    r.addEventListener('input', upd);
    upd();
  })();
