(function(){
  /* 本站自有资源转同源路径，减少跨域与加载开销 */
  function toLocalUrl(u){
    if(typeof u!=='string')return u;
    try{
      var url=new URL(u,location.href);
      if(/^(\/assets\/|\/backgrounds\/|\/sponsor\/|\/downloads\/|\/logo\/)/.test(url.pathname)){
        return url.pathname+url.search;
      }
    }catch(e){}
    return u;
  }
  /* 官网网页不使用背景图片（site.json 中的背景参数只供 PC 客户端使用，不套到官网网页背景上） */
  function clearManagedBg(){
    if(document.body){
      document.body.classList.remove('managed-home-background');
      document.body.style.removeProperty('--lunath-home-bg');
    }
  }
  clearManagedBg();
  document.addEventListener('DOMContentLoaded', clearManagedBg);

  /* 版本徽标动态化：跟随最新发布版本 */
  fetch('/api/releases/latest').then(function(r){return r.ok?r.json():null;}).catch(function(){return null;}).then(function(rel){
    var v=(rel&&rel.tag_name)?String(rel.tag_name).replace(/^v/,''):'';
    if(!v)return;
    var chips=document.querySelectorAll('.hero-chip,.cta-desc');
    chips.forEach(function(el){
      el.innerHTML=el.innerHTML.replace(/v\d+\.\d+\.\d+/g,'v'+v);
    });
  });
  fetch('/config/site.json').then(function(r){return r.ok?r.json():null;}).catch(function(){return null;}).then(function(c){
    clearManagedBg();
    if(!c)return;
    document.querySelectorAll('[data-slot]').forEach(function(el){
      var k=el.getAttribute('data-slot');
      var u=c[k];
      if(typeof u!=='string'||!u.trim())return;
      u=toLocalUrl(u.trim());
      var im=el.querySelector('.slot-img')||el.querySelector('.shot-img')||el.querySelector('.split-img')||el.querySelector('img');
      if(!im)return;
      if(!im.dataset.origSrc)im.dataset.origSrc=im.getAttribute('src')||'';
      im.onerror=function(){
        im.onerror=null;
        if(im.dataset.origSrc){im.src=im.dataset.origSrc;}
        else{im.removeAttribute('src');if(im.classList.contains('slot-img'))el.classList.remove('has-img');}
      };
      im.onload=function(){
        if(im.classList.contains('slot-img'))el.classList.add('has-img');
      };
      if(im.getAttribute('src')!==u)im.src=u;
    });
    function set(id,v){var e=document.getElementById(id);if(e&&v)e.textContent=v;}
    set('author-name',c.author_name);set('author-role',c.author_role);set('author-desc',c.author_desc);
    var av=document.getElementById('author-avatar');if(av&&c.author_avatar){av.src=toLocalUrl(c.author_avatar);av.style.display='block';}
    var ic=document.getElementById('icp-line');if(ic){if(c.icp){ic.textContent=c.icp;ic.style.display='';}}
    if(c.home_sections){
      document.querySelectorAll('[data-home-section]').forEach(function(el){
        var k=el.getAttribute('data-home-section');
        if(c.home_sections[k]===false)el.style.display='none';
      });
    }
  }).catch(function(){});
})();
